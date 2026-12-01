import {
  cleanup,
  render,
  screen,
  waitFor,
  fireEvent,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DocumentRuntimeSession } from '../../src/preview/DocumentRuntime';
import type { RenderedRuntimeProps } from '../../src/editor/rendered/RenderedRuntime';
import { createNativeInlinePresentation } from '../../src/desktop/nativeInlinePresentation';
const compiler = vi.hoisted(() =>
  vi.fn<(input: Record<string, unknown>) => { html: string; error: string }>(
    () => ({ html: '<html>counter</html>', error: '' }),
  ),
);
vi.mock('../../src/web/useWebPreview', () => ({ useWebPreview: compiler }));
afterEach(cleanup);
function Island({
  runtime,
  ...props
}: RenderedRuntimeProps & { runtime: DocumentRuntimeSession }) {
  const Renderer = runtime.inlineRenderer;
  return Renderer ? <Renderer {...props} /> : null;
}
it('uses the existing compiler projection and exposes Stop/Rebuild in the owning document', async () => {
  let id = 0;
  const ports = {
    begin: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    attach: vi.fn(async () => ++id),
    detach: vi.fn(async () => {}),
    status: vi.fn(async () => true),
    layout: vi.fn(async () => {}),
  };
  const { documentRenderer: Document } = createNativeInlinePresentation(ports);
  const source =
    'export const Counter = () => <button>counter</button>\n\nProse\n\n<Counter />';
  const input = {
    identity: 'accepted-session',
    files: { 'note.mdx': source },
    entry: 'note.mdx',
    theme: 'light' as const,
    images: [],
    enabled: false,
  };
  const context = { ...input, stopped: false };
  const onError = vi.fn();
  const view = render(
    <Document input={input}>
      {(runtime) => (
        <Island
          runtime={runtime}
          raw="<Counter />"
          context={{ ...context, stopped: runtime.stopped }}
          onError={onError}
        />
      )}
    </Document>,
  );
  await waitFor(() => expect(ports.attach).toHaveBeenCalledTimes(1));
  expect(
    compiler.mock.calls.some((call) =>
      JSON.stringify(call).includes('export const Counter'),
    ),
  ).toBe(true);
  const previousImages = compiler.mock.lastCall![0].images;
  view.rerender(
    <Document
      input={{
        ...input,
        files: { 'note.mdx': source.replace('Prose', 'Other prose') },
      }}
    >
      {(runtime) => (
        <Island
          runtime={runtime}
          raw="<Counter />"
          context={{
            ...context,
            files: { 'note.mdx': source.replace('Prose', 'Other prose') },
            images: [],
            stopped: runtime.stopped,
          }}
          onError={onError}
        />
      )}
    </Document>,
  );
  expect(compiler.mock.lastCall![0].images).toBe(previousImages);
  expect(ports.begin).toHaveBeenCalledTimes(1);
  expect(ports.attach).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Stop preview' }));
  await waitFor(() => expect(ports.stop).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: 'Rebuild preview' }));
  await waitFor(() => expect(ports.attach).toHaveBeenCalledTimes(2));
  expect(ports.begin).toHaveBeenCalledTimes(2);
});
it('confirms service cleanup when React is disabled and starts fresh on reenable', async () => {
  let id = 0;
  const ports = {
    begin: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    attach: vi.fn(async () => ++id),
    detach: vi.fn(async () => {}),
    status: vi.fn(async () => true),
    layout: vi.fn(async () => {}),
  };
  const { documentRenderer: Document } = createNativeInlinePresentation(ports);
  const input = {
    identity: 'plugin-session',
    files: { 'note.mdx': '<Counter />' },
    entry: 'note.mdx',
    theme: 'light' as const,
    images: [],
    enabled: false,
  };
  const onError = vi.fn();
  const content = (react: boolean) => (
    <Document input={{ ...input, corePlugins: { react } }}>
      {(runtime) => (
        <Island
          runtime={runtime}
          raw="<Counter />"
          context={{ ...input, stopped: runtime.stopped }}
          onError={onError}
        />
      )}
    </Document>
  );
  const view = render(content(true));
  await waitFor(() => expect(ports.attach).toHaveBeenCalledTimes(1));
  view.rerender(content(false));
  await waitFor(() => expect(ports.stop).toHaveBeenCalledTimes(1));
  view.rerender(content(true));
  await waitFor(() => expect(ports.attach).toHaveBeenCalledTimes(2));
  expect(ports.begin).toHaveBeenCalledTimes(2);
});
it('binds native islands across the existing editor separate React roots', async () => {
  let id = 0;
  const ports = {
    begin: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    attach: vi.fn(async () => ++id),
    detach: vi.fn(async () => {}),
    status: vi.fn(async () => true),
    layout: vi.fn(async () => {}),
  };
  const presentation = createNativeInlinePresentation(ports),
    Document = presentation.documentRenderer;
  const input = {
    identity: 'separate-roots',
    files: { 'note.mdx': '<Counter />' },
    entry: 'note.mdx',
    theme: 'light' as const,
    images: [],
    enabled: false,
  };
  let session:
    | import('../../src/preview/DocumentRuntime').DocumentRuntimeSession
    | undefined;
  render(
    <Document input={input}>
      {(runtime) => {
        session = runtime;
        return null;
      }}
    </Document>,
  );
  await waitFor(() => expect(session?.stopped).toBe(false));
  const Island = session!.inlineRenderer ?? presentation.inlineRenderer;
  // A new render() root intentionally does not inherit document React context.
  render(
    <Island
      context={{ ...input, stopped: session!.stopped }}
      raw="<Counter />"
      onError={() => {}}
    />,
  );
  await waitFor(() => expect(ports.attach).toHaveBeenCalledTimes(1));
});
