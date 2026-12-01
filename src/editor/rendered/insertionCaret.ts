import { Plugin, TextSelection } from 'prosemirror-state';

export function insertionCaret() {
  return new Plugin({
    view(view) {
      const { dom } = view;
      const document = dom.ownerDocument;
      const window = document.defaultView!;
      const parent = dom.parentElement!;
      const caret = document.createElement('span');
      caret.className = 'rendered-insertion-caret';
      caret.setAttribute('aria-hidden', 'true');
      caret.hidden = true;
      dom.after(caret);

      let frame = 0;
      let composing = false;
      let restartBlink = false;
      function hide() {
        caret.hidden = true;
      }
      function position() {
        frame = 0;
        const { selection } = view.state;
        const native = document.getSelection();
        if (
          composing ||
          view.composing ||
          !view.editable ||
          !document.hasFocus() ||
          !view.hasFocus() ||
          !(selection instanceof TextSelection && selection.empty) ||
          !native?.isCollapsed ||
          !native.anchorNode ||
          !dom.contains(native.anchorNode)
        )
          return hide();

        const range = native.getRangeAt(0).getBoundingClientRect?.();
        if (!range) return hide();
        // Prefer the browser's text rectangle. At a block boundary it may
        // be empty, in which case ProseMirror can place it on the text line.
        const point = range.height ? range : view.coordsAtPos(selection.head);
        const bounds = parent.getBoundingClientRect();
        if (
          point.bottom <= point.top ||
          !bounds.height ||
          point.left < bounds.left - 1 ||
          point.left > bounds.right + 1 ||
          point.top >= bounds.bottom ||
          point.bottom <= bounds.top
        )
          return hide();

        const element = native.anchorNode.parentElement?.closest('pre');
        if (element && dom.contains(element)) {
          const clip = element.getBoundingClientRect();
          if (point.left < clip.left || point.left > clip.right) return hide();
        }

        caret.style.left = `${point.left - bounds.left}px`;
        caret.style.top = `${(point.top + point.bottom) / 2 - bounds.top}px`;
        caret.hidden = false;
        if (restartBlink) {
          for (const animation of caret.getAnimations?.() ?? [])
            animation.currentTime = 0;
          restartBlink = false;
        }
      }
      function schedule() {
        if (!frame) frame = window.requestAnimationFrame(position);
      }
      function selectionChanged() {
        restartBlink = true;
        schedule();
      }
      function startComposition() {
        composing = true;
        hide();
      }
      function endComposition() {
        composing = false;
        selectionChanged();
      }
      const resize = window.ResizeObserver
        ? new window.ResizeObserver(schedule)
        : null;
      resize?.observe(dom);
      const listeners = new window.AbortController();
      const { signal } = listeners;
      document.addEventListener('selectionchange', selectionChanged, {
        signal,
      });
      document.addEventListener('scroll', schedule, { capture: true, signal });
      window.addEventListener('resize', schedule, { signal });
      window.addEventListener('focus', selectionChanged, { signal });
      window.addEventListener('blur', hide, { signal });
      document.fonts?.addEventListener('loadingdone', schedule, { signal });
      dom.addEventListener('focus', selectionChanged, { signal });
      dom.addEventListener('blur', hide, { signal });
      dom.addEventListener('compositionstart', startComposition, { signal });
      dom.addEventListener('compositionend', endComposition, { signal });

      return {
        update(current, previous) {
          if (
            current.state.doc !== previous.doc ||
            !current.state.selection.eq(previous.selection)
          )
            selectionChanged();
          else schedule();
        },
        destroy() {
          listeners.abort();
          resize?.disconnect();
          window.cancelAnimationFrame(frame);
          caret.remove();
        },
      };
    },
  });
}
