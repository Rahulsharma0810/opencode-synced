import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { SyncLocations } from './paths.js';

export interface SyncRepoConfig {
  url?: string;
  owner?: string;
  name?: string;
  branch?: string;
}

export type KnownSecretsBackendType = '1password';
export type SecretsBackendType = KnownSecretsBackendType | (string & {});

export interface SecretsBackendDocuments {
  authJson?: string;
  mcpAuthJson?: string;
}

export interface SecretsBackendConfig {
  type: SecretsBackendType;
  vault?: string;
  documents?: SecretsBackendDocuments;
}

export type SessionBackendType = 'git' | 'turso';

/**
 * How `pull` applies synced directories to the local machine.
 * - `replace` (default): each synced directory is replaced by the repo copy, so local-only files
 *   inside it are deleted.
 * - `merge`: repo files are copied over local ones and local-only files are left untouched.
 */
export type PullMode = 'replace' | 'merge';

/**
 * - `sync` (default): pull remote changes and push local changes.
 * - `pull-only`: only apply remote changes; never commit or push this machine's config.
 */
export type SyncMode = 'sync' | 'pull-only';
export type ModelRemapConfig = Record<string, string>;

export interface AutoSyncSettings {
  enabled?: boolean;
  intervalSec?: number;
  push?: boolean;
  pull?: boolean;
}

export interface NormalizedAutoSyncSettings {
  enabled: boolean;
  intervalSec: number;
  push: boolean;
  pull: boolean;
}

export const DEFAULT_AUTO_SYNC_INTERVAL_SEC = 300;
export const MIN_AUTO_SYNC_INTERVAL_SEC = 30;

export interface OpenChamberSettings {
  enabled?: boolean;
  /** Override for the local preferences file. Defaults to `<config dir>/openchamber/preferences.json`. */
  path?: string;
  /** Field names (a trailing `*` is a prefix wildcard) to sync instead of the default list. */
  include?: string[];
  /** Field names (a trailing `*` is a prefix wildcard) that are never synced. */
  exclude?: string[];
  /** Also sync which extensions are installed (git origin + approved grants). Default false. */
  extensions?: boolean;
  /**
   * Preference fields this machine keeps for itself: never pulled over and never pushed (same
   * matching as `exclude`; layers are unioned, so a machine can add to but not remove another
   * layer's entries).
   */
  skipPreferenceFields?: string[];
  /**
   * Preference values forced into the local preferences file on every pull (field name to value).
   * These fields are also never pushed. Layers are merged key by key.
   */
  preferences?: Record<string, unknown>;
}

export interface NormalizedOpenChamberSettings {
  enabled: boolean;
  extensions: boolean;
  path?: string;
  include: string[];
  exclude: string[];
  skipPreferenceFields: string[];
  preferences: Record<string, unknown>;
}

/** Keys of the `openChamber` block, in the sync config, the machine pin and the overrides file. */
export const OPENCHAMBER_SETTING_KEYS: readonly string[] = [
  'enabled',
  'path',
  'include',
  'exclude',
  'extensions',
  'skipPreferenceFields',
  'preferences',
];

/**
 * Top-level keys of the overrides file that belong to this plugin, not to opencode. They are
 * never merged into opencode's config nor written into config files, and are kept when the
 * plugin rewrites the file.
 */
export const PLUGIN_OWNED_OVERRIDE_KEYS: readonly string[] = ['openChamber'];

export interface TursoSessionBackendSettings {
  database?: string;
  url?: string;
  syncIntervalSec?: number;
  autoSetup?: boolean;
}

export interface SessionBackendConfig {
  type?: SessionBackendType;
  turso?: TursoSessionBackendSettings;
}

export interface NormalizedTursoSessionBackendSettings {
  database?: string;
  url?: string;
  syncIntervalSec: number;
  autoSetup: boolean;
}

