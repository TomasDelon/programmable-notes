/** Pure calculation on checked source; never authorizes adoption or persistence. */
import { MAX_FILE_BYTES } from '../documents/workspace';

type ConflictReason = 'overlap' | 'ambiguous' | 'budget';
export type SourceMerge =
  | { readonly status: 'merged'; readonly source: string }
  | {
      readonly status: 'conflict';
      readonly reason: ConflictReason;
      readonly base: string;
      readonly local: string;
      readonly external: string;
    };
interface Hunk {
  readonly start: number;
  readonly end: number;
  readonly tokens: readonly string[];
}
type Difference =
  | { readonly hunks: readonly Hunk[] }
  | { readonly reason: 'ambiguous' | 'budget' };

const maximumTokens = 4096;
const maximumCells = 1_000_000;
const encoder = new TextEncoder();
const withinSourceBudget = (source: string) =>
  source.length <= MAX_FILE_BYTES &&
  encoder.encode(source).byteLength <= MAX_FILE_BYTES;

function tokenize(source: string): string[] | null {
  const tokens: string[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index);
    if (code !== 10 && code !== 13) continue;
    if (code === 13 && source.charCodeAt(index + 1) === 10) index++;
    tokens.push(source.slice(start, index + 1));
    if (tokens.length > maximumTokens) return null;
    start = index + 1;
  }
  if (start < source.length) tokens.push(source.slice(start));
  return tokens.length <= maximumTokens ? tokens : null;
}

function difference(
  base: readonly number[],
  changed: readonly number[],
  source: readonly string[],
): Difference {
  const rows = base.length + 1;
  const columns = changed.length + 1;
  if (rows * columns > maximumCells) return { reason: 'budget' };
  const suffix = new Uint32Array(rows * columns);
  const prefix = new Uint32Array(rows * columns);
  for (let i = base.length - 1; i >= 0; i--)
    for (let j = changed.length - 1; j >= 0; j--)
      suffix[i * columns + j] =
        base[i] === changed[j]
          ? 1 + suffix[(i + 1) * columns + j + 1]!
          : Math.max(
              suffix[(i + 1) * columns + j]!,
              suffix[i * columns + j + 1]!,
            );
  for (let i = 0; i < base.length; i++)
    for (let j = 0; j < changed.length; j++)
      prefix[(i + 1) * columns + j + 1] =
        base[i] === changed[j]
          ? 1 + prefix[i * columns + j]!
          : Math.max(
              prefix[i * columns + j + 1]!,
              prefix[(i + 1) * columns + j]!,
            );
  const count = suffix[0]!;
  const anchors: ([number, number] | null)[] = Array.from(
    { length: count },
    () => null,
  );
  // Require one possible pair at every rank across all optimal alignments.
  // Repeated lines must never make us guess which source boundary changed.
  for (let i = 0; i < base.length; i++) {
    for (let j = 0; j < changed.length; j++) {
      if (base[i] !== changed[j]) continue;
      const rank = prefix[i * columns + j]!;
      if (rank + 1 + suffix[(i + 1) * columns + j + 1]! !== count) continue;
      if (anchors[rank] !== null) return { reason: 'ambiguous' };
      anchors[rank] = [i, j];
    }
  }
  const hunks: Hunk[] = [];
  let oldStart = 0;
  let newStart = 0;
  for (const anchor of [...anchors, [base.length, changed.length] as const]) {
    if (!anchor) return { reason: 'ambiguous' };
    const [oldEnd, newEnd] = anchor;
    if (oldEnd !== oldStart || newEnd !== newStart)
      hunks.push({
        start: oldStart,
        end: oldEnd,
        tokens: source.slice(newStart, newEnd),
      });
    oldStart = oldEnd + 1;
    newStart = newEnd + 1;
  }
  return { hunks };
}

function overlaps(a: Hunk, b: Hunk): boolean {
  if (a.start === a.end) return b.start <= a.start && a.start <= b.end;
  if (b.start === b.end) return a.start <= b.start && b.start <= a.end;
  return a.start < b.end && b.start < a.end;
}

export function mergeSources(
  base: string,
  local: string,
  external: string,
): SourceMerge {
  const conflict = (reason: ConflictReason): SourceMerge => ({
    status: 'conflict',
    reason,
    base,
    local,
    external,
  });
  if (![base, local, external].every(withinSourceBudget))
    return conflict('budget');
  if (local === external || external === base)
    return { status: 'merged', source: local };
  if (local === base) return { status: 'merged', source: external };
  const original = tokenize(base);
  const localTokens = tokenize(local);
  const externalTokens = tokenize(external);
  if (!original || !localTokens || !externalTokens) return conflict('budget');
  // Intern each exact line once so matrix work compares integers, not long lines.
  const identities = new Map<string, number>();
  const identify = (tokens: readonly string[]) =>
    tokens.map((token) => {
      let identity = identities.get(token);
      if (identity === undefined) {
        identity = identities.size;
        identities.set(token, identity);
      }
      return identity;
    });
  const originalIds = identify(original);
  const left = difference(originalIds, identify(localTokens), localTokens);
  if ('reason' in left) return conflict(left.reason);
  const right = difference(
    originalIds,
    identify(externalTokens),
    externalTokens,
  );
  if ('reason' in right) return conflict(right.reason);
  const hunks = [...left.hunks];
  for (const next of right.hunks) {
    let duplicate = false;
    for (const previous of left.hunks) {
      if (
        previous.start === next.start &&
        previous.end === next.end &&
        previous.tokens.join('') === next.tokens.join('')
      )
        duplicate = true;
      else if (overlaps(previous, next)) return conflict('overlap');
    }
    if (!duplicate) hunks.push(next);
  }
  hunks.sort((a, b) => a.start - b.start);
  const result: string[] = [];
  let cursor = 0;
  for (const hunk of hunks) {
    for (let i = cursor; i < hunk.start; i++) result.push(original[i]!);
    for (const token of hunk.tokens) result.push(token);
    cursor = hunk.end;
  }
  for (let i = cursor; i < original.length; i++) result.push(original[i]!);
  const source = result.join('');
  return withinSourceBudget(source)
    ? { status: 'merged', source }
    : conflict('budget');
}
