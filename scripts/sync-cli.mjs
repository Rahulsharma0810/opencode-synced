#!/usr/bin/env node
// Headless runner for opencode-synced (cron, SSH, HassOS hooks).
//   node sync-cli.mjs <command> [key=value ...] [--dry-run]
// e.g. status | pull | push --dry-run | settings | set-setting key=autoSync.enabled value=true
//      scan                      report secrets in the files a push would copy (never prints values)
//      infisical-render          fetch Infisical secrets into the private secrets dir (run before opencode starts)
//      infisical-status [--dry-run]   identity + rendered secret names; --dry-run adds an online login check
//      overrides | set-overrides 'patch={"mcp":{"x":null}}'
//      doctor                    build sha vs checkout HEAD, dist import integrity (exit 1 on problems)
//      config-get <key>          one effective setting as JSON (modelRemap, allowedProviders, openChamber, ...)
const [command = 'status', ...rest] = process.argv.slice(2);

// doctor runs before the rest of dist is imported so it can still diagnose a broken build.
if (command === 'doctor') {
  const { runDoctor } = await import('../dist/sync/doctor.js');
  const report = runDoctor();
  console.log(report);
  process.exit(report.includes('RESULT: ok') ? 0 : 1);
}

// config-get <key>: print one effective setting as JSON (shared file < pin < overrides layer),
// e.g. for startup hooks that must not hardcode per-machine values:
//   opencode_config_dir=/data/.config/opencode node sync-cli.mjs config-get allowedProviders
// Exit 3 when the key is unset or sync is not configured in that config dir.
if (command === 'config-get') {
  const key = rest[0];
  if (!key) {
    console.error('usage: config-get <key>');
    process.exit(2);
  }
  const { loadSyncConfig, effectiveOpenChamber } = await import('../dist/sync/config.js');
  const { resolveSyncLocations } = await import('../dist/sync/paths.js');
  const config = await loadSyncConfig(resolveSyncLocations());
  const value = !config
    ? undefined
    : key === 'openChamber'
      ? effectiveOpenChamber(config)
      : Object.hasOwn(config, key)
        ? config[key]
        : undefined;
  if (value === undefined || key === 'machineLocal') process.exit(3);
  console.log(JSON.stringify(value));
  process.exit(0);
}

const { createSyncService } = await import('../dist/sync/service.js');
const { createNodeShell } = await import('../dist/shell-node.js');
const { executeSyncCommand, SYNC_TOOL_COMMANDS } = await import('../dist/shared.js');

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
const output = await executeSyncCommand(service, args);
console.log(output);
// Non-zero exit for automation: a refused scan, a failed render, or a refused push.
if (command === 'scan' && output.includes('RESULT: secrets found')) process.exitCode = 1;
if (command === 'infisical-render' && !output.startsWith('Rendered')) process.exitCode = 1;
if (command === 'push' && output.includes('PUSH REFUSED')) process.exitCode = 1;
