import {
  defaultDesktopContext,
  decodeDesktopContext,
} from '../documents/context';
import {
  preferencesFromDisplay,
  type ProductPreferences,
} from '../product/productPreferences';
import type { ProductServices } from '../product/ProductRoot';
import { createNativeProduct } from '../application/nativeProduct';
import { nativeDocuments } from '../documents/native';
import type {
  ProductApplication,
  ProductCloseGuard,
  NativeProductServices,
} from '../product/productApplication';
import type { NativeClosePorts } from './nativeClose';
import { createGuardedNativeProductHost } from './nativeProductServices';
import { createNativeRootBoundary } from './NativeRootBoundary';

type NativeProductPorts = NonNullable<
  Parameters<typeof createGuardedNativeProductHost>[0]
>;
export interface NativeProductSession {
  readonly application: ProductApplication;
  readonly services?: ProductServices;
  readonly Boundary: ReturnType<typeof createNativeRootBoundary>;
}
const STARTUP_ERROR = 'Native workspace could not start safely.';
const FATAL_ERROR =
  'Native workspace failed. Native close outcome is uncertain.';

/** A window-lifetime owner. Construction captures bindings but performs no IPC. */
export function createNativeProductBootstrap(
  ports: NativeProductPorts = nativeDocuments,
  closePorts?: NativeClosePorts,
) {
  const captured = { ...ports };
  const capturedClose = closePorts ? { ...closePorts } : undefined;
  let failed = false;
  const fail = () => {
    failed = true;
  };
  const Boundary = createNativeRootBoundary(fail, () => failed);
  let host:
    Awaited<ReturnType<typeof createGuardedNativeProductHost>> | undefined;
  let startup: Promise<NativeProductSession> | undefined;
  function start(): Promise<NativeProductSession> {
    if (!startup) {
      startup = (async () => {
        try {
          // Load the whole presentation before negotiation, so a failed chunk
          // cannot strand a successfully negotiated guard.
          await import('./NativeProductEntry');
          const inlineModules =
            import.meta.env.VITE_NATIVE_INLINE_RUNTIME === '1'
              ? await Promise.all([
                  import('./nativeInlinePresentation'),
                  import('./nativeInlineSources'),
                ])
              : undefined;
          if (failed) throw Error(STARTUP_ERROR);
          host = await createGuardedNativeProductHost(captured, capturedClose);
          if (failed) throw Error(STARTUP_ERROR);
          const guard = host.services.closeGuard;
          if (!guard) throw Error(STARTUP_ERROR);
          const { observe, resolve } = guard;
          const closeGuard: ProductCloseGuard = Object.freeze({
            observe,
            async resolve(request: string, action: 'cancel' | 'commit') {
              if (failed) throw Error(FATAL_ERROR);
              const receipt = await resolve(request, action);
              // Fatal failure cannot revoke a permit already dispatched. Never
              // turn its eventual acknowledgement into permission to resume.
              if (failed) throw Error(FATAL_ERROR);
              return receipt;
            },
          });
          const updatePort = host.services.updates;
          const updates: NativeProductServices['updates'] = updatePort
            ? (() => {
                const { check, install } = updatePort;
                const requireLive = () => {
                  if (failed)
                    throw Error(
                      'Native workspace failed. Desktop updates are unavailable.',
                    );
                };
                return Object.freeze({
                  async check() {
                    requireLive();
                    const receipt = await check();
                    requireLive();
                    return receipt;
                  },
                  async install(id: string) {
                    requireLive();
                    const receipt = await install(id);
                    // A failed owner cannot turn a late cancellation into input authority.
                    requireLive();
                    return receipt;
                  },
                });
              })()
            : undefined;
          let context: NativeProductServices['context'];
          if (captured.contextRead && captured.contextWrite) {
            let initial = defaultDesktopContext(),
              transportUncertain = false;
            let receipt: unknown;
            try {
              receipt = await captured.contextRead();
            } catch {
              transportUncertain = true;
            }
            if (!transportUncertain) {
              try {
                initial = decodeDesktopContext(receipt);
              } catch {
                /* Invalid auxiliary metadata never becomes document authority. */
              }
            }
            if (failed) throw Error(STARTUP_ERROR);
            const write = captured.contextWrite;
            context = {
              initial,
              transportUncertain,
              async write(input) {
                if (failed) throw Error(FATAL_ERROR);
                const receipt = await write(input);
                if (failed) throw Error(FATAL_ERROR);
                return receipt;
              },
            };
          }
          const readOrChangeRecents = captured.recentDocuments;
          const application = createNativeProduct(host.workspace, {
            ...host.services,
            updates,
            closeGuard,
            context,
            recents: readOrChangeRecents
              ? async (input) => {
                  if (failed) throw Error(FATAL_ERROR);
                  const paths = await readOrChangeRecents(input);
                  if (failed) throw Error(FATAL_ERROR);
                  return paths;
                }
              : undefined,
          });
          if (captured.restoreLastVault) {
            try {
              const choice = await application.chooseVault(true);
              const path = choice?.restorePath();
              if (path) await application.open(path, undefined, false);
            } catch {
              // An unavailable vault or note leaves the ordinary workspace usable.
            }
          }
          if (failed) throw Error(STARTUP_ERROR);
          const preferences: ProductServices | undefined = context
            ? Object.freeze({
                initialPreferences: preferencesFromDisplay(
                  context.initial.context.display,
                ),
                writePreferences: (preferences: ProductPreferences) =>
                  application.writePreferences!(preferences),
              })
            : undefined;
          const inlinePresentation =
            inlineModules?.[0].createNativeInlinePresentation(
              undefined,
              inlineModules[1].createNativeInlineSources(host.workspace),
            );
          const presentation = inlinePresentation
            ? Object.freeze({ ...preferences, ...inlinePresentation })
            : preferences;
          return Object.freeze({
            application,
            Boundary,
            ...(presentation ? { services: presentation } : {}),
          });
        } catch {
          fail();
          throw Error(STARTUP_ERROR);
        }
      })();
    }
    // Both fulfillment and rejection stay sticky. The session's model retains
    // its workspace/services, including after fatal rendering failure.
    return startup;
  }
  return Object.freeze({ start, fail, Boundary });
}

// Inactive until the real native entry explicitly calls start; no startup effect.
export const nativeProductBootstrap = createNativeProductBootstrap();
