import { mkdir, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, DATABASE } from '../runtime/paths.ts';
import { acquire } from '../runtime/lock.ts';
export const workerPath = (extension: string) => DATABASE.replace(/\.sqlite3$/, extension);
export async function ensureWorker() {
  await mkdir(dirname(DATABASE), {
    recursive: true
  });
  const lock = await acquire(workerPath('.lock'), true);
  if (!lock) return;
  await lock.close();
  const log = await open(workerPath('.log'), 'a');
  try {
    const child = spawn(process.execPath, [join(ROOT, 'dist/worker/main.js')], {
      cwd: ROOT,
      stdio: ['ignore', log.fd, log.fd],
      detached: true
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
  } finally {
    await log.close();
  }
}