export interface NormalizedSessionBackendConfig {
  type: SessionBackendType;
  turso: NormalizedTursoSessionBackendSettings;
}

export interface SyncConfig {
  repo?: SyncRepoConfig;
  localRepoPath?: string;
  includeSecrets?: boolean;
  includeMcpSecrets?: boolean;
  includeSessions?: boolean;
  sessionBackend?: SessionBackendConfig;
  includePromptStash?: boolean;
  includeModelFavorites?: boolean;
  includeOpencodeSkills?: boolean;
  includeAgentsDir?: boolean;
  /** Refuse to push when secrets are found in the files being synced. Default on. */
  pushGuard?: boolean;
  pullMode?: PullMode;
  mode?: SyncMode;
  modelRemap?: ModelRemapConfig;
  /**
   * Opt-in provider allow-list. After `modelRemap` runs on pull, a `model` / `small_model` whose
   * provider (the part before the first `/`) is not listed is dropped locally, so the agent falls
   * back to the default model instead of failing. Empty (default) disables the check.
   */
  allowedProviders?: string[];
  autoSync?: AutoSyncSettings;
  openChamber?: OpenChamberSettings;
  secretsBackend?: SecretsBackendConfig;
  extraSecretPaths?: string[];
  extraConfigPaths?: string[];
  /** Names (relative to the config dir) this machine must never pull or push, e.g. opencode.json. */
  skipConfigPaths?: string[];
}

export interface NormalizedSyncConfig extends SyncConfig {
  includeSecrets: boolean;
  includeMcpSecrets: boolean;
  includeSessions: boolean;
  sessionBackend: NormalizedSessionBackendConfig;
  includePromptStash: boolean;
  includeModelFavorites: boolean;
  includeOpencodeSkills: boolean;
  includeAgentsDir: boolean;
  pushGuard: boolean;
  pullMode: PullMode;
  mode: SyncMode;
  modelRemap: ModelRemapConfig;
  allowedProviders: string[];
  autoSync: NormalizedAutoSyncSettings;
  openChamber: NormalizedOpenChamberSettings;
  secretsBackend?: SecretsBackendConfig;
  extraSecretPaths: string[];
  extraConfigPaths: string[];
  /**
   * Settings read from the machine-local overrides file. In memory only: never written back to
   * the synced sync config. Use `effectiveOpenChamber` to read OpenChamber settings.
   */
  machineLocal?: { openChamber?: OpenChamberSettings };
}

