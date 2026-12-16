import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {fixture, unpack} from '../tests/integration-fixture.mjs';

test('built MCP, CLI and worker entrypoints load and preserve the external contracts', async t => {
  const clients = [];
  t.after(() => Promise.all(clients.map(client => client.close())));
  const f = await fixture(t);
  async function connect(entry, args = []) {
    const client = new Client({name: 'packaged-smoke', version: '1'});
    clients.push(client);
    await client.connect(new StdioClientTransport({command: process.execPath, args: [`dist/mcp/${entry}.js`, ...args], env: f.env}));
    return client;
  }
  const {version} = JSON.parse(await readFile('package.json'));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const coordinator = await connect('coordinator');
  const inbox = await connect('inbox', [f.project, 'mira']);
  for (const [client, name] of [[coordinator, 'coordinator'], [inbox, 'inbox']]) {
    assert.equal(client.getServerVersion().version, version);
    const expected = JSON.parse(await readFile(`fixtures/contracts/${name}.json`));
    if (name === 'coordinator') expected.push(...JSON.parse(await readFile('fixtures/contracts/cleanup.json')));
    assert.deepEqual((await client.listTools()).tools, expected);
  }
  const invoke = async (name, args = {}) => unpack(await coordinator.callTool({name, arguments: args}));
  assert.deepEqual(await invoke('get_version'), {name: 'dsh-teams', version});
  const ready = await invoke('setup_team', {project: f.project, coordinator_thread: '00000000-0000-0000-0000-000000000001'});
  assert.deepEqual(ready.sessions, {mira: 'original-mira', 'mira-clone': 'original-clone'});
  assert.equal(ready.status, 'ready');
  const job = await invoke('submit_job', {project: f.project, persona: 'mira', text: 'packaged job'});
  assert.equal((await invoke('job_status', {job_id: job.jobId})).state, 'pending');
  unpack(await inbox.callTool({name: 'report_progress', arguments: {message: 'packaged inbox'}}));
  assert.equal((await invoke('list_reports'))[0].body, 'packaged inbox');
  const run = promisify(execFile);
  assert.equal((await run(process.execPath, ['dist/cli.js', '--version'])).stdout.trim(), version);
  const status = JSON.parse((await run(process.execPath, ['dist/cli.js', 'status', f.project], {env: f.env})).stdout);
  assert.equal(status.mira.health.session, 'original-mira');
  // The fixture holds the production lock: even the built worker must not take over.
  await run(process.execPath, ['dist/worker/main.js'], {env: f.env});
  await assert.rejects(stat(join(f.root, '.runtime/reporting.pid')), /ENOENT/);
  await invoke('team_lifecycle', {project: f.project, action: 'stop'});
});

test('installed adapter loads and advertises the peer and scheduling tools offline', async () => {
  const dist = join(process.cwd(), '.runtime/acp-connector/dist');
  assert.equal(typeof (await import(join(dist, 'bridge.js'))).run, 'function');
  for (const [file, variable, expected] of [
    ['a2a-mcp.js', 'A2A_BASE_URL', ['list_remote_agents', 'send_message']],
    ['reminders-mcp.js', 'REMINDERS_API_URL', ['reminder_create', 'reminder_list', 'reminder_update', 'reminder_cancel', 'cron_create', 'cron_list', 'cron_update', 'cron_delete']]
  ]) {
    const client = new Client({name:'adapter-smoke', version:'1'});
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [join(dist, file)], env: {[variable]:'http://127.0.0.1:1'}
      }));
      assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), expected.sort());
    } finally { await client.close(); }
  }
});
