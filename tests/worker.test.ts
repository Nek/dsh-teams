import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/reporting/store.ts';
import { startWorker } from '../src/worker/actors.ts';
async function until(fn: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await delay(5);
  }
  assert.fail('condition did not become true');
}
const thread = '00000000-0000-0000-0000-000000000001';
test('one global execution lane, independent reports, drain waits for admitted effect, pending remains pending', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-worker-'));
  const store = new Store(join(dir, 'db'));
  store.bind('/p', 'mira', 'original', thread);
  store.bind('/p', 'clone', 'clone', thread);
  const first = store.submit('/p', 'mira', [{
      type: 'text',
      text: 'first'
    }]),
    second = store.submit('/p', 'clone', [{
      type: 'text',
      text: 'second'
    }]);
  store.report('/p', 'clone', 'status', 'separate');
  const gate = Promise.withResolvers<{
      response: string;
      stopReason: string;
    }>(),
    calls: string[] = [],
    sent: string[] = [];
  const worker = await startWorker({
    store,
    pollMs: 1,
    execute: async job => {
      calls.push(job.id);
      return gate.promise;
    },
    send: async (t, m) => {
      assert.equal(t, thread);
      sent.push(m);
      return 'receipt';
    }
  });
  try {
    await until(() => calls.length === 1 && sent.length === 1);
    assert.deepEqual(calls, [first]);
    assert.equal(store.getJob(second).state, 'pending');
    assert.match(sent[0], /separate/);
    assert.equal(store.reports()[0].receipt, 'receipt');
    let done = false;
    const closing = worker.drain().then(() => done = true);
    await delay(10);
    assert.equal(done, false);
    gate.resolve({
      response: 'done',
      stopReason: 'end_turn'
    });
    await closing;
    assert.equal(store.getJob(first).state, 'completed');
    assert.equal(store.getJob(second).state, 'pending');
    assert.equal(store.reports()[1].state, 'pending');
  } finally {
    gate.resolve({
      response: 'cleanup',
      stopReason: 'cancelled'
    });
    await worker.drain();
    store.close();
    await rm(dir, {
      recursive: true,
      force: true
    });
  }
});
test('uncertain external effect is reported once, never replayed; queue failure is not redelivered', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-worker-'));
  const store = new Store(join(dir, 'db'));
  store.bind('/p', 'mira', 'original', thread);
  const id = store.submit('/p', 'mira', [{}]);
  let executions = 0,
    deliveries = 0;
  const worker = await startWorker({
    store,
    pollMs: 1,
    execute: async () => {
      executions++;
      throw Error('lost connection');
    },
    send: async () => {
      deliveries++;
      throw Error('lost receipt');
    }
  });
  try {
    await until(() => store.reports()[0]?.state === 'uncertain');
    await delay(20);
    assert.equal(executions, 1);
    assert.equal(deliveries, 1);
    assert.equal(store.getJob(id).state, 'uncertain');
    assert.equal(store.getJob(id).error, 'lost connection');
    assert.equal(store.reports()[0].error, 'lost receipt');
  } finally {
    await worker.drain();
    store.close();
    await rm(dir, {
      recursive: true,
      force: true
    });
  }
});
test('storage failure after effect stops admissions and leaves durable recovery evidence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-worker-'));
  const store = new Store(join(dir, 'db'));
  store.bind('/p', 'mira', 'original', thread);
  const first = store.submit('/p', 'mira', [{}]),
    second = store.submit('/p', 'mira', [{}]);
  let calls = 0;
  store.finish = () => {
    throw Error('disk full');
  };
  const worker = await startWorker({
    store,
    pollMs: 1,
    execute: async () => {
      calls++;
      return {
        response: 'completed externally',
        stopReason: 'end_turn'
      };
    },
    send: async () => ''
  });
  try {
    await assert.rejects(worker.done, /disk full/);
    assert.equal(calls, 1);
    assert.equal(store.getJob(first).state, 'running');
    assert.equal(store.getJob(second).state, 'pending');
    store.recover();
    assert.equal(store.getJob(first).state, 'uncertain');
  } finally {
    store.close();
    await rm(dir, {
      recursive: true,
      force: true
    });
  }
});
test('a nonempty lane advances immediately; polling delay applies only when the durable queue is empty',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'dsh-worker-'));const store=new Store(join(dir,'db'));store.bind('/p','mira','original',thread);store.submit('/p','mira',[{}]);store.submit('/p','mira',[{}]);let calls=0;
 const worker=await startWorker({store,pollMs:60000,execute:async()=>{calls++;return {response:'done',stopReason:'end_turn'};},send:async()=>''});
 try{await until(()=>calls===2);}finally{await worker.drain();store.close();await rm(dir,{recursive:true,force:true});}
});
