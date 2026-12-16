import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { acquire } from '../runtime/lock.ts';
export async function projectLock(root: string, project: string, nonblocking = false) {
  const directory = join(root, '.runtime/project-locks');
  await mkdir(directory, {
    recursive: true
  });
  return acquire(join(directory, createHash('sha256').update(project).digest('hex') + '.lock'), nonblocking);
}
