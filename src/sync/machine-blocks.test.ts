import { describe, expect, it } from 'vitest';
import { applyMachineBlock, extractMachineBlock, stripMachineBlock } from './machine-blocks.js';

const BLOCK = '<!-- squeez:start -->\n## squeez\n- session 1\n<!-- squeez:end -->\n';
const BODY = '# Shared rules\n\nhello\n';

describe('machine blocks', () => {
  it('extracts and strips the block', () => {
    expect(extractMachineBlock(`${BLOCK}\n${BODY}`)).toBe(BLOCK);
    expect(stripMachineBlock(`${BLOCK}\n${BODY}`)).toBe(BODY);
    expect(stripMachineBlock(BODY)).toBe(BODY);
  });
  it('re-applies a local block over pulled content', () => {
    const pulled = applyMachineBlock(BODY, BLOCK);
    expect(pulled).toBe(`${BLOCK}\n${BODY}`);
    expect(applyMachineBlock(pulled, BLOCK.replace('session 1', 'session 2'))).toContain('session 2');
    expect(applyMachineBlock(BODY, null)).toBe(BODY);
  });
  it('is stable for push then pull', () => {
    expect(stripMachineBlock(applyMachineBlock(BODY, BLOCK))).toBe(BODY);
  });
});
