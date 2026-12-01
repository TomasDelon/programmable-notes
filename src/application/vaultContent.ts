import {
  CONTENT_BATCH_PATHS,
  decodeVaultContent,
  vaultSourceDigestsMatch,
  type VaultContentRequest,
} from '../documents/vaultContent';
import { validContextPath } from '../documents/context';
import { recoveryDigest } from '../documents/recovery';
import { MAX_FILE_BYTES } from '../documents/workspace';
import { sameSourceWitness, type SourceWitness } from '../editor/sourceWitness';
import {
  buildLinkCatalog,
  resolveWithCatalog,
  type LinkCatalog,
} from '../links/resolve';
import { parseSourceWikilinks } from '../links/workspaceLinks';
import type {
  ReferenceIndexInput,
  ReferenceSnapshot,
} from '../links/referenceIndex';
import { isMdxSource } from '../sourceTypes';

export interface VaultContentScope {
  readonly vaultId: string;
  readonly generation: number;
  readonly paths: readonly string[];
  readonly inventoryStale: boolean;
}
interface ContentPorts {
  scope(): VaultContentScope | null;
  live(path: string): SourceWitness | null;
  read(request: VaultContentRequest): Promise<unknown>;
  changed(): void;
}
export interface VaultSearchHit {
  readonly path: string;
}
export interface VaultBacklinkHit extends VaultSearchHit {
  readonly from: number;
  readonly to: number;
  readonly raw: string;
  readonly displayText: string;
}
export interface VaultContentState {
  readonly query?: string;
  readonly targetPath?: string | null;
  readonly phase: 'idle' | 'reading' | 'paused' | 'done' | 'unavailable';
  readonly total: number;
  readonly checked: number;
  readonly unavailable: number;
  readonly limited: number;
  readonly truncated: boolean;
  readonly search: readonly VaultSearchHit[];
  readonly backlinks: readonly VaultBacklinkHit[];
}

const empty: VaultContentState = Object.freeze({
  phase: 'idle',
  total: 0,
  checked: 0,
  unavailable: 0,
  limited: 0,
  truncated: false,
  search: Object.freeze([]),
  backlinks: Object.freeze([]),
});
const TRANCHE_BYTES = 8 * 1024 * 1024;
const TRANCHE_FILES = 256;
const RESULT_LIMIT = 2048;
const EDGE_TEXT_LIMIT = 512 * 1024;
const encoder = new TextEncoder();
type Basis =
  { revision: string } | { sessionId: string; editorRevision: number };
interface Demand {
  token: object;
  scope: VaultContentScope;
  query: string;
  target: string | null;
  catalog: LinkCatalog;
  cursor: number;
  unavailable: number;
  limited: number;
  truncated: boolean;
  edgeText: number;
  search: VaultSearchHit[];
  backlinks: VaultBacklinkHit[];
}
interface Evidence {
  demand: object;
  vaultId: string;
  generation: number;
  basis: Basis;
}
function descriptor(path: string) {
  const slash = path.lastIndexOf('/');
  return {
    id: path,
    folder: slash < 0 ? '' : path.slice(0, slash),
    title: path.slice(slash + 1, path.lastIndexOf('.')),
    trashed: false,
    source: '',
  };
}

/** A read demand owns compact projections; disk source lasts for one reply only. */
export class VaultContent {
  private demand: Demand | null = null;
  private running: Promise<void> | null = null;
  private snapshot = empty;
  private readonly evidence = new WeakMap<VaultSearchHit, Evidence>();
  constructor(private readonly ports: ContentPorts) {}

  state(): VaultContentState {
    return this.demand && !this.inScope(this.demand.scope)
      ? empty
      : this.snapshot;
  }

