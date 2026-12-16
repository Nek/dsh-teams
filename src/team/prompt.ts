import { teamDirectory } from '../runtime/team-directory.ts';
import { join } from 'node:path';
import { appendFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { ROOT, DATABASE, projectPath } from '../runtime/paths.ts';
import { readJson, errorText } from '../runtime/files.ts';
import { call, type HostIdentity } from '../host/client.ts';
import { assertProjectOpen } from '../reporting/store.ts';
import type { Result } from '../reporting/store.ts';
import type { Persona, Manifest } from './types.d.ts';
export async function load(project: string) {
  project = projectPath(project);
  assertProjectOpen(DATABASE, project);
  const file = join(teamDirectory(project), 'team.json');
  return {
    project,
    file,
    manifest: await readJson<Manifest>(file)
  };
}
export async function health(persona: Persona): Promise<{
  session?: string;
} | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${persona.httpPort}/health`, {
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return null;
    return (await response.json()) as {
      session?: string;
    };
  } catch {
    return null;
  }
}
export async function prompt(persona: Persona, content: unknown[], requestId: string, expectedSession: string): Promise<Result> {
  const identity = await readJson<HostIdentity>(join(persona.directory, 'host-client.json')),
    current = await health(persona);
  if (!expectedSession || persona.sessionId !== expectedSession || identity.sessionId !== expectedSession || !identity.clientId || current?.session !== expectedSession) throw Error('Persona session changed or is stopped; inspect before retrying');
  const result = await call<Result>(ROOT, '/prompt', {
    ...identity,
    requestId,
    prompt: content
  }, 260000);
  if (!result || typeof result.response !== 'string' || typeof result.stopReason !== 'string') throw Error('Invalid host response; execution uncertain, inspect before retrying');
  return {
    response: result.response,
    stopReason: result.stopReason
  };
}
export async function ask(persona: Persona, text: string) {
  const entry = {
    sessionId: persona.sessionId,
    prompt: text,
    requestId: randomUUID(),
    response: '',
    error: 'Request interrupted; inspect before retrying' as string | null
  };
  try {
    Object.assign(entry, await prompt(persona, [{
      type: 'text',
      text
    }], entry.requestId, entry.sessionId), {
      error: null
    });
    return entry;
  } catch (error) {
    entry.error = errorText(error);
    throw error;
  } finally {
    await appendFile(join(persona.directory, 'reports.jsonl'), JSON.stringify(entry) + '\n');
  }
}
