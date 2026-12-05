import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Tools such as squeez rewrite a marked block at the top of AGENTS.md on every session.
 * That block is per-machine state, so it must not travel through the sync repo: it would
 * make every machine look "changed" and stop auto sync on divergence.
 */
const BLOCK_RE = /<!-- squeez:start -->[\s\S]*?<!-- squeez:end -->\n?/;

export function extractMachineBlock(content: string): string | null {
  const match = BLOCK_RE.exec(content);
  return match ? match[0] : null;
}

export function stripMachineBlock(content: string): string {
  return content.replace(BLOCK_RE, '').replace(/^\n+/, '');
}

/** Put `block` (or nothing) at the top of `content`, replacing any block already there. */
export function applyMachineBlock(content: string, block: string | null): string {
  const base = stripMachineBlock(content);
  if (!block) return base;
  return `${block.endsWith('\n') ? block : `${block}\n`}\n${base}`;
}

export function isAgentsMarkdown(filePath: string): boolean {
  return path.basename(filePath) === 'AGENTS.md';
}

export async function readMachineBlock(file: string): Promise<string | null> {
  try {
    return extractMachineBlock(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

export async function stripMachineBlockInFile(file: string): Promise<void> {
  try {
    const content = await fs.readFile(file, 'utf8');
    const stripped = stripMachineBlock(content);
    if (stripped !== content) await fs.writeFile(file, stripped, 'utf8');
  } catch {
    // file absent: nothing to strip
  }
}

export async function restoreMachineBlockInFile(file: string, block: string | null): Promise<void> {
  try {
    const content = await fs.readFile(file, 'utf8');
    const next = applyMachineBlock(content, block);
    if (next !== content) await fs.writeFile(file, next, 'utf8');
  } catch {
    // file absent: nothing to restore
  }
}
