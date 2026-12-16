import { defineActor, defineMessages } from 'posipaki';
import type { Store, Job, Report, Result } from '../reporting/store.ts';
import { reportMessage } from '../reporting/store.ts';
import { errorText } from '../runtime/files.ts';
type Outcome = {
  value: Result | string;
} | {
  error: unknown;
};
const attempt = defineActor({
  outMessages: defineMessages<{
    type: 'RESULT';
    outcome: Outcome;
  }>(),
  setup(args: {
    run: () => Promise<Result | string>;
  }) {
    return args;
  },
  async afterStart() {
    let outcome: Outcome;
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
      type: 'RESULT',
      outcome
    });
    this.exit();
  },
  handlers: {},
  onStopRequested() {/* Drain: stopping this process is not cancellation of the external effect. */}
});
export interface WorkerIO {
  store: Store;
  execute: (job: Job) => Promise<Result>;
  send: (thread: string, message: string) => Promise<string>;
  pollMs?: number;
}
const lane = defineActor({
  inMessages: defineMessages<{
    type: 'POLL';
  } | {
    type: 'DRAIN';
  } | {
    type: 'RESULT';
    outcome: Outcome;
  }>(),
  outMessages: defineMessages<{
    type: 'FAULT';
    error: unknown;
  }>(),
  setup(args: WorkerIO & {
    kind: 'jobs' | 'outbox';
  }) {
    return {
      ...args,
      active: null as Job | Report | null,
      draining: false,
      timer: undefined as ReturnType<typeof setTimeout> | undefined
    };
  },
  afterStart() {
    this.ctx.sendSelf({
      type: 'POLL'
    });
  },
  methods: {
    next(idle = false) {
      const s = this.state;
      if (s.draining) {
        if (!s.active) this.exit();
      } else if (idle) {
        s.timer = setTimeout(() => this.ctx.sendSelf({
          type: 'POLL'
        }), s.pollMs ?? 200);
      } else {
        this.ctx.sendSelf({type: 'POLL'});
      }
    },
    async fail(error: unknown) {
      this.state.draining = true;
      await this.emit({
        type: 'FAULT',
        error
      });
      this.exit();
    }
  },
  handlers: {
    async POLL() {
      const s = this.state;
      if (s.draining || s.active) return;
      try {
        s.active = s.kind === 'jobs' ? s.store.claim('jobs') ?? null : s.store.claim('outbox') ?? null;
        if (!s.active) {
          this.next(true);
          return;
        }
        const row = s.active;
        await this.fork(attempt, {
          run: s.kind === 'jobs' ? () => s.execute(row as Job) : () => s.send(row.thread, reportMessage(row as Report))
        }, {
          name: row.id
        });
      } catch (error) {
        await this.fail(error);
      }
    },
    async RESULT({
      outcome
    }) {
      const s = this.state;
      if (!s.active) return;
      try {
        if (s.kind === 'jobs') s.store.finish(s.active as Job, 'value' in outcome ? outcome.value as Result : null, 'error' in outcome ? errorText(outcome.error) : null);else s.store.delivery(s.active as Report, 'value' in outcome ? outcome.value as string : null, 'error' in outcome ? errorText(outcome.error) : null);
        s.active = null;
        this.next();
      } catch (error) {
        await this.fail(error);
      }
    },
    DRAIN() {
      this.state.draining = true;
      clearTimeout(this.state.timer);
      if (!this.state.active) this.exit();
    }
  },
  onChildExit(name) {
    if (this.state.active && name.endsWith(':' + this.state.active.id)) return this.fail(Error('Worker attempt exited without a result; inspect uncertain work'));
  },
  onStopRequested() {
    this.ctx.sendSelf({
      type: 'DRAIN'
    });
  },
  beforeEnd() {
    clearTimeout(this.state.timer);
  }
});
const worker = defineActor({
  inMessages: defineMessages<{
    type: 'DRAIN';
  } | {
    type: 'FAULT';
    error: unknown;
  }>(),
  setup(args: WorkerIO & {
    failed: (error: unknown) => void;
  }) {
    return {
      ...args,
      draining: false,
      children: [] as Awaited<ReturnType<typeof lane.spawn>>[],
      remaining: 2
    };
  },
  async afterStart() {
    for (const kind of ['jobs', 'outbox'] as const) this.state.children.push(await this.fork(lane, {
      store: this.state.store,
      execute: this.state.execute,
      send: this.state.send,
      pollMs: this.state.pollMs,
      kind
    } as WorkerIO & {
      kind: 'jobs' | 'outbox';
    }, {
      name: kind
    }));
  },
  handlers: {
    DRAIN() {
      this.state.draining = true;
      for (const child of this.state.children) child.send({
        type: 'DRAIN'
      });
    },
    FAULT({
      error
    }) {
      this.state.failed(error);
      this.state.draining = true;
      for (const child of this.state.children) child.send({
        type: 'DRAIN'
      });
    }
  },
  onChildExit() {
    const s = this.state;
    if (!s.draining) {
      s.failed(Error('Worker lane exited unexpectedly'));
      this.ctx.sendSelf({
        type: 'DRAIN'
      });
    }
    if (--s.remaining === 0) this.exit();
  },
  onStopRequested() {
    this.ctx.sendSelf({
      type: 'DRAIN'
    });
  }
});
export async function startWorker(io: WorkerIO) {
  let failure: unknown;
  let failed = false;
  const actor = await worker.spawn({
    ...io,
    failed(error) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }
  }, {
    name: 'reporting'
  });
  const done = actor.wait().then(() => {
    if (failed) throw failure;
  });
  void done.catch(() => {});
  return {
    done,
    drain() {
      actor.send({
        type: 'DRAIN'
      });
      return done;
    }
  };
}
