import fs from 'node:fs/promises';
import path from 'node:path';

import {
  canCommitMcpSecrets,
  loadOverrides,
  loadSyncConfig,
  type NormalizedSyncConfig,
  parseJsonc,
} from './config.js';
import { SyncConfigMissingError } from './errors.js';
import { collectInfisicalKnownValues } from './infisical.js';
import { extractMcpSecrets } from './mcp-secrets.js';
import { buildSyncPlan, resolveRepoRoot, resolveSyncLocations, type SyncLocations } from './paths.js';
import {
  formatScanReport,
  isPlaceholder,
  looksLikeSecretValue,
  type ScanReport,
  scanContent,
  scanPaths,
  TOKEN_PATTERNS,
} from './secret-scan.js';

const SENSITIVE_KEY = /secret|token|passw|api[_-]?key|authorization|credential|private[_-]?key|client[_-]?id/i;

function collectOverrideValues(node: unknown, keyHint: string, out: string[]): void {
  if (typeof node === 'string') {
    if (isPlaceholder(node)) return;
    const hit =
      TOKEN_PATTERNS.some((p) => p.re.test(node)) ||
      (SENSITIVE_KEY.test(keyHint) && looksLikeSecretValue(node, 12));
    if (hit) out.push(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectOverrideValues(item, keyHint, out);
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      collectOverrideValues(value, key, out);
    }
  }
}

/**
 * Every value that must never reach git: secrets rendered from Infisical, the machine identity,
 * and secret-looking literals in the local (never synced) overrides file.
 */
export async function collectKnownSecretValues(locations: SyncLocations): Promise<string[]> {
  const values = await collectInfisicalKnownValues();
  try {
    const overrides = await loadOverrides(locations);
    if (overrides) collectOverrideValues(overrides, '', values);
  } catch {
    // unreadable overrides never block a scan
  }
  return values;
}

/** Scan the sync repo working tree: what would be committed and pushed. */
export async function scanSyncRepo(
  repoRoot: string,
  locations: SyncLocations
): Promise<ScanReport> {
  const knownValues = await collectKnownSecretValues(locations);
  return await scanPaths([repoRoot], repoRoot, { knownValues });
}

/**
 * Dry-run of the guard: scan the local files a push would copy, after the same MCP-secret
 * scrubbing a push applies. Shows what would be blocked without touching the repo.
 */
export async function scanLocalSources(
  config: NormalizedSyncConfig,
  locations: SyncLocations
): Promise<ScanReport> {
  const repoRoot = resolveRepoRoot(config, locations);
  const plan = buildSyncPlan(config, locations, repoRoot);
  const knownValues = await collectKnownSecretValues(locations);
  const report: ScanReport = { filesScanned: 0, findings: [] };
  const allowMcpSecrets = canCommitMcpSecrets(config);
  const known = [...knownValues];

  for (const item of plan.items) {
    if (!(await fs.stat(item.localPath).catch(() => null))) continue;
    if (item.isConfigFile && item.type === 'file') {
      const content = await fs.readFile(item.localPath, 'utf8');
      let text = content;
      try {
        const parsed = parseJsonc<Record<string, unknown>>(content);
        text = JSON.stringify(allowMcpSecrets ? parsed : extractMcpSecrets(parsed).sanitizedConfig, null, 2);
      } catch {
        // scan the raw text when it does not parse
      }
      report.filesScanned += 1;
      report.findings.push(
        ...scanContent(text, path.relative(locations.configRoot, item.localPath), { knownValues: known, codeLike: true })
      );
      continue;
    }
    const sub = await scanPaths([item.localPath], locations.configRoot, { knownValues });
    report.filesScanned += sub.filesScanned;
    report.findings.push(...sub.findings);
  }
  return report;
}

/** `scan` command: report-only, exits clean even with findings (the push guard is what blocks). */
export async function runScanCommand(
  locations: SyncLocations = resolveSyncLocations()
): Promise<string> {
  const config = await loadSyncConfig(locations);
  if (!config) throw new SyncConfigMissingError('opencode-synced is not configured yet (no opencode-synced.jsonc). Run init or link first.');
  const repoRoot = resolveRepoRoot(config, locations);
  const sections: string[] = [];

  const local = await scanLocalSources(config, locations);
  sections.push(
    local.findings.length
      ? formatScanReport(local, 'LOCAL FILES that a push would copy (after MCP scrubbing):')
      : `Local files that a push would copy: clean (${local.filesScanned} file(s) scanned).`
  );

  const repo = await fs.stat(repoRoot).catch(() => null);
  let repoFindings = 0;
  if (repo) {
    const synced = await scanSyncRepo(repoRoot, locations);
    repoFindings = synced.findings.length;
    sections.push(
      synced.findings.length
        ? formatScanReport(synced, `SYNC REPO working tree (${repoRoot}):`)
        : `Sync repo working tree: clean (${synced.filesScanned} file(s) scanned).`
    );
  } else {
    sections.push(`Sync repo not cloned yet (${repoRoot}); skipped.`);
  }

  sections.push(
    local.findings.length === 0 && repoFindings === 0
      ? 'RESULT: clean. A push is allowed.'
      : 'RESULT: secrets found. A push will be REFUSED until they are replaced with {env:...} / {file:...} placeholders.'
  );
  return sections.join('\n\n');
}
