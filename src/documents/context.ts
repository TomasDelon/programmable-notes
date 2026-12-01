export interface DesktopDisplay {
  mode: 'source' | 'preview';
  theme: 'light' | 'dark';
  showComponentSource: boolean;
  corePlugins: { math: boolean; react: boolean };
}
export interface DesktopContext {
  schema: 1;
  display: DesktopDisplay;
  lastVaultHint: { displayPath: string; relativePath: string | null } | null;
}
export interface DesktopContextRead {
  status: 'ready' | 'missing' | 'unavailable';
  context: DesktopContext;
  warning: string | null;
  writable: boolean;
}
export type DesktopContextInput =
  | { action: 'preferences'; display: DesktopDisplay }
  | { action: 'remember'; vaultId: string; relativePath: string | null };
export type DesktopRecentsInput =
  | { action: 'read'; vaultId: string }
  | { action: 'add' | 'remove'; vaultId: string; relativePath: string }
  | { action: 'move'; vaultId: string; previous: string; destination: string };

export const MAX_RECENT_PATHS = 30;

export function decodeRecentPaths(input: unknown): readonly string[] {
  if (
    !Array.isArray(input) ||
    input.length > MAX_RECENT_PATHS ||
    !Array.from(input).every(validContextPath) ||
    new Set(input).size !== input.length
  )
    throw Error('Invalid recent documents.');
  return Object.freeze([...input] as string[]);
}

export const defaultDesktopContext = (): DesktopContextRead => ({
  status: 'unavailable',
  context: {
    schema: 1,
    display: {
      mode: 'source',
      theme: 'dark',
      showComponentSource: false,
      corePlugins: { math: true, react: true },
    },
    lastVaultHint: null,
  },
  warning: 'Desktop preferences could not be loaded.',
  writable: false,
});
function record(
  input: unknown,
  keys: string[],
): input is Record<string, unknown> {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    return false;
  const descriptors = Object.getOwnPropertyDescriptors(input);
  return (
    Reflect.ownKeys(input).length === keys.length &&
    keys.every((key) => descriptors[key] && 'value' in descriptors[key]!)
  );
}
export function decodeDesktopDisplay(input: unknown): DesktopDisplay {
  if (
    !record(input, ['mode', 'theme', 'showComponentSource', 'corePlugins']) ||
    !['source', 'preview'].includes(input.mode as string) ||
    !['light', 'dark'].includes(input.theme as string) ||
    typeof input.showComponentSource !== 'boolean' ||
    !record(input.corePlugins, ['math', 'react']) ||
    typeof input.corePlugins.math !== 'boolean' ||
    typeof input.corePlugins.react !== 'boolean'
  )
    throw Error('Invalid desktop display preferences.');
  return {
    mode: input.mode as DesktopDisplay['mode'],
    theme: input.theme as DesktopDisplay['theme'],
    showComponentSource: input.showComponentSource,
    corePlugins: {
      math: input.corePlugins.math,
      react: input.corePlugins.react,
    },
  };
}
export function validContextPath(input: unknown): input is string {
  return (
    typeof input === 'string' &&
    input.length > 0 &&
    input.length <= 4096 &&
    new TextEncoder().encode(input).length <= 4096 &&
    !/[\\\0]/.test(input) &&
    /\.(md|mdx|tsx?|jsx?)$/i.test(input) &&
    input.split('/').length <= 17 &&
    !input
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          ['.git', 'node_modules', '.programmable-notes'].includes(part),
      )
  );
}
export function decodeDesktopContext(input: unknown): DesktopContextRead {
  if (
    !record(input, ['status', 'context', 'warning', 'writable']) ||
    !['ready', 'missing', 'unavailable'].includes(input.status as string) ||
    typeof input.writable !== 'boolean' ||
    !(
      input.warning === null ||
      (typeof input.warning === 'string' && input.warning.length <= 4096)
    ) ||
    !record(input.context, ['schema', 'display', 'lastVaultHint']) ||
    input.context.schema !== 1
  )
    throw Error('Invalid desktop context.');
  const display = decodeDesktopDisplay(input.context.display),
    hint = input.context.lastVaultHint;
  if (
    hint !== null &&
    (!record(hint, ['displayPath', 'relativePath']) ||
      typeof hint.displayPath !== 'string' ||
      !hint.displayPath.startsWith('/') ||
      hint.displayPath.length > 4096 ||
      new TextEncoder().encode(hint.displayPath).length > 4096 ||
      /\0/.test(hint.displayPath) ||
      !(hint.relativePath === null || validContextPath(hint.relativePath)))
  )
    throw Error('Invalid desktop context hint.');
  const result: DesktopContextRead = {
    status: input.status as DesktopContextRead['status'],
    context: {
      schema: 1,
      display,
      lastVaultHint:
        hint === null
          ? null
          : {
              displayPath: hint.displayPath as string,
              relativePath: hint.relativePath as string | null,
            },
    },
    warning: input.warning as string | null,
    writable: input.writable,
  };
  if (
    result.status === 'unavailable'
      ? result.writable || !result.warning
      : !result.writable || result.warning !== null
  )
    throw Error('Invalid desktop context status.');
  if (
    result.status !== 'ready' &&
    JSON.stringify(result.context) !==
      JSON.stringify(defaultDesktopContext().context)
  )
    throw Error('Invalid desktop context defaults.');
  if (new TextEncoder().encode(JSON.stringify(result.context)).length > 16384)
    throw Error('Desktop context exceeds its bound.');
  return result;
}
export function decodeContextWrite(input: unknown): string | null {
  if (
    !record(input, ['status', 'warning']) ||
    !['saved', 'refused', 'unconfirmed'].includes(input.status as string) ||
    (input.status === 'saved'
      ? input.warning !== null
      : typeof input.warning !== 'string' ||
        !input.warning ||
        input.warning.length > 4096)
  )
    throw Error('Desktop context write could not be verified.');
  return input.warning as string | null;
}
