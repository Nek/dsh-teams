import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir, rename, symlink} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createServer} from 'node:net';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {fixture, unpack} from './integration-fixture.mjs';

const json = async file => JSON.parse(await readFile(file, 'utf8'));
const save = (file, value) => writeFile(file, JSON.stringify(value));
const state = p => join(p.directory, '.acp-connector/state.json');

async function ports(count) {
  const sockets = [];
  try {
    for (let i=0; i<count; i++) {
      const s = createServer();
      sockets.push(s);
      await new Promise((ok,fail) => s.once('error', fail).listen(0,'127.0.0.1',ok));
    }
    return sockets.map(s => s.address().port);
  } finally { for (const s of sockets) s.close(); }
}

async function tools(t, spec) {
  const client = new Client({name:'connector-test',version:'1'});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: spec.command, args: spec.args, env: Object.fromEntries(spec.env.map(e=>[e.name,e.value]))
  }));
  return async (name,args={}) => {
    const result = await client.callTool({name, arguments:args});
    assert(!result.isError, result.content[0].text);
    return result.content[0].text;
  };
}

test('real connector resumes two saved sessions, pairs, delegates and persists scheduled jobs across restart', async t => {
  const f = await fixture(t);
  const adapter = join(f.root,'.runtime/acp-connector');
  await rename(adapter,adapter+'-fake');
  await symlink(resolve('node_modules/acp-connector'),adapter);
  // Keep V8 on one source URL during coverage. Package smoke exercises the compiled bridge.
  const bridge = process.env.NODE_V8_COVERAGE ? 'src/host/acp.ts' : 'dist/host/acp.js';
  await mkdir(join(f.root,'dist/host'));
  await symlink(resolve(bridge),join(f.root,'dist/host/acp.js'));
  const free = await ports(4);
  for (const p of Object.values(f.people)) {
    p.httpPort=free.pop(); p.a2aPort=free.pop();
    await save(join(p.directory,'acp-connector.jsonc'),{
      sessionId:p.sessionId, agentCwd:p.directory, sessionConfigPath:join(p.directory,'session.json'),
      http:{enabled:true,host:'127.0.0.1',port:p.httpPort},
      a2a:{enabled:true,host:'127.0.0.1',port:p.a2aPort,id:p.peerId,card:{name:p.title,description:p.role}},
      cron:[{name:'paused',schedule:'0 9 * * *',prompt:'fixture',enabled:false}]
    });
    await mkdir(join(p.directory,'.acp-connector'));
    await save(join(p.directory,'.acp-connector/reminders.json'),[
      {id:'later',prompt:'fixture',firesAt:'2099-01-01T10:00:00Z'}
    ]);
  }
  await save(join(f.project,'.dsh-team/team.json'),f.manifest);
  const client=await f.connect();
  const lifecycle=async action=>unpack(await client.callTool({name:'team_lifecycle',arguments:{project:f.project,action}}));
  const [a,b]=Object.values(f.people);
  await lifecycle('start');
  const status=await lifecycle('status');
  assert.equal(status.mira.health.session,a.sessionId);
  assert.equal(status.mira.health.queueLen,0);
  assert.equal(status.mira.health.busy,false);
  assert.equal(status.mira.health.cancelPending,false);
  const attached=f.calls.filter(([url])=>url==='/attach').map(([,body])=>body);
  assert.deepEqual(attached.map(x=>x.sessionId),[a.sessionId,b.sessionId]);
  const servers=attached[0].mcpServers;
  assert.deepEqual(servers.map(s=>s.name),['a2a-network','acp-tools','codex-inbox']);
  assert.equal(f.calls.some(([url])=>url==='/prompt'||url==='/create'),false);
  const peer=await tools(t,servers[0]), jobs=await tools(t,servers[1]);
  assert.deepEqual(JSON.parse(await peer('list_remote_agents')).map(x=>x.name),[b.peerId]);
  assert.match(await peer('send_message',{agent_name:b.peerId,message:'fixture task'}),/fixture reply/);
  const prompts=f.calls.filter(([url])=>url==='/prompt');
  assert.equal(prompts.length,1);
  assert.equal(prompts[0][1].sessionId,b.sessionId);
  const list=JSON.parse(await jobs('jobs',{action:'list'}));
  assert.equal(list.jobs.length,2);
  const created=JSON.parse(await jobs('jobs',{action:'create',prompt:'fixture',in:'2 hours'})).job;
  await jobs('jobs',{action:'update',id:created.id,prompt:'edited'});
  const before=await json(state(a));
  assert.equal(before.network.peers[0].auth.secret,(await json(state(b))).network.peers[0].auth.secret);
  await lifecycle('stop');
  await lifecycle('start');
  const after=await json(state(a));
  assert.equal(after.sessionId,a.sessionId);
  assert.equal((await json(join(a.directory,'acp-connector.jsonc'))).sessionId,undefined);
  assert.deepEqual(after.jobs,before.jobs);
  assert.deepEqual(after.network.peers[0].auth,before.network.peers[0].auth);
  const next=await tools(t,f.calls.filter(([url,x])=>url==='/attach'&&x.sessionId===a.sessionId).at(-1)[1].mcpServers[1]);
  await next('jobs',{action:'delete',id:created.id});
  assert.equal((await json(state(a))).jobs.length,2);
  await lifecycle('stop');
  f.control.rejectAttach=true;
  await assert.rejects(lifecycle('start'),/Adapter exited/);
  assert.equal((await json(state(a))).sessionId,a.sessionId);
  assert.equal(f.calls.some(([url])=>url==='/create'),false);
  assert.equal(f.calls.filter(([url])=>url==='/prompt').length,1);
});
