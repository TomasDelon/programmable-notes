/** Window-lifetime owner. Never expose this object or its ports to document code. */
export interface NativeInlinePorts {
  begin(generation: number): Promise<void>;
  stop(generation: number): Promise<void>;
  attach(
    generation: number,
    html: string,
    width: number,
    height: number,
  ): Promise<number>;
  detach(generation: number, id: number): Promise<void>;
  status(generation: number): Promise<boolean>;
  layout(
    generation: number,
    sequence: number,
    frames: readonly { id: number; rect: number[] | null }[],
  ): Promise<void>;
}
export interface NativeInlineFrame {
  readonly generation: number;
  readonly id: number;
}
export interface NativeInlineDocument {
  readonly identity: symbol;
}
const MAX_PENDING_BYTES = 4 * 1024 * 1024;
const MAX_FRAMES = 16;
const encoder = new TextEncoder();
let generation = Date.now();

export function createNativeInlineOwner(ports: NativeInlinePorts) {
  // Capture bindings once. An island unmount never discards uncertain cleanup.
  const { begin, stop, attach, detach, status } = ports;
  let current: NativeInlineDocument | null = null;
  let prepared: NativeInlineDocument | null = null;
  let retained: {
    document: NativeInlineDocument;
    generation: number;
    ready: boolean;
    starting: boolean;
    error: string | null;
  } | null = null;
  let lane: Promise<unknown> = Promise.resolve();
  let pendingBytes = 0,
    pendingCount = 0;
  const frames = new Map<number, NativeInlineFrame>();
  function ordered<T>(work: () => Promise<T>): Promise<T> {
    const result = lane.catch(() => undefined).then(work);
    lane = result;
    return result;
  }
  function requireCurrent(document: NativeInlineDocument) {
    if (current !== document || prepared !== document)
      throw Error('React preview was retired or needs cleanup.');
  }
  function failureMessage(error: unknown) {
    return (error instanceof Error ? error.message : String(error)).slice(
      0,
      2000,
    );
  }
  async function cleanup() {
    if (!retained) return;
    // Clear only after the native acknowledgement. Rejection retains the exact
    // generation for retries from later documents and Stop/Rebuild controls.
    await stop(retained.generation);
    retained = null;
    frames.clear();
  }
  async function ensure(document: NativeInlineDocument) {
    requireCurrent(document);
    if (retained) {
      if (retained.document !== document || !retained.ready)
        throw Error(retained.error ?? 'React preview needs confirmed cleanup.');
      return retained;
    }
    if (!Number.isSafeInteger(generation + 1))
      throw Error('React preview generation exhausted.');
    const session = {
      document,
      generation: ++generation,
      ready: false,
      starting: true,
      error: null as string | null,
    };
    retained = session;
    try {
      await begin(session.generation);
      requireCurrent(document);
      session.ready = true;
      return session;
    } catch (error) {
      session.error = failureMessage(error);
      throw error;
    } finally {
      session.starting = false;
    }
  }
  return Object.freeze({
    document: (): NativeInlineDocument =>
      Object.freeze({ identity: Symbol('native-document') }),
    select(document: NativeInlineDocument): Promise<void> {
      current = document;
      prepared = null;
      return ordered(async () => {
        await cleanup();
        if (current !== document) throw Error('React preview was retired.');
        prepared = document;
      });
    },
    close(document: NativeInlineDocument): Promise<void> {
      const wasCurrent = current === document;
      if (current === document) {
        current = null;
        prepared = null;
      }
      return ordered(async () => {
        if (wasCurrent || retained?.document === document) await cleanup();
      });
    },
    async attach(
      document: NativeInlineDocument,
      html: string,
      width: number,
      height: number,
    ): Promise<NativeInlineFrame> {
      // Reject before placing an HTML closure in the serialized operation lane.
      const bytes = encoder.encode(html).length;
      if (
        bytes === 0 ||
        bytes > MAX_PENDING_BYTES ||
        pendingBytes + bytes > MAX_PENDING_BYTES ||
        pendingCount >= MAX_FRAMES
      )
        throw Error('React preview pending content budget exceeded.');
      pendingBytes += bytes;
      pendingCount++;
      try {
        return await ordered(async () => {
          const session = await ensure(document);
          if (frames.size >= MAX_FRAMES)
            throw Error('React preview component budget exceeded.');
          let id: number;
          try {
            id = await attach(session.generation, html, width, height);
          } catch (error) {
            session.ready = false;
            session.error = failureMessage(error);
            throw error;
          }
          requireCurrent(document);
          if (
            !Number.isSafeInteger(id) ||
            id < 1 ||
            id > 0xffffffff ||
            frames.has(id)
          ) {
            session.ready = false;
            throw Error('React preview frame could not be verified.');
          }
          const frame = Object.freeze({ generation: session.generation, id });
          frames.set(id, frame);
          return frame;
        });
      } finally {
        pendingBytes -= bytes;
        pendingCount--;
      }
    },
    detach(
      document: NativeInlineDocument,
      frame: NativeInlineFrame,
    ): Promise<void> {
      return ordered(async () => {
        if (
          current !== document ||
          retained?.document !== document ||
          !retained.ready ||
          frame.generation !== retained.generation ||
          frames.get(frame.id) !== frame
        )
          return;
        try {
          await detach(frame.generation, frame.id);
          frames.delete(frame.id);
        } catch (error) {
          retained.ready = false;
          retained.error = failureMessage(error);
          throw error;
        }
      });
    },
    async check(document: NativeInlineDocument): Promise<void> {
      requireCurrent(document);
      const session = retained;
      if (!session) return;
      if (session.document !== document)
        throw Error('React preview is retired.');
      // A pending native admission is not a failed renderer. Its own operation
      // deadline/receipt handles failure; do not cancel it on the first status tick.
      if (session.starting || pendingCount > 0) return;
      if (!session.ready)
        throw Error(session.error ?? 'React preview needs cleanup.');
      try {
        const active = await status(session.generation);
        if (current !== document || retained !== session) return;
        if (active !== true)
          throw Error('React preview ended. Rebuild to continue.');
      } catch (error) {
        if (retained === session) {
          session.ready = false;
          session.error = failureMessage(error);
          prepared = null;
        }
        throw error;
      }
    },
    generation(document: NativeInlineDocument): number | null {
      return current === document &&
        retained?.document === document &&
        retained.ready
        ? retained.generation
        : null;
    },
  });
}
export type NativeInlineOwner = ReturnType<typeof createNativeInlineOwner>;
