import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import type { RenderedRuntimeProps } from '../editor/rendered/RenderedRuntime';

let generationCounter = Date.now();
function visibleRect(slot: HTMLDivElement): number[] | null {
  const rect = slot.getBoundingClientRect();
  if (
    document.visibilityState !== 'visible' ||
    rect.width < 304 ||
    rect.height < 124 ||
    rect.left < 0 ||
    rect.top < 0 ||
    rect.right > innerWidth ||
    rect.bottom > innerHeight ||
    document.querySelector('[role="dialog"], dialog[open]')
  )
    return null;
  for (let parent = slot.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    const bounds = parent.getBoundingClientRect();
    if (
      (/(auto|scroll|hidden|clip)/.test(style.overflowX) &&
        (rect.left < bounds.left || rect.right > bounds.right)) ||
      (/(auto|scroll|hidden|clip)/.test(style.overflowY) &&
        (rect.top < bounds.top || rect.bottom > bounds.bottom))
    )
      return null;
  }
  for (const [x, y] of [
    [rect.left + 1, rect.top + 1],
    [rect.right - 1, rect.top + 1],
    [rect.left + 1, rect.bottom - 1],
    [rect.right - 1, rect.bottom - 1],
    [rect.left + 150, rect.top + 60],
  ]) {
    if (x === undefined || y === undefined) return null;
    const element = document.elementFromPoint(x, y);
    if (!element || !slot.contains(element)) return null;
  }
  return [
    rect.left,
    rect.top,
    rect.width,
    rect.height,
    innerWidth,
    innerHeight,
  ];
}

/** A compiled constant probe. It does not interpret or execute `raw` or files. */
export function NativeInlineFixture({
  raw,
  context,
  onError,
}: RenderedRuntimeProps) {
  const slot = useRef<HTMLDivElement>(null);
  const stopRequested = useRef(false);
  const [generation, setGeneration] = useState<number | null>(null);
  const [stopping, setStopping] = useState(false);
  const [status, setStatus] = useState('Fixed local diagnostic');
  const allowed =
    raw.trim() === '<Counter />' && context.entry === 'Inline fixture.mdx';
  useEffect(() => {
    onError('');
  }, [onError]);
  useEffect(() => {
    if (generation === null || !allowed) return;
    stopRequested.current = false;
    let cancelled = false;
    let frame = 0;
    let sequence = 0;
    let sent = '';
    let last = 0;
    let pending = false;
    const tick = (time: number) => {
      if (cancelled || stopRequested.current) return;
      const rect = slot.current ? visibleRect(slot.current) : null;
      const key = JSON.stringify(rect);
      if (!pending && (key !== sent || time - last >= 100)) {
        pending = true;
        sent = key;
        last = time;
        void invoke('native_inline_layout', {
          generation,
          sequence: ++sequence,
          rect,
        })
          .catch(() => {
            if (!cancelled && !stopRequested.current)
              setStatus('Fixed layout is unavailable');
          })
          .finally(() => {
            pending = false;
          });
      }
      frame = requestAnimationFrame(tick);
    };
    void invoke<string>('native_inline_start', { generation }).then(
      () => {
        if (!cancelled && !stopRequested.current)
          setStatus('Fixed fixture running');
      },
      () => {
        if (!cancelled && !stopRequested.current)
          setStatus('Fixed admission failed; Stop before retrying');
      },
    );
    frame = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      void invoke('native_inline_stop', { generation }).catch(() => {});
    };
  }, [generation, allowed]);
  const stop = async () => {
    if (generation === null || stopping) return;
    stopRequested.current = true;
    setStopping(true);
    setStatus('Stopping fixed fixture');
    try {
      await invoke('native_inline_stop', { generation });
      setGeneration(null);
      setStatus('Fixed local diagnostic');
    } catch {
      setStatus('Fixed Stop failed; retry Stop');
    } finally {
      setStopping(false);
    }
  };
  if (!allowed) return <p>React preview is unavailable.</p>;
  return (
    <div contentEditable={false} aria-label="Fixed local React diagnostic">
      <p>{status}</p>
      <button
        className="web-button"
        type="button"
        disabled={generation !== null}
        onClick={() => setGeneration(++generationCounter)}
      >
        Run fixed fixture
      </button>
      <button
        className="web-button"
        type="button"
        disabled={generation === null || stopping}
        onClick={() => {
          void stop();
        }}
      >
        Stop fixed fixture
      </button>
      <div
        ref={slot}
        data-native-inline-slot=""
        style={{ width: 304, height: 124, position: 'relative' }}
      />
    </div>
  );
}
