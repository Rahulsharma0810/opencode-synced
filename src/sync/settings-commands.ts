import fs from 'node:fs/promises';
import path from 'node:path';

import type { SyncLocations } from './paths.js';
import {
  applySetting,
  mergeOverrides,
  readSettings,
  validateSettings,
} from './settings.js';
import { parseJsonc } from './config.js';

interface SettingsArgs {
  command: 'settings' | 'set-setting' | 'overrides' | 'set-overrides';
  key?: string;
  value?: string | number | boolean;
  patch?: string;
}

const OVERRIDES_HEADER = '// Machine-local overrides (never synced).\n';

async function readFileOrEmpty(file: string): Promise<string> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return '';
  }
}

export async function readSettingsDocument(locations: SyncLocations) {
  const content = await readFileOrEmpty(locations.syncConfigPath);
  const states = readSettings(content);
  return { states, warnings: validateSettings(states) };
}

export async function writeSetting(
  locations: SyncLocations,
  key: string,
  value: unknown
): Promise<void> {
  const content = await readFileOrEmpty(locations.syncConfigPath);
  const next = applySetting(content, key, value);
  parseJsonc(next); // never write a file we cannot read back
  await fs.mkdir(path.dirname(locations.syncConfigPath), { recursive: true });
  await fs.writeFile(locations.syncConfigPath, next, 'utf8');
}

export async function readOverrides(locations: SyncLocations): Promise<string> {
  return await readFileOrEmpty(locations.overridesPath);
}

export async function writeOverrides(locations: SyncLocations, document: string): Promise<void> {
  const parsed = document.trim() ? parseJsonc<Record<string, unknown>>(document) : {};
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Overrides must be a JSON object.');
  }
  await fs.mkdir(path.dirname(locations.overridesPath), { recursive: true });
  await fs.writeFile(locations.overridesPath, document, { encoding: 'utf8', mode: 0o600 });
  await fs.chmod(locations.overridesPath, 0o600);
}

function formatSettings(states: ReturnType<typeof readSettings>, warnings: string[]): string {
  const lines: string[] = [];
  let group = '';
  for (const s of states) {
    if (s.group !== group) {
      group = s.group;
      lines.push(`\n[${group}]`);
    }
    const mark = s.type === 'boolean' ? (s.value ? '[x]' : '[ ]') : `[${s.value}]`;
    lines.push(`${mark} ${s.key}${s.isDefault ? ' (default)' : ''} - ${s.label}: ${s.description}`);
  }
  if (warnings.length > 0) lines.push('', ...warnings.map((w) => `warning: ${w}`));
  lines.push('', 'Change with: command=set-setting key=<key> value=<value>. Restart opencode to apply.');
  return lines.join('\n').trimStart();
}

/** Redact header/token-looking values so the overrides view is safe to show in chat. */
export function redactOverrides(document: string): string {
  return document.replace(
    /("(?:authorization|[\w-]*(?:secret|token|key|password)[\w-]*)"\s*:\s*")[^"]+(")/gi,
    '$1***$2'
  );
}

export async function runSettingsCommand(
  locations: SyncLocations,
  args: SettingsArgs
): Promise<string> {
  if (args.command === 'settings') {
    const { states, warnings } = await readSettingsDocument(locations);
    return formatSettings(states, warnings);
  }
  if (args.command === 'set-setting') {
    if (!args.key || args.value === undefined) return 'set-setting needs key and value.';
    await writeSetting(locations, args.key, args.value);
    const { states, warnings } = await readSettingsDocument(locations);
    const now = states.find((s) => s.key === args.key);
    return [`Set ${args.key} = ${String(now?.value)}. Restart opencode to apply.`, ...warnings].join('\n');
  }
  if (args.command === 'overrides') {
    const content = await readOverrides(locations);
    return content ? redactOverrides(content) : '(no overrides file)';
  }
  if (!args.patch) return 'set-overrides needs patch (JSON object).';
  let patch: Record<string, unknown>;
  try {
    patch = JSON.parse(args.patch) as Record<string, unknown>;
  } catch {
    return 'patch is not valid JSON.';
  }
  const current = await readOverrides(locations);
  const parsed = current.trim() ? parseJsonc<Record<string, unknown>>(current) : {};
  const merged = mergeOverrides(parsed, patch);
  await writeOverrides(locations, `${OVERRIDES_HEADER}${JSON.stringify(merged, null, 2)}\n`);
  return `Overrides updated (${Object.keys(merged).join(', ') || 'empty'}). Restart opencode to apply.`;
}
