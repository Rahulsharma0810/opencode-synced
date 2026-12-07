#!/usr/bin/env node
// Build dist/ without ever leaving it half-written.
//   1. compile into dist.next (tsc from node_modules, else fetched on demand),
//   2. copy src/command, stamp BUILD_INFO.json,
//   3. only then replace dist.
// A failed compile (missing tsc, type error) leaves the previous dist untouched.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const next = path.join(root, 'dist.next');
const dist = path.join(root, 'dist');
const localTsc = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
const underBun = Boolean(process.versions.bun) || /(^|\/)bun$/.test(process.env.npm_execpath ?? '');

const tscArgs = ['-p', 'tsconfig.build.json', '--outDir', next];
const candidates = [];
if (fs.existsSync(localTsc)) candidates.push([localTsc, tscArgs]);
// typescript is a devDependency; `bunx tsc` would fetch the unrelated "tsc" package, so name it.
if (underBun) candidates.push([process.versions.bun ? process.execPath : 'bun', ['x', '--package', 'typescript', 'tsc', ...tscArgs]]);
candidates.push(['npx', ['--yes', '--package', 'typescript', 'tsc', ...tscArgs]]);

fs.rmSync(next, { recursive: true, force: true });
let compiled = false;
for (const [cmd, args] of candidates) {
  const result = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
  if (result.error && result.error.code === 'ENOENT') continue; // runner not installed, try the next
  if (result.status === 0) {
    compiled = true;
    break;
  }
  console.error(`build: ${cmd} exited ${result.status}; dist left untouched`);
  fs.rmSync(next, { recursive: true, force: true });
  process.exit(result.status ?? 1);
}
if (!compiled) {
  console.error('build: no TypeScript compiler found (run `bun install`, or install bun/npx); dist left untouched');
  process.exit(1);
}

fs.cpSync(path.join(root, 'src', 'command'), path.join(next, 'command'), { recursive: true });
execFileSync(process.execPath, [path.join(root, 'scripts', 'write-build-info.mjs'), next], { cwd: root, stdio: 'inherit' });

fs.rmSync(dist, { recursive: true, force: true });
fs.renameSync(next, dist);
console.log('build: dist updated');
