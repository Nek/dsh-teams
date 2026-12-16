import type { Context, Agent, Claim, Event } from './types.d.ts';
type NativeMessage = {
  type: 'CLAIM';
  claim: Claim;
} | {
  type: 'EVENT';
  session: object;
  event: Event;
};
// Native ownership may change before queued actor messages are processed.
export function observeDsh(ctx: Context, agent: Agent, sessionId: string, requestId: string, send: (msg: NativeMessage) => void) {
  let owner: string | undefined;
  const offClaim = ctx.on('agent/inbox/claimed', claim => {
    if (claim.agent === agent) owner = claim.message.source?.rpcId;
    send({
      type: 'CLAIM',
      claim
    });
  });
  const offEvent = ctx.on('session/event', (session, event) => send({
    type: 'EVENT',
    session,
    event
  }));
  return {
    cancel() {
      if (owner !== requestId) throw Error('Request is being admitted or no longer owns the turn; inspect before cancelling');
      return ctx.sessionController.cancel({
        sessionId
      });
    },
    dispose() {
      offClaim();
      offEvent();
    }
  };
}

type SessionHeader = { cwd?: string };
type SessionHistory = { inheritedEventCount: number; events: unknown[] };
type Snapshot = { values: { title: string } };
export interface SessionReader {
  get(name: 'sessionQuery'): {
    readSession(id: string): Promise<SessionHistory & { session: SessionHeader }>;
  };
  sessionController: {
    inspect?(id: string): Promise<SessionHistory & { meta: SessionHeader }>;
    projections(request: { sessionId: string }, signal: AbortSignal): Promise<(Snapshot & { kind: string }) | null>;
  };
  sessionProjectionCache: {
    coldSnapshot(meta: SessionHeader, count: number, events: unknown[]): Snapshot;
  };
}

// Registration and guarded cleanup require exact projections and the full history.
export async function inspectSession(ctx: SessionReader, sessionId: string) {
  const controller = ctx.sessionController;
  if (controller.inspect) {
    const history = await controller.inspect(sessionId);
    const snapshot = ctx.sessionProjectionCache.coldSnapshot(history.meta, history.inheritedEventCount, history.events);
    return { history, cwd: history.meta.cwd, snapshot };
  }
  const history = await ctx.get('sessionQuery').readSession(sessionId);
  const snapshot = await controller.projections({ sessionId }, new AbortController().signal);
  if (snapshot?.kind !== 'sequenced') throw Error('Expected a sequenced session snapshot. Check for missing sessions or pending migration.');
  return { history, cwd: history.session.cwd, snapshot };
}
