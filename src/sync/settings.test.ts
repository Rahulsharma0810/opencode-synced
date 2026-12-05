import { describe, expect, it } from 'vitest';
import { applySetting, mergeOverrides, normalizeMcpOverrides, readSettings, validateSettings } from './settings.js';

const SAMPLE = `{
  // keep me
  "includeSecrets": false,
  "includeModelFavorites": true,
  "autoSync": { "enabled": false, "intervalSec": 300 }
}
`;

describe('settings', () => {
  it('reads values with defaults', () => {
    const states = readSettings(SAMPLE);
    expect(states.find((s) => s.key === 'includeModelFavorites')).toMatchObject({ value: true, isDefault: false });
    expect(states.find((s) => s.key === 'includeAgentsDir')).toMatchObject({ value: false, isDefault: true });
    expect(states.find((s) => s.key === 'autoSync.pull')).toMatchObject({ value: true, isDefault: true });
  });

  it('edits top-level keys and keeps comments', () => {
    const out = applySetting(SAMPLE, 'includeModelFavorites', false);
    expect(out).toContain('// keep me');
    expect(readSettings(out).find((s) => s.key === 'includeModelFavorites')?.value).toBe(false);
  });

  it('inserts missing keys', () => {
    const out = applySetting(SAMPLE, 'includeAgentsDir', 'true');
    expect(readSettings(out).find((s) => s.key === 'includeAgentsDir')?.value).toBe(true);
    expect(out).toContain('// keep me');
  });

  it('edits nested keys', () => {
    let out = applySetting(SAMPLE, 'autoSync.enabled', true);
    out = applySetting(out, 'autoSync.intervalSec', '60');
    out = applySetting(out, 'openChamber.enabled', true);
    const states = readSettings(out);
    expect(states.find((s) => s.key === 'autoSync.enabled')?.value).toBe(true);
    expect(states.find((s) => s.key === 'autoSync.intervalSec')?.value).toBe(60);
    expect(states.find((s) => s.key === 'openChamber.enabled')?.value).toBe(true);
  });

  it('rejects bad input', () => {
    expect(() => applySetting(SAMPLE, 'nope', true)).toThrow(/Unknown/);
    expect(() => applySetting(SAMPLE, 'autoSync.intervalSec', 5)).toThrow(/>= 30/);
    expect(() => applySetting(SAMPLE, 'includeSecrets', 'maybe')).toThrow(/boolean/);
  });

  it('warns about secret sub-flags without the master switch', () => {
    const out = applySetting(SAMPLE, 'includeSessions', true);
    expect(validateSettings(readSettings(out))).toHaveLength(1);
  });

  it('merges overrides and deletes with null', () => {
    const merged = mergeOverrides({ mcp: { a: { url: 'x' } }, keep: 1 }, { mcp: { b: { url: 'y' } }, keep: null });
    expect(merged).toEqual({ mcp: { a: { url: 'x' }, b: { url: 'y' } } });
  });

  it('unwraps mcp.servers for the v2 mcp domain', () => {
    expect(normalizeMcpOverrides({ mcp: { servers: { hub: { type: 'remote' } } }, x: 1 })).toEqual({
      mcp: { hub: { type: 'remote' } },
      x: 1,
    });
    const flat = { mcp: { hub: { type: 'remote' } } };
    expect(normalizeMcpOverrides(flat)).toBe(flat);
  });
});
