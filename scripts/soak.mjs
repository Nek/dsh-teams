import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { backup, DatabaseSync } from 'node:sqlite';
import { ActorHost } from '../src/host/sessions.ts';
import { fixture, tick } from '../tests/host-fixture.mjs';
import { Store } from '../src/reporting/store.ts';
import { startWorker } from '../src/worker/actors.ts';
import { configure } from '../src/host/install.ts';
assert.equal(typeof global.gc, 'function', 'Run with --expose-gc');
const refs = [];
async function hostCycle() {
  const f = fixture(ActorHost);
  await f.attach();
  for (let i = 0; i < 5; i++) {
    const p = f.prompt('mira', 'r' + i);
    await tick();
    f.claim('mira', 'r' + i, i + 1);
    f.complete('mira', 'done', i + 1);
    await p;
  }
  await f.host.close();
  assert.equal(f.events.listenerCount('session/event'), 0);
  assert.equal(f.events.listenerCount('agent/inbox/claimed'), 0);
  assert.equal(f.host.controllers.size, 0);
  assert.equal(f.host.replies.size, 0);
  assert.equal(f.host.sessions.size, 0);
  refs.push(new WeakRef(f.host));
}
const before = process.memoryUsage().heapUsed;
for (let i = 0; i < 100; i++) await hostCycle();
for (let i = 0; i < 20; i++) {
  await delay(0);
  global.gc();
}
assert.equal(refs.filter(r => r.deref()).length, 0);
const dir = await mkdtemp(join(tmpdir(), 'dsh-soak-')),
  path = join(dir, 'db');
const s = new Store(path);
const thread = '00000000-0000-0000-0000-000000000001';
let completed = 0,
  delivered = 0,
  active = 0,
  maxActive = 0;
try {
  for (let i = 0; i < 8; i++) s.bind('/project', 'p' + i, 'session-' + i, thread);
  for (let i = 0; i < 200; i++) s.submit('/project', 'p' + i % 8, [{
    type: 'text',
    text: String(i)
  }]);
  const worker = await startWorker({
    store: s,
    pollMs: 1,
    execute: async job => {
      active++;
      maxActive = Math.max(maxActive, active);
      await delay(1);
      active--;
      completed++;
      if (Number(JSON.parse(job.content)[0].text) % 17 === 0) throw Error('uncertain fixture effect');
      return {
        response: 'done',
        stopReason: 'end_turn'
      };
    },
    send: async () => {
      delivered++;
      return 'receipt-' + delivered;
    }
  });
  try {
    for (let i = 0; i < 1000 && delivered < 200; i++) await delay(5);
    assert.equal(completed, 200);
    assert.equal(delivered, 200);
    assert.equal(maxActive, 1);
  } finally {
    await worker.drain();
  }
  const rows = s.db.prepare('SELECT rowid,* FROM jobs ORDER BY rowid').all();
  assert.equal(rows.filter(r => r.state === 'uncertain').length, 12);
  // Verify online backup and independent writes preserve the current durable data.
  const copied = join(dir, 'copy.sqlite3');
  await backup(s.db, copied);
  const independent = new DatabaseSync(copied);
  independent.prepare('INSERT INTO outbox VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('independent-report','/project','p0','session-0',thread,'status','independent post-backup write','pending','2020-01-01T00:00:00.000000+00:00',null,null,null);
  independent.close();
  const restored = new Store(copied);
  try {
    assert.deepEqual(restored.db.prepare('SELECT rowid,* FROM jobs ORDER BY rowid').all(), rows);
    assert.equal(restored.reports().length, 201);
    restored.report('/project', 'p0', 'status', 'post-reopen write');
    assert.equal(restored.reports().length, 202);
  } finally {
    restored.close();
  }
  const directory = join(dir, 'project/.dsh-team/mira');
  await mkdir(directory, {
    recursive: true
  });
  const configPath = join(directory, 'acp-connector.jsonc'),
    identityPath = join(directory, 'host-client.json');
  const originalConfig = {
      sessionId: 'preserved',
      agentCmd: 'previous bridge command',
      a2a: {
        enabled: true
      },
      schedules: {
        untouched: true
      }
    },
    originalIdentity = {
      clientId: 'stable',
      sessionId: 'preserved',
      reportServer: {
        command: '/previous/node',
        args: ['previous-inbox.js']
      }
    };
  await writeFile(configPath, JSON.stringify(originalConfig));
  await writeFile(identityPath, JSON.stringify(originalIdentity));
  const configBackup = await readFile(configPath),
    identityBackup = await readFile(identityPath);
  await configure(dir, {
    directory,
    sessionId: 'preserved'
  });
  assert.equal(JSON.parse(await readFile(identityPath)).clientId, 'stable');
  await writeFile(configPath, configBackup);
  await writeFile(identityPath, identityBackup);
  assert.deepEqual(JSON.parse(await readFile(configPath)), originalConfig);
  assert.deepEqual(JSON.parse(await readFile(identityPath)), originalIdentity);
  console.log(JSON.stringify({
    hostCycles: 100,
    hostRequests: 500,
    retainedHosts: 0,
    jobs: completed,
    reports: delivered,
    maxConcurrentJobs: maxActive,
    uncertain: 12,
    backupPreservedRows: rows.length,
    postBackupRecordsRetained: 2,
    heapDelta: process.memoryUsage().heapUsed - before
  }, null, 2));
} finally {
  s.close();
  await rm(dir, {
    recursive: true,
    force: true
  });
}
