import { invoke } from '@tauri-apps/api/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentRuntimeProps } from '../preview/DocumentRuntime';
import type { RenderedRuntimeProps } from '../editor/rendered/RenderedRuntime';
import type { LocalModuleFactory } from '../compiler/localModules';
import type { StoredAsset } from '../assets/catalog';
import { runtimeIslandSource } from '../plugins/core/react';
import { useWebPreview } from '../web/useWebPreview';
import {
  createNativeInlineOwner,
  type NativeInlineDocument,
  type NativeInlineFrame,
  type NativeInlinePorts,
} from './nativeInlineOwner';

const nativePorts: NativeInlinePorts = {
  begin: (generation) => invoke('native_runtime_begin', { generation }),
  stop: (generation) => invoke('native_runtime_stop', { generation }),
  attach: (generation, html, width, height) =>
    invoke('native_runtime_attach', { generation, html, width, height }),
  detach: (generation, id) =>
    invoke('native_runtime_detach', { generation, id }),
  status: (generation) => invoke('native_runtime_status', { generation }),
  layout: (generation, sequence, frames) =>
    invoke('native_runtime_layout', { generation, sequence, frames }),
};
function visibleRect(slot: HTMLDivElement): number[] | null {
  if (
    document.visibilityState !== 'visible' ||
    document.querySelector('[role="dialog"], dialog[open]')
  )
    return null;
  const rect = slot.getBoundingClientRect();
  let left = Math.max(0, rect.left),
    top = Math.max(0, rect.top),
    right = Math.min(innerWidth, rect.right),
    bottom = Math.min(innerHeight, rect.bottom);
  for (let parent = slot.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent),
      bounds = parent.getBoundingClientRect();
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
      left = Math.max(left, bounds.left);
      right = Math.min(right, bounds.right);
    }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      top = Math.max(top, bounds.top);
      bottom = Math.min(bottom, bounds.bottom);
    }
  }
  if (right - left < 2 || bottom - top < 2 || rect.width < 1 || rect.height < 1)
    return null;
  for (const [x, y] of [
    [left + 1, top + 1],
    [right - 1, top + 1],
    [left + 1, bottom - 1],
    [right - 1, bottom - 1],
  ]) {
    const element = document.elementFromPoint(x!, y!);
    if (!element || !slot.contains(element)) return null;
  }
  return [
    rect.left,
    rect.top,
    rect.width,
    rect.height,
    left,
    top,
    right,
    bottom,
    innerWidth,
    innerHeight,
  ];
}

