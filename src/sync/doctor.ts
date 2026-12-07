import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface BuildInfo {
  sha: string | null;
  dirty: boolean;
  builtAt: string;
  version: string;
}

export interface DoctorReport {
  ok: boolean;
  root: string;
  build: BuildInfo | null;
  headSha: string | null;
  headDirty: boolean | null;
  issues: string[];
  warnings: string[];
  checkedFiles: number;
}

const IMPORT_RE =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+)\1/g;

function walk(dir: string, ext: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, ext, out);
    else if (entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/** Default package root: dist/sync/doctor.js -> package root. */
export function defaultPackageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

export function readBuildInfo(root: string): BuildInfo | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'dist', 'BUILD_INFO.json'), 'utf8')) as BuildInfo;
  } catch {
    return null;
  }
}

/** Returns relative imports in dist JS files that do not resolve to a file. */
export function findBrokenImports(distDir: string): { broken: string[]; checked: number } {
  const files = walk(distDir, '.js');
  const broken: string[] = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(IMPORT_RE)) {
      const spec = match[2];
      const target = path.resolve(path.dirname(file), spec);
      const candidates = [target, `${target}.js`, path.join(target, 'index.js')];
      if (!candidates.some((c) => fs.existsSync(c) && fs.statSync(c).isFile())) {
        broken.push(`${path.relative(distDir, file)} -> ${spec}`);
      }
    }
  }
  return { broken, checked: files.length };
}

/** Non-test src/**\/*.ts files without a dist/**\/*.js counterpart. */
export function findMissingDistFiles(root: string): string[] {
  const srcDir = path.join(root, 'src');
  if (!fs.existsSync(srcDir)) return [];
  const missing: string[] = [];
  for (const file of walk(srcDir, '.ts')) {
    if (file.endsWith('.test.ts') || file.endsWith('.d.ts')) continue;
    const rel = path.relative(srcDir, file).replace(/\.ts$/, '.js');
    if (!fs.existsSync(path.join(root, 'dist', rel))) missing.push(rel);
  }
  return missing;
}

export function runDoctorChecks(root: string = defaultPackageRoot()): DoctorReport {
  const issues: string[] = [];
  const warnings: string[] = [];
  const distDir = path.join(root, 'dist');

  if (!fs.existsSync(distDir)) {
    return {
      ok: false,
      root,
      build: null,
      headSha: null,
      headDirty: null,
      issues: ['dist/ is missing: run the build'],
      warnings,
      checkedFiles: 0,
    };
  }

  const build = readBuildInfo(root);
  const isGit = git(root, ['rev-parse', '--is-inside-work-tree']) === 'true';
  const headSha = isGit ? git(root, ['rev-parse', 'HEAD']) : null;
  const status = isGit ? git(root, ['status', '--porcelain', '--', 'src', 'package.json', 'tsconfig.build.json']) : null;
  const headDirty = status === null ? null : status.length > 0;

  if (!build) {
    issues.push('dist/BUILD_INFO.json missing: dist was not produced by the stamped build');
  } else {
    if (headSha && build.sha !== headSha) {
      issues.push(`build sha ${build.sha ?? 'unknown'} != checkout HEAD ${headSha}: rebuild`);
    }
    if (build.dirty) warnings.push('build was made from a dirty working tree');
  }
  if (!isGit) warnings.push('not a git checkout: cannot compare build sha with HEAD');
  if (headDirty) warnings.push('checkout has uncommitted changes under src/ or package.json');

  const { broken, checked } = findBrokenImports(distDir);
  for (const item of broken) issues.push(`unresolved import in dist: ${item}`);

  for (const rel of findMissingDistFiles(root)) issues.push(`src file has no dist output: ${rel}`);

  return { ok: issues.length === 0, root, build, headSha, headDirty, issues, warnings, checkedFiles: checked };
}

export function formatDoctorReport(report: DoctorReport): string {
  const short = (s: string | null | undefined) => (s ? s.slice(0, 7) : 'n/a');
  const lines = [
    `opencode-synced doctor: ${report.ok ? 'OK' : 'PROBLEMS FOUND'}`,
    `root: ${report.root}`,
    `build: sha ${short(report.build?.sha)}${report.build?.dirty ? ' (dirty)' : ''} at ${report.build?.builtAt ?? 'n/a'} (v${report.build?.version ?? 'n/a'})`,
    `checkout HEAD: ${short(report.headSha)}`,
    `dist js files scanned: ${report.checkedFiles}`,
  ];
  for (const issue of report.issues) lines.push(`ISSUE: ${issue}`);
  for (const warning of report.warnings) lines.push(`warn: ${warning}`);
  lines.push(`RESULT: ${report.ok ? 'ok' : 'doctor found problems'}`);
  return lines.join('\n');
}

export function runDoctor(root?: string): string {
  return formatDoctorReport(runDoctorChecks(root));
}
