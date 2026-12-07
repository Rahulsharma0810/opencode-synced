import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncLocalToRepo, syncRepoToLocal } from './apply.js';
import {
  effectiveOpenChamber,
  loadOverrides,
  loadRawOverrides,
  loadSyncConfig,
  mergeLocalPin,
  mergeOpenChamberLayers,
  normalizeSyncConfig,
  sanitizeOpenChamberBlock,
  warnConfigOnce,
  writeSyncConfig,
} from './config.js';
import { applyForcedOpenChamberPreferences, pushOpenChamberPreferences } from './openchamber.js';
import { buildSyncPlan, resolveOpenChamberPlan, resolveSyncLocations } from './paths.js';

async function withTempHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await fs.mkdtemp(path.join(tmpdir(), 'opencode-sync-machine-'));
  try {
    await run(home);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}

async function writeText(file: string, content: string, mode = 0o600): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, { encoding: 'utf8', mode });
}

function entry(value: unknown, updatedAt: number) {
  return { value, updatedAt };
}

describe('sanitizeOpenChamberBlock', () => {
  it('keeps known well-typed keys and logs one line per problem without throwing', () => {
    const warnings: string[] = [];
    const result = sanitizeOpenChamberBlock(
      {
        enabled: true,
        extensions: 'yes',
        path: '~/oc/prefs.json',
        skipPreferenceFields: ['lightThemeId'],
        preferences: { darkThemeId: 'x' },
        surprise: 1,
        __proto__x: 2,
      },
      'overrides.jsonc',
      (message) => warnings.push(message)
    );
    expect(result).toEqual({
      enabled: true,
      path: '~/oc/prefs.json',
      skipPreferenceFields: ['lightThemeId'],
      preferences: { darkThemeId: 'x' },
    });
    expect(warnings).toHaveLength(3);
    expect(warnings.join('\n')).toContain('unknown openChamber key "surprise" in overrides.jsonc');
    expect(warnings.join('\n')).toContain('openChamber.extensions in overrides.jsonc: wrong type');
  });

  it('ignores a block that is not an object', () => {
    const warnings: string[] = [];
    expect(sanitizeOpenChamberBlock('on', 'x.jsonc', (m) => warnings.push(m))).toEqual({});
    expect(sanitizeOpenChamberBlock(undefined, 'x.jsonc', (m) => warnings.push(m))).toEqual({});
    expect(warnings).toHaveLength(1);
  });
});

describe('mergeOpenChamberLayers', () => {
  it('replaces scalars, unions skip lists and merges preferences key by key', () => {
    const merged = mergeOpenChamberLayers(
      {
        enabled: false,
        include: ['a'],
        skipPreferenceFields: ['x'],
        preferences: { one: 1, two: 2 },
      },
      {
        enabled: true,
        include: ['b'],
        skipPreferenceFields: ['y', 'x'],
        preferences: { two: 22, three: 3 },
      }
    );
    expect(merged).toEqual({
      enabled: true,
      include: ['b'],
      skipPreferenceFields: ['x', 'y'],
      preferences: { one: 1, two: 22, three: 3 },
    });
  });

  it('is used by the pin merge so the pin deepens one more level', () => {
    const merged = mergeLocalPin(
      { openChamber: { enabled: true, preferences: { a: 1 } }, mode: 'sync' },
      { openChamber: { preferences: { b: 2 } }, mode: 'pull-only' }
    );
    expect(merged.openChamber).toEqual({ enabled: true, preferences: { a: 1, b: 2 } });
    expect(merged.mode).toBe('pull-only');
  });
});

