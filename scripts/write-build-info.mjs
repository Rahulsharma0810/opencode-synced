#!/usr/bin/env node
// Writes dist/BUILD_INFO.json: git sha (+ dirty flag), build time and package version.
// Run as the last step of `bun run build`; `sync-cli doctor` compares it with the checkout HEAD.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const status = git('status', '--porcelain', '--', 'src', 'package.json', 'tsconfig.build.json');
const info = {
  sha: git('rev-parse', 'HEAD'),
  dirty: status === null ? false : status.length > 0,
  builtAt: new Date().toISOString(),
  version: pkg.version,
};
// Optional first argument: output dir (scripts/build.mjs stamps dist.next before swapping it in).
const outDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'dist');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'BUILD_INFO.json'), `${JSON.stringify(info, null, 2)}\n`);
console.log(`BUILD_INFO: ${info.sha ?? 'no-git'}${info.dirty ? ' (dirty)' : ''}`);
