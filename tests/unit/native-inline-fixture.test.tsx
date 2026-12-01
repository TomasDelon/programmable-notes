import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NativeInlineFixture } from '../../src/desktop/NativeInlineFixture';
import type { RenderedRuntimeContext } from '../../src/editor/rendered/RenderedRuntime';
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const context: RenderedRuntimeContext = {
  files: { 'Inline fixture.mdx': '<Counter />' },
  entry: 'Inline fixture.mdx',
  theme: 'light',
  images: [],
  stopped: true,
};
beforeEach(() => {
  invoke.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);
it('retains the same Stop generation through failure and disables replacement until confirmed', async () => {
  let rejectStop: (error: Error) => void = () => {};
  invoke.mockImplementation((command: string) =>
    command === 'native_inline_stop'
      ? new Promise<void>((_, reject) => {
          rejectStop = reject;
        })
      : Promise.resolve('unit'),
  );
  render(
    <NativeInlineFixture
      raw="<Counter />"
      context={context}
      onError={() => {}}
    />,
  );
  fireEvent.click(screen.getByText('Run fixed fixture'));
  await screen.findByText('Fixed fixture running');
  const generation = invoke.mock.calls.find(
    ([command]) => command === 'native_inline_start',
  )?.[1].generation;
  fireEvent.click(screen.getByText('Stop fixed fixture'));
  expect(screen.getByText('Run fixed fixture')).toBeDisabled();
  expect(screen.getByText('Stop fixed fixture')).toBeDisabled();
  rejectStop(new Error('cleanup unconfirmed'));
  await screen.findByText('Fixed Stop failed; retry Stop');
  expect(screen.getByText('Run fixed fixture')).toBeDisabled();
  expect(screen.getByText('Stop fixed fixture')).toBeEnabled();
  invoke.mockResolvedValue(undefined);
  fireEvent.click(screen.getByText('Stop fixed fixture'));
  await waitFor(() =>
    expect(screen.getByText('Run fixed fixture')).toBeEnabled(),
  );
  const stops = invoke.mock.calls.filter(
    ([command]) => command === 'native_inline_stop',
  );
  expect(stops.length).toBeGreaterThanOrEqual(2);
  expect(stops.every(([, args]) => args.generation === generation)).toBe(true);
});
it('does not execute arbitrary source or a matching marker from another note', () => {
  const view = render(
    <NativeInlineFixture
      raw="<Other />"
      context={context}
      onError={() => {}}
    />,
  );
  expect(screen.queryByText('Run fixed fixture')).toBeNull();
  view.rerender(
    <NativeInlineFixture
      raw="<Counter />"
      context={{ ...context, entry: 'Other.mdx' }}
      onError={() => {}}
    />,
  );
  expect(screen.queryByText('Run fixed fixture')).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});
