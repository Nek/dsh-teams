import { defineActor, defineMessages, type ActorPlugin, type SpawnedFrom } from 'posipaki';
import { BaseHost } from './base.ts';
import { observeDsh } from './native.ts';
import type { Context, Mount, Record, Cancel, Prompt, Result, Claim, Event } from './types.d.ts';
type Outcome<T> = {
  value: T;
} | {
  error: unknown;
};
type Entry = {
  identity: string;
  promise: Promise<Result>;
  resolve: (v: Result) => void;
  reject: (e: unknown) => void;
  done: boolean;
  sessionId: string;
};
type Work = {
  id: string;
  sessionId: string;
  content: Prompt['prompt'];
};
type OperationResult = {
  type: 'OP';
  key: string;
  outcome: Outcome<unknown>;
};
// Only this leaf translates promise-based DSH operations into messages.
const operation = defineActor({
  outMessages: defineMessages<OperationResult>(),
  setup(args: {
    key: string;
    run: () => Promise<unknown>;
  }) {
    return args;
  },
  async afterStart() {
    let outcome: Outcome<unknown>;
    try {
      outcome = {
        value: await this.state.run()
      };
    } catch (error) {
      outcome = {
        error
      };
    }
    await this.emit({
      type: 'OP',
      key: this.state.key,
      outcome
    });
    this.exit();
  },
  handlers: {}
});
type RequestMessage = {
  type: 'START';
} | {
  type: 'RETIRE';
} | {
  type: 'ABANDON';
} | {
  type: 'CANCEL';
  token: number;
} | {
  type: 'CLAIM';
  claim: Claim;
} | {
  type: 'EVENT';
  session: object;
  event: Event;
} | {
  type: 'TIMEOUT';
} | OperationResult;
type RequestOutput = {
  type: 'RESULT';
  id: string;
  outcome: Outcome<Result>;
} | {
  type: 'ACK';
  token: number;
  outcome: Outcome<{
    cancelled: boolean;
  }>;
};
const request = defineActor({
  inMessages: defineMessages<RequestMessage>(),
  outMessages: defineMessages<RequestOutput>(),
  setup(args: {
    host: ActorHost;
    r: Record;
    work: Work;
  }) {
    return {
      ...args,
      started: false,
      admissionFinished: false,
      sent: false,
      retired: false,
      cancelled: false,
      turn: undefined as number | undefined,
      native: null as ReturnType<typeof observeDsh> | null,
      chunks: [] as string[],
      outcome: null as Outcome<Result> | null,
      operations: new Set<string>(),
      cleanup: [] as (() => void)[]
    };
  },
  methods: {
    release() {
      for (const dispose of this.state.cleanup.splice(0)) dispose();
    },
    maybeExit() {
      if (this.state.retired && !this.state.operations.size) this.exit();
    },
    async finish(outcome: Outcome<Result>) {
      const s = this.state;
      s.outcome ??= outcome;
      if (!s.sent && s.admissionFinished) {
        s.sent = true;
        this.release();
        await this.emit({
          type: 'RESULT',
          id: s.work.id,
          outcome: s.outcome
        });
      }
      this.maybeExit();
    },
    async launch(key: string, run: () => Promise<unknown>) {
      this.state.operations.add(key);
      await this.fork(operation, {
        key,
        run
      }, {
        name: key
      });
    }
  },
  handlers: {
    RETIRE() {
      this.state.retired = true;
      this.maybeExit();
    },
    ABANDON() {
      if (!this.state.started) {
        this.state.admissionFinished = true;
        return this.finish({
          error: Error('Session failed before admission')
        });
      }
    },
    async START() {
      const s = this.state;
      if (s.started || s.sent) return;
      s.started = true;
      const {
        host,
        r,
        work
      } = s;
      s.native = observeDsh(host.ctx, r.agent, work.sessionId, work.id, msg => this.ctx.sendSelf(msg));
      s.cleanup.push(s.native.dispose);
      const timer = setTimeout(() => this.ctx.sendSelf({
        type: 'TIMEOUT'
      }), host.timeoutMs);
      s.cleanup.push(() => clearTimeout(timer));
      await this.launch('admission', () => host.ctx.sessionController.prompt({
        sessionId: work.sessionId,
        requestId: work.id,
        mode: 'queue',
        content: work.content.map(p => p.type === 'image' ? {
          type: 'image',
          mediaType: p.mimeType,
          data: p.data
        } : p)
      }, new AbortController().signal));
    },
    CLAIM({
      claim
    }) {
      const s = this.state;
      if (claim.agent === s.r.agent && claim.message.source?.rpcId === s.work.id) s.turn = claim.turn;
    },
    EVENT({
      session,
      event
    }) {
      const s = this.state;
      if (s.sent || session !== s.r.agent.session || s.turn === undefined || event.data?.turn !== s.turn) return;
      if (event.type === 'assistant/message') for (const b of event.data.message!.content) if (b.type === 'text') s.chunks.push(b.text!);
      if (event.type === 'turn/end') {
        const kind = event.data.reason!.kind;
        return this.finish(kind === 'error' ? {
          error: Error('DSH turn failed')
        } : {
          value: {
            response: s.chunks.join(''),
            stopReason: s.cancelled || kind === 'interrupted' ? 'cancelled' : kind === 'max-tokens' ? 'max_tokens' : 'end_turn'
          }
        });
      }
    },
    async CANCEL({
      token
    }) {
      const s = this.state,
        {
          host,
          r,
          work
        } = s;
      const ack = (outcome: Outcome<{
        cancelled: boolean;
      }>) => this.emit({
        type: 'ACK',
        token,
        outcome
      });
      if (s.sent) {
        await ack({
          value: {
            cancelled: false
          }
        });
        return;
      }
      if (!s.started) {
        s.admissionFinished = true;
        await ack({
          value: {
            cancelled: true
          }
        });
        await this.finish({
          value: {
            response: '',
            stopReason: 'cancelled'
          }
        });
        return;
      }
      const queued = [...r.agent.inbox.nextTurn, ...r.agent.inbox.nextStep].find(m => m.source?.rpcId === work.id);
      if (queued) {
        await this.launch(String(token), () => host.ctx.sessionController.updateQueue({
          sessionId: work.sessionId,
          itemId: queued.id,
          action: {
            kind: 'remove'
          }
        }));
        return;
      }
      s.cancelled = true;
      try {
        s.native!.cancel();
        await ack({
          value: {
            cancelled: true
          }
        });
      } catch (error) {
        s.cancelled = false;
        await ack({
          error
        });
      }
    },
    async OP({
      key,
      outcome
    }) {
      const s = this.state;
      s.operations.delete(key);
      if (key === 'admission') {
        s.admissionFinished = true;
        if ('error' in outcome) s.outcome = {
          error: outcome.error
        };else if ((outcome.value as {
          accepted: boolean;
        }).accepted !== true) s.outcome = {
          error: Error('DSH did not accept prompt')
        };
        if (s.outcome) await this.finish(s.outcome);
      } else {
        await this.emit({
          type: 'ACK',
          token: Number(key),
          outcome: 'error' in outcome ? outcome : {
            value: {
              cancelled: true
            }
          }
        });
        if (!('error' in outcome)) await this.finish({
          value: {
            response: '',
            stopReason: 'cancelled'
          }
        });
      }
      this.maybeExit();
    },
    TIMEOUT() {
      return this.finish({
        error: Error('DSH reply timed out; work may still be queued or running. Do not resubmit automatically.')
      });
    }
  },
  async onChildExit(name) {
    const key = name.slice(name.lastIndexOf(':') + 1);
    if (this.state.operations.has(key)) this.ctx.sendSelf({
      type: 'OP',
      key,
      outcome: {
        error: Error('DSH operation actor exited without a result')
      }
    });
  },
  onStopRequested() {/* Drain owned operations; local stop is not DSH cancellation. */},
  beforeEnd() {
    this.release();
  }
});
type RequestHandle = SpawnedFrom<typeof request>;
const controller = defineActor({
  inMessages: defineMessages<RequestOutput | {
    type: 'ENQUEUE';
    work: Work;
  } | {
    type: 'CANCEL';
    id: string;
    token: number;
  } | {
    type: 'DRAIN';
  }>(),
  setup(args: {
    host: ActorHost;
    r: Record;
  }) {
    return {
      ...args,
      requests: new Map<string, {
        child: RequestHandle;
        done: boolean;
      }>(),
      queue: [] as string[],
      cancellations: new Map<number, string>(),
      active: null as string | null,
      draining: false
    };
  },
  methods: {
    pump() {
      const s = this.state;
      if (!s.active) {
        while (s.queue.length) {
          const id = s.queue.shift()!;
          const slot = s.requests.get(id);
          if (slot && !slot.done) {
            s.active = id;
            slot.child.send({
              type: 'START'
            });
            break;
          }
        }
      }
      if (s.draining && !s.requests.size) this.exit();
    }
  },
  handlers: {
    async ENQUEUE({
      work
    }) {
      const s = this.state;
      const child = await this.fork(request, {
        host: s.host,
        r: s.r,
        work
      }, {
        name: work.id
      });
      s.requests.set(work.id, {
        child,
        done: false
      });
      s.queue.push(work.id);
      this.pump();
    },
    CANCEL({
      id,
      token
    }) {
      const slot = this.state.requests.get(id);
      if (!slot || slot.done) this.state.host.ack(token, {
        value: {
          cancelled: false
        }
      });else {
        this.state.cancellations.set(token, id);
        slot.child.send({ type: 'CANCEL', token });
      }
    },
    RESULT({
      id,
      outcome
    }) {
      const s = this.state;
      const slot = s.requests.get(id)!;
      slot.done = true;
      // Earlier forwarded cancellations must be acknowledged before the child exits.
      slot.child.send({ type: 'RETIRE' });
      s.host.finish(s.r, id, outcome);
      if (s.active === id) s.active = null;
      this.pump();
    },
    ACK({
      token,
      outcome
    }) {
      this.state.cancellations.delete(token);
      this.state.host.ack(token, outcome);
    },
    DRAIN() {
      this.state.draining = true;
      this.pump();
    }
  },
  onChildExit(name) {
    const s = this.state;
    const id = name.slice(this.name.length + 1);
    const slot = s.requests.get(id);
    if (slot && !slot.done) {
      s.host.fail(s.r, Error('Request actor exited without a result'));
      s.queue = [];
      s.draining = true;
      for (const [other, entry] of s.requests) if (other !== id) entry.child.send({
        type: 'ABANDON'
      });
    }
    s.requests.delete(id);
    for (const [token, requestId] of s.cancellations) if (requestId === id) {
      s.cancellations.delete(token);
      s.host.ack(token, { error: Error('Request actor exited before cancellation acknowledgement') });
    }
    if (s.active === id) s.active = null;
    this.pump();
  },
  onStopRequested() {
    this.state.draining = true;
    this.pump();
  }
});
export class ActorHost extends BaseHost {
  // Boundary cache: identity and promise/result only. Lifecycle state belongs to actors.
  tasks = new Map<string, Entry>();
  controllers = new Map<string, SpawnedFrom<typeof controller>>();
  replies = new Map<number, {
    sessionId: string;
    resolve: (v: {
      cancelled: boolean;
    }) => void;
    reject: (e: unknown) => void;
  }>();
  sequence = 0;
  expected = new Set<string>();
  fault: unknown;
  plugins: ActorPlugin[];
  constructor(ctx: Context, mount: Mount, timeoutMs = 240000, plugins: ActorPlugin[] = []) {
    super(ctx, mount, timeoutMs);
    this.plugins = plugins;
  }
  async attached(id: string, r: Record) {
    this.expected.delete(id);
    const lane = await controller.spawn({
      host: this,
      r
    }, {
      name: id,
      addPlugins: this.plugins
    });
    this.controllers.set(id, lane);
    void lane.wait().then(() => {
      this.controllers.delete(id);
      if (!this.expected.delete(id)) this.fail(r, Error('Session actor exited unexpectedly'));
    });
  }
  async detaching(id: string, _r: Record) {
    const lane = this.controllers.get(id);
    if (lane) {
      this.expected.add(id);
      lane.send({
        type: 'DRAIN'
      });
      await lane.wait();
    }
  }
  prompt(p: Prompt): Promise<Result> {
    const r = this.validate(p),
      identity = JSON.stringify({
        sessionId: p.sessionId,
        clientId: p.clientId,
        prompt: p.prompt
      });
    const previous = this.tasks.get(p.requestId);
    if (previous) {
      if (previous.identity !== identity) throw Error('Request ID reused with different content');
      return previous.promise;
    }
    const deferred = Promise.withResolvers<Result>();
    void deferred.promise.catch(() => {});
    this.tasks.set(p.requestId, {
      ...deferred,
      identity,
      sessionId: p.sessionId,
      done: false
    });
    r.pending++;
    this.controllers.get(p.sessionId)!.send({
      type: 'ENQUEUE',
      work: {
        id: p.requestId,
        sessionId: p.sessionId,
        content: p.prompt
      }
    });
    return deferred.promise;
  }
  finish(r: Record, id: string, outcome: Outcome<Result>) {
    const t = this.tasks.get(id)!;
    if (t.done) return;
    t.done = true;
    r.pending--;
    if ('error' in outcome) t.reject(outcome.error);else t.resolve(outcome.value);
    if (this.tasks.size > 1000) for (const [key, entry] of this.tasks) if (entry.done) {
      this.tasks.delete(key);
      break;
    }
  }
  ack(token: number, outcome: Outcome<{
    cancelled: boolean;
  }>) {
    const reply = this.replies.get(token);
    if (!reply) return;
    this.replies.delete(token);
    if ('error' in outcome) reply.reject(outcome.error);else reply.resolve(outcome.value);
  }
  fail(r: Record, error: unknown) {
    this.fault ??= error;
    this.closing = true;
    for (const [id, t] of this.tasks) if (!t.done && this.sessions.get(t.sessionId) === r) this.finish(r, id, {
      error
    });
    for (const [token, reply] of this.replies) if (this.sessions.get(reply.sessionId) === r) this.ack(token, {
      error
    });
  }
  async cancel({
    sessionId,
    clientId,
    requestId
  }: Cancel) {
    this.owned(sessionId, clientId);
    const t = this.tasks.get(requestId);
    if (!t || t.sessionId !== sessionId || t.done) return {
      cancelled: false
    };
    const reply = Promise.withResolvers<{
        cancelled: boolean;
      }>(),
      token = ++this.sequence;
    this.replies.set(token, {
      ...reply,
      sessionId
    });
    this.controllers.get(sessionId)!.send({
      type: 'CANCEL',
      id: requestId,
      token
    });
    return reply.promise;
  }
  async close() {
    this.beginClose();
    const lanes = [...this.controllers];
    for (const [id, lane] of lanes) {
      this.expected.add(id);
      lane.send({
        type: 'DRAIN'
      });
    }
    await Promise.all(lanes.map(([, lane]) => lane.wait()));
    await this.dispose();
    if (this.fault) throw this.fault;
  }
}
