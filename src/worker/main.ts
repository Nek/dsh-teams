import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATABASE } from '../runtime/paths.ts';
import { acquire } from '../runtime/lock.ts';
import { Store } from '../reporting/store.ts';
import { load, prompt } from '../team/prompt.ts';
import { startWorker } from './actors.ts';
import { workerPath } from './launch.ts';
const run = promisify(execFile);
await mkdir(dirname(DATABASE), {
  recursive: true
});
const lock = await acquire(workerPath('.lock'), true);
if (lock) {
  let store: Store | undefined;
  try {
    await writeFile(workerPath('.pid'), String(process.pid));
    store = new Store(DATABASE);
    store.recover();
    const worker = await startWorker({
      store,
      execute: async job => {
        const {
          manifest
        } = await load(job.project);
        return prompt(manifest.personas[job.persona], JSON.parse(job.content), job.id, job.session);
      },
      send: async (thread, message) => (await run('codex', ['queue', '--thread', thread, '--message', message], {
        timeout: 30000
      })).stdout.trim()
    });
    const drain = () => {
      void worker.drain().catch(() => {});
    };
    process.once('SIGTERM', drain);
    process.once('SIGINT', drain);
    try {
      await worker.done;
    } finally {
      process.off('SIGTERM', drain);
      process.off('SIGINT', drain);
    }
  } finally {
    store?.close();
    await lock.close();
  }
}
