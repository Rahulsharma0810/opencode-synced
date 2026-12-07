import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenChamberExtensionsPlan } from './openchamber-extensions.js';
import {
  type OptionalExtensionsDeps,
  resetOptionalExtensionsWarnings,
  syncOpenChamberExtensions,
} from './optional-extensions.js';

const plan = {} as OpenChamberExtensionsPlan;

describe('syncOpenChamberExtensions', () => {
  beforeEach(() => resetOptionalExtensionsWarnings());

  it('fails soft and logs once when the module is missing', async () => {
    const warnings: string[] = [];
    const deps: OptionalExtensionsDeps = {
      load: async () => {
        throw new Error("Cannot find module './openchamber-extensions.js'");
      },
      warn: (m) => warnings.push(m),
    };
    expect(await syncOpenChamberExtensions('pull', plan, deps)).toBe(false);
    expect(await syncOpenChamberExtensions('push', plan, deps)).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Cannot find module');
    expect(warnings[0]).toContain('Core sync continues');
  });

  it('fails soft when the module throws while running', async () => {
    const warnings: string[] = [];
    const deps = {
      load: async () => ({
        pullOpenChamberExtensions: async () => {
          throw new Error('boom');
        },
        pushOpenChamberExtensions: async () => ({ changed: false }),
      }),
      warn: (m: string) => warnings.push(m),
    } as unknown as OptionalExtensionsDeps;
    expect(await syncOpenChamberExtensions('pull', plan, deps)).toBe(false);
    expect(warnings[0]).toContain('boom');
  });

  it('runs the right direction when the module is healthy', async () => {
    const calls: string[] = [];
    const deps = {
      load: async () => ({
        pullOpenChamberExtensions: async () => calls.push('pull'),
        pushOpenChamberExtensions: async () => calls.push('push'),
      }),
      warn: () => calls.push('warn'),
    } as unknown as OptionalExtensionsDeps;
    expect(await syncOpenChamberExtensions('push', plan, deps)).toBe(true);
    expect(await syncOpenChamberExtensions('pull', plan, deps)).toBe(true);
    expect(calls).toEqual(['push', 'pull']);
  });
});