/** Construct once before native presentation starts; retained cleanup outlives islands. */
export function createNativeInlinePresentation(
  ports: NativeInlinePorts = nativePorts,
  localModules?: LocalModuleFactory,
) {
  const owner = createNativeInlineOwner(ports);
  const layout = ports.layout;
  interface DocumentContext {
    document: NativeInlineDocument;
    slots: Map<number, { frame: NativeInlineFrame; element: HTMLDivElement }>;
    compilers: Set<symbol>;
  }
  function NativeDocument({ input, children }: DocumentRuntimeProps) {
    const [document, setDocument] = useState(() => owner.document());
    const [paused, setPaused] = useState(false);
    const [publication, setPublication] = useState<{
      document: NativeInlineDocument;
      error: string;
    } | null>(null);
    const context = useMemo<DocumentContext>(
      () => ({ document, slots: new Map(), compilers: new Set() }),
      [document],
    );
    const InlineRenderer = useMemo(() => {
      function BoundIsland(props: RenderedRuntimeProps) {
        return <NativeIsland {...props} document={context} />;
      }
      return BoundIsland;
    }, [context]);
    const enabled =
      input.corePlugins?.react !== false && /\.mdx$/i.test(input.entry);
    const ready = publication?.document === document && !publication.error;
    const stopped = paused || !ready || !enabled;
    useEffect(() => {
      let active = true;
      void owner.select(document).then(
        () => {
          if (active) setPublication({ document, error: '' });
        },
        (error) => {
          if (active)
            setPublication({ document, error: String(error).slice(0, 2000) });
        },
      );
      return () => {
        active = false;
        context.slots.clear();
        void owner.close(document).catch(() => {
          /* Window owner retains this exact failed cleanup. */
        });
      };
    }, [document, context, enabled]);
    useEffect(() => {
      if (stopped) return;
      let cancelled = false,
        frame = 0,
        sequence = 0,
        last = 0,
        pending = false;
      const tick = (time: number) => {
        if (cancelled) return;
        const generation = owner.generation(document);
        if (generation !== null && !pending && time - last >= 100) {
          last = time;
          pending = true;
          const frames = [...context.slots.values()].map(
            ({ frame, element }) => ({
              id: frame.id,
              rect: visibleRect(element),
            }),
          );
          void layout(generation, ++sequence, frames)
            .catch((error) => {
              if (!cancelled)
                setPublication({
                  document,
                  error: String(error).slice(0, 2000),
                });
            })
            .finally(() => {
              pending = false;
            });
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      let timer: ReturnType<typeof setTimeout>;
      const check = async () => {
        try {
          await owner.check(document);
          if (!cancelled) timer = setTimeout(check, 1000);
        } catch (error) {
          if (!cancelled)
            setPublication({ document, error: String(error).slice(0, 2000) });
        }
      };
      timer = setTimeout(check, 1000);
      return () => {
        cancelled = true;
        cancelAnimationFrame(frame);
        clearTimeout(timer);
      };
    }, [context, document, stopped]);
    const stop = () => {
      setPaused(true);
      void owner
        .close(document)
        .catch((error) =>
          setPublication({ document, error: String(error).slice(0, 2000) }),
        );
    };
    const rebuild = () => {
      setPaused(false);
      setDocument(owner.document());
    };
    const error = publication?.document === document ? publication.error : '';
    return (
      <>
        {enabled && (
          <div
            className="web-preview-controls"
            role="toolbar"
            aria-label="Preview controls"
          >
            <button className="web-button" type="button" onClick={stop}>
              Stop preview
            </button>
            <button className="web-button" type="button" onClick={rebuild}>
              Rebuild preview
            </button>
            {error && <p role="status">{error}</p>}
          </div>
        )}
        {children({
          inlineRenderer: InlineRenderer,
          available: true,
          presentation: null,
          status: stopped ? 'Preview stopped' : 'Native component service',
          error,
          locations: [],
          stopped,
          stop,
          rebuild,
        })}
      </>
    );
  }
  function DocumentRenderer(props: DocumentRuntimeProps) {
    return (
      <NativeDocument
        key={props.input.identity ?? props.input.entry}
        {...props}
      />
    );
  }
  function NativeIsland({
    context,
    raw,
    onError,
    document,
  }: RenderedRuntimeProps & { document: DocumentContext }) {
    const slot = useRef<HTMLDivElement>(null);
    const [admitted, setAdmitted] = useState(false),
      [error, setError] = useState('');
    useEffect(() => {
      if (!document || context.stopped) return;
      if (document.compilers.size >= 16) {
        setError('React preview component budget exceeded.');
        return;
      }
      const lease = Symbol('compiler');
      document.compilers.add(lease);
      setAdmitted(true);
      return () => {
        document.compilers.delete(lease);
        setAdmitted(false);
      };
    }, [document, context.stopped]);
    const serializedFiles = JSON.stringify({
      ...context.files,
      [context.entry]: runtimeIslandSource(
        context.files[context.entry] ?? '',
        context.entry,
        raw,
      ),
    });
    const files = useMemo(
      () => JSON.parse(serializedFiles) as Record<string, string>,
      [serializedFiles],
    );
    const serializedImages = JSON.stringify(context.images);
    const images = useMemo(
      () => JSON.parse(serializedImages) as StoredAsset[],
      [serializedImages],
    );
    const preview = useWebPreview({
      ...context,
      files,
      images,
      enabled: !context.stopped && admitted,
      trackWorkspaceDependencies: true,
      localModules,
      showComponentSource: false,
    });
    useEffect(() => {
      onError(context.stopped ? '' : preview.error || error);
    }, [context.stopped, preview.error, error, onError]);
    useEffect(() => () => onError(''), [onError]);
    useEffect(() => {
      if (
        !document ||
        context.stopped ||
        !admitted ||
        !preview.html ||
        !slot.current
      )
        return;
      let cancelled = false,
        frame: NativeInlineFrame | undefined;
      const element = slot.current;
      setError('');
      const width = Math.max(
        1,
        Math.min(
          16384,
          Math.ceil(element.getBoundingClientRect().width) || 400,
        ),
      );
      void owner.attach(document.document, preview.html, width, 180).then(
        (receipt) => {
          frame = receipt;
          if (cancelled) {
            void owner.detach(document.document, receipt).catch(() => {});
            return;
          }
          document.slots.set(receipt.id, { frame: receipt, element });
        },
        (reason) => {
          if (!cancelled) setError(String(reason).slice(0, 2000));
        },
      );
      return () => {
        cancelled = true;
        if (frame) {
          document.slots.delete(frame.id);
          void owner.detach(document.document, frame).catch(() => {});
        }
      };
    }, [document, context.stopped, admitted, preview.html]);
    if (context.stopped)
      return (
        <p className="rendered-runtime-status">React preview is paused.</p>
      );
    return (
      <div className="rendered-runtime" contentEditable={false}>
        {!preview.html && !preview.error && !error && (
          <span role="status">Preparing component…</span>
        )}
        <div
          ref={slot}
          data-native-runtime-slot=""
          style={{ width: '100%', height: 180, position: 'relative' }}
        />
      </div>
    );
  }
  function UnboundIsland() {
    return (
      <p className="rendered-runtime-status">React preview is unavailable.</p>
    );
  }
  return Object.freeze({
    documentRenderer: DocumentRenderer,
    inlineRenderer: UnboundIsland,
  });
}
