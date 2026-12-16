import { teamDirectory } from '../runtime/team-directory.ts';
import { readFile, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ROOT, DATABASE } from '../runtime/paths.ts';
import { native } from '../team/registration.ts';
import { adapterSession } from '../team/adapter.ts';
import { health } from '../team/prompt.ts';
import { call } from '../host/client.ts';
import type { Manifest } from '../team/types.d.ts';
import type { CleanupSnapshot } from '../host/cleanup.ts';
import { ProjectCleanup } from './service.ts';
export const cleanup = new ProjectCleanup({
  root: ROOT,
  database: DATABASE,
  inspect: project => native({
    action: 'inspect',
    project
  }, 'cleanup') as Promise<CleanupSnapshot>,
  archive: expected => native({
    action: 'archive-project',
    expected
  }, 'cleanup'),
  async stopped(project, projectState) {
    const directory = teamDirectory(project);
    const stat = await lstat(directory).catch(e => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (stat?.isSymbolicLink()) throw Error('Team configuration cannot be a symlink');
    if (stat) {
      const manifest = JSON.parse(await readFile(join(directory, 'team.json'), 'utf8')) as Manifest;
      for (const [name, p] of Object.entries(manifest.personas)) {
        if (!/^[a-z][a-z0-9-]{0,39}$/.test(name) || resolve(p.directory) !== join(directory, name)) throw Error('Persona directory identity mismatch');
        if (!projectState.sessions.some(s => s.id === p.sessionId)) throw Error('Configured session is not in native project');
        const identity = JSON.parse(await readFile(join(p.directory, 'host-client.json'), 'utf8'));
        const session = await adapterSession(p.directory);
        if (identity.sessionId !== p.sessionId || session !== p.sessionId) throw Error('Saved persona identity mismatch');
        const savedPid = await readFile(join(p.directory, 'pid'), 'utf8').catch(e => {
          if (e.code === 'ENOENT') return null;
          throw e;
        });
        if (savedPid !== null) {
          const pid = Number(savedPid);
          if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Invalid adapter PID; inspect before cleanup');
          let alive = true;
          try {
            process.kill(pid, 0);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ESRCH') alive = false;else throw e;
          }
          if (alive) throw Error('Adapter PID is still alive; stop and inspect before cleanup');
        }
        if (await health(p)) throw Error('Stop project adapters before cleanup');
      }
    }
    // A bridge attachment can outlive its adapter; refuse rather than detach it implicitly.
    const status = await call<{
      sessions: {
        sessionId: string;
      }[];
    }>(ROOT, '/status', {});
    if (status.sessions.some(s => projectState.sessions.some(p => p.id === s.sessionId))) throw Error('Project still attached to host bridge');
  }
});
