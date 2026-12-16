import { teamDirectory } from '../runtime/team-directory.ts';
import { mkdir, readFile, writeFile, rename, lstat, readdir, chmod } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../reporting/store.ts';
import { acquire } from '../runtime/lock.ts';
import { digest, type CleanupSnapshot } from '../host/cleanup.ts';
import { projectLock } from './project-lock.ts';
import { projectPath } from '../runtime/paths.ts';
interface Snapshot {
  directory: string;
  native: CleanupSnapshot;
  files: Record<string, string> | null;
  bindings: unknown[];
}
export interface Plan {
  id: string;
  created: number;
  expires: number;
  state: 'prepared' | 'confirming' | 'executing' | 'completed' | 'refused' | 'uncertain';
  snapshot: Snapshot;
  fingerprint: string;
  retirement: string;
  result?: unknown;
  error?: string;
}
export interface CleanupIO {
  root: string;
  database: string;
  inspect(project: string): Promise<CleanupSnapshot>;
  archive(expected: CleanupSnapshot): Promise<unknown>;
  stopped(project: string, native: CleanupSnapshot): Promise<void>;
}
export const lifetime = 10 * 60 * 1000;
function idle(store: Store, project: string) {
  for (const table of ['jobs', 'outbox']) {
    if (store.db.prepare(`SELECT 1 FROM ${table} WHERE project=? AND state IN ('pending','running','sending','uncertain')`).get(project)) throw Error('Project has outstanding or uncertain work');
  }
  if (store.db.prepare("SELECT 1 FROM outbox WHERE project=? AND kind='decision' AND answer IS NULL").get(project)) throw Error('Project has an unanswered decision');
}
async function tree(path: string): Promise<Record<string, string> | null> {
  const root = await lstat(path).catch(e => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (!root) return null;
  if (!root.isDirectory() || root.isSymbolicLink()) throw Error('Team configuration must be a real directory');
  const files: Record<string, string> = {};
  async function visit(directory: string) {
    for (const entry of (await readdir(directory)).sort()) {
      const file = join(directory, entry),
        relative = file.slice(path.length + 1),
        stat = await lstat(file);
      if (stat.isSymbolicLink()) throw Error('Symlink in team configuration');
      if (stat.isDirectory()) await visit(file);else if (stat.isFile()) {
        if (relative !== 'setup.lock') files[relative] = digest(await readFile(file));
      } else throw Error('Unsupported team configuration entry');
    }
  }
  await visit(path);
  return files;
}
export class ProjectCleanup {
  private io: CleanupIO;
  constructor(io: CleanupIO) {
    this.io = io;
  }
  private path(id: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) throw Error('Invalid cleanup plan ID');
    return join(this.io.root, '.runtime/cleanup-plans', id + '.json');
  }
  private async save(plan: Plan, fresh = false) {
    const path = this.path(plan.id);
    await mkdir(dirname(path), {
      recursive: true,
      mode: 0o700
    });
    const temporary = path + '.tmp';
    if (fresh) await writeFile(path, JSON.stringify(plan, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600
    });else {
      await writeFile(temporary, JSON.stringify(plan, null, 2) + '\n', {
        mode: 0o600
      });
      await rename(temporary, path);
    }
    await chmod(path, 0o600);
  }
  async status(id: string): Promise<Plan> {
    const plan = JSON.parse(await readFile(this.path(id), 'utf8')) as Plan;
    // Historical plans can still be inspected. A fresh snapshot binds new approvals to the directory.
    const prefix = plan.snapshot.directory === undefined ? '.dhs-team.retired-' : '.dsh-team.retired-';
    if (plan.id !== id || !Number.isFinite(plan.created) || plan.expires !== plan.created + lifetime || plan.retirement !== join(plan.snapshot.native.path, prefix + id) || projectPath(plan.snapshot.native.path) !== plan.snapshot.native.path || digest(plan.snapshot) !== plan.fingerprint) throw Error('Cleanup plan integrity mismatch');
    return plan;
  }
  private valid(plan: Plan) {
    if (plan.state !== 'prepared') throw Error('Cleanup plan is already used; inspect status');
    if (Date.now() >= plan.expires) throw Error('Cleanup plan expired');
  }
  private async snapshot(project: string): Promise<Snapshot> {
    const native = await this.io.inspect(project);
    await this.io.stopped(project, native);
    if (native.path !== project) throw Error('Native project path mismatch');
    const directory = teamDirectory(project);
    const files = await tree(directory);
    const store = new Store(this.io.database);
    try {
      store.assertOpen(project);
      idle(store, project);
      return {
        native,
        directory,
        files,
        bindings: store.db.prepare('SELECT * FROM bindings WHERE project=? ORDER BY persona').all(project)
      };
    } finally {
      store.close();
    }
  }
  async prepare(project: string) {
    project = projectPath(project);
    if (project === resolve(project, '..') || project === projectPath(this.io.root)) throw Error('Refuse runtime/root project cleanup');
    const snapshot = await this.snapshot(project),
      id = randomUUID(),
      created = Date.now();
    const plan: Plan = {
      id,
      created,
      expires: created + lifetime,
      state: 'prepared',
      snapshot,
      fingerprint: digest(snapshot),
      retirement: join(project, '.dsh-team.retired-' + id)
    };
    await this.save(plan, true);
    return plan;
  }
  async execute(id: string, confirm: (plan: Plan) => Promise<boolean>) {
    const path = this.path(id),
      lock = await acquire(path + '.lock', true);
    if (!lock) throw Error('Cleanup plan is already executing');
    let plan: Plan | undefined;
    try {
      plan = await this.status(id);
      this.valid(plan);
      const project = plan.snapshot.native.path;
      if (digest(await this.snapshot(project)) !== plan.fingerprint) throw Error('Project changed; prepare a new plan');
      plan.state = 'confirming';
      await this.save(plan);
      if (!(await confirm(structuredClone(plan)))) throw Error('Human approval was not granted');
      if (Date.now() >= plan.expires) throw Error('Cleanup plan expired during approval');
      const scope = await projectLock(this.io.root, project, true);
      if (!scope) throw Error('Project operation is busy');
      try {
        const directory = plan.snapshot.directory;
        const setupPath = join(directory, 'setup.lock');
        const setup = plan.snapshot.files === null ? null : await acquire(setupPath, true);
        if (plan.snapshot.files !== null && !setup) throw Error('Project setup is busy');
        let worker;
        try {
          // Even a previously loaded worker must not run through cleanup without fence support.
          worker = await acquire(this.io.database.replace(/\.sqlite3$/, '.lock'), true);
          if (!worker) throw Error('Reporting worker is running; drain it before cleanup');
          if (digest(await this.snapshot(project)) !== plan.fingerprint) throw Error('Project changed after approval');
          if (Date.now() >= plan.expires) throw Error('Cleanup plan expired during validation');
          // Fence and scoped idle check share the same write transaction as job admission.
          const store = new Store(this.io.database);
          try {
            store.transaction(() => {
              store.assertOpen(project);
              idle(store, project);
              store.db.prepare('INSERT INTO cleanup_fences VALUES(?,?)').run(project, id);
            });
          } finally {
            store.close();
          }
          plan.state = 'executing';
          await this.save(plan);
          const result = await this.io.archive(plan.snapshot.native);
          if (plan.snapshot.files !== null) {
            if (teamDirectory(project) !== directory || digest(await tree(directory)) !== digest(plan.snapshot.files)) throw Error('Team configuration changed during archival');
            if (await lstat(plan.retirement).catch(e => {
              if (e.code === 'ENOENT') return null;
              throw e;
            })) throw Error('Retirement destination exists');
            await rename(directory, plan.retirement);
          }
          const finish = new Store(this.io.database);
          try {
            finish.transaction(() => {
              idle(finish, project);
              finish.db.prepare('DELETE FROM bindings WHERE project=?').run(project);
            });
          } finally {
            finish.close();
          }
          plan.result = result;
          plan.state = 'completed';
          await this.save(plan);
          return plan;
        } finally {
          await worker?.close();
          await setup?.close();
        }
      } finally {
        await scope.close();
      }
    } catch (error) {
      if (plan && ['confirming', 'executing'].includes(plan.state)) {
        plan.state = plan.state === 'executing' ? 'uncertain' : 'refused';
        plan.error = String(error);
        await this.save(plan);
      }
      throw error;
    } finally {
      await lock.close();
    }
  }
}
export function describePlan(plan: Plan) {
  const n = plan.snapshot.native;
  return {
    plan_id: plan.id,
    state: plan.state,
    expires_at: new Date(plan.expires).toISOString(),
    project: {
      id: n.id,
      title: n.title,
      path: n.path
    },
    sessions: n.sessions.map(s => ({
      id: s.id,
      title: s.title,
      already_archived: s.archived
    })),
    effects: {
      archive_sessions: true,
      remove_project_registration: true,
      retire_team_directory: plan.snapshot.files === null ? null : plan.retirement,
      remove_future_bindings: plan.snapshot.bindings
    },
    preserved: ['DSH session histories', 'project files', 'historical jobs and reports', 'committed evidence'],
    result: plan.result,
    error: plan.error
  };
}
