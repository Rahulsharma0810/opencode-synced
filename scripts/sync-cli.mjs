#!/usr/bin/env node
// Headless runner for opencode-synced (cron, SSH, HassOS hooks).
//   node sync-cli.mjs <command> [key=value ...] [--dry-run]
// e.g. status | pull | push --dry-run | settings | set-setting key=autoSync.enabled value=true
//      overrides | set-overrides 'patch={"mcp":{"x":null}}'
import { createSyncService } from '../dist/sync/service.js';
import { createNodeShell } from '../dist/shell-node.js';
import { executeSyncCommand, SYNC_TOOL_COMMANDS } from '../dist/shared.js';

const [command = 'status', ...rest] = process.argv.slice(2);
if (!SYNC_TOOL_COMMANDS.includes(command)) {
  console.error(`unknown command: ${command}\navailable: ${SYNC_TOOL_COMMANDS.join(', ')}`);
  process.exit(2);
}
const args = { command, dryRun: rest.includes('--dry-run') || undefined };
for (const item of rest.filter((r) => r.includes('='))) {
  const i = item.indexOf('=');
  args[item.slice(0, i)] = item.slice(i + 1);
}
const noop = async () => ({});
const service = createSyncService({
  $: createNodeShell(),
  directory: process.cwd(),
  worktree: process.cwd(),
  client: { app: { log: noop }, tui: { showToast: noop } },
});
console.log(await executeSyncCommand(service, args));
