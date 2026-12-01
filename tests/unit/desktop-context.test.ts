import { expect, it, vi } from 'vitest';
import {
  decodeDesktopContext,
  decodeContextWrite,
  defaultDesktopContext,
} from '../../src/documents/context';
const ready = () => ({
  ...defaultDesktopContext(),
  status: 'ready',
  warning: null,
  writable: true,
});
it('copies only validated display and passive hints', () => {
  const input = ready();
  input.context.lastVaultHint = {
    displayPath: '/authorized/Notes',
    relativePath: 'math/note.mdx',
  };
  const result = decodeDesktopContext(input);
  input.context.display.theme = 'light';
  expect(result.context.display.theme).toBe('dark');
});
it.each(['missing', 'unavailable'])(
  'requires defaults for %s read instead of adopting unexpected persisted settings',
  (status) => {
    const input =
      status === 'missing' ? { ...ready(), status } : defaultDesktopContext();
    input.context.display.mode = 'preview';
    expect(() => decodeDesktopContext(input)).toThrow();
  },
);
it('rejects accessors, authority fields and malformed relative hints without evaluating accessors', () => {
  const getter = vi.fn(() => ready().context);
  const input = Object.defineProperty(ready(), 'context', { get: getter });
  expect(() => decodeDesktopContext(input)).toThrow();
  expect(getter).not.toHaveBeenCalled();
  for (const relativePath of [
    '../outside.mdx',
    '/absolute.mdx',
    '.git/private.mdx',
    'note.txt',
    'a\\\\b.mdx',
  ])
    expect(() =>
      decodeDesktopContext({
        ...ready(),
        context: {
          ...ready().context,
          lastVaultHint: { displayPath: '/hint', relativePath },
        },
      }),
    ).toThrow();
  expect(() =>
    decodeDesktopContext({ ...ready(), source: 'forbidden' }),
  ).toThrow();
  expect(() =>
    decodeDesktopContext({
      ...ready(),
      context: { ...ready().context, vaultId: 'not-persisted' },
    }),
  ).toThrow();
});
it('requires a verified closed write receipt and never treats refusal as success', () => {
  expect(decodeContextWrite({ status: 'saved', warning: null })).toBeNull();
  expect(
    decodeContextWrite({ status: 'refused', warning: 'Unavailable' }),
  ).toBe('Unavailable');
  expect(() =>
    decodeContextWrite({ status: 'saved', warning: 'uncertain' }),
  ).toThrow();
  expect(() =>
    decodeContextWrite({ status: 'saved', warning: null, id: 'forbidden' }),
  ).toThrow();
});
it('rejects a relative display label instead of treating it as a native Linux vault hint', () => {
  const input = ready();
  input.context.lastVaultHint = {
    displayPath: 'relative/Notes',
    relativePath: 'note.md',
  };
  expect(() => decodeDesktopContext(input)).toThrow();
});
