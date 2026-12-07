import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { isPlainObject, pathExists } from './config.js';

/**
 * Syncs which OpenChamber extensions are installed, not the extension files.
 *
 * OpenChamber keeps `extensions.json` next to `preferences.json`. It lists absolute install paths, the
 * git origin of each, and the capability grants the user approved. Paths differ per machine, so the repo
 * holds a manifest keyed by extension id: `{ id, url, capabilityGrants?, capabilityScopes? }`.
 *
 * - push: local extensions with a git origin are merged into the manifest (union, local wins per id).
 *   Extensions without a git origin are skipped. Removals are not propagated.
 * - pull: manifest entries missing locally are cloned into `<extensions dir>/<id>` and registered with
 *   their grants. Extensions that already exist locally are never touched, so a pull never changes
 *   the grants or the code of something you already run.
 */

export interface OpenChamberExtensionsPlan {
  /** OpenChamber's `extensions.json`. */
  localPath: string;
  /** `config/openchamber/extensions.json` in the sync repo. */
  repoPath: string;
  /** Where missing extensions are cloned. */
  extensionsDir: string;
}

export interface ManifestEntry {
  id: string;
  url: string;
  capabilityGrants?: string[];
  capabilityScopes?: Record<string, unknown>;
}

export interface ExtensionsSyncReport {
  changed: boolean;
  added: string[];
  skipped: string[];
  failed: Array<{ id: string; reason: string }>;
}

interface LocalDocument {
  paths: string[];
  sources: Record<string, unknown>;
  gitOrigins: Record<string, unknown>;
  capabilityGrants: Record<string, unknown>;
  capabilityScopes: Record<string, unknown>;
  [key: string]: unknown;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const MAX_GIT_MS = 120_000;

function emptyReport(): ExtensionsSyncReport {
  return { changed: false, added: [], skipped: [], failed: [] };
}

function runGit(args: string[], cwd?: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn('git', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), MAX_GIT_MS);
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: 127, stdout: '' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: stdout.trim() });
    });
  });
}

function safeAssign<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function objectOf(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

async function readLocal(filePath: string): Promise<LocalDocument | null> {
  if (!(await pathExists(filePath))) return null;
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (!isPlainObject(parsed)) return null;
    return {
      ...parsed,
      paths: stringList(parsed.paths),
      sources: objectOf(parsed.sources),
      gitOrigins: objectOf(parsed.gitOrigins),
      capabilityGrants: objectOf(parsed.capabilityGrants),
      capabilityScopes: objectOf(parsed.capabilityScopes),
    };
  } catch {
    return null;
  }
}

async function readManifest(filePath: string): Promise<ManifestEntry[] | 'missing' | 'invalid'> {
  if (!(await pathExists(filePath))) return 'missing';
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (!isPlainObject(parsed) || !Array.isArray(parsed.extensions)) return 'invalid';
    const entries: ManifestEntry[] = [];
    for (const item of parsed.extensions) {
      if (!isPlainObject(item)) continue;
      const { id, url } = item;
      if (typeof id !== 'string' || !SAFE_ID.test(id)) continue;
      if (typeof url !== 'string' || !isCloneableUrl(url)) continue;
      const entry: ManifestEntry = { id, url };
      const grants = stringList(item.capabilityGrants);
      if (Array.isArray(item.capabilityGrants)) entry.capabilityGrants = grants;
      if (isPlainObject(item.capabilityScopes)) entry.capabilityScopes = item.capabilityScopes;
      entries.push(entry);
    }
    return entries;
  } catch {
    return 'invalid';
  }
}

/** https/ssh git URLs only: no `file:`, no local paths, no option-looking values. */
export function isCloneableUrl(url: string): boolean {
  if (url.startsWith('-')) return false;
  return /^(https:\/\/|ssh:\/\/|git@[\w.-]+:)/u.test(url);
}

function stripCredentials(url: string): string {
  return url.replace(/^(https:\/\/)[^/@]+@/u, '$1');
}

async function writeAtomically(filePath: string, content: string, mode: number): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temporary, content, { encoding: 'utf8', mode });
    await fs.chmod(temporary, mode);
    await fs.rename(temporary, filePath);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
}

async function originOf(
  doc: LocalDocument,
  extensionPath: string
): Promise<string | null> {
  const recorded = objectOf(doc.gitOrigins[extensionPath]).url;
  const url =
    typeof recorded === 'string' && recorded
      ? recorded
      : (await runGit(['remote', 'get-url', 'origin'], extensionPath)).stdout;
  if (!url) return null;
  const cleaned = stripCredentials(url);
  return isCloneableUrl(cleaned) ? cleaned : null;
}

