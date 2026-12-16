import { realpath } from 'node:fs/promises';

// DSH owns every agent. This service owns only adapter tool mounts and pending replies.
import type { Context, Mount, Attachment, Identity, Prompt, Record, Block } from './types.d.ts';
export class BaseHost {
  sessions = new Map<string, Record>();
  attaching = new Set<string>();
  closing = false;
  ctx: Context;
  mount: Mount;
  timeoutMs: number;
  assertOpen() {
    if (this.closing) throw Error('Host closing');
  }
  async attached(_id: string, _record: Record) {}
  async detaching(_id: string, _record: Record) {}
  beginClose() {
    if (this.attaching.size) throw Error('Attachment in progress');
    this.closing = true;
  }
  async dispose() {
    for (const [id, r] of this.sessions) {
      await r.agent.whenIdle?.();
      for (const m of [...r.mounts].reverse()) await m.dispose();
      this.sessions.delete(id);
    }
  }
  validate(p: Prompt) {
    this.assertOpen();
    const r = this.owned(p.sessionId, p.clientId);
    if (typeof p.requestId !== 'string' || !p.requestId || !Array.isArray(p.prompt) || !p.prompt.length || p.prompt.some(b => !validBlock(b)) || !p.prompt.some(b => b.type === 'image' || b.text.trim())) throw Error('A nonempty text/image prompt and requestId are required');
    return r;
  }
  constructor(ctx: Context, mount: Mount, timeoutMs = 240000) {
    this.ctx = ctx;
    this.mount = mount;
    this.timeoutMs = timeoutMs;
  }
  async attach({
    sessionId,
    cwd,
    mcpServers,
    clientId
  }: Attachment) {
    this.assertOpen();
    if (!clientId || !sessionId || !Array.isArray(mcpServers)) throw Error('Invalid attachment');
    const existing = this.sessions.get(sessionId);
    if (existing && existing.clientId === clientId && existing.spec === JSON.stringify(mcpServers)) {
      this.owned(sessionId, clientId);
      return {
        sessionId
      };
    }
    if (existing || this.attaching.has(sessionId)) throw Error('Session already has an adapter');
    this.attaching.add(sessionId);
    const mounts = [];
    try {
      const controller = this.ctx.sessionController;
      const header = controller.inspect
        ? (await controller.inspect(sessionId)).meta
        : (await this.ctx.get('sessionQuery').readTitleSnapshot(sessionId)).session;
      if ((await realpath(header.cwd)) !== (await realpath(cwd))) throw Error('Session workspace mismatch');
      const resolved = await this.ctx.sessionController.resolveAgent(sessionId);
      if (resolved.error) throw resolved.error;
      const agent = resolved.agent;
      if (!agent) throw Error('Session unavailable');
      // Tools must not change halfway through an existing desktop turn.
      if (agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) throw Error('Session has active or queued work; retry attachment after it finishes');
      for (const server of mcpServers) mounts.push(await this.mount(agent, server, cwd));
      const record = {
        agent,
        clientId,
        mounts,
        spec: JSON.stringify(mcpServers),
        pending: 0
      };
      await this.attached(sessionId, record);
      this.sessions.set(sessionId, record);
      return {
        sessionId
      };
    } catch (error) {
      await Promise.allSettled(mounts.map(m => m.dispose()));
      throw error;
    } finally {
      this.attaching.delete(sessionId);
    }
  }
  owned(sessionId: string, clientId: string) {
    const record = this.sessions.get(sessionId);
    if (!record || record.clientId !== clientId) throw Error('Adapter does not own this attachment');
    if (this.ctx.agents.get(sessionId) !== record.agent) throw Error('Desktop agent changed; reconnect adapter');
    return record;
  }
  async models({
    sessionId,
    clientId
  }: Identity) {
    this.owned(sessionId, clientId);
    const controller = this.ctx.sessionController;
    const catalog = controller.modelCatalog
      ? await controller.modelCatalog()
      : await this.ctx.get('modelController').catalog();
    const state = await this.ctx.sessionController.projections({
      sessionId
    }, new AbortController().signal);
    const current = state?.values?.modelSelection?.next ?? catalog.default;
    return {
      configOptions: [{
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: current.provider + '/' + current.model,
        options: catalog.groups.flatMap(g => g.models.map(m => ({
          value: g.id + '/' + m.id,
          name: m.name
        })))
      }]
    };
  }
  async setModel({
    sessionId,
    clientId,
    modelId
  }: Identity & {
    modelId: string;
  }) {
    const state = await this.models({
      sessionId,
      clientId
    });
    if (!state.configOptions[0].options.some(m => m.value === modelId)) throw Error('Unknown model');
    const split = modelId.indexOf('/');
    await this.ctx.sessionController.selectModel({
      sessionId,
      provider: modelId.slice(0, split),
      model: modelId.slice(split + 1)
    });
    return this.models({
      sessionId,
      clientId
    });
  }
  status() {
    return [...this.sessions].map(([sessionId, r]) => ({
      sessionId,
      pending: r.pending,
      status: r.agent.status
    }));
  }
  async detach({
    sessionId,
    clientId
  }: Identity) {
    const r = this.owned(sessionId, clientId);
    if (r.pending || r.agent.status !== 'idle' || r.agent.inbox.nextTurn.length || r.agent.inbox.nextStep.length) throw Error('Session has active or queued work; cannot detach tools');
    await this.detaching(sessionId, r);
    for (const mount of [...r.mounts].reverse()) await mount.dispose();
    this.sessions.delete(sessionId);
    return {
      detached: true
    };
  }
}
function validBlock(p: Block) {
  if (p?.type === 'text') return typeof p.text === 'string';
  return p?.type === 'image' && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(p.mimeType) && typeof p.data === 'string' && p.data.length > 0 && p.data.length <= 27962028 && Buffer.from(p.data, 'base64').toString('base64') === p.data;
}
