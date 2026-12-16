import { inspectSession, type SessionReader } from './native.ts';
type SessionRow = { sessionId: string; projections?: unknown };
interface Workspace {
  id: string;
  title: string;
  path: string;
  sessionIds: string[];
  attachSession(id: string): Promise<void>;
  setTitle(title: string): Promise<void>;
}
interface RegistrationContext extends SessionReader {
  workspaceRegistry: {
    list(): Workspace[];
    create(path: string, title: string): Promise<Workspace>;
  };
  sessionController: SessionReader['sessionController'] & {
    listState: { list(signal: AbortSignal): Promise<SessionRow[]> };
    list(request: object, signal: AbortSignal): Promise<{items: SessionRow[]}>;
  };
  emit(name: string, row: unknown): void;
}
import { readFile, writeFile } from 'node:fs/promises';
export const name = 'dsh-team-registration';
export const inject = ['workspaceRegistry', 'sessionController', 'sessionProjectionCache'];
export async function apply(ctx: RegistrationContext, config: {
  request: string;
  result: string;
}) {
  const request: {
    action?: string;
    path: string;
    title: string;
    sessionIds: string[];
  } = JSON.parse(await readFile(config.request, 'utf8'));
  try {
    if (request.action === 'list') {
      await writeFile(config.result, JSON.stringify(ctx.workspaceRegistry.list().map(w => ({
        id: w.id,
        title: w.title,
        path: w.path,
        sessionIds: w.sessionIds
      })), null, 2));
      return;
    }
    if (request.action !== undefined) throw Error('Unsupported registration action');
    const workspace = await ctx.workspaceRegistry.create(request.path, request.title);
    const sessions = [];
    for (const sessionId of request.sessionIds) {
      await workspace.attachSession(sessionId);
      const { history, cwd, snapshot } = await inspectSession(ctx, sessionId);
      const controller = ctx.sessionController;
      const signal = new AbortController().signal;
      const rows = controller.inspect
        ? await controller.listState.list(signal)
        : (await controller.list({}, signal)).items;
      const row = rows.find(s => s.sessionId === sessionId);
      if (!row) throw Error(`Session not listed: ${sessionId}`);
      row.projections = {
        kind: 'sequenced',
        ...snapshot
      };
      ctx.emit('api-session/added', row);
      sessions.push({
        sessionId,
        title: snapshot.values.title,
        cwd,
        eventCount: history.events.length
      });
    }
    await workspace.setTitle(workspace.title);
    if (request.sessionIds.some(id => !workspace.sessionIds.includes(id))) throw Error('Project membership validation failed');
    await writeFile(config.result, JSON.stringify({
      workspaceId: workspace.id,
      title: workspace.title,
      path: workspace.path,
      sessionIds: workspace.sessionIds,
      sessions
    }, null, 2));
  } catch (e) {
    await writeFile(config.result, JSON.stringify({
      error: String(e)
    }));
  }
}
