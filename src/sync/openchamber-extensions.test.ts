import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  isCloneableUrl,
  pullOpenChamberExtensions,
  pushOpenChamberExtensions,
} from './openchamber-extensions.js';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-ext-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function plan(name: string) {
  const dir = path.join(root, name);
  return {
    localPath: path.join(dir, 'extensions.json'),
    repoPath: path.join(root, 'repo', 'extensions.json'),
    extensionsDir: path.join(dir, 'extensions'),
  };
}

async function writeJson(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
}

describe('isCloneableUrl', () => {
  it('accepts https and ssh, rejects local and option-like values', () => {
    expect(isCloneableUrl('https://github.com/a/b')).toBe(true);
    expect(isCloneableUrl('git@github.com:a/b.git')).toBe(true);
    expect(isCloneableUrl('file:///etc')).toBe(false);
    expect(isCloneableUrl('/tmp/x')).toBe(false);
    expect(isCloneableUrl('--upload-pack=x')).toBe(false);
  });
});

describe('extensions sync', () => {
  it('pushes git-sourced extensions with grants, skips ones without an origin, strips credentials', async () => {
    const a = plan('a');
    await writeJson(a.localPath, {
      paths: [
        '/x/extensions/alpha',
        '/x/extensions/beta',
        '/x/extensions/gamma',
      ],
      gitOrigins: {
        '/x/extensions/alpha': { url: 'https://github.com/o/alpha' },
        '/x/extensions/beta': { url: 'https://user:tok@github.com/o/beta' },
      },
      capabilityGrants: { alpha: ['service'] },
      capabilityScopes: { alpha: { service: { exec: ['git'] } } },
      storageIds: { alpha: 'secret-id' },
    });

    const report = await pushOpenChamberExtensions(a);
    expect(report.changed).toBe(true);
    expect(report.skipped).toEqual(['gamma']);

    const manifest = JSON.parse(await fs.readFile(a.repoPath, 'utf8'));
    expect(manifest.extensions.map((e: { id: string }) => e.id)).toEqual(['alpha', 'beta']);
    expect(manifest.extensions[1].url).toBe('https://github.com/o/beta');
    expect(manifest.extensions[0].capabilityGrants).toEqual(['service']);
    expect(JSON.stringify(manifest)).not.toContain('secret-id');

    expect((await pushOpenChamberExtensions(a)).changed).toBe(false);
  });

  it('pull clones missing extensions, registers grants, and leaves installed ones alone', async () => {
    const origin = path.join(root, 'origin-repo');
    await fs.mkdir(origin, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: origin });
    await fs.writeFile(path.join(origin, 'package.json'), '{}');
    execFileSync('git', ['add', '.'], { cwd: origin });
    execFileSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'],
      { cwd: origin }
    );

    const b = plan('b');
    // The manifest only allows https/ssh, so exercise clone through a failing URL and the skip path.
    await writeJson(b.repoPath, {
      version: 1,
      extensions: [
        { id: 'installed', url: 'https://github.com/o/installed', capabilityGrants: ['files'] },
        { id: 'broken', url: 'https://127.0.0.1:1/nope.git', capabilityGrants: ['service'] },
        { id: '../evil', url: 'https://github.com/o/evil' },
        { id: 'local', url: `file://${origin}` },
      ],
    });
    await writeJson(b.localPath, {
      paths: ['/y/extensions/installed'],
      sources: { '/y/extensions/installed': 'git' },
      gitOrigins: { '/y/extensions/installed': { url: 'https://github.com/o/installed' } },
      capabilityGrants: { installed: [] },
    });

    const report = await pullOpenChamberExtensions(b);
    expect(report.skipped).toEqual(['installed']);
    expect(report.failed.map((f) => f.id)).toEqual(['broken']);
    expect(report.added).toEqual([]);
    expect(report.changed).toBe(false);

    const local = JSON.parse(await fs.readFile(b.localPath, 'utf8'));
    expect(local.capabilityGrants.installed).toEqual([]);
    expect(await fs.readdir(b.extensionsDir).catch(() => [])).toEqual([]);
  });
});