  /** Prepare bounded source snapshots for a read-only reference operation. */
  async captureReferenceInput(
    signal?: AbortSignal,
  ): Promise<ReferenceIndexInput | null> {
    const currentScope = this.ports.scope();
    if (!currentScope || currentScope.inventoryStale) return null;
    const scope = { ...currentScope };
    const active = () => !signal?.aborted && this.inScope(scope);
    const { referenceLimits, referencePath } =
      await import('../links/referenceIndex');
    if (
      !active() ||
      scope.paths.length > referenceLimits.catalog ||
      !scope.paths.every(referencePath) ||
      new Set(scope.paths).size !== scope.paths.length
    )
      return null;

    const catalog = [...scope.paths];
    const live = catalog.map((path) => {
      const current = this.ports.live(path);
      return current
        ? {
            sessionId: current.sessionId,
            editorRevision: current.editorRevision,
          }
        : null;
    });
    const sources: ReferenceSnapshot[] = [];
    let remaining = referenceLimits.total;
    const collect = (snapshot: ReferenceSnapshot) => {
      const size = snapshot.source.length;
      if (size > referenceLimits.source || size > remaining) return false;
      sources.push(snapshot);
      remaining -= size;
      return true;
    };

    capture: for (let cursor = 0; cursor < catalog.length && remaining > 0;) {
      const logicalPath = catalog[cursor]!;
      const basis = live[cursor];
      if (basis) {
        const witness = this.ports.live(logicalPath);
        if (!witness || !this.sameLive(basis, witness)) return null;
        if (
          !collect({
            logicalPath,
            source: witness.source,
            witness: { ...witness },
          })
        )
          break;
        cursor++;
        continue;
      }

      let end = cursor + 1;
      while (
        end < catalog.length &&
        end - cursor < CONTENT_BATCH_PATHS &&
        !live[end]
      )
        end++;
      const request = {
        vaultId: scope.vaultId,
        paths: catalog.slice(cursor, end),
      };
      const raw = await this.ports.read(request);
      if (!active()) return null;
      const entries = decodeVaultContent(request, raw);
      if (!(await vaultSourceDigestsMatch(entries)) || !active()) return null;
      for (const entry of entries) {
        if (
          entry.status === 'read' &&
          !collect({ logicalPath: entry.path, source: entry.source })
        )
          break capture;
      }
      cursor += entries.length;
    }

    if (
      !active() ||
      !catalog.every((path, i) => {
        const current = this.ports.live(path);
        const captured = live[i];
        return captured
          ? current !== null && this.sameLive(captured, current)
          : current === null;
      }) ||
      !sources.every(({ logicalPath, witness }) => {
        if (!witness) return true;
        const current = this.ports.live(logicalPath);
        return current !== null && sameSourceWitness(witness, current);
      })
    )
      return null;
    return {
      scope: scope.vaultId,
      generation: scope.generation,
      catalog,
      sources,
    };
  }

  invalidate() {
    this.demand = null;
    this.snapshot = empty;
    this.ports.changed();
  }

  start(query: string, targetPath: string | null): Promise<void> {
    const scope = this.ports.scope();
    const needle = query.trim().toLocaleLowerCase();
    this.demand = null;
    this.snapshot = empty;
    if (scope && (needle || targetPath !== null)) {
      if (
        scope.inventoryStale ||
        scope.paths.length > 4096 ||
        !scope.paths.every(validContextPath) ||
        new Set(scope.paths).size !== scope.paths.length ||
        needle.length > 4096 ||
        (targetPath !== null && !scope.paths.includes(targetPath))
      ) {
        this.snapshot = {
          ...empty,
          query: needle,
          targetPath,
          phase: 'unavailable',
        };
      } else {
        const paths = [...scope.paths];
        this.demand = {
          token: {},
          scope: { ...scope, paths },
          query: needle,
          target: targetPath,
          catalog: buildLinkCatalog(paths.filter(isMdxSource).map(descriptor)),
          cursor: 0,
          unavailable: 0,
          limited: 0,
          truncated: false,
          edgeText: 0,
          search: [],
          backlinks: [],
        };
        this.publish(this.demand, 'reading');
        return this.run();
      }
    }
    this.ports.changed();
    return Promise.resolve();
  }

  more(): Promise<void> {
    if (this.demand && this.state().phase === 'paused') {
      this.publish(this.demand, 'reading');
      return this.run();
    }
    return this.running ?? Promise.resolve();
  }

  currentHit(hit: VaultSearchHit): boolean {
    const proof = this.evidence.get(hit);
    if (
      !proof ||
      !this.demand ||
      proof.demand !== this.demand.token ||
      !this.inScope(proof)
    )
      return false;
    const live = this.ports.live(hit.path);
    return 'revision' in proof.basis
      ? live === null
      : !!live && this.sameLive(proof.basis, live);
  }

  /** For clicks admitted before the selected session changes. No disk grant is reused. */
  async verifyHit(
    hit: VaultSearchHit,
    path: string,
    accepted: SourceWitness,
  ): Promise<boolean> {
    const proof = this.evidence.get(hit);
    if (!proof || path !== hit.path || !this.inScope(proof)) return false;
    const current = () => {
      const live = this.ports.live(path);
      return this.inScope(proof) && !!live && sameSourceWitness(live, accepted);
    };
    if (!current()) return false;
    if ('revision' in proof.basis) {
      return (
        (await recoveryDigest(accepted.source)) === proof.basis.revision &&
        current()
      );
    }
    return this.sameLive(proof.basis, accepted) && current();
  }

  async locate(hit: VaultBacklinkHit, path: string, accepted: SourceWitness) {
    if (
      !(await this.verifyHit(hit, path, accepted)) ||
      accepted.source.slice(hit.from, hit.to) !== hit.raw
    )
      return null;
    return { from: hit.from, to: hit.to };
  }

  private sameLive(
    basis: Exclude<Basis, { revision: string }>,
    live: SourceWitness,
  ) {
    return (
      basis.sessionId === live.sessionId &&
      basis.editorRevision === live.editorRevision
    );
  }
  private inScope(expected: { vaultId: string; generation: number }) {
    const scope = this.ports.scope();
    return (
      !!scope &&
      !scope.inventoryStale &&
      scope.vaultId === expected.vaultId &&
      scope.generation === expected.generation
    );
  }

