import type { OpenChamberExtensionsPlan } from './openchamber-extensions.js';

/**
 * OpenChamber extension sync is an optional feature. If its module is missing (stale or
 * partially deployed build) or throws, core config sync must keep working. We load it lazily
 * and log a single clear line per process instead of failing the plugin or the whole sync.
 */

type ExtensionsModule = typeof import('./openchamber-extensions.js');

export interface OptionalExtensionsDeps {
  load: () => Promise<ExtensionsModule>;
  warn: (message: string) => void;
}

const defaultDeps: OptionalExtensionsDeps = {
  load: () => import('./openchamber-extensions.js'),
  warn: (message) => console.warn(message),
};

const warned = new Set<string>();

/** Test hook: forget which warnings were already emitted. */
export function resetOptionalExtensionsWarnings(): void {
  warned.clear();
}

function warnOnce(deps: OptionalExtensionsDeps, key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  deps.warn(message);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Returns true when the extension step ran, false when it was skipped because of a failure. */
export async function syncOpenChamberExtensions(
  direction: 'pull' | 'push',
  plan: OpenChamberExtensionsPlan,
  deps: OptionalExtensionsDeps = defaultDeps
): Promise<boolean> {
  let mod: ExtensionsModule;
  try {
    mod = await deps.load();
  } catch (error) {
    warnOnce(
      deps,
      'load',
      `[opencode-synced] OpenChamber extensions sync disabled: module failed to load (${describeError(error)}). Core sync continues. Run "sync-cli doctor" and rebuild.`
    );
    return false;
  }
  try {
    if (direction === 'pull') {
      await mod.pullOpenChamberExtensions(plan);
    } else {
      await mod.pushOpenChamberExtensions(plan);
    }
    return true;
  } catch (error) {
    warnOnce(
      deps,
      `run:${direction}`,
      `[opencode-synced] OpenChamber extensions ${direction} failed (${describeError(error)}). Core sync continues.`
    );
    return false;
  }
}
