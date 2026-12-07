import { parseJsonc } from './config.js';

export type SettingType = 'boolean' | 'number';

export interface SettingDefinition {
  /** Dotted path inside opencode-synced.jsonc, e.g. `autoSync.enabled`. */
  key: string;
  label: string;
  description: string;
  type: SettingType;
  group: 'Sync' | 'Auto sync' | 'Secrets' | 'Extras';
  default: boolean | number;
  min?: number;
}

/** Everything a user can toggle from the settings menu. Secrets-related keys are flagged. */
export const SETTINGS: readonly SettingDefinition[] = [
  { key: 'includeModelFavorites', label: 'Model favorites', description: 'Sync favorite and recent models.', type: 'boolean', group: 'Sync', default: false },
  { key: 'includeOpencodeSkills', label: 'Skills', description: 'Sync ~/.config/opencode/skills. Skills load lazily (name + description only), so this does not bloat context.', type: 'boolean', group: 'Sync', default: false },
  { key: 'includeAgentsDir', label: 'Home ~/.agents', description: 'Sync the ~/.agents directory.', type: 'boolean', group: 'Sync', default: false },
  { key: 'openChamber.enabled', label: 'OpenChamber preferences', description: 'Sync OpenChamber UI preferences.', type: 'boolean', group: 'Sync', default: false },
  { key: 'openChamber.extensions', label: 'OpenChamber extensions', description: 'Also sync which OpenChamber extensions are installed (git origin and approved grants). Missing ones are cloned on pull.', type: 'boolean', group: 'Sync', default: false },
  { key: 'autoSync.enabled', label: 'Auto sync on a timer', description: 'Pull/push periodically instead of only at startup.', type: 'boolean', group: 'Auto sync', default: false },
  { key: 'autoSync.pull', label: 'Auto pull', description: 'Apply remote changes automatically.', type: 'boolean', group: 'Auto sync', default: true },
  { key: 'autoSync.push', label: 'Auto push', description: 'Commit and push local changes automatically.', type: 'boolean', group: 'Auto sync', default: true },
  { key: 'autoSync.intervalSec', label: 'Interval (seconds)', description: 'Seconds between auto-sync passes (minimum 30).', type: 'number', group: 'Auto sync', default: 300, min: 30 },
  { key: 'pushGuard', label: 'Secret push guard', description: 'Refuse to push when a known secret value or token pattern is found in the files being synced. Keep on.', type: 'boolean', group: 'Secrets', default: true },
  { key: 'includeSecrets', label: 'Secrets (private repo only)', description: 'Master switch for syncing credentials. Keep off unless the repo is private and you accept the risk.', type: 'boolean', group: 'Secrets', default: false },
  { key: 'includeMcpSecrets', label: 'MCP secrets', description: 'Requires Secrets. Commit MCP header secrets instead of scrubbing them to local overrides.', type: 'boolean', group: 'Secrets', default: false },
  { key: 'includeSessions', label: 'Sessions', description: 'Requires Secrets. Sync opencode session history.', type: 'boolean', group: 'Secrets', default: false },
  { key: 'includePromptStash', label: 'Prompt stash/history', description: 'Requires Secrets. Sync stashed prompts and prompt history.', type: 'boolean', group: 'Secrets', default: false },
];

type JsonObject = Record<string, unknown>;

export function findSetting(key: string): SettingDefinition {
  const found = SETTINGS.find((s) => s.key === key);
  if (!found) throw new Error(`Unknown setting: ${key}`);
  return found;
}

export function coerceSettingValue(def: SettingDefinition, raw: unknown): boolean | number {
  if (def.type === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    if (raw === 'true' || raw === 'on' || raw === '1') return true;
    if (raw === 'false' || raw === 'off' || raw === '0') return false;
    throw new Error(`${def.key} expects a boolean, got ${JSON.stringify(raw)}`);
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) throw new Error(`${def.key} expects a number, got ${JSON.stringify(raw)}`);
  if (def.min !== undefined && num < def.min) throw new Error(`${def.key} must be >= ${def.min}`);
  return Math.floor(num);
}