  private run(): Promise<void> {
    if (!this.running) {
      this.running = Promise.resolve().then(async () => {
        try {
          while (this.demand && this.snapshot.phase === 'reading') {
            const demand = this.demand;
            try {
              await this.tranche(demand);
            } catch {
              if (this.active(demand)) this.publish(demand, 'unavailable');
            }
            if (this.demand === demand && !this.inScope(demand.scope))
              this.invalidate();
          }
        } finally {
          this.running = null;
        }
      });
    }
    return this.running;
  }

  private active(demand: Demand) {
    return this.demand === demand && this.inScope(demand.scope);
  }

  private publish(d: Demand, phase: VaultContentState['phase']) {
    this.snapshot = {
      query: d.query,
      targetPath: d.target,
      phase,
      total: d.scope.paths.length,
      checked: d.cursor,
      unavailable: d.unavailable,
      limited: d.limited,
      truncated: d.truncated,
      search: [...d.search],
      backlinks: [...d.backlinks],
    };
    this.ports.changed();
  }

  private async tranche(d: Demand) {
    const paths = d.scope.paths;
    const end = Math.min(paths.length, d.cursor + TRANCHE_FILES);
    let remaining = TRANCHE_BYTES;
    while (this.active(d) && d.cursor < end && remaining >= MAX_FILE_BYTES) {
      const path = paths[d.cursor]!;
      const live = this.ports.live(path);
      if (live) {
        remaining -= this.projectLive(d, path, live);
        d.cursor++;
        if (d.cursor < end && d.cursor % CONTENT_BATCH_PATHS === 0)
          await new Promise<void>((resume) => setTimeout(resume, 0));
        continue;
      }
      const batch = [path];
      for (
        let next = d.cursor + 1;
        next < end && batch.length < CONTENT_BATCH_PATHS;
        next++
      ) {
        if (
          this.ports.live(paths[next]!) ||
          (batch.length + 1) * MAX_FILE_BYTES > remaining
        )
          break;
        batch.push(paths[next]!);
      }
      const request = { vaultId: d.scope.vaultId, paths: batch };
      const raw = await this.ports.read(request);
      if (!this.active(d)) return;
      const entries = decodeVaultContent(request, raw);
      const verified = await vaultSourceDigestsMatch(entries);
      if (!this.active(d)) return;
      if (!verified) throw new Error('Vault source digest did not match.');
      for (const entry of entries) {
        const overlay = this.ports.live(entry.path);
        const diskBytes =
          entry.status === 'read' ? encoder.encode(entry.source).length : 0;
        if (overlay) {
          remaining -= Math.max(
            diskBytes,
            this.projectLive(d, entry.path, overlay),
          );
        } else if (entry.status === 'unavailable') {
          d.unavailable++;
        } else {
          this.project(d, entry.path, entry.source, {
            revision: entry.revision,
          });
          remaining -= diskBytes;
        }
        d.cursor++;
      }
      if (this.active(d) && d.cursor < end && remaining >= MAX_FILE_BYTES) {
        this.publish(d, 'reading');
        await new Promise<void>((resume) => setTimeout(resume, 0));
      }
    }
    if (this.active(d))
      this.publish(d, d.cursor === paths.length ? 'done' : 'paused');
  }

  private projectLive(d: Demand, path: string, live: SourceWitness) {
    if (live.source.length > MAX_FILE_BYTES) {
      d.limited++;
      return MAX_FILE_BYTES;
    }
    const size = encoder.encode(live.source).length;
    if (size > MAX_FILE_BYTES) {
      d.limited++;
      return MAX_FILE_BYTES;
    }
    this.project(d, path, live.source, {
      sessionId: live.sessionId,
      editorRevision: live.editorRevision,
    });
    return size;
  }

  private project(d: Demand, path: string, source: string, basis: Basis) {
    const proof: Evidence = {
      demand: d.token,
      vaultId: d.scope.vaultId,
      generation: d.scope.generation,
      basis,
    };
    if (d.query) {
      const { title, folder } = descriptor(path);
      if (
        (title + '\n' + folder + '\n' + source + '\n' + path)
          .toLocaleLowerCase()
          .includes(d.query)
      ) {
        if (d.search.length >= RESULT_LIMIT) d.truncated = true;
        else {
          const hit = Object.freeze({ path });
          this.evidence.set(hit, proof);
          d.search.push(hit);
        }
      }
    }
    if (!d.target || !isMdxSource(path)) return;
    try {
      const links = resolveWithCatalog(
        parseSourceWikilinks(source, path, true),
        d.catalog,
      );
      for (const { span, status, targetId } of links) {
        if (
          status !== 'resolved' ||
          targetId !== d.target ||
          source.slice(span.from, span.to) !== span.raw
        )
          continue;
        const displayText = span.alias ?? span.target.split('/').at(-1)!;
        const units = span.raw.length + displayText.length;
        if (
          d.backlinks.length >= RESULT_LIMIT ||
          d.edgeText + units > EDGE_TEXT_LIMIT
        ) {
          d.truncated = true;
          continue;
        }
        const hit = Object.freeze({
          path,
          from: span.from,
          to: span.to,
          raw: span.raw,
          displayText,
        });
        this.evidence.set(hit, proof);
        d.backlinks.push(hit);
        d.edgeText += units;
      }
    } catch {
      d.limited++;
    }
  }
}
