import { readFile, writeFile, mkdir, appendFile, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { locked } from '../runtime/lock.ts';
import { readJson, writeJson } from '../runtime/files.ts';
import { call, type HostIdentity } from './client.ts';
import type { Persona } from '../team/types.d.ts';
export async function exists(path: string) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
export function quote(value: string) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\"'\"'") + "'";
}
export async function configure(root: string, persona: Persona) {
  const directory = persona.directory,
    identityFile = join(directory, 'host-client.json');
  const identity = (await exists(identityFile)) ? await readJson<HostIdentity>(identityFile) : {
    clientId: randomUUID(),
    sessionId: persona.sessionId
  };
  identity.sessionId = persona.sessionId;
  identity.reportServer = {
    name: 'codex-inbox',
    command: process.execPath,
    args: [join(root, 'dist/mcp/inbox.js'), dirname(dirname(directory)), directory.split('/').at(-1)],
    env: []
  };
  await writeJson(identityFile, identity);
  const configFile = join(directory, 'acp-connector.jsonc'),
    config = await readJson<Record<string, unknown>>(configFile);
  config.agentCmd = [process.execPath, join(root, 'dist/host/acp.js'), join(root, '.runtime/desktop-host.json'), identityFile].map(quote).join(' ');
  config.sessionId = persona.sessionId;
  await writeJson(configFile, config);
}
export async function detach(root: string, persona: Persona) {
  const file = join(persona.directory, 'host-client.json');
  if (!(await exists(file))) return;
  const identity = await readJson<HostIdentity>(file),
    status = await call<{
      sessions: {
        sessionId: string;
      }[];
    }>(root, '/status', {});
  if (status.sessions.some(s => s.sessionId === persona.sessionId)) await call(root, '/detach', identity);
}
export async function ensure(root: string, dsh: string) {
  const source = await readFile(join(root, 'dist/host-plugin.mjs')),
    revision = createHash('sha256').update(source).digest('hex').slice(0, 16);
  const module = join(root, '.runtime', 'host-' + revision);
  await mkdir(module, {
    recursive: true
  });
  const target = join(module, 'host-plugin.mjs');
  if (await exists(target)) {
    if (!(await readFile(target)).equals(source)) throw Error('Installed bridge revision was modified');
  } else await writeFile(target, source, {
    flag: 'wx'
  });
  const patch = join(dsh, 'profiles/desktop/cordis.patch.yml'),
    runtime = join(root, '.runtime/desktop-host.json');
  const block = `\n# BEGIN dsh-team-host\n- insert:\n    - id: dsh-team-host-${revision}\n      name: ${JSON.stringify(target)}\n      config:\n        runtime: ${JSON.stringify(runtime)}\n        revision: ${JSON.stringify(revision)}\n        mcpModule: ${JSON.stringify('/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-mcp-client/lib/index.js')}\n# END dsh-team-host\n`;
  await locked(join(root, '.runtime/registration.lock'), async () => {
    const current = await readFile(patch, 'utf8'),
      saved = join(root, '.runtime/host-registration.txt'),
      previous = (await exists(saved)) ? await readFile(saved, 'utf8') : null;
    const registrations = current.match(/# BEGIN (?:dsh|dhs)-team-host/g) ?? [];
    if (registrations.length > 1) throw Error('Multiple host plugin registrations; refusing to overwrite them');
    if (registrations.length && !current.includes(block)) {
      if (!previous || current.split(previous).length !== 2) throw Error('Host plugin registration differs; refusing to overwrite it');
      if ((await call<{
        sessions: unknown[];
      }>(root, '/status', {})).sessions.length) throw Error('Stop all team adapters before updating the desktop bridge');
      await writeFile(patch, current.replace(previous, ''));
      const deadline = Date.now() + 45000;
      while (await exists(runtime)) {
        if (Date.now() > deadline) throw Error('Previous host bridge did not unload');
        await delay(200);
      }
      await appendFile(patch, block);
    } else if (!current.includes(block)) await appendFile(patch, block);
    await writeFile(saved, block);
  });
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const status = await call<{
        version: number;
        revision: string;
      }>(root, '/status', {});
      if (status.version === 1 && status.revision === revision) return;
    } catch {}
    await delay(200);
  }
  throw Error('DSH desktop host plugin is unavailable');
}