function getPath(obj: JsonObject, key: string): unknown {
  let cur: unknown = obj;
  for (const part of key.split('.')) {
    if (typeof cur !== 'object' || cur === null) return undefined;
    cur = (cur as JsonObject)[part];
  }
  return cur;
}

export interface SettingState extends SettingDefinition {
  value: boolean | number;
  isDefault: boolean;
}

export function readSettings(content: string): SettingState[] {
  const parsed = (content.trim() ? parseJsonc<JsonObject>(content) : {}) ?? {};
  return SETTINGS.map((def) => {
    const raw = getPath(parsed, def.key);
    const present = raw !== undefined;
    return { ...def, value: present ? (raw as boolean | number) : def.default, isDefault: !present };
  });
}

function setTopLevel(content: string, key: string, literal: string): string {
  const re = new RegExp(`("${key}"\\s*:\\s*)([^,\\n}]+?)(\\s*[,\\n}])`);
  if (re.test(content)) return content.replace(re, `$1${literal}$3`);
  return insertProperty(content, `"${key}": ${literal}`);
}

function insertProperty(content: string, property: string): string {
  const open = content.indexOf('{');
  if (open === -1) return `{\n  ${property}\n}\n`;
  const rest = content.slice(open + 1);
  const hasMembers = /"[^"]+"\s*:/.test(rest);
  return `${content.slice(0, open + 1)}\n  ${property}${hasMembers ? ',' : ''}${rest}`;
}

/**
 * Set one setting while keeping the user's comments. Top-level keys are replaced in
 * place; `autoSync.*` / `openChamber.*` rewrite their (flat) object.
 */
export function applySetting(content: string, key: string, value: unknown): string {
  const def = findSetting(key);
  const coerced = coerceSettingValue(def, value);
  const dot = key.indexOf('.');
  if (dot === -1) return setTopLevel(content, key, JSON.stringify(coerced));

  const parentKey = key.slice(0, dot);
  const childKey = key.slice(dot + 1);
  const parsed = (content.trim() ? parseJsonc<JsonObject>(content) : {}) ?? {};
  const existing = (parsed[parentKey] as JsonObject | undefined) ?? {};
  const merged = JSON.stringify({ ...existing, [childKey]: coerced });
  const re = new RegExp(`"${parentKey}"\\s*:\\s*\\{[^}]*\\}`);
  if (re.test(content)) return content.replace(re, `"${parentKey}": ${merged}`);
  return insertProperty(content, `"${parentKey}": ${merged}`);
}

/** Warn about combinations that silently do nothing. */
export function validateSettings(states: SettingState[]): string[] {
  const value = (key: string) => states.find((s) => s.key === key)?.value;
  const warnings: string[] = [];
  if (value('pushGuard') === false) {
    warnings.push('pushGuard is off: a push no longer checks for secret values or token patterns.');
  }
  if (!value('includeSecrets')) {
    for (const key of ['includeMcpSecrets', 'includeSessions', 'includePromptStash']) {
      if (value(key)) warnings.push(`${key} is on but has no effect while includeSecrets is off.`);
    }
  }
  return warnings;
}

/** Deep-merge a patch into the overrides document; `null` deletes a key. */
export function mergeOverrides(current: JsonObject, patch: JsonObject): JsonObject {
  const result: JsonObject = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete result[key];
    } else if (
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof result[key] === 'object' &&
      result[key] !== null &&
      !Array.isArray(result[key])
    ) {
      result[key] = mergeOverrides(result[key] as JsonObject, value as JsonObject);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * opencode.json may nest servers as `mcp.servers.<name>`, while the v2 `mcp` domain is
 * keyed by server name directly. Unwrap the `servers` wrapper so a layout-correct
 * override does not make v2 reject a server literally named "servers".
 */
export function normalizeMcpOverrides<T extends JsonObject>(overrides: T): T {
  const mcp = overrides.mcp;
  if (
    typeof mcp === 'object' &&
    mcp !== null &&
    !Array.isArray(mcp) &&
    !('type' in mcp) &&
    typeof (mcp as JsonObject).servers === 'object' &&
    (mcp as JsonObject).servers !== null
  ) {
    return { ...overrides, mcp: (mcp as JsonObject).servers };
  }
  return overrides;
}
