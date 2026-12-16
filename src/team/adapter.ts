import {mkdir, mkdtemp, copyFile, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {lstatSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {StateStore, STATE_VERSION, migrateLegacyState, type BridgeState} from 'acp-connector/dist/state.js';
import {setLogLevel} from 'acp-connector/dist/logger.js';
import {NetworkStore, type NetworkState} from 'acp-connector/dist/network.js';
import type {BridgeConfig} from 'acp-connector/dist/config.js';
import {readJson} from '../runtime/files.ts';
import type {Persona} from './types.d.ts';

// The coordinator reserves stdout for MCP frames. Connector adapters run separately.
setLogLevel('warn');
const configName = 'acp-connector.jsonc';
const stateName = '.acp-connector/state.json';

async function saved(directory: string) {
  const config = await readJson<BridgeConfig>(join(directory, configName));
  const file = join(directory, stateName);
  if (lstatSync(join(directory, '.acp-connector'), {throwIfNoEntry:false})?.isSymbolicLink())
    throw Error('Adapter state directory cannot be a symlink');
  const state = lstatSync(file, {throwIfNoEntry:false}) ? await readJson<BridgeState>(file) : undefined;
  // StateStore.load would quarantine unreadable state and start over.
  if (state !== undefined && (state?.version !== STATE_VERSION || !state.sessionId ||
      (config.sessionId !== undefined && config.sessionId !== state.sessionId)))
    throw Error('Conflicting or invalid adapter state');
  return {config, state, session: state?.sessionId ?? config.sessionId};
}

export async function adapterSession(directory: string) {
  return (await saved(directory)).session;
}

// Use the connector's own migration on disposable copies. Never let a bad
// legacy file, a changed identity or a partial migration launch a fresh agent.
async function stage(root: string, p: Persona) {
  const {config, state, session} = await saved(p.directory);
  if (lstatSync(join(p.directory, 'pid'), {throwIfNoEntry:false})) throw Error('Stop adapters before migration');
  if (!session || session !== p.sessionId || config.agentCwd && config.agentCwd !== p.directory ||
      config.a2a?.id !== p.peerId || config.a2a.port !== p.a2aPort || config.http?.port !== p.httpPort ||
      config.a2a.secure === false || config.http.commands === true)
    throw Error('Adapter identity or endpoint mismatch');
  const work = await mkdtemp(join(root, '.runtime/adapter-'));
  const file = join(work, 'state.json');
  if (state) await copyFile(join(p.directory, stateName), file);
  const store = StateStore.load(file);
  if (!state) {
    let count = (config.cron?.length ?? 0) + (config.routines?.length ?? 0);
    for (const name of ['aliases.json', 'network.json', 'reminders.json']) {
      const source = join(p.directory, '.acp-connector', name);
      if (!lstatSync(source, {throwIfNoEntry:false})) continue;
      await copyFile(source, join(work, name));
      const data = await readJson<unknown>(join(work, name));
      if (name === 'reminders.json') {
        if (!Array.isArray(data)) throw Error('Invalid reminders');
        count += data.length;
      }
    }
    migrateLegacyState(store, work, structuredClone(config), join(work, configName));
    if (store.get('sessionId') !== session || (store.get('jobs') ?? []).length !== count)
      throw Error('Incomplete adapter migration');
  }
  const network = store.get('network') as NetworkState | undefined;
  if (network !== undefined && (!Array.isArray(network?.peers) || !Array.isArray(network.seenTaskIds)))
    throw Error('Invalid saved peer network');
  return {p, work, file, store, state, network: new NetworkStore(store)};
}

type Staged = Awaited<ReturnType<typeof stage>>;
function pair(a: Staged, b: Staged) {
  const id = b.p.peerId;
  const peer = a.network.getPeer(id);
  if (peer && !['pending','approved'].includes(peer.status)) throw Error('Peer approval was withdrawn');
  const cardUrl = 'http://127.0.0.1:' + b.p.a2aPort;
  a.network.upsertPeer({id, cardUrl, status: 'approved', source: 'declared'});
  return a.network.getPeer(id)!;
}

export async function prepareAdapters(root: string, people: Persona[]) {
  if (new Set(people.map(p => p.peerId)).size !== people.length) throw Error('Duplicate peer identity');
  const staged = [];
  for (const p of people) staged.push(await stage(root, p));
  // Establish both directions while stopped. An HTTP /prompt command can
  // become a model turn on current connectors. Never rotate existing keys.
  for (const [i,a] of staged.entries()) for (const b of staged.slice(i+1)) {
    const ab = pair(a,b), ba = pair(b,a);
    if (ab.auth && ba.auth && ab.auth.secret !== ba.auth.secret) throw Error('Peer credentials disagree');
    if (!ab.auth && ba.auth) ab.auth = ba.auth;
    a.network.issuePeerAuth(ab.id);
    ba.auth = ab.auth;
  }
  const changes = [];
  for (const {p,work,file,store,state,network} of staged) {
    network.save();
    const next = await readJson<BridgeState>(file);
    if (!next.network || !isDeepStrictEqual(next.network,store.get('network')) || next.sessionId !== p.sessionId)
      throw Error('Adapter state write failed');
    if (!isDeepStrictEqual(state,next)) {
      const target = join(p.directory,stateName);
      await mkdir(join(p.directory,'.acp-connector'),{recursive:true, mode:0o700});
      // Keep originals outside the project. Original legacy files stay in place.
      await copyFile(join(p.directory,configName),join(work,'original.jsonc'));
      if (state) await copyFile(target,join(work,'original.json'));
      await writeFile(join(work,'directory'),p.directory,{mode:0o600});
      changes.push({target, file, state, work});
    } else await rm(work,{recursive:true});
  }
  // The project lock excludes other team operations. Restore any earlier
  // replacements if a later atomic rename fails before the first launch.
  const published = [];
  try {
    for (const change of changes) {
      const tmp = change.target + '.dsh-tmp';
      await writeFile(tmp,await readFile(change.file),{flag:'wx',mode:0o600});
      await rename(tmp,change.target);
      published.push(change);
    }
  } catch (error) {
    for (const {target,state,work} of published.reverse()) {
      if (state) await copyFile(join(work,'original.json'),target);
      else await rm(target);
    }
    throw error;
  }
}
