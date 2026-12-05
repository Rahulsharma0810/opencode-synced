import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Secret scanner used by the push guard and the `scan` command.
 *
 * Hard rule: findings carry a file, a line, a rule name and a length. They NEVER carry the
 * matched text, so a report is safe to show in chat, logs and CI output.
 */

export interface SecretFinding {
  file: string;
  line: number;
  rule: string;
  length: number;
}

export interface ScanReport {
  filesScanned: number;
  findings: SecretFinding[];
}

export interface ScanOptions {
  /** Exact secret values that must never appear (rendered Infisical secrets, overrides, identity). */
  knownValues?: Iterable<string>;
  maxFileBytes?: number;
}

/** A line containing this marker is skipped (documented false-positive escape hatch). */
export const ALLOW_MARKER = 'opencode-synced:allow-secret';

const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const MIN_KNOWN_VALUE_LENGTH = 8;

const SKIP_DIRS = new Set(['.git', 'node_modules', '.hg', '.svn']);
const SKIP_FILE_NAMES = new Set([
  'package-lock.json',
  'bun.lock',
  'bun.lockb',
  'yarn.lock',
  'pnpm-lock.yaml',
  '.skill-lock.json',
  'skills-lock.json',
]);
const SKIP_FILE_SUFFIXES = ['.min.js', '.lock', '.map'];
/** Extensions where bare high-entropy tokens are meaningful (config, env, scripts). */
const CODE_LIKE_EXTENSIONS = new Set([
  '.json',
  '.jsonc',
  '.env',
  '.sh',
  '.zsh',
  '.bash',
  '.toml',
  '.yaml',
  '.yml',
  '.ini',
  '.conf',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.py',
  '.plist',
  '',
]);

interface TokenPattern {
  name: string;
  re: RegExp;
}

/** Well-known token shapes. Order does not matter; each match is one finding. */
export const TOKEN_PATTERNS: readonly TokenPattern[] = [
  { name: 'cloudflare-access-secret', re: /cfast_[A-Za-z0-9_-]{8,}/ },
  { name: 'mcphub-token', re: /mcphub_[A-Za-z0-9_-]{8,}/ },
  { name: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/ },
  { name: 'api-key-sk', re: /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{20,}/ },
  { name: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { name: 'private-key-block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'bearer-literal', re: /\bBearer\s+(?!\{)(?!<)(?!\*)[A-Za-z0-9._~+/=-]{20,}/ },
  { name: 'infisical-token', re: /\bst\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]{16,}/ },
];

const SENSITIVE_ASSIGNMENT =
  /(?:^|[\s"'`,{(])([A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|api[_-]?key|apikey|authorization|credential|private[_-]?key|access[_-]?key|client[_-]?id)[A-Za-z0-9_.-]*)["'`]?\s*[:=]\s*["'`]?((?:Bearer\s+)?[^\s"'`,}]+)/gi;

const HIGH_ENTROPY_TOKEN = /(?:^|["'`=:\s])([A-Za-z0-9+/_-]{40,}={0,2})(?=["'`\s,;)]|$)/g;

export function shannonEntropy(value: string): number {
  if (!value) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function isPlaceholder(value: string): boolean {
  const v = value.trim();
  return (
    v.includes('{env:') ||
    v.includes('{file:') ||
    v.startsWith('$') ||
    v.startsWith('<') ||
    v.startsWith('*') ||
    v.startsWith('%') ||
    v.includes('${') ||
    v.includes('process.env') ||
    v.includes('{{')
  );
}

function looksLikePath(value: string): boolean {
  return (
    value.startsWith('/') ||
    value.startsWith('~') ||
    value.startsWith('./') ||
    value.startsWith('../') ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.includes('://')
  );
}

/** True when `value` (the right-hand side of a sensitive-looking key) looks like a real credential. */
export function looksLikeSecretValue(raw: string, minLength = 16): boolean {
  const value = raw.replace(/^Bearer\s+/i, '');
  if (value.length < minLength) return false;
  if (isPlaceholder(value) || looksLikePath(value)) return false;
  if (/[{}()[\]\s]/.test(value)) return false;
  if (shannonEntropy(value) < 3.2) return false;
  // `config.cfAccessClientSecret`, `process.env.X`, `some_function_name`: code, not credentials.
  if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/.test(value)) return false;
  const hasDigit = /\d/.test(value);
  const hasMixedCase = /[a-z]/.test(value) && /[A-Z]/.test(value);
  if (hasDigit) return true;
  return hasMixedCase && shannonEntropy(value) >= 4.0;
}

function isTextFileCandidate(file: string): boolean {
  const base = path.basename(file);
  if (SKIP_FILE_NAMES.has(base)) return false;
  return !SKIP_FILE_SUFFIXES.some((suffix) => base.endsWith(suffix));
}

function isBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, 8192);
  return sample.includes(0);
}