export interface SyncState {
  lastPull?: string;
  lastPush?: string;
  lastRemoteUpdate?: string;
  lastSecretsHash?: string;
  lastSessionPull?: string;
  lastSessionPush?: string;
  privateRemoteAcknowledgement?: {
    remoteFingerprint: string;
    acknowledgedAt: string;
  };
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function chmodIfExists(filePath: string, mode: number): Promise<void> {
  try {
    await fs.chmod(filePath, mode);
  } catch (error) {
    const maybeErrno = error as NodeJS.ErrnoException;
    if (maybeErrno.code === 'ENOENT') return;
    throw error;
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  return Object.getPrototypeOf(value) === Object.prototype;
}

export function normalizeSecretsBackend(
  input: SyncConfig['secretsBackend']
): SecretsBackendConfig | undefined {
  if (!input || typeof input !== 'object') return undefined;

  const type = typeof input.type === 'string' ? input.type : undefined;
  if (!type) return undefined;

  if (type !== '1password') {
    return { type };
  }

  const vault = typeof input.vault === 'string' ? input.vault : undefined;
  const documentsInput = isPlainObject(input.documents) ? input.documents : {};

  const documents: SecretsBackendDocuments = {
    authJson: typeof documentsInput.authJson === 'string' ? documentsInput.authJson : undefined,
    mcpAuthJson:
      typeof documentsInput.mcpAuthJson === 'string' ? documentsInput.mcpAuthJson : undefined,
  };

  return { type: '1password', vault, documents };
}

function normalizeTursoBackendSettings(
  input: SessionBackendConfig['turso']
): NormalizedTursoSessionBackendSettings {
  const syncIntervalRaw = input?.syncIntervalSec;
  const syncIntervalSec =
    typeof syncIntervalRaw === 'number' && Number.isFinite(syncIntervalRaw) && syncIntervalRaw > 0
      ? Math.floor(syncIntervalRaw)
      : 15;

  return {
    database: typeof input?.database === 'string' ? input.database : undefined,
    url: typeof input?.url === 'string' ? input.url : undefined,
    syncIntervalSec,
    autoSetup: input?.autoSetup !== false,
  };
}

export function normalizeSessionBackend(
  input: SyncConfig['sessionBackend']
): NormalizedSessionBackendConfig {
  const type = input?.type === 'turso' ? 'turso' : 'git';
  return {
    type,
    turso: normalizeTursoBackendSettings(input?.turso),
  };
}

export function normalizeModelRemap(input: unknown): ModelRemapConfig {
  if (!isPlainObject(input)) return {};
  const result: ModelRemapConfig = {};
  for (const [from, to] of Object.entries(input)) {
    if (typeof to !== 'string' || !from.trim() || !to.trim() || from === to) continue;
    Object.defineProperty(result, from, {
      value: to,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

export function normalizeAutoSync(input: unknown): NormalizedAutoSyncSettings {
  const settings = isPlainObject(input) ? input : {};
  const intervalRaw = settings.intervalSec;
  const intervalSec =
    typeof intervalRaw === 'number' && Number.isFinite(intervalRaw) && intervalRaw > 0
      ? Math.max(MIN_AUTO_SYNC_INTERVAL_SEC, Math.floor(intervalRaw))
      : DEFAULT_AUTO_SYNC_INTERVAL_SEC;
  return {
    enabled: settings.enabled === true,
    intervalSec,
    push: settings.push !== false,
    pull: settings.pull !== false,
  };
}

function normalizeStringList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

function copyPlainRecord(input: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!isPlainObject(input)) return result;
  for (const [key, value] of Object.entries(input)) {
    Object.defineProperty(result, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

export function normalizeOpenChamber(input: unknown): NormalizedOpenChamberSettings {
  const settings = isPlainObject(input) ? input : {};
  const customPath = typeof settings.path === 'string' ? settings.path.trim() : '';
  return {
    enabled: settings.enabled === true,
    extensions: settings.extensions === true,
    path: customPath || undefined,
    include: normalizeStringList(settings.include),
    exclude: normalizeStringList(settings.exclude),
    skipPreferenceFields: normalizeStringList(settings.skipPreferenceFields),
    preferences: copyPlainRecord(settings.preferences),
  };
}

export function normalizeProviderList(input: unknown): string[] {
  const seen = new Set<string>();
  for (const item of normalizeStringList(input)) seen.add(item.trim());
  return [...seen];
}

const OPENCHAMBER_KEY_TYPES: Record<string, (value: unknown) => boolean> = {
  enabled: (value) => typeof value === 'boolean',
  extensions: (value) => typeof value === 'boolean',
  path: (value) => typeof value === 'string',
  include: (value) => Array.isArray(value) && value.every((item) => typeof item === 'string'),
  exclude: (value) => Array.isArray(value) && value.every((item) => typeof item === 'string'),
  skipPreferenceFields: (value) =>
    Array.isArray(value) && value.every((item) => typeof item === 'string'),
  preferences: (value) => isPlainObject(value),
};

const warnedMessages = new Set<string>();

/** Logs a configuration problem once per process; config is reloaded often, one line is enough. */
export function warnConfigOnce(message: string): void {
  if (warnedMessages.has(message)) return;
  warnedMessages.add(message);
  console.warn(`[opencode-synced] ${message}`);
}

/**
 * Keeps only the known, correctly typed keys of an `openChamber` block. Anything else is
 * ignored with one log line naming the source file; this never throws.
 */
export function sanitizeOpenChamberBlock(
  input: unknown,
  source: string,
  warn: (message: string) => void = warnConfigOnce
): OpenChamberSettings {
  if (input === undefined) return {};
  if (!isPlainObject(input)) {
    warn(`Ignoring "openChamber" in ${source}: expected an object.`);
    return {};
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    const check = Object.hasOwn(OPENCHAMBER_KEY_TYPES, key) ? OPENCHAMBER_KEY_TYPES[key] : undefined;
    if (!check) {
      warn(
        `Ignoring unknown openChamber key "${key}" in ${source}. Known keys: ${OPENCHAMBER_SETTING_KEYS.join(', ')}.`
      );
      continue;
    }
    if (!check(value)) {
      warn(`Ignoring openChamber.${key} in ${source}: wrong type.`);
      continue;
    }
    result[key] = value;
  }
  return result as OpenChamberSettings;
}

/**
 * Layers one `openChamber` block over another: scalars and `include`/`exclude` replace,
 * `skipPreferenceFields` are unioned and `preferences` merge key by key.
 */
export function mergeOpenChamberLayers(
  base: OpenChamberSettings | undefined,
  layer: OpenChamberSettings | undefined
): OpenChamberSettings {
  if (!layer) return { ...(base ?? {}) };
  const result: OpenChamberSettings = { ...(base ?? {}), ...layer };
  if (base?.skipPreferenceFields || layer.skipPreferenceFields) {
    result.skipPreferenceFields = [
      ...new Set([...(base?.skipPreferenceFields ?? []), ...(layer.skipPreferenceFields ?? [])]),
    ];
  }
  if (base?.preferences || layer.preferences) {
    result.preferences = {
      ...copyPlainRecord(base?.preferences),
      ...copyPlainRecord(layer.preferences),
    };
  }
  return result;
}

/** OpenChamber settings with the machine-local overrides layer applied on top. */
export function effectiveOpenChamber(
  config: NormalizedSyncConfig
): NormalizedOpenChamberSettings {
  return normalizeOpenChamber(
    mergeOpenChamberLayers(config.openChamber, config.machineLocal?.openChamber)
  );
}

export function isTursoSessionBackend(config: SyncConfig | NormalizedSyncConfig): boolean {
  if (!config.includeSessions) return false;
  const normalized = normalizeSessionBackend(config.sessionBackend);
  return normalized.type === 'turso';
}

export function normalizeSyncConfig(config: SyncConfig): NormalizedSyncConfig {
  const includeSecrets = Boolean(config.includeSecrets);
  const includeModelFavorites = config.includeModelFavorites !== false;
  const includeOpencodeSkills = config.includeOpencodeSkills !== false;
  const includeAgentsDir = config.includeAgentsDir !== false;
  return {
    includeSecrets,
    includeMcpSecrets: includeSecrets ? Boolean(config.includeMcpSecrets) : false,
    includeSessions: Boolean(config.includeSessions),
    sessionBackend: normalizeSessionBackend(config.sessionBackend),
    includePromptStash: Boolean(config.includePromptStash),
    includeModelFavorites,
    includeOpencodeSkills,
    includeAgentsDir,
    pushGuard: config.pushGuard !== false,
    pullMode: config.pullMode === 'merge' ? 'merge' : 'replace',
    mode: config.mode === 'pull-only' ? 'pull-only' : 'sync',
    modelRemap: normalizeModelRemap(config.modelRemap),
    allowedProviders: normalizeProviderList(config.allowedProviders),
    autoSync: normalizeAutoSync(config.autoSync),
    openChamber: normalizeOpenChamber(config.openChamber),
    secretsBackend: normalizeSecretsBackend(config.secretsBackend),
    extraSecretPaths: Array.isArray(config.extraSecretPaths) ? config.extraSecretPaths : [],
    extraConfigPaths: Array.isArray(config.extraConfigPaths) ? config.extraConfigPaths : [],
    skipConfigPaths: Array.isArray(config.skipConfigPaths) ? config.skipConfigPaths.filter((x) => typeof x === 'string') : undefined,
    localRepoPath: config.localRepoPath,
    repo: normalizeRepoConfig(config.repo),
  };
}

export function sanitizeRepoUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return trimmed;
  if (
    [...trimmed].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error('Repo URL must not contain control characters.');
  }
  if (path.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed)) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    if (/^[^@\s]+@[^:\s]+:.+$/u.test(trimmed)) {
      return trimmed;
    }
    throw new Error(
      'Repo URL must be an HTTPS, SSH, Git, file URL, SCP-style SSH remote, or absolute path.'
    );
  }

  if (!['http:', 'https:', 'ssh:', 'git:', 'file:'].includes(parsed.protocol)) {
    throw new Error('Repo URL uses an unsupported protocol.');
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error(
        'Repo URL must not contain embedded credentials, query parameters, or fragments. ' +
          'Configure authentication through Git instead.'
      );
    }
    return parsed.toString();
  }

  if (parsed.password || parsed.search || parsed.hash) {
    throw new Error(
      'Repo URL must not contain embedded passwords, query parameters, or fragments. ' +
        'Configure authentication through Git instead.'
    );
  }
  return parsed.toString();
}

function normalizeRepoConfig(input: SyncConfig['repo']): SyncRepoConfig | undefined {
  if (!input) return undefined;

  if (typeof input.url === 'string') {
    return {
      url: sanitizeRepoUrl(input.url),
      branch: typeof input.branch === 'string' ? input.branch : undefined,
    };
  }

  return {
    owner: typeof input.owner === 'string' ? input.owner : undefined,
    name: typeof input.name === 'string' ? input.name : undefined,
    branch: typeof input.branch === 'string' ? input.branch : undefined,
  };
}

export function canCommitMcpSecrets(config: SyncConfig): boolean {
  return Boolean(config.includeSecrets) && Boolean(config.includeMcpSecrets);
}

export function hasSecretsBackend(config: SyncConfig | NormalizedSyncConfig): boolean {
  return Boolean(config.secretsBackend);
}

export async function loadSyncConfig(
  locations: SyncLocations
): Promise<NormalizedSyncConfig | null> {
  const hasShared = await pathExists(locations.syncConfigPath);
  const hasLocal = await pathExists(locations.localConfigPath);
  if (!hasShared && !hasLocal) {
    return null;
  }

  const shared = hasShared
    ? parseJsonc<SyncConfig>(await fs.readFile(locations.syncConfigPath, 'utf8'))
    : {};
  const pin = hasLocal
    ? parseJsonc<SyncConfig>(await fs.readFile(locations.localConfigPath, 'utf8'))
    : {};
  if (shared.openChamber !== undefined) {
    shared.openChamber = sanitizeOpenChamberBlock(shared.openChamber, locations.syncConfigPath);
  }
  if (pin.openChamber !== undefined) {
    pin.openChamber = sanitizeOpenChamberBlock(pin.openChamber, locations.localConfigPath);
  }
  const normalized = normalizeSyncConfig(mergeLocalPin(shared, pin));
  const machineOpenChamber = await loadMachineOpenChamber(locations);
  if (machineOpenChamber) normalized.machineLocal = { openChamber: machineOpenChamber };
  return normalized;
}

/**
 * Machine-local pin wins over the synced sync config, one level deep (`openChamber` is merged
 * with `mergeOpenChamberLayers`), so a machine can force e.g. `mode: "pull-only"` or its own
 * `localRepoPath` even though the shared file (which is itself synced) says otherwise.
 */
export function mergeLocalPin(shared: SyncConfig, pin: SyncConfig): SyncConfig {
  const result: Record<string, unknown> = { ...(shared as Record<string, unknown>) };
  for (const [key, value] of Object.entries(pin as Record<string, unknown>)) {
    const base = result[key];
    if (key === 'openChamber' && isPlainObject(value)) {
      result[key] = mergeOpenChamberLayers(
        isPlainObject(base) ? (base as OpenChamberSettings) : undefined,
        value as OpenChamberSettings
      );
      continue;
    }
    result[key] =
      isPlainObject(value) && isPlainObject(base)
        ? { ...(base as Record<string, unknown>), ...(value as Record<string, unknown>) }
        : value;
  }
  return result as SyncConfig;
}

/**
 * The `openChamber` block of the machine-local overrides file, validated. Missing file, bad JSON
 * or a bad block never fail the config load: they log one line and are ignored.
 */
async function loadMachineOpenChamber(
  locations: SyncLocations
): Promise<OpenChamberSettings | undefined> {
  let document: Record<string, unknown> | null;
  try {
    document = await loadRawOverrides(locations);
  } catch (error) {
    warnConfigOnce(
      `Ignoring machine-local openChamber settings: ${error instanceof Error ? error.message : String(error)}`
    );
    return undefined;
  }
  if (!document || document.openChamber === undefined) return undefined;
  return sanitizeOpenChamberBlock(document.openChamber, locations.overridesPath);
}

export async function writeSyncConfig(locations: SyncLocations, config: SyncConfig): Promise<void> {
  await fs.mkdir(path.dirname(locations.syncConfigPath), { recursive: true });
  const payload = normalizeSyncConfig(config);
  await writeJsonFile(locations.syncConfigPath, payload, { jsonc: true });
}

/** The whole overrides document, including plugin-owned keys such as `openChamber`. */
export async function loadRawOverrides(
  locations: SyncLocations
): Promise<Record<string, unknown> | null> {
  if (!(await pathExists(locations.overridesPath))) {
    return null;
  }

  await chmodIfExists(locations.overridesPath, 0o600);
  const content = await fs.readFile(locations.overridesPath, 'utf8');
  const parsed = parseJsonc<unknown>(content);
  if (!isPlainObject(parsed)) {
    throw new Error(`Local overrides file must contain a JSON object: ${locations.overridesPath}`);
  }
  return parsed;
}

/** Only the keys that belong to opencode's own config; plugin-owned keys are removed. */
export function withoutPluginOwnedOverrides(
  document: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(document)) {
    if (PLUGIN_OWNED_OVERRIDE_KEYS.includes(key)) continue;
    Object.defineProperty(result, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

/** Only the plugin-owned keys of an overrides document. */
export function pluginOwnedOverrides(document: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of PLUGIN_OWNED_OVERRIDE_KEYS) {
    if (Object.hasOwn(document, key)) result[key] = document[key];
  }
  return result;
}

/**
 * The overrides applied to opencode's config. Plugin-owned keys (`openChamber`) are left out so
 * opencode never sees them and the plugin never writes them into config files.
 */
export async function loadOverrides(
  locations: SyncLocations
): Promise<Record<string, unknown> | null> {
  const document = await loadRawOverrides(locations);
  return document ? withoutPluginOwnedOverrides(document) : null;
}

export async function loadState(locations: SyncLocations): Promise<SyncState> {
  if (!(await pathExists(locations.statePath))) {
    return {};
  }

  const content = await fs.readFile(locations.statePath, 'utf8');
  return parseJsonc<SyncState>(content);
}

export async function writeState(locations: SyncLocations, state: SyncState): Promise<void> {
  await fs.mkdir(path.dirname(locations.statePath), { recursive: true });
  await writeJsonFile(locations.statePath, state, { jsonc: false });
}

export async function updateState(
  locations: SyncLocations,
  update: Partial<SyncState>
): Promise<void> {
  const existing = await loadState(locations);
  await writeState(locations, { ...existing, ...update });
}

export class EnvPlaceholderResolutionError extends Error {
  constructor(
    message: string,
    readonly fieldPath: readonly string[] = []
  ) {
    super(message);
    this.name = 'EnvPlaceholderResolutionError';
  }
}

export function applyOverridesToRuntimeConfig(
  config: Record<string, unknown>,
  overrides: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): void {
  const resolvedOverrides = resolveEnvPlaceholders(overrides, env);
  const merged = deepMerge(config, resolvedOverrides) as Record<string, unknown>;
  for (const [key, value] of Object.entries(merged)) {
    defineOwnValue(config, key, value);
  }
}

/**
 * `{file:path}` mirrors opencode's own placeholder: the file's trimmed contents. Unlike
 * opencode (which substitutes an empty string for a missing file) a missing or empty file is
 * an error here, so a credential never silently becomes empty. `~/` is the home directory.
 */
function readFilePlaceholder(
  ref: string,
  displayPath: string,
  fieldPath: readonly string[],
  env: NodeJS.ProcessEnv
): string {
  const home = env.HOME || os.homedir();
  const file = ref.startsWith('~/') ? path.join(home, ref.slice(2)) : ref;
  let content: string;
  try {
    content = readFileSync(file, 'utf8').trim();
  } catch {
    throw new EnvPlaceholderResolutionError(
      `Missing secret file "${ref}" required by local override "${displayPath}".`,
      fieldPath
    );
  }
  if (content.length === 0) {
    throw new EnvPlaceholderResolutionError(
      `Secret file "${ref}" required by local override "${displayPath}" is empty.`,
      fieldPath
    );
  }
  return content;
}

export function resolveEnvPlaceholders(
  value: unknown,
  env: NodeJS.ProcessEnv = process.env,
  fieldPath: readonly string[] = ['overrides']
): unknown {
  if (typeof value === 'string') {
    return value.replace(/\{(env|file):([^}]+)\}/g, (_match, kind: string, ref: string) => {
      const displayPath = formatFieldPath(fieldPath);
      if (kind === 'file') {
        return readFilePlaceholder(ref, displayPath, fieldPath, env);
      }
      const envVar = ref;
      const resolved = env[envVar];
      if (resolved === undefined) {
        throw new EnvPlaceholderResolutionError(
          `Missing environment variable "${envVar}" required by local override "${displayPath}".`,
          fieldPath
        );
      }
      if (resolved.length === 0) {
        throw new EnvPlaceholderResolutionError(
          `Environment variable "${envVar}" required by local override "${displayPath}" is empty.`,
          fieldPath
        );
      }
      return resolved;
    });
  }

  if (Array.isArray(value)) {
    return value.map((item, index) =>
      resolveEnvPlaceholders(item, env, [...fieldPath, `${index}`])
    );
  }

  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      const nestedPath = [...fieldPath, key];
      if (key === '__proto__') {
        throw new EnvPlaceholderResolutionError(
          `Unsafe local override field "${formatFieldPath(nestedPath)}" is not allowed.`,
          nestedPath
        );
      }
      defineOwnValue(result, key, resolveEnvPlaceholders(nestedValue, env, nestedPath));
    }
    return result;
  }

  return value;
}

/**
 * Blank `{env:…}` placeholders without throwing, using the same pattern as
 * {@link resolveEnvPlaceholders}. Used in v2 to store a secret-free copy of an
 * MCP server whose env var is missing (the server is also marked disabled).
 * Prototype keys are skipped so the result is safe to pass to domain editors.
 */
export function blankEnvPlaceholders(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/\{(?:env|file):([^}]+)\}/g, '');
  if (Array.isArray(value)) return value.map(blankEnvPlaceholders);
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      if (key === '__proto__') continue;
      defineOwnValue(result, key, blankEnvPlaceholders(nested));
    }
    return result;
  }
  return value;
}