describe('overrides file with an openChamber block', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it('loadOverrides hides plugin-owned keys, loadRawOverrides keeps them', async () => {
    await withTempHome(async (home) => {
      const locations = resolveSyncLocations({ HOME: home }, 'linux');
      await writeText(
        locations.overridesPath,
        '{ "openChamber": { "enabled": true }, "mcp": { "a": { "url": "https://x.test" } } }\n'
      );
      expect(await loadOverrides(locations)).toEqual({ mcp: { a: { url: 'https://x.test' } } });
      expect((await loadRawOverrides(locations))?.openChamber).toEqual({ enabled: true });
    });
  });

  it('layers shared < pin < overrides and never writes the overrides layer back', async () => {
    await withTempHome(async (home) => {
      const locations = resolveSyncLocations({ HOME: home }, 'linux');
      await writeText(
        locations.syncConfigPath,
        '{ "repo": { "owner": "o", "name": "n" }, "openChamber": { "enabled": false, "preferences": { "a": 1 } } }\n',
        0o644
      );
      await writeText(
        locations.localConfigPath,
        '{ "openChamber": { "enabled": true, "path": "~/pin/prefs.json" } }\n'
      );
      await writeText(
        locations.overridesPath,
        '{ "openChamber": { "path": "~/ov/prefs.json", "extensions": true, "skipPreferenceFields": ["lightThemeId"], "preferences": { "darkThemeId": "forced" } } }\n'
      );

      const config = await loadSyncConfig(locations);
      expect(config).not.toBeNull();
      if (!config) return;
      const effective = effectiveOpenChamber(config);
      expect(effective.enabled).toBe(true);
      expect(effective.path).toBe('~/ov/prefs.json');
      expect(effective.extensions).toBe(true);
      expect(effective.skipPreferenceFields).toEqual(['lightThemeId']);
      expect(effective.preferences).toEqual({ a: 1, darkThemeId: 'forced' });

      const plan = resolveOpenChamberPlan(config, locations, path.join(home, 'repo'), 'linux');
      expect(plan?.localPath).toBe(path.join(home, 'ov', 'prefs.json'));
      expect(plan?.skipFields).toEqual(['lightThemeId']);
      expect(plan?.force).toEqual({ a: 1, darkThemeId: 'forced' });
      expect(plan?.extensions?.localPath).toBe(path.join(home, 'ov', 'extensions.json'));

      await writeSyncConfig(locations, config);
      const written = await fs.readFile(locations.syncConfigPath, 'utf8');
      expect(written).not.toContain('forced');
      expect(written).not.toContain('~/ov');
      expect(written).not.toContain('machineLocal');
    });
  });

  it('logs one line for an unknown key and a broken overrides file, then carries on', async () => {
    await withTempHome(async (home) => {
      const locations = resolveSyncLocations({ HOME: home }, 'linux');
      await writeText(locations.syncConfigPath, '{ "openChamber": { "enabled": true } }\n', 0o644);
      await writeText(
        locations.overridesPath,
        '{ "openChamber": { "bogusKey": 1, "skipPreferenceFields": ["x"] } }\n'
      );
      const config = await loadSyncConfig(locations);
      expect(effectiveOpenChamber(config as never).skipPreferenceFields).toEqual(['x']);
      const lines = warn.mock.calls.map((call) => String(call[0]));
      expect(lines.filter((line) => line.includes('bogusKey'))).toHaveLength(1);

      await loadSyncConfig(locations);
      expect(warn.mock.calls.map((call) => String(call[0])).filter((l) => l.includes('bogusKey')))
        .toHaveLength(1);

      await writeText(locations.overridesPath, '["not-an-object"]\n');
      const again = await loadSyncConfig(locations);
      expect(effectiveOpenChamber(again as never).enabled).toBe(true);
      expect(
        warn.mock.calls.some((call) => String(call[0]).includes('Local overrides file must'))
      ).toBe(true);
    });
  });

  it('warnConfigOnce logs a message only once', () => {
    warnConfigOnce('machine-overrides-test unique line');
    warnConfigOnce('machine-overrides-test unique line');
    expect(
      warn.mock.calls.filter((call) => String(call[0]).includes('unique line'))
    ).toHaveLength(1);
  });

  it('keeps the openChamber block when the plugin rewrites the overrides file', async () => {
    await withTempHome(async (home) => {
      const locations = resolveSyncLocations({ HOME: home }, 'linux');
      const config = normalizeSyncConfig({});
      const repoRoot = path.join(home, 'repo');
      const plan = buildSyncPlan(config, locations, repoRoot, 'linux');
      await writeText(
        locations.overridesPath,
        '{ "openChamber": { "enabled": true, "preferences": { "a": 1 } } }\n'
      );
      const opencodeJson = path.join(locations.configRoot, 'opencode.json');
      await writeText(
        opencodeJson,
        JSON.stringify({
          mcp: {
            gh: { type: 'remote', url: 'https://x.test', headers: { Authorization: 'Bearer tok123456789abcdef' } },
          },
        })
      );
      const overrides = await loadOverrides(locations);
      await syncLocalToRepo(plan, overrides, { overridesPath: locations.overridesPath });
      const raw = await loadRawOverrides(locations);
      expect(raw?.openChamber).toEqual({ enabled: true, preferences: { a: 1 } });
      expect(raw?.mcp).toBeDefined();
    });
  });

  it('does not write the openChamber block into opencode config on pull', async () => {
    await withTempHome(async (home) => {
      const locations = resolveSyncLocations({ HOME: home }, 'linux');
      const config = normalizeSyncConfig({});
      const repoRoot = path.join(home, 'repo');
      const plan = buildSyncPlan(config, locations, repoRoot, 'linux');
      await writeText(path.join(repoRoot, 'config', 'opencode.json'), '{}\n', 0o644);
      await writeText(locations.overridesPath, '{ "openChamber": { "enabled": true }, "x": 1 }\n');
      await writeText(path.join(locations.configRoot, 'opencode.json'), '{}\n', 0o644);
      await syncRepoToLocal(plan, await loadOverrides(locations));
      const written = await fs.readFile(path.join(locations.configRoot, 'opencode.json'), 'utf8');
      expect(written).not.toContain('openChamber');
      expect(written).toContain('"x": 1');
    });
  });
});

