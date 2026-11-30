import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeVaultContent } from '../../src/documents/vaultContent';
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());
import { parseSourceWikilinks } from '../../src/links/workspaceLinks';
import { VaultContent } from '../../src/application/vaultContent';
import type { VaultContentRequest } from '../../src/documents/vaultContent';
import type { SourceWitness } from '../../src/editor/sourceWitness';

const revision = (source: string) =>
  createHash('sha256').update(source).digest('hex');
const vaultId = 'c'.repeat(32);
const target = 'Target.md';

function reply(request: VaultContentRequest, source: (p: string) => string) {
  return {
    vaultId: request.vaultId,
    consumed: request.paths.length,
    entries: request.paths.map((path) => ({
      path,
      status: 'read',
      source: source(path),
      revision: revision(source(path)),
    })),
  };
}
function fixture(
  paths: string[],
  read: (r: VaultContentRequest) => Promise<unknown>,
) {
  const scope = { vaultId, generation: 1, paths, inventoryStale: false };
  const live = new Map<string, SourceWitness>();
  const index = new VaultContent({
    scope: () => scope,
    live: (path) => live.get(path) ?? null,
    read,
    changed: () => {},
  });
  return { index, scope, live };
}

describe('vault content discovery', () => {
  it('finds an unopened note beyond the grant limit with exact aliased backlink', async () => {
    const paths = [
      target,
      ...Array.from({ length: 38 }, (_, i) => `Notes/${i}.md`),
    ];
    const last = paths.at(-1)!;
    const source = '\uFEFF# A\r\nUNIQUE sentence [[Target|go here]]';
    const requests: string[][] = [];
    const { index, live } = fixture(paths, async (r) => {
      requests.push([...r.paths]);
      return reply(r, (path) => (path === last ? source : '`[[Target]]`'));
    });
    live.set(target, {
      sessionId: 'target',
      editorRevision: 0,
      source: 'current',
    });
    await index.start('unique SENTENCE', target);
    const state = index.state();
    expect(state.phase).toBe('done');
    expect(state.checked).toBe(39);
    expect(requests.flat()).toEqual(paths.slice(1));
    expect(requests.every((p) => p.length <= 8)).toBe(true);
    expect(state.search.map((hit) => hit.path)).toEqual([last]);
    expect(state.backlinks).toHaveLength(1);
    const hit = state.backlinks[0]!;
    expect(hit.displayText).toBe('go here');
    expect(source.slice(hit.from, hit.to)).toBe('[[Target|go here]]');
    vi.stubGlobal('crypto', webcrypto);
    expect(index.currentHit(hit)).toBe(true);
    const opened = { sessionId: 'opened', editorRevision: 0, source };
    live.set(last, opened);
    expect(await index.locate(hit, last, opened)).toEqual({
      from: hit.from,
      to: hit.to,
    });
    const edited = {
      ...opened,
      editorRevision: 1,
      source: source + ' changed elsewhere',
    };
    live.set(last, edited);
    expect(await index.locate(hit, last, edited)).toBeNull();
  });

  it('uses the accepted overlay if the note opens while disk is being read', async () => {
    let finish!: (value: unknown) => void;
    let request!: VaultContentRequest;
    const { index, live } = fixture([target], (r) => {
      request = r;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const pending = index.start('accepted', null);
    await Promise.resolve();
    live.set(target, { sessionId: 'a', editorRevision: 2, source: 'accepted' });
    finish(reply(request, () => 'obsolete'));
    await pending;
    expect(index.state().search.map((hit) => hit.path)).toEqual([target]);
  });
});

describe('bounded vault content coverage', () => {
  it('discards late results across vaults and serializes replacement reads', async () => {
    let finish!: () => void;
    let active = 0;
    let max = 0;
    const calls: string[] = [];
    const { index, scope } = fixture([target], async (r) => {
      active++;
      max = Math.max(max, active);
      calls.push(r.vaultId);
      if (calls.length === 1)
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      active--;
      return reply(r, () =>
        r.vaultId === vaultId ? 'old value' : 'new value',
      );
    });
    const first = index.start('old', null);
    await Promise.resolve();
    scope.vaultId = 'b'.repeat(32);
    const second = index.start('old', null);
    finish();
    await Promise.all([first, second]);
    expect(max).toBe(1);
    expect(calls).toEqual([vaultId, scope.vaultId]);
    expect(index.state().search).toHaveLength(0);
    expect(index.state().phase).toBe('done');
  });

  it('reports withheld rows and invalid source syntax while retaining genuine body hits', async () => {
    const paths = [
      target,
      'Other/Target.md',
      'Unreadable.md',
      'Broken.mdx',
      'Links.md',
    ];
    const { index } = fixture(paths, async (r) => {
      const first = r.paths[0]!;
      if (first === 'Unreadable.md')
        return {
          vaultId,
          consumed: 1,
          entries: [{ path: first, status: 'unavailable' }],
        };
      return reply({ ...r, paths: [first] }, () =>
        first === 'Broken.mdx'
          ? '[[Target]] {'
          : first === 'Links.md'
            ? '[[Target]] and [[Other/Target]]'
            : '',
      );
    });
    await index.start('[[target]]', target);
    expect(index.state()).toMatchObject({
      phase: 'done',
      checked: 5,
      unavailable: 1,
      limited: 1,
      backlinks: [],
    });
    expect(index.state().search.map((h) => h.path)).toEqual([
      'Broken.mdx',
      'Links.md',
    ]);
  });

  it('stops at a bounded byte tranche and can continue explicitly', async () => {
    const paths = Array.from({ length: 24 }, (_, i) => `n${i}.md`);
    const { index } = fixture(paths, async (r) =>
      reply({ ...r, paths: r.paths.slice(0, 2) }, () => 'x'.repeat(500000)),
    );
    await index.start('absent', null);
    expect(index.state().phase).toBe('paused');
    expect(index.state().checked).toBeGreaterThan(0);
    expect(index.state().checked).toBeLessThan(paths.length);
    await index.more();
    expect(index.state()).toMatchObject({ phase: 'done', checked: 24 });
  });

  it('rejects stale inventory and malformed prefix envelopes', async () => {
    const read = vi.fn(async (r: VaultContentRequest) => ({
      ...reply(r, () => ''),
      consumed: 0,
    }));
    const { index, scope } = fixture([target], read);
    scope.inventoryStale = true;
    await index.start('q', target);
    expect(read).not.toHaveBeenCalled();
    scope.inventoryStale = false;
    await index.start('q', target);
    expect(index.state()).toMatchObject({ phase: 'unavailable', checked: 0 });
    const r = { vaultId, paths: [target] };
    const good = reply(r, () => '﻿abc');
    expect(decodeVaultContent(r, good)).toHaveLength(1);
    for (const invalid of [
      { ...good, vaultId: 'other' },
      { ...good, entries: [{ ...good.entries[0], path: 'other.md' }] },
      { ...good, entries: [{ ...good.entries[0], revision: 'x' }] },
      { ...good, entries: [{ ...good.entries[0], source: '\ud800' }] },
    ])
      expect(() => decodeVaultContent(r, invalid)).toThrow();
  });
});

it('retains the legacy empty projection but reports an exhausted syntax walk for discovery', async () => {
  const deep = '> '.repeat(80) + '[[Target]]';
  expect(parseSourceWikilinks(deep, 'Deep.md')).toEqual([]);
  const { index } = fixture([target, 'Deep.md'], async (r) =>
    reply(r, (p) => (p === 'Deep.md' ? deep : '')),
  );
  await index.start('', target);
  expect(index.state()).toMatchObject({
    phase: 'done',
    limited: 1,
    backlinks: [],
  });
});

it('rejects a mismatched well-formed content digest before publishing any row from that reply', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const { index } = fixture([target, 'Other.md'], async (request) => {
    const packet = reply(request, () => 'needle');
    packet.entries[1]!.revision = revision('another note');
    return packet;
  });
  await index.start('needle', null);
  expect(index.state()).toMatchObject({
    phase: 'unavailable',
    checked: 0,
    search: [],
  });
});
