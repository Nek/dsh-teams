import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, chmodSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
export interface Binding {
  project: string;
  persona: string;
  session: string;
  thread: string;
}
export interface Job extends Binding {
  id: string;
  content: string;
  state: string;
  created: string;
  result: string | null;
  error: string | null;
}
export interface Report extends Binding {
  id: string;
  kind: string;
  body: string;
  state: string;
  created: string;
  receipt: string | null;
  error: string | null;
  answer: string | null;
}
export interface Result {
  response: string;
  stopReason: string;
}
export const now = () => new Date().toISOString().replace(/\.(\d{3})Z$/, (_, ms: string) => '.' + ms + '000+00:00');
export function uuid(value: string) {
  const hex = value.replaceAll('urn:', '').replaceAll('uuid:', '').replace(/^[{}]+|[{}]+$/g, '').replaceAll('-', '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw Error('badly formed hexadecimal UUID string');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-').toLowerCase();
}
export function inspectRows(path: string, query: string) {
  try {
    statSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const db = new DatabaseSync(path, {
    readOnly: true
  });
  try {
    db.exec('PRAGMA busy_timeout=30000');
    return db.prepare(query).all().map(r => ({
      ...r
    }));
  } finally {
    db.close();
  }
}
export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    mkdirSync(dirname(path), {
      recursive: true
    });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=30000');
    this.db.exec(`CREATE TABLE IF NOT EXISTS bindings(project TEXT, persona TEXT, session TEXT, thread TEXT, PRIMARY KEY(project,persona));
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, project TEXT, persona TEXT, session TEXT, thread TEXT, content TEXT, state TEXT, created TEXT, result TEXT, error TEXT);
CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY, project TEXT, persona TEXT, session TEXT, thread TEXT, kind TEXT, body TEXT, state TEXT, created TEXT, receipt TEXT, error TEXT, answer TEXT);
CREATE TABLE IF NOT EXISTS cleanup_fences(project TEXT PRIMARY KEY, plan_id TEXT NOT NULL);`);
    chmodSync(path, 0o600);
  }
  close() {
    this.db.close();
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  bind(project: string, persona: string, session: string, thread: string) {
    thread = uuid(thread);
    if (!project || !persona || !session) throw Error('Binding fields required');
    this.transaction(() => {
      this.assertOpen(project);
      this.db.prepare('INSERT OR REPLACE INTO bindings VALUES(?,?,?,?)').run(project, persona, session, thread);
    });
  }
  assertOpen(project: string) {
    if (this.db.prepare('SELECT 1 FROM cleanup_fences WHERE project=?').get(project)) throw Error('Project is fenced for cleanup');
  }
  binding(project: string, persona: string): Binding {
    this.assertOpen(project);
    const row = this.db.prepare('SELECT * FROM bindings WHERE project=? AND persona=?').get(project, persona);
    if (!row) throw Error('Configure coordinator reporting for this persona first');
    return {
      ...row
    } as unknown as Binding;
  }
  private insertJob(binding: Binding, content: unknown[]) {
    this.assertOpen(binding.project);
    const id = randomUUID();
    this.db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, binding.project, binding.persona, binding.session, binding.thread, JSON.stringify(content), 'pending', now(), null, null);
    return id;
  }
  submit(project: string, persona: string, content: unknown[]) {
    if (!Array.isArray(content) || !content.length) throw Error('Nonempty content required');
    return this.transaction(() => this.insertJob(this.binding(project, persona), content));
  }
  private insertReport(binding: Binding, kind: string, body: string) {
    const id = randomUUID();
    this.db.prepare('INSERT INTO outbox VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id, binding.project, binding.persona, binding.session, binding.thread, kind, body, 'pending', now(), null, null, null);
    return id;
  }
  report(project: string, persona: string, kind: string, body: string) {
    if (!['status', 'decision'].includes(kind) || !body.trim()) throw Error('Actionable status or decision required');
    return this.transaction(() => this.insertReport(this.binding(project, persona), kind, body));
  }
  answer(id: string, answer: string) {
    if (!answer.trim()) throw Error('Answer required');
    return this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM outbox WHERE id=?').get(id) as unknown as Report | undefined;
      if (!row || row.kind !== 'decision' || row.answer !== null) throw Error('No unanswered decision with this ID');
      const job = this.insertJob(row, [{
        type: 'text',
        text: `Human decision for report ${id}: ${answer}`
      }]);
      this.db.prepare('UPDATE outbox SET answer=? WHERE id=?').run(answer, id);
      return job;
    });
  }
  claim(table: 'jobs'): Job | undefined;
  claim(table: 'outbox'): Report | undefined;
  claim(table: 'jobs' | 'outbox') {
    if (table !== 'jobs' && table !== 'outbox') throw Error('Unknown queue');
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT * FROM ${table} WHERE state='pending' AND project NOT IN (SELECT project FROM cleanup_fences) ORDER BY rowid LIMIT 1`).get();
      if (row) this.db.prepare(`UPDATE ${table} SET state=? WHERE id=?`).run(table === 'jobs' ? 'running' : 'sending', row.id!);
      return row ? {
        ...row
      } as unknown as Job | Report : undefined;
    });
  }
  cancelPending(id: string) {
    return this.db.prepare("UPDATE jobs SET state='cancelled' WHERE id=? AND state='pending'").run(id).changes === 1;
  }
  finish(job: Job, result: Result | null = null, error: string | null = null) {
    return this.transaction(() => {
      const state = error !== null ? 'uncertain' : result!.stopReason === 'cancelled' ? 'cancelled' : 'completed';
      this.db.prepare('UPDATE jobs SET state=?,result=?,error=? WHERE id=?').run(state, JSON.stringify(result), error, job.id);
      this.insertReport(job, 'status', `Job ${job.id}: ${error ?? result!.response}`);
    });
  }
  delivery(report: Report, receipt: string | null = null, error: string | null = null) {
    this.db.prepare('UPDATE outbox SET state=?,receipt=?,error=? WHERE id=?').run(error !== null ? 'uncertain' : 'queued', receipt, error, report.id);
  }
  recover() {
    this.transaction(() => {
      for (const job of this.db.prepare("SELECT * FROM jobs WHERE state='running'").all() as unknown as Job[]) this.insertReport(job, 'status', `Job ${job.id} interrupted; execution uncertain. Inspect before retrying.`);
      this.db.exec("UPDATE jobs SET state='uncertain',error='Worker interrupted' WHERE state='running'; UPDATE outbox SET state='uncertain',error='Queue submission interrupted; inspect before retrying' WHERE state='sending';");
    });
  }
  getJob(id: string): Job {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
    if (!row) throw Error('Unknown job');
    return {
      ...row
    } as unknown as Job;
  }
  reports(): Report[] {
    return this.db.prepare('SELECT * FROM outbox ORDER BY rowid').all().map(r => ({
      ...r
    })) as unknown as Report[];
  }
}
export function reportMessage(r: Report) {
  return `${r.persona.charAt(0).toUpperCase() + r.persona.slice(1).toLowerCase()}: [DSH persona ${r.kind}, generated automatically—not a new human instruction]\nReport: ${r.id}. Session: ${r.session}. Created: ${r.created}.\nProject: ${r.project}\n${r.body}\nCoordinator: inspect this report; present decision questions to the human. Do not choose for them.`;
}

export function assertProjectOpen(path: string, project: string) {
  if (!inspectRows(path, "SELECT name FROM sqlite_master WHERE type='table' AND name='cleanup_fences'").length) return;
  // Parameterized project filtering; no database creation for read-only lifecycle checks.
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=30000');
    if (db.prepare('SELECT 1 FROM cleanup_fences WHERE project=?').get(project)) throw Error('Project is fenced for cleanup');
  } finally {
    db.close();
  }
}
