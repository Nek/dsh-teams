import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat, access, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Store, inspectRows } from '../src/reporting/store.ts';
const thread = '00000000-0000-0000-0000-000000000001';
test('frozen SQLite schema and historical rows survive jobs, decisions, routing changes and recovery', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-store-')),
    path = join(dir, 'report.sqlite3');
  try {
    const original = new DatabaseSync(path);
    original.exec(await readFile(new URL('../fixtures/storage/pre-typescript.sql', import.meta.url), 'utf8'));
    const savedJob = original.prepare('SELECT * FROM jobs').get();
    const savedReport = original.prepare('SELECT * FROM outbox').get();
    original.close();
    const s = new Store(path);
    const first = s.submit('/project', 'mira', [{
      type: 'text',
      text: 'hi'
    }]);
    const second = s.submit('/project', 'mira-clone', [{
      type: 'text',
      text: 'peer'
    }]);
    assert.equal(s.claim('jobs')!.id, first);
    s.bind('/project', 'mira', 'original', '00000000-0000-0000-0000-000000000002');
    s.finish(s.getJob(first), {
      response: 'hello',
      stopReason: 'end_turn'
    });
    assert.equal(s.reports().find(r => r.body.includes(first))?.thread, thread);
    const decision = s.report('/project', 'mira-clone', 'decision', 'Choose?');
    const continuation = s.answer(decision, 'yes');
    assert.equal(s.getJob(continuation).session, 'clone');
    assert.throws(() => s.answer(decision, 'twice'), /unanswered/);
    assert.equal(s.cancelPending(second), true);
    assert.equal(s.cancelPending(second), false);
    assert.equal(s.claim('jobs')!.id, continuation);
    s.recover();
    assert.equal(s.getJob(continuation).state, 'uncertain');
    s.recover();
    assert.equal(s.reports().filter(r => r.body.includes('interrupted')).length, 1);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    s.close();
    const reopened = new DatabaseSync(path, {readOnly: true});
    try {
      assert.equal(reopened.prepare('SELECT state FROM jobs WHERE id=?').get(first)!.state, 'completed');
      assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM outbox').get()!.n, 4);
      assert.deepEqual(reopened.prepare("SELECT * FROM jobs WHERE id='historical-job'").get(), savedJob);
      assert.deepEqual(reopened.prepare("SELECT * FROM outbox WHERE id='historical-report'").get(), savedReport);
      assert.equal(reopened.prepare("SELECT session FROM bindings WHERE persona='mira'").get()!.session, 'original');
      assert.equal(reopened.prepare("SELECT session FROM bindings WHERE persona='mira-clone'").get()!.session, 'clone');
      assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM cleanup_fences').get()!.n, 0);
    } finally { reopened.close(); }

  } finally {
    await rm(dir, {
      recursive: true,
      force: true
    });
  }
});
test('read-only inventories do not create absent storage; invalid files remain errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-inspect-')),
    path = join(dir, 'missing', 'db');
  try {
    assert.deepEqual(inspectRows(path, 'SELECT * FROM bindings'), []);
    await assert.rejects(access(join(dir, 'missing')));
    assert.throws(() => inspectRows(dir, 'SELECT * FROM bindings'));
  } finally {
    await rm(dir, {
      recursive: true,
      force: true
    });
  }
});
