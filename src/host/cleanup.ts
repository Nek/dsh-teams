import { inspectSession, type SessionReader } from './native.ts';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
export interface CleanupSession {
  id: string;
  title: string;
  history: string;
  archived: boolean;
}
export interface CleanupSnapshot {
  id: string;
  title: string;
  path: string;
  sessions: CleanupSession[];
}
interface Workspace {
  id: string;
  title: string;
  path: string;
  sessionIds: string[];
}
export interface CleanupContext extends SessionReader {
  workspaceRegistry: {
    list(): Workspace[];
    archivedSessionIds: string[];
    archiveSession(id: string): Promise<void>;
    enqueueOperation<T>(operation: () => Promise<T>): Promise<T>;
    deleteKnown(id: string): Promise<boolean>;
  };
  waterfall(name: string, payload: {
    sessionId: string;
  }, fallback: () => Promise<unknown[]>): Promise<unknown[]>;
}
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export async function snapshot(ctx: CleanupContext, project: string): Promise<CleanupSnapshot> {
  const workspaces = ctx.workspaceRegistry.list();
  const matches = workspaces.filter(w => w.path === project);
  if (matches.length !== 1) throw Error('Expected exactly one native project');
  const w = matches[0],
    sessions: CleanupSession[] = [];
  for (const id of [...w.sessionIds].sort()) {
    if (workspaces.some(other => other.id !== w.id && other.sessionIds.includes(id))) throw Error('Session belongs to another project');
    const { history, cwd, snapshot } = await inspectSession(ctx, id);
    if (cwd !== project) throw Error('Session project identity mismatch');
    const activity = await ctx.waterfall('workspace/session-activity', {
      sessionId: id
    }, async () => []);
    if (activity.length) throw Error('Session has active work');
    sessions.push({
      id,
      title: snapshot.values.title,
      history: digest(history),
      archived: ctx.workspaceRegistry.archivedSessionIds.includes(id)
    });
  }
  return {
    id: w.id,
    title: w.title,
    path: w.path,
    sessions
  };
}
export async function archiveProject(ctx: CleanupContext, expected: CleanupSnapshot) {
  if (typeof ctx.workspaceRegistry.enqueueOperation !== 'function' || typeof ctx.workspaceRegistry.deleteKnown !== 'function') throw Error('DSH guarded registration removal is unavailable');
  if (digest(await snapshot(ctx, expected.path)) !== digest(expected)) throw Error('Native project changed; prepare a new plan');
  const archived: string[] = [];
  try {
    for (const s of expected.sessions) {
      // Native archival refuses reported activity. Never pass stopActivity.
      await ctx.workspaceRegistry.archiveSession(s.id);
      archived.push(s.id);
    }
    // This is the installed registry's delete() implementation, with validation inside its queue.
    await ctx.workspaceRegistry.enqueueOperation(async () => {
      const current = await snapshot(ctx, expected.path);
      const desired = {
        ...expected,
        sessions: expected.sessions.map(s => ({
          ...s,
          archived: true
        }))
      };
      if (digest(current) !== digest(desired)) throw Error('Project changed during archival');
      if (!(await ctx.workspaceRegistry.deleteKnown(expected.id))) throw Error('Project registration disappeared');
    });
    return {
      archived,
      unregistered: true,
      historiesRetained: true
    };
  } catch (error) {
    throw Error(`Cleanup incomplete; archived so far: ${JSON.stringify(archived)}. ${String(error)}. Inspect; never automatically retry.`);
  }
}
export const name = 'dsh-team-registration';
export const inject = ['workspaceRegistry', 'sessionController', 'sessionProjectionCache'];
export async function apply(ctx: CleanupContext, config: {
  request: string;
  result: string;
}) {
  const request = JSON.parse(await readFile(config.request, 'utf8'));
  try {
    let result;
    if (request.action === 'inspect') result = await snapshot(ctx, request.project);else if (request.action === 'archive-project') result = await archiveProject(ctx, request.expected);else throw Error('Unsupported cleanup operation');
    await writeFile(config.result, JSON.stringify(result));
  } catch (error) {
    await writeFile(config.result, JSON.stringify({
      error: String(error)
    }));
  }
}
