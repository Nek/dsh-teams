// The command runner has no test coverage selection. These isolated host modules
// have a closed set of source callers; everything else runs the complete suite.
import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
const all = (await readdir('tests')).filter(name => /\.test\.(?:ts|mjs)$/.test(name)).map(name => 'tests/' + name);
const selected = {
  'host/sessions.ts': ['tests/host-contract.test.mjs', 'tests/host-lifecycle.test.mjs', 'tests/plugin.test.mjs'],
  'host/base.ts': ['tests/host-contract.test.mjs', 'tests/host-lifecycle.test.mjs', 'tests/plugin.test.mjs'],
  'host/native.ts': ['tests/host-contract.test.mjs', 'tests/host-lifecycle.test.mjs', 'tests/plugin.test.mjs', 'tests/registration.test.mjs', 'tests/cleanup-native.test.mjs'],
  'host/plugin.ts': ['tests/plugin.test.mjs'],
  'host/register.ts': ['tests/registration.test.mjs'],
  'host/acp.ts': ['tests/acp.test.mjs'],
  'host/cleanup.ts': ['tests/cleanup-native.test.mjs', 'tests/cleanup-service.test.mjs'],
  'cleanup/service.ts': ['tests/cleanup-service.test.mjs', 'tests/cleanup-runtime.test.mjs', 'tests/cleanup-approval.test.mjs', 'tests/cleanup-mcp.test.mjs'],
  'cleanup/approval.ts': ['tests/cleanup-approval.test.mjs', 'tests/cleanup-mcp.test.mjs'],
  'cleanup/project-lock.ts': ['tests/cleanup-lock.test.mjs', 'tests/cleanup-service.test.mjs', 'tests/cleanup-mcp.test.mjs'],
  'cleanup/runtime.ts': ['tests/cleanup-runtime.test.mjs', 'tests/cleanup-mcp.test.mjs']
};
const first = {
  'cleanup/runtime.ts': ['tests/cleanup-runtime.test.mjs'],
  'host/cleanup.ts': ['tests/cleanup-native.test.mjs', 'tests/cleanup-service.test.mjs'],
  'cleanup/service.ts': ['tests/cleanup-service.test.mjs', 'tests/cleanup-runtime.test.mjs', 'tests/cleanup-approval.test.mjs'],
  'cleanup/approval.ts': ['tests/cleanup-approval.test.mjs'],
  'cleanup/project-lock.ts': ['tests/cleanup-lock.test.mjs'],
  'cli.ts': ['tests/cli-routing.test.mjs'],
  'diagnostics/probe-wakeup.ts': ['tests/diagnostic-boundaries.test.mjs'],
  'host/client.ts': ['tests/install.test.mjs'],
  'host/install.ts': ['tests/install.test.mjs'],
  'mcp/server.ts': ['tests/server-boundaries.test.mjs'],
  'mcp/coordinator.ts': ['tests/mcp-resources.test.mjs'],
  'mcp/inbox.ts': ['tests/mcp-resources.test.mjs'],
  'reporting/store.ts': ['tests/cleanup-fence.test.mjs', 'tests/cleanup-service.test.mjs', 'tests/storage.test.ts', 'tests/storage-atomic.test.mjs', 'tests/storage-resources.test.mjs'],
  'runtime/lock.ts': ['tests/lock.test.ts', 'tests/runtime-boundaries.test.mjs'],
  'runtime/paths.ts': ['tests/paths.test.mjs', 'tests/runtime-boundaries.test.mjs'],
  'team/prompt.ts': ['tests/prompt-boundaries.test.mjs'],
  'team/registration.ts': ['tests/registration-boundaries.test.mjs'],
  'team/service.ts': ['tests/service-boundaries.test.mjs'],
  'worker/main.ts': ['tests/worker-main.test.mjs'],
  'worker/launch.ts': ['tests/worker-launch.test.mjs'],
  'worker/actors.ts': ['tests/worker.test.ts', 'tests/worker-supervision.test.mjs']
};
let tests = all, owner;
const id = process.env.__STRYKER_ACTIVE_MUTANT__;
if (id && /^\d+$/.test(id)) {
  const owners = [];
  const pattern = new RegExp(`stryMutAct_\\w+\\(["']${id}["']\\)`);
  for (const path of await readdir('src', {
    recursive: true
  })) if (path.endsWith('.ts') && pattern.test(await readFile('src/' + path, 'utf8'))) owners.push(path);
  if (owners.length === 1) { owner = owners[0]; if (selected[owner]) tests = selected[owner]; }
}
function run(tests) {
  if (!tests.length) return 0;
  return spawnSync(process.execPath, ['--experimental-test-module-mocks', '--test', '--test-concurrency=2', '--test-timeout=15000', ...tests], {stdio: 'inherit'}).status ?? 1;
}
// Fail fast on focused behavioral checks. A passing first group still runs every
// remaining applicable test; no surviving mutant is accepted from the quick group.
const quick = first[owner] ?? [];
const status = run(quick);
process.exitCode = status || run(tests.filter(test => !quick.includes(test)));