function sameUrl(a: string, b: string): boolean {
  const norm = (value: string) => value.replace(/\.git$/u, '').replace(/\/$/u, '').toLowerCase();
  return norm(a) === norm(b);
}

/** Records local git-sourced extensions and their grants in the sync repo manifest. */
export async function pushOpenChamberExtensions(
  plan: OpenChamberExtensionsPlan
): Promise<ExtensionsSyncReport> {
  const report = emptyReport();
  const local = await readLocal(plan.localPath);
  if (!local) return report;
  const existing = await readManifest(plan.repoPath);
  if (existing === 'invalid') return report;

  const byId = new Map<string, ManifestEntry>(
    (existing === 'missing' ? [] : existing).map((entry) => [entry.id, entry])
  );
  const before = JSON.stringify([...byId.values()].sort((a, b) => a.id.localeCompare(b.id)));

  for (const extensionPath of local.paths) {
    const id = path.basename(extensionPath);
    if (!SAFE_ID.test(id)) continue;
    const url = await originOf(local, extensionPath);
    if (!url) {
      report.skipped.push(id);
      continue;
    }
    const entry: ManifestEntry = { id, url };
    const grants = local.capabilityGrants[id];
    if (Array.isArray(grants)) entry.capabilityGrants = stringList(grants);
    const scopes = local.capabilityScopes[id];
    if (isPlainObject(scopes)) entry.capabilityScopes = scopes;
    byId.set(id, entry);
  }

  const merged = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  if (JSON.stringify(merged) === before) return report;
  await writeAtomically(
    plan.repoPath,
    `${JSON.stringify({ version: 1, extensions: merged }, null, 2)}\n`,
    0o644
  );
  report.changed = true;
  return report;
}

/** Clones manifest extensions that are not installed here and registers them in `extensions.json`. */
export async function pullOpenChamberExtensions(
  plan: OpenChamberExtensionsPlan
): Promise<ExtensionsSyncReport> {
  const report = emptyReport();
  const manifest = await readManifest(plan.repoPath);
  if (manifest === 'missing' || manifest === 'invalid' || manifest.length === 0) return report;

  const local: LocalDocument = (await readLocal(plan.localPath)) ?? {
    paths: [],
    sources: {},
    gitOrigins: {},
    capabilityGrants: {},
    capabilityScopes: {},
  };

  const installedIds = new Set(local.paths.map((p) => path.basename(p)));
  const installedUrls: string[] = [];
  for (const p of local.paths) {
    const url = await originOf(local, p);
    if (url) installedUrls.push(url);
  }

  let changed = false;
  for (const entry of manifest) {
    if (
      installedIds.has(entry.id) ||
      installedUrls.some((url) => sameUrl(url, entry.url))
    ) {
      report.skipped.push(entry.id);
      continue;
    }

    const target = path.join(plan.extensionsDir, entry.id);
    if (await pathExists(target)) {
      report.failed.push({ id: entry.id, reason: 'target directory already exists' });
      continue;
    }
    await fs.mkdir(plan.extensionsDir, { recursive: true });
    const cloned = await runGit(['clone', '--depth', '1', '--', entry.url, target]);
    if (cloned.code !== 0) {
      await fs.rm(target, { recursive: true, force: true });
      report.failed.push({ id: entry.id, reason: `git clone failed (exit ${cloned.code})` });
      continue;
    }

    local.paths.push(target);
    safeAssign(local.sources, target, 'git');
    safeAssign(local.gitOrigins, target, { url: entry.url });
    if (entry.capabilityGrants) safeAssign(local.capabilityGrants, entry.id, entry.capabilityGrants);
    if (entry.capabilityScopes) safeAssign(local.capabilityScopes, entry.id, entry.capabilityScopes);
    report.added.push(entry.id);
    changed = true;
  }

  if (!changed) return report;

  if (await pathExists(plan.localPath)) {
    const backupPath = `${plan.localPath}.pre-opencode-synced`;
    if (!(await pathExists(backupPath))) await fs.copyFile(plan.localPath, backupPath);
  }
  await writeAtomically(plan.localPath, `${JSON.stringify(local, null, 2)}\n`, 0o644);
  report.changed = true;
  return report;
}
