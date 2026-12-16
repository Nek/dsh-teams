import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ROOT, DSH } from '../runtime/paths.ts';
import { locked } from '../runtime/lock.ts';
import { writeJson, readJson } from '../runtime/files.ts';
import type { Manifest } from './types.d.ts';
export async function native(payload: unknown, bundle: 'register' | 'cleanup' = 'register') {
  const runtime = join(ROOT, '.runtime');
  await mkdir(runtime, {
    recursive: true
  });
  return locked(join(runtime, 'registration.lock'), async () => {
    const name = 'job-' + randomUUID().replaceAll('-', ''),
      job = join(runtime, name);
    await mkdir(job);
    const request = join(job, 'request.json'),
      result = join(job, 'result.json'),
      plugin = join(job, 'register.mjs');
    await writeJson(request, payload);
    // Both module URL and plugin name must be unique for each registration.
    await writeFile(plugin, (await readFile(join(ROOT, 'dist', bundle + '.mjs'), 'utf8')).replaceAll('dsh-team-registration', name));
    const patch = join(DSH, 'profiles/desktop/cordis.patch.yml');
    const block = `\n# BEGIN ${name}\n- insert:\n    - id: ${name}\n      name: ${JSON.stringify(plugin)}\n      config:\n        request: ${JSON.stringify(request)}\n        result: ${JSON.stringify(result)}\n# END ${name}\n`;
    await appendFile(patch, block);
    try {
      const deadline = Date.now() + 45000;
      let value: unknown;
      for (;;) {
        try {
          value = await readJson(result);
          break;
        } catch (error) {
          if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          if (Date.now() > deadline) throw Error('DSH registration timed out; DSH desktop host must be running.');
          await delay(200);
        }
      }
      if (value && typeof value === 'object' && 'error' in value) throw Error(String(value.error));
      return value;
    } finally {
      const current = await readFile(patch, 'utf8');
      if (current.split(block).length !== 2) throw Error(`Patch changed unexpectedly; remove block ${name} manually`);
      await writeFile(patch, current.replace(block, ''));
    }
  });
}
export const sync = (project: string, manifest: Manifest) => native({
  path: project,
  title: manifest.title,
  sessionIds: Object.values(manifest.personas).map(p => p.sessionId)
});
