import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, symlink, rm, readdir, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {StateStore} from 'acp-connector/dist/state.js';
import {NetworkStore} from 'acp-connector/dist/network.js';
import {adapterSession, prepareAdapters} from '../src/team/adapter.ts';

const json = async file => JSON.parse(await readFile(file,'utf8'));
const save = (file, value) => writeFile(file, JSON.stringify(value));
async function roster(t) {
  const root = await mkdtemp(join(tmpdir(),'adapter-state-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'.runtime'));
  const people = [];
  for (const id of ['one','two']) {
    const directory = join(root,id), data = join(directory,'.acp-connector');
    await mkdir(data,{recursive:true});
    const p = {directory,sessionId:id,peerId:'peer-'+id,a2aPort:18800+people.length,httpPort:18900+people.length,
      file:join(data,'state.json'),config:join(directory,'acp-connector.jsonc'),data};
    await save(p.config,{agentCwd:directory,sessionId:id,http:{port:p.httpPort},a2a:{id:p.peerId,port:p.a2aPort}});
    people.push(p);
  }
  return {root,people,run:()=>prepareAdapters(root,people)};
}
test('legacy migration preserves peers, task history, schedules and the original files',async t=>{
  const {root,people,run}=await roster(t),[a,b]=people;
  const config={...await json(a.config),cron:[{name:'paused',schedule:'1 2 * * *',prompt:'hello',enabled:false}],routines:[{name:'manual',prompt:'hello'}]};
  await save(a.config,config);
  const old={schemaVersion:1,peers:[{id:b.peerId,status:'approved',cardUrl:'http://127.0.0.1:18801',source:'declared'}],role:'peer',seenTaskIds:['delivered']};
  await save(join(a.data,'network.json'),old);
  await save(join(a.data,'aliases.json'),[]);
  await save(join(a.data,'reminders.json'),[{id:'once',prompt:'hello',firesAt:'2099-01-01T10:00:00Z'}]);
  await run();
  const first=await json(a.file);
  assert.equal(await adapterSession(a.directory),a.sessionId);
  assert.equal((await stat(a.file)).mode & 0o777,0o600);
  assert.deepEqual(first.jobs.map(j=>j.trigger.kind),['once','cron','manual']);
  assert.equal(first.jobs[1].enabled,false);
  assert.deepEqual(first.aliases,[]);
  assert.deepEqual(first.network.seenTaskIds,['delivered']);
  assert.deepEqual(await json(join(a.data,'network.json')),old);
  assert.deepEqual(await json(a.config),config);
  const snapshots=await readdir(join(root,'.runtime'));
  assert.equal(snapshots.length,2);
  for(const name of snapshots) {
    const dir=join(root,'.runtime',name), original=await readFile(join(dir,'directory'),'utf8');
    assert.deepEqual(await json(join(dir,'original.jsonc')),await json(join(original,'acp-connector.jsonc')));
  }
  // A stale legacy file must never be imported again.
  await writeFile(join(a.data,'reminders.json'),'{');
  await run();
  assert.deepEqual(await json(a.file),first);
  assert.deepEqual(await readdir(join(root,'.runtime')),snapshots);
  const partial=await json(a.file);
  delete partial.network.peers[0].auth;
  await save(a.file,partial);await run();
  assert.deepEqual(await json(a.file),first);
  const changed=await json(b.file);
  changed.network.peers[0].auth.secret='different';
  await save(b.file,changed);
  await assert.rejects(run(),/credentials disagree/);
  assert.deepEqual(await json(a.file),first);
});
test('failed publication restores legacy absence or previous state before retry',async t=>{
  const {people,run}=await roster(t),[a,b]=people;
  const tmp=b.file+'.dsh-tmp';
  await writeFile(tmp,'keep');
  await assert.rejects(run(),{code:'EEXIST'});
  await assert.rejects(stat(a.file),{code:'ENOENT'});
  const old={version:1,sessionId:a.sessionId,jobs:[]};
  await writeFile(a.file,JSON.stringify(old,null,2));
  await assert.rejects(run(),{code:'EEXIST'});
  assert.equal(await readFile(a.file,'utf8'),JSON.stringify(old,null,2));
  assert.equal(await readFile(tmp,'utf8'),'keep');
  await rm(tmp);await run();
  assert.equal(await adapterSession(b.directory),b.sessionId);
});
test('malformed state, missing and conflicting identities and unsafe endpoints block the whole team',async t=>{
  const {people,run}=await roster(t),[a,b]=people;
  const original=await json(b.config);
  for(const override of [{sessionId:''},{sessionId:'other'},{agentCwd:a.directory},{a2a:undefined},{a2a:{...original.a2a,id:'wrong'}},{a2a:{...original.a2a,port:0}},{http:undefined},{a2a:{...original.a2a,secure:false}},{http:{...original.http,commands:true}}]){
    await save(b.config,{...original,...override});await assert.rejects(run(),/identity or endpoint/);
  }
  await save(b.config,original);
  for(const state of [null,{version:2},{version:1},{version:1,sessionId:'other'}]){
    await save(b.file,state);await assert.rejects(run(),/invalid adapter state/);
  }
  await writeFile(b.file,'{');await assert.rejects(run(),SyntaxError);
  assert.equal(await readFile(b.file,'utf8'),'{');
  await rm(b.file);
  await writeFile(join(b.directory,'pid'),'123');await assert.rejects(run(),/Stop adapters/);
  await rm(join(b.directory,'pid'));
  await rm(b.data,{recursive:true});await symlink(a.data,b.data);
  await assert.rejects(run(),/symlink/);
  await assert.rejects(stat(a.file),{code:'ENOENT'});
  b.peerId=a.peerId;await assert.rejects(run(),/Duplicate/);
});
test('refuse to discard invalid schedules, malformed networks or withdrawn approvals',async t=>{
  const {people,run}=await roster(t),[a,b]=people;
  const file=join(b.data,'reminders.json');
  await save(file,{});await assert.rejects(run(),/Invalid reminders/);
  await save(file,[{id:'missing-time'}]);await assert.rejects(run(),/Incomplete adapter migration/);
  await rm(file);
  for(const network of [{},{peers:[]}]){
    await save(join(b.data,'network.json'),network);
    await assert.rejects(run(),/Invalid saved peer network/);
  }
  await save(join(b.data,'network.json'),{schemaVersion:1,role:'peer',seenTaskIds:[],peers:[{id:a.peerId,status:'revoked'}]});
  await assert.rejects(run(),/withdrawn/);
  await assert.rejects(stat(a.file),{code:'ENOENT'});
});
test('a silently dropped connector network write blocks launch',async t=>{
  const {run}=await roster(t);
  t.mock.method(NetworkStore.prototype,'save',()=>{});
  await assert.rejects(run(),/state write failed/);
});

test('fresh pairing is symmetric, restricted to the roster, and repairs either interrupted half',async t=>{
  const {people,root,run}=await roster(t),[a,b]=people;
  await rm(a.data,{recursive:true});
  const stdout=t.mock.method(console,'log',()=>{});
  await run();
  assert.equal(stdout.mock.callCount(),0);
  const original=await json(a.file);
  const peers=original.network.peers;
  assert.equal(peers.length,1);
  assert.equal(peers[0].id,b.peerId);
  assert.equal(peers[0].source,'declared');
  assert.equal(peers[0].cardUrl,'http://127.0.0.1:'+b.a2aPort);
  assert.equal(peers[0].status,'approved');
  assert.match(peers[0].auth.secret,/^[a-f0-9]{48}$/);
  const partial=await json(b.file);
  delete partial.network.peers[0].auth;
  partial.network.peers[0].status='pending';
  await save(b.file,partial);
  await run();
  assert.deepEqual(await json(a.file),original);
  assert.deepEqual((await json(b.file)).network.peers[0].auth,peers[0].auth);
  const dirs=await readdir(join(root,'.runtime'));
  const last=await Promise.all(dirs.map(async name=>{
    const dir=join(root,'.runtime',name);
    assert.equal((await stat(join(dir,'directory'))).mode & 0o777,0o600);
    return (await readdir(dir)).includes('original.json') ? await json(join(dir,'original.json')) : null;
  }));
  assert.deepEqual(last.filter(Boolean),[partial]);
  await save(a.config,{...await json(a.config),sessionId:undefined});
  assert.equal(await adapterSession(a.directory),a.sessionId);
  await run();
  assert.deepEqual(await json(a.file),original);
});

test('readback catches wrong identity and stale peer data even if upstream returns success',async t=>{
  const {run}=await roster(t);
  const set=StateStore.prototype.set;
  const mock=t.mock.method(StateStore.prototype,'set',function(key,value){
    set.call(this,key,key==='sessionId'?'wrong':value);
  });
  await assert.rejects(run(),/Incomplete adapter migration/);
  mock.mock.restore();
  const save=NetworkStore.prototype.save;
  t.mock.method(NetworkStore.prototype,'save',function(){
    save.call(this);
    this.upsertPeer({id:'extra',status:'pending',cardUrl:'',source:'declared'});
  });
  await assert.rejects(run(),/state write failed/);
});

test('wrong session persisted by a connector write cannot be published',async t=>{
  const {people,run}=await roster(t);
  const save=StateStore.prototype.save;
  t.mock.method(StateStore.prototype,'save',function(){
    if (this.get('network')) this.data.sessionId='unexpected';
    save.call(this);
  });
  await assert.rejects(run(),/state write failed/);
  await assert.rejects(stat(people[0].file),{code:'ENOENT'});
});