describe('forced and skipped OpenChamber preferences', () => {
  it('forces values locally, keeps local-only fields, never pushes them', async () => {
    await withTempHome(async (home) => {
      const localPath = path.join(home, 'local', 'preferences.json');
      const repoPath = path.join(home, 'repo', 'config', 'openchamber', 'preferences.json');
      const plan = {
        localPath,
        repoPath,
        include: [],
        exclude: [],
        skipFields: ['lightThemeId'],
        force: { darkThemeId: 'forced', apiToken: 'nope' },
      };
      await writeText(
        localPath,
        JSON.stringify({
          version: 1,
          fields: {
            darkThemeId: { ...entry('mine', 1), surfaces: { d: 1 } },
            lightThemeId: entry('local-light', 1),
          },
        })
      );
      expect(await applyForcedOpenChamberPreferences(plan)).toBe('changed');
      const local = JSON.parse(await fs.readFile(localPath, 'utf8'));
      expect(local.fields.darkThemeId.value).toBe('forced');
      expect(local.fields.darkThemeId.surfaces).toEqual({ d: 1 });
      expect(local.fields.darkThemeId.updatedAt).toBeGreaterThan(1);
      expect(local.fields.apiToken).toBeUndefined();
      expect(await applyForcedOpenChamberPreferences(plan)).toBe('unchanged');

      expect(await pushOpenChamberPreferences(plan)).toBe('unchanged');
      await expect(fs.access(repoPath)).rejects.toThrow();
    });
  });

  it('pull leaves skipped and forced fields alone and force survives a missing repo file', async () => {
    await withTempHome(async (home) => {
      const locations = resolveSyncLocations({ HOME: home }, 'linux');
      const repoRoot = path.join(home, 'repo');
      const localPath = path.join(home, 'oc', 'preferences.json');
      await writeText(
        locations.overridesPath,
        JSON.stringify({
          openChamber: {
            enabled: true,
            path: localPath,
            skipPreferenceFields: ['lightThemeId'],
            preferences: { darkThemeId: 'forced' },
          },
        })
      );
      await writeText(locations.syncConfigPath, '{}\n', 0o644);
      await writeText(
        path.join(repoRoot, 'config', 'openchamber', 'preferences.json'),
        JSON.stringify({
          version: 1,
          fields: {
            darkThemeId: entry('repo-dark', 100),
            lightThemeId: entry('repo-light', 100),
            themeVariant: entry('dark', 100),
          },
        }),
        0o644
      );
      await writeText(
        localPath,
        JSON.stringify({
          version: 1,
          fields: { darkThemeId: entry('mine', 1), lightThemeId: entry('local-light', 1) },
        })
      );
      const config = await loadSyncConfig(locations);
      expect(config).not.toBeNull();
      if (!config) return;
      const plan = buildSyncPlan(config, locations, repoRoot, 'linux');
      await syncRepoToLocal(plan, null, {
        openChamber: resolveOpenChamberPlan(config, locations, repoRoot, 'linux'),
      });
      const local = JSON.parse(await fs.readFile(localPath, 'utf8'));
      expect(local.fields.darkThemeId.value).toBe('forced');
      expect(local.fields.lightThemeId.value).toBe('local-light');
      expect(local.fields.themeVariant.value).toBe('dark');
    });
  });
});