export function normalizeKnownValues(values: Iterable<string> | undefined): string[] {
  const out = new Set<string>();
  for (const raw of values ?? []) {
    const value = String(raw).trim();
    if (value.length >= MIN_KNOWN_VALUE_LENGTH) out.add(value);
    const stripped = value.replace(/^Bearer\s+/i, '');
    if (stripped.length >= MIN_KNOWN_VALUE_LENGTH) out.add(stripped);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** Scan one text blob. Pure: returns findings without echoing any matched text. */
export function scanContent(
  content: string,
  file: string,
  options: { knownValues?: string[]; codeLike?: boolean } = {}
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const known = options.knownValues ?? [];
  const codeLike = options.codeLike ?? CODE_LIKE_EXTENSIONS.has(path.extname(file).toLowerCase());
  const lines = content.split('\n');

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.includes(ALLOW_MARKER)) continue;
    const lineNo = index + 1;
    const seen = new Set<string>();
    const push = (rule: string, length: number) => {
      const key = `${rule}:${length}`;
      if (seen.has(key)) return;
      seen.add(key);
      findings.push({ file, line: lineNo, rule, length });
    };

    for (const value of known) {
      if (line.includes(value)) push('known-secret-value', value.length);
    }

    for (const pattern of TOKEN_PATTERNS) {
      const match = pattern.re.exec(line);
      if (match) push(pattern.name, match[0].length);
    }

    SENSITIVE_ASSIGNMENT.lastIndex = 0;
    let assign = SENSITIVE_ASSIGNMENT.exec(line);
    while (assign) {
      const key = assign[1];
      const value = assign[2];
      const minLength = /client[_-]?id/i.test(key) && !/secret|token/i.test(key) ? 24 : 16;
      if (looksLikeSecretValue(value, minLength)) push('secret-assignment', value.length);
      assign = SENSITIVE_ASSIGNMENT.exec(line);
    }

    if (codeLike) {
      HIGH_ENTROPY_TOKEN.lastIndex = 0;
      let token = HIGH_ENTROPY_TOKEN.exec(line);
      while (token) {
        const value = token[1];
        if (
          !isPlaceholder(value) &&
          !looksLikePath(value) &&
          /\d/.test(value) &&
          /[a-z]/.test(value) &&
          /[A-Z]/.test(value) &&
          shannonEntropy(value) >= 4.3
        ) {
          push('high-entropy-token', value.length);
        }
        token = HIGH_ENTROPY_TOKEN.exec(line);
      }
    }
  }
  return findings;
}

async function* walk(root: string): AsyncGenerator<string> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      yield* walk(full);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

export async function scanFile(
  file: string,
  displayName: string,
  options: ScanOptions & { knownValuesNormalized?: string[] } = {}
): Promise<{ scanned: boolean; findings: SecretFinding[] }> {
  if (!isTextFileCandidate(file)) return { scanned: false, findings: [] };
  let stat: import('node:fs').Stats;
  try {
    stat = await fs.stat(file);
  } catch {
    return { scanned: false, findings: [] };
  }
  if (!stat.isFile() || stat.size > (options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES)) {
    return { scanned: false, findings: [] };
  }
  const buffer = await fs.readFile(file);
  if (isBinary(buffer)) return { scanned: false, findings: [] };
  const known = options.knownValuesNormalized ?? normalizeKnownValues(options.knownValues);
  return {
    scanned: true,
    findings: scanContent(buffer.toString('utf8'), displayName, { knownValues: known }),
  };
}

/** Scan files and directories (recursively). Display names are relative to `baseDir`. */
export async function scanPaths(
  targets: string[],
  baseDir: string,
  options: ScanOptions = {}
): Promise<ScanReport> {
  const knownValuesNormalized = normalizeKnownValues(options.knownValues);
  const report: ScanReport = { filesScanned: 0, findings: [] };
  const visit = async (file: string) => {
    const display = path.relative(baseDir, file) || path.basename(file);
    const result = await scanFile(file, display, { ...options, knownValuesNormalized });
    if (result.scanned) report.filesScanned += 1;
    report.findings.push(...result.findings);
  };
  for (const target of targets) {
    let stat: import('node:fs').Stats;
    try {
      stat = await fs.stat(target);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      for await (const file of walk(target)) await visit(file);
    } else if (stat.isFile()) {
      await visit(target);
    }
  }
  return report;
}

export function formatScanReport(report: ScanReport, header: string): string {
  const lines = [header];
  const byFile = new Map<string, SecretFinding[]>();
  for (const finding of report.findings) {
    const list = byFile.get(finding.file) ?? [];
    list.push(finding);
    byFile.set(finding.file, list);
  }
  for (const [file, findings] of byFile) {
    for (const f of findings.slice(0, 20)) {
      lines.push(`  ${file}:${f.line}  ${f.rule} (length ${f.length})`);
    }
    if (findings.length > 20) lines.push(`  ${file}: ...and ${findings.length - 20} more`);
  }
  lines.push(
    `Scanned ${report.filesScanned} file(s), ${report.findings.length} finding(s). Matched text is never printed.`
  );
  return lines.join('\n');
}
