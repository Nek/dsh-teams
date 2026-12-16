import { open, type FileHandle } from 'node:fs/promises';
import fsExt from 'fs-ext';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
const flock = promisify(fsExt.flock);
export async function acquire(path: string, nonblocking = false): Promise<FileHandle | null> {
  const file = await open(path, 'a');
  for (;;) {
    try {
      // Blocking flock can exhaust libuv's pool and prevent the owner closing its file.
      await flock(file.fd, fsExt.constants.LOCK_EX | fsExt.constants.LOCK_NB);
      return file;
    } catch (error) {
      const contended = ['EAGAIN', 'EWOULDBLOCK'].includes((error as NodeJS.ErrnoException).code!);
      if (contended && !nonblocking) {
        await delay(25);
        continue;
      }
      await file.close();
      if (contended) return null;
      throw error;
    }
  }
}
export async function locked<T>(path: string, body: () => Promise<T>): Promise<T> {
  const file = (await acquire(path))!;
  try {
    return await body();
  } finally {
    await file.close();
  }
}
