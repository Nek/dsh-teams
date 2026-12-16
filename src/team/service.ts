import { teamDirectory } from '../runtime/team-directory.ts';
import { mkdir, readFile, writeFile, unlink, open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { ROOT, DSH, ADAPTER, DATABASE, projectPath } from '../runtime/paths.ts';
import { readJson, writeJson, errorText } from '../runtime/files.ts';
import { locked } from '../runtime/lock.ts';
import { call, post, type HostIdentity } from '../host/client.ts';
import { configure, detach, ensure, exists } from '../host/install.ts';
import { projectLock } from '../cleanup/project-lock.ts';
import { Store, uuid, assertProjectOpen } from '../reporting/store.ts';
import { ensureWorker } from '../worker/launch.ts';
import { load, health, ask } from './prompt.ts';
import { native, sync } from './registration.ts';
import type { Persona, Manifest } from './types.d.ts';
const run = promisify(execFile);
export async function stopPersona(persona: Persona) {
  const pidfile = join(persona.directory, 'pid');
  if (!(await exists(pidfile))) return;
  const pid = Number(await readFile(pidfile, 'utf8'));
  if (!Number.isInteger(pid) || pid <= 0) throw Error('Invalid adapter PID');
  const command = await run('ps', ['-p', String(pid), '-o', 'command=']).then(r => r.stdout, () => '');
  if (command.trim().endsWith(`${ADAPTER} --team-instance ${persona.directory}`)) {
    await detach(ROOT, persona);
    process.kill(pid, 'SIGTERM');
    let stopped = false;
    for (let i = 0; i < 100; i++) {
      if ((await health(persona)) === null) {
        stopped = true;
        break;
      }
      await delay(100);
    }
    if (!stopped) throw Error('Adapter did not stop');
  } else if (await health(persona)) throw Error('Port is occupied by an unowned process; refusing to stop it');
  await unlink(pidfile).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
}
export async function startPersona(persona: Persona) {
  const current = await health(persona);
  if (current) {
    if (!persona.sessionId || current.session !== persona.sessionId) throw Error('Port already in use by another session');
    return current.session;
  }
  const log = await open(join(persona.directory, 'bridge.log'), 'a');
  const child = spawn(process.execPath, [ADAPTER, '--team-instance', persona.directory], {
    cwd: persona.directory,
    env: {
      ...process.env,
      HOME: join(ROOT, '.runtime/discovery')
    },
    stdio: ['pipe', log.fd, log.fd],
    detached: true
  });
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
  } finally {
    await log.close();
  }
  child.unref();
  (child.stdin as Socket | null)?.unref();
  await writeFile(join(persona.directory, 'pid'), String(child.pid));
  try {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const h = await health(persona);
      if (h?.session) {
        if (persona.sessionId && h.session !== persona.sessionId) throw Error('Session identity changed unexpectedly');
        const config = await readJson<Record<string, unknown>>(join(persona.directory, 'acp-connector.jsonc'));
        config.sessionId = h.session;
        await writeJson(join(persona.directory, 'acp-connector.jsonc'), config);
        persona.sessionId = h.session;
        return h.session;
      }
      if (child.exitCode !== null || child.signalCode !== null) throw Error(`Adapter exited; inspect ${join(persona.directory, 'bridge.log')}`);
      await delay(200);
    }
    throw Error(`Adapter startup timed out; inspect ${join(persona.directory, 'bridge.log')}`);
  } catch (error) {
    await stopPersona(persona);
    throw error;
  }
}
export const listProjects = () => native({
  action: 'list'
});
async function createProjectUnlocked(project: string, title: string) {
  project = projectPath(project);
  const directory = teamDirectory(project);
  await mkdir(directory, {
    recursive: true
  });
  const file = join(directory, 'team.json');
  if (await exists(file)) throw Error('Team already exists; use add');
  const manifest: Manifest = {
    id: 'team-' + randomUUID().replaceAll('-', '').slice(0, 8),
    title,
    personas: {}
  };
  const result = await sync(project, manifest);
  await writeJson(file, manifest);
  return result;
}
async function available(port: number) {
  const server = createServer();
  return new Promise<boolean>((resolve, reject) => {
    server.once('error', error => {
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') resolve(false);else reject(error);
    });
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve(true)));
  });
}
async function addPersonaUnlocked(project: string, id: string, title: string, role: string, session = '') {
  const state = await load(project);
  project = state.project;
  const {
    file,
    manifest
  } = state;
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) throw Error('Use a lowercase persona ID with letters, digits, hyphens');
  if (id in manifest.personas) throw Error('Persona already exists');
  const directory = join(teamDirectory(project), id);
  await mkdir(directory, {
    recursive: true
  });
  await mkdir(join(ROOT, '.runtime'), {
    recursive: true
  });
  const ports = await locked(join(ROOT, '.runtime/ports.lock'), async () => {
    const registry = join(ROOT, '.runtime/ports.json'),
      reserved = new Set<number>((await exists(registry)) ? await readJson<number[]>(registry) : []);
    for (const p of Object.values(manifest.personas)) {
      reserved.add(p.httpPort);
      reserved.add(p.a2aPort);
    }
    const ports: number[] = [];
    for (let port = 18800; port < 19999; port++) {
      if (!reserved.has(port) && (await available(port))) {
        ports.push(port);
        if (ports.length === 2) break;
      }
    }
    if (ports.length !== 2) throw Error('No available team ports');
    await writeJson(registry, [...new Set([...reserved, ...ports])].sort((a, b) => a - b));
    return ports;
  });
  await ensure(ROOT, DSH);
  const sessionId = session || (await call<{
    sessionId: string;
  }>(ROOT, '/create', {
    cwd: project,
    title
  })).sessionId;
  const persona: Persona = {
    directory,
    title,
    role,
    httpPort: ports[0],
    a2aPort: ports[1],
    peerId: manifest.id + '-' + id,
    sessionId
  };
  await writeJson(join(directory, 'session.json'), {
    cwd: project,
    mcpServers: []
  });
  await writeJson(join(directory, 'acp-connector.jsonc'), {
    agentCwd: directory,
    sessionConfigPath: join(directory, 'session.json'),
    http: {
      enabled: true,
      host: '127.0.0.1',
      port: ports[0]
    },
    a2a: {
      enabled: true,
      id: persona.peerId,
      host: '127.0.0.1',
      port: ports[1],
      card: {
        name: title,
        description: role
      }
    },
    logLevel: 'info',
    sessionId
  });
  await configure(ROOT, persona);
  await startPersona(persona);
  manifest.personas[id] = persona;
  await writeJson(file, manifest);
  let reply;
  try {
    reply = await ask(persona, `Your continuing team persona is ${title}. Role: ${role}. Project: ${manifest.title}. Preserve previous project memory. You may now use a2a-network tools to contact approved teammates when asked; this supersedes earlier smoke-test instructions forbidding delegation. For this setup test use only a2a-network tools, no filesystem, terminal or reminders. Do not call a peer that is waiting for your reply. The Codex coordinator is the caller of this prompt, not an A2A peer. Report to it by returning your final answer normally; the shared desktop bridge returns the correlated result. Never guess coordinator peer IDs. Briefly acknowledge your identity.`);
  } finally {
    await stopPersona(persona);
  }
  return {
    persona,
    reply,
    registration: await sync(project, manifest)
  };
}
async function askPersonaUnlocked(project: string, persona: string, text: string) {
  const {
    manifest
  } = await load(project);
  return ask(manifest.personas[persona], text);
}
async function lifecycleUnlocked(project: string, action: string) {
  if (!['start', 'stop', 'status', 'sync'].includes(action)) throw Error('Unknown lifecycle action');
  const state = await load(project);
  project = state.project;
  const {
      file,
      manifest
    } = state,
    people = Object.values(manifest.personas);
  if (action === 'status') return Object.fromEntries(await Promise.all(Object.entries(manifest.personas).map(async ([k, p]) => [k, {
    ...p,
    health: await health(p)
  }])));
  if (action === 'sync') return sync(project, manifest);
  if (action === 'stop') {
    for (const p of people) await stopPersona(p);
    return sync(project, manifest);
  }
  await mkdir(join(ROOT, '.runtime'), {
    recursive: true
  });
  await ensure(ROOT, DSH);
  const running = await Promise.all(people.map(async p => (await health(p)) !== null));
  if (running.length && running.every(Boolean)) {
    for (const p of people) await startPersona(p);
    return {
      status: 'already running',
      sessionIds: people.map(p => p.sessionId)
    };
  }
  if (running.some(Boolean)) throw Error('Partially running team; stop it explicitly before starting so pending work is not silently interrupted');
  for (const p of people) await configure(ROOT, p);
  for (const p of people) await startPersona(p);
  await writeJson(file, manifest);
  for (const p of people) {
    await stopPersona(p);
    await startPersona(p);
  }
  for (const p of people) for (const other of people) if (p !== other) await post(`http://127.0.0.1:${p.httpPort}/prompt`, {
    text: '/a2a approve ' + other.peerId
  }, 10000);
  return Object.fromEntries(Object.entries(manifest.personas).map(([k, p]) => [k, {
    sessionId: p.sessionId,
    peerId: p.peerId
  }]));
}
async function setupTeamUnlocked(project: string, coordinatorThread: string) {
  coordinatorThread = uuid(coordinatorThread);
  const initial = await load(project);
  project = initial.project;
  return locked(join(teamDirectory(project), 'setup.lock'), async () => {
    const {
        manifest
      } = await load(project),
      people = manifest.personas,
      sessions = Object.fromEntries(Object.entries(people).map(([name, p]) => [name, p.sessionId])),
      values = Object.values(sessions);
    if (!values.length || values.some(s => !s) || new Set(values).size !== values.length) throw Error('Setup requires distinct saved persona session IDs');
    if (!(await exists(ADAPTER)) || (await stat(ADAPTER)).isFile() === false) throw Error('Adapter build missing; install the pinned dependencies first');
    for (const executable of ['node', 'codex']) {
      try {
        await run('/usr/bin/which', [executable]);
      } catch {
        throw Error('Required executable missing: ' + executable);
      }
    }
    const running: boolean[] = [];
    for (const [name, p] of Object.entries(people)) {
      const identity = await readJson<HostIdentity>(join(p.directory, 'host-client.json')),
        config = await readJson<{
          sessionId: string;
        }>(join(p.directory, 'acp-connector.jsonc'));
      if (identity.sessionId !== sessions[name] || config.sessionId !== sessions[name] || !identity.clientId) throw Error(`Saved identity mismatch for ${name}; inspect before setup`);
      const current = await health(p);
      if (current && current.session !== sessions[name]) throw Error(`Running session mismatch for ${name}; inspect before setup`);
      running.push(current !== null);
    }
    if (running.some(Boolean) && !running.every(Boolean)) throw Error('Partially running team; inspect before setup');
    const completed: string[] = [];
    let stage = 'adapters';
    try {
      await lifecycleUnlocked(project, 'start');
      completed.push(stage);
      const {
        manifest: current
      } = await load(project);
      const currentSessions = Object.fromEntries(Object.entries(current.personas).map(([n, p]) => [n, p.sessionId]));
      if (Object.keys(currentSessions).length !== values.length || Object.entries(sessions).some(([n, s]) => currentSessions[n] !== s)) throw Error('Session identities changed during setup; inspect before retrying');
      stage = 'registration';
      await sync(project, current);
      completed.push(stage);
      stage = 'bindings';
      const store = new Store(DATABASE);
      try {
        for (const [name, session] of Object.entries(sessions)) store.bind(project, name, session, coordinatorThread);
      } finally {
        store.close();
      }
      completed.push(stage);
      stage = 'worker';
      await ensureWorker();
      completed.push(stage);
    } catch (error) {
      throw Error(`Setup failed at ${stage}; completed: ${JSON.stringify(completed)}. ${errorText(error)}. Inspect before retrying; no automatic rollback or retry.`);
    }
    return {
      status: 'ready',
      project,
      coordinatorThread,
      sessions,
      completed
    };
  });
}

// Hold the same project lock as cleanup across native effects, not just manifest reads.
function guarded<A extends unknown[], R>(operation: (project: string, ...args: A) => Promise<R>) {
  return async (project: string, ...args: A): Promise<R> => {
    project = projectPath(project);
    const lock = (await projectLock(ROOT, project))!;
    try {
      assertProjectOpen(DATABASE, project);
      return await operation(project, ...args);
    } finally {
      await lock.close();
    }
  };
}
export const createProject = guarded(createProjectUnlocked);
export const addPersona = guarded(addPersonaUnlocked);
export const askPersona = guarded(askPersonaUnlocked);
export const lifecycle = guarded(lifecycleUnlocked);
export const setupTeam = guarded(setupTeamUnlocked);