export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : override) as T;
  }

  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(override as Record<string, unknown>)) {
    const currentValue = hasOwn(result, key) ? result[key] : undefined;
    const mergedValue =
      isPlainObject(value) && isPlainObject(currentValue) ? deepMerge(currentValue, value) : value;
    defineOwnValue(result, key, mergedValue);
  }
  return result as T;
}

function formatFieldPath(fieldPath: readonly string[]): string {
  let result = fieldPath[0] ?? '';
  for (const key of fieldPath.slice(1)) {
    if (/^(0|[1-9][0-9]*)$/u.test(key)) {
      result += `[${key}]`;
      continue;
    }
    result += /^[a-zA-Z_$][a-zA-Z0-9_$]*$/u.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
  }
  return result;
}

function defineOwnValue(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

export function stripOverrides(
  localConfig: Record<string, unknown>,
  overrides: Record<string, unknown>,
  baseConfig: Record<string, unknown> | null
): Record<string, unknown> {
  if (!isPlainObject(localConfig) || !isPlainObject(overrides)) {
    return localConfig;
  }

  const result: Record<string, unknown> = { ...localConfig };

  for (const [key, overrideValue] of Object.entries(overrides)) {
    const baseValue = baseConfig ? baseConfig[key] : undefined;
    const currentValue = result[key];

    if (isPlainObject(overrideValue) && isPlainObject(currentValue)) {
      const stripped = stripOverrides(
        currentValue as Record<string, unknown>,
        overrideValue as Record<string, unknown>,
        isPlainObject(baseValue) ? (baseValue as Record<string, unknown>) : null
      );
      if (Object.keys(stripped).length === 0 && !baseValue) {
        delete result[key];
      } else {
        result[key] = stripped;
      }
      continue;
    }

    if (currentValue === undefined || baseValue === undefined) {
      delete result[key];
    } else {
      result[key] = baseValue;
    }
  }

  return result;
}

export function parseJsonc<T>(content: string): T {
  let output = '';
  let inString = false;
  let inSingleLine = false;
  let inMultiLine = false;
  let escapeNext = false;

  for (let i = 0; i < content.length; i += 1) {
    const current = content[i];
    const next = content[i + 1];

    if (inSingleLine) {
      if (current === '\n') {
        inSingleLine = false;
        output += current;
      }
      continue;
    }

    if (inMultiLine) {
      if (current === '*' && next === '/') {
        inMultiLine = false;
        i += 1;
      }
      continue;
    }

    if (inString) {
      output += current;
      if (escapeNext) {
        escapeNext = false;
        continue;
      }
      if (current === '\\') {
        escapeNext = true;
        continue;
      }
      if (current === '"') {
        inString = false;
      }
      continue;
    }

    if (current === '"') {
      inString = true;
      output += current;
      continue;
    }

    if (current === '/' && next === '/') {
      inSingleLine = true;
      i += 1;
      continue;
    }

    if (current === '/' && next === '*') {
      inMultiLine = true;
      i += 1;
      continue;
    }

    if (current === ',') {
      let nextIndex = i + 1;
      while (nextIndex < content.length && /\s/.test(content[nextIndex])) {
        nextIndex += 1;
      }
      const nextChar = content[nextIndex];
      if (nextChar === '}' || nextChar === ']') {
        continue;
      }
    }

    output += current;
  }

  return JSON.parse(output) as T;
}

export async function writeJsonFile(
  filePath: string,
  data: unknown,
  options: { jsonc: boolean; mode?: number } = { jsonc: false }
): Promise<void> {
  const json = JSON.stringify(data, null, 2);
  const content = options.jsonc ? `// Generated by opencode-synced\n${json}\n` : `${json}\n`;
  if (options.mode === undefined) {
    await fs.writeFile(filePath, content, 'utf8');
  } else {
    await fs.writeFile(filePath, content, { encoding: 'utf8', mode: options.mode });
  }
  if (options.mode !== undefined) {
    await chmodIfExists(filePath, options.mode);
  }
}

export function hasOwn(target: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(target, key);
}
