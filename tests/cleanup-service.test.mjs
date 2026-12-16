import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat,symlink,readdir,realpath} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {ProjectCleanup,lifetime,describePlan} from '../src/cleanup/service.ts';import {Store} from '../src/reporting/store.ts';
const thread='00000000-0000-0000-0000-000000000001';
async function fixture(t){
 const root=await realpath(await mkdtemp(join(tmpdir(),'dsh-cleanup.sqlite3-service-')));t.after(()=>rm(root,{recursive:true,force:true}));const project=join(root,'project'),database=join(root,'reporting.sqlite3');await mkdir(join(project,'.dsh-team'),{recursive:true});await writeFile(join(project,'.dsh-team/team.json'),'original');await writeFile(join(project,'keep.txt'),'project data');
 const state={native:{id:'workspace',title:'Test project',path:project,sessions:[{id:'m',title:'Mira',history:'hash1',archived:false},{id:'c',title:'Mira Clone',history:'hash2',archived:false}]},busy:false,calls:[],archiveError:false};
 const io={root,database,inspect:async()=>structuredClone(state.native),stopped:async()=>{if(state.busy)throw Error('busy adapter');},archive:async expected=>{state.calls.push(expected);if(state.archiveError)throw Error('lost native result');return {archived:['m','c'],unregistered:true};}};
 const service=new ProjectCleanup(io);const db=()=>new Store(database);const s=db();s.bind(project,'mira','m',thread);s.bind('/other','other','x',thread);s.close();return{root,project,database,state,io,service,db};
}
test('approved plan retires only team config/bindings, retains history and blocks later submissions',async t=>{
 const f=await fixture(t),s=f.db();const job=s.submit(f.project,'mira',[{}]);s.cancelPending(job);s.close();
 const p=await f.service.prepare(f.project);assert.equal(p.state,'prepared');assert.deepEqual(f.state.calls,[]);assert.equal((await stat(join(f.root,'.runtime/cleanup-plans',p.id+'.json'))).mode&0o777,0o600);
 let approvals=0;const result=await f.service.execute(p.id,async shown=>{approvals++;assert.equal(shown.snapshot.native.sessions[1].title,'Mira Clone');assert.equal(shown.snapshot.native.path,f.project);return true;});
 assert.equal(approvals,1);assert.equal(result.state,'completed');assert.equal(f.state.calls.length,1);assert.equal(await readFile(join(result.retirement,'team.json'),'utf8'),'original');assert.equal(await readFile(join(f.project,'keep.txt'),'utf8'),'project data');await assert.rejects(stat(join(f.project,'.dsh-team')),/ENOENT/);
 const check=f.db();assert.equal(check.db.prepare('SELECT COUNT(*) AS n FROM bindings WHERE project=?').get(f.project).n,0);assert.equal(check.binding('/other','other').session,'x');assert.equal(check.getJob(job).state,'cancelled');assert.throws(()=>check.bind(f.project,'new','n',thread),/cleanup/);check.close();
 await assert.rejects(f.service.execute(p.id,async()=>true),/already used/);assert.equal(f.state.calls.length,1);assert.equal(describePlan(result).preserved.includes('DSH session histories'),true);
});
test('decline, cancellation errors and concurrent execution never reach native effects',async t=>{
 const f=await fixture(t),p=await f.service.prepare(f.project),gate=Promise.withResolvers();let reached;const started=new Promise(r=>reached=r);
 const attempt=f.service.execute(p.id,async()=>{reached();await gate.promise;return false;});const rejected=assert.rejects(attempt,/not granted/);await started;
 await assert.rejects(f.service.execute(p.id,async()=>true),/already executing/);gate.resolve();await rejected;assert.equal((await f.service.status(p.id)).state,'refused');assert.deepEqual(f.state.calls,[]);
 const q=await f.service.prepare(f.project);await assert.rejects(f.service.execute(q.id,async()=>{throw Error('UI disconnected');}),/disconnected/);assert.equal((await f.service.status(q.id)).state,'refused');assert.deepEqual(f.state.calls,[]);
});
test('expiry before and during approval, snapshot changes and tampering fail closed',async t=>{
 const f=await fixture(t);let clock=Date.now();t.mock.method(Date,'now',()=>clock);
 const expired=await f.service.prepare(f.project);clock+=lifetime;await assert.rejects(f.service.execute(expired.id,async()=>{assert.fail('expired plan must not ask for approval');}),/expired/);assert.equal((await f.service.status(expired.id)).state,'prepared');
 const during=await f.service.prepare(f.project);await assert.rejects(f.service.execute(during.id,async()=>{clock+=lifetime;return true;}),/expired/);
 const stale=await f.service.prepare(f.project);f.state.native.title='renamed';await assert.rejects(f.service.execute(stale.id,async()=>{assert.fail('stale plan must not ask for approval');}),/changed/);assert.equal((await f.service.status(stale.id)).state,'prepared');
 const drift=await f.service.prepare(f.project);await assert.rejects(f.service.execute(drift.id,async()=>{await writeFile(join(f.project,'.dsh-team/team.json'),'changed');return true;}),/changed after approval/);
 const tampered=await f.service.prepare(f.project);const path=join(f.root,'.runtime/cleanup-plans',tampered.id+'.json');tampered.retirement='/wrong';await writeFile(path,JSON.stringify(tampered));await assert.rejects(f.service.status(tampered.id),/integrity/);
 await assert.rejects(f.service.status('../escape'),/Invalid/);assert.deepEqual(f.state.calls,[]);
});
test('busy native work, pending/uncertain jobs, unanswered decisions and symlinks block preparation',async t=>{
 const f=await fixture(t);f.state.busy=true;await assert.rejects(f.service.prepare(f.project),/busy/);f.state.busy=false;
 const s=f.db(),job=s.submit(f.project,'mira',[{}]);await assert.rejects(f.service.prepare(f.project),/outstanding/);s.db.prepare("UPDATE jobs SET state='uncertain' WHERE id=?").run(job);await assert.rejects(f.service.prepare(f.project),/uncertain/);s.db.prepare("UPDATE jobs SET state='completed' WHERE id=?").run(job);
 const report=s.report(f.project,'mira','decision','choose');s.db.prepare("UPDATE outbox SET state='queued' WHERE id=?").run(report);await assert.rejects(f.service.prepare(f.project),/unanswered/);s.db.prepare("UPDATE outbox SET answer='recorded' WHERE id=?").run(report);s.close();
 await symlink(join(f.project,'keep.txt'),join(f.project,'.dsh-team/link'));await assert.rejects(f.service.prepare(f.project),/Symlink/);assert.deepEqual(f.state.calls,[]);
});
test('new work during approval blocks cleanup; a native failure keeps a durable fence and cannot replay',async t=>{
 const f=await fixture(t),p=await f.service.prepare(f.project);let job;
 await assert.rejects(f.service.execute(p.id,async()=>{const s=f.db();job=s.submit(f.project,'mira',[{}]);s.close();return true;}),/outstanding/);assert.deepEqual(f.state.calls,[]);
 const s=f.db();s.cancelPending(job);s.close();const q=await f.service.prepare(f.project);f.state.archiveError=true;await assert.rejects(f.service.execute(q.id,async()=>true),/lost native result/);assert.equal((await f.service.status(q.id)).state,'uncertain');const check=f.db();assert.throws(()=>check.submit(f.project,'mira',[{}]),/cleanup/);check.close();await assert.rejects(f.service.execute(q.id,async()=>true),/already used/);assert.equal(f.state.calls.length,1);assert.equal(await readFile(join(f.project,'.dsh-team/team.json'),'utf8'),'original');
});
test('project without local team files is supported; runtime root and mismatching native identity are refused',async t=>{
 const f=await fixture(t);await assert.rejects(f.service.prepare(f.root),/runtime\/root/);await assert.rejects(f.service.prepare('/'),/runtime\/root/);
 await rm(join(f.project,'.dsh-team'),{recursive:true});const p=await f.service.prepare(f.project);assert.equal(p.snapshot.files,null);assert.equal((await f.service.execute(p.id,async()=>true)).state,'completed');
 const g=await fixture(t);g.state.native.path='/unexpected';await assert.rejects(g.service.prepare(g.project),/path mismatch/);
});

test('setup and worker locks prevent native effects and are released on refusal',async t=>{
 const {acquire}=await import('../src/runtime/lock.ts');
 for(const which of ['setup','worker','project']){const f=await fixture(t),p=await f.service.prepare(f.project),path=which==='setup'?join(f.project,'.dsh-team/setup.lock'):f.database.replace(/\.sqlite3$/,'.lock');const lock=which==='project'?await (await import('../src/cleanup/project-lock.ts')).projectLock(f.root,f.project):await acquire(path);try{await assert.rejects(f.service.execute(p.id,async()=>true),/busy|worker is running/);assert.deepEqual(f.state.calls,[]);}finally{await lock.close();}const next=await f.service.prepare(f.project);assert.equal((await f.service.execute(next.id,async()=>true)).state,'completed');}
});
test('binding and history drift during approval refuse; post-effect configuration drift stays uncertain',async t=>{
 for(const change of [f=>{const db=f.db();db.bind(f.project,'mira','m','00000000-0000-0000-0000-000000000002');db.close();},f=>{f.state.native.sessions[0].history='new history';}]){const f=await fixture(t),p=await f.service.prepare(f.project);await assert.rejects(f.service.execute(p.id,async()=>{change(f);return true;}),/changed after approval/);assert.deepEqual(f.state.calls,[]);}
 for(const existing of [true,false]){const f=await fixture(t),p=await f.service.prepare(f.project);f.io.archive=async()=>{if(existing)await mkdir(p.retirement);else await writeFile(join(f.project,'.dsh-team/team.json'),'unexpected');return {};};await assert.rejects(f.service.execute(p.id,async()=>true),/destination exists|configuration changed/);assert.equal((await f.service.status(p.id)).state,'uncertain');assert.equal((await stat(join(f.project,'.dsh-team'))).isDirectory(),true);const db=f.db();assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM bindings WHERE project=?').get(f.project).n,1);assert.throws(()=>db.bind(f.project,'mira','m',thread),/cleanup/);db.close();}
});

test('plan status rejects altered identity, time bounds, fingerprint and canonical path',async t=>{
 const f=await fixture(t),p=await f.service.prepare(f.project),path=join(f.root,'.runtime/cleanup-plans',p.id+'.json');
 for(const edit of [p=>p.id='22222222-2222-4222-8222-222222222222',p=>p.created=null,p=>p.expires++,p=>p.fingerprint='wrong',p=>p.snapshot.native.sessions[0].id='changed',p=>p.snapshot.native.path+='/../project']){const copy=structuredClone(p);edit(copy);await writeFile(path,JSON.stringify(copy));await assert.rejects(f.service.status(p.id),/integrity/);}
 await writeFile(path,JSON.stringify(p));const approved=await f.service.execute(p.id,async view=>{view.snapshot.native.sessions.length=0;view.retirement='/wrong';return true;});assert.equal(approved.result.unregistered,true);assert.equal(f.state.calls[0].sessions.length,2);assert.equal(approved.retirement,p.retirement);
});
test('nested team data is retained; non-directory roots and special entries fail closed',async t=>{
 const f=await fixture(t);await mkdir(join(f.project,'.dsh-team/nested'));await writeFile(join(f.project,'.dsh-team/nested/schedule.json'),'schedule data');const p=await f.service.prepare(f.project);const done=await f.service.execute(p.id,async()=>true);assert.equal(await readFile(join(done.retirement,'nested/schedule.json'),'utf8'),'schedule data');
 const g=await fixture(t);await rm(join(g.project,'.dsh-team'),{recursive:true});await writeFile(join(g.project,'.dsh-team'),'not a directory');await assert.rejects(g.service.prepare(g.project),/real directory/);
 const h=await fixture(t);const {execFileSync}=await import('node:child_process');execFileSync('mkfifo',[join(h.project,'.dsh-team/pipe')]);await assert.rejects(h.service.prepare(h.project),/Unsupported/);assert.deepEqual(h.state.calls,[]);
});

test('prepare refuses an existing fence and every database handle closes on success and refusal',async t=>{
 const f=await fixture(t),original=Store.prototype.close;let closes=0;t.mock.method(Store.prototype,'close',function(){closes++;return original.call(this);});
 const p=await f.service.prepare(f.project);assert.equal(closes,1);await f.service.execute(p.id,async()=>true);assert.equal(closes,5);await assert.rejects(f.service.prepare(f.project),/cleanup/);assert.equal(closes,6);
});
test('invalid plan ID prefixes/suffixes are rejected before file access; failed attempts preserve terminal state',async t=>{
 const f=await fixture(t),p=await f.service.prepare(f.project);
 for(const id of ['x'+p.id,p.id+'x','../'+p.id,p.id+'/child'])await assert.rejects(f.service.status(id),/Invalid cleanup plan ID/);
 await assert.rejects(f.service.execute(p.id,async()=>false),/not granted/);const before=await readFile(join(f.root,'.runtime/cleanup-plans',p.id+'.json'),'utf8');await assert.rejects(f.service.execute(p.id,async()=>true),/already used/);assert.equal(await readFile(join(f.root,'.runtime/cleanup-plans',p.id+'.json'),'utf8'),before);
});
test('runtime root aliases cannot bypass protection; approval expires during slow final validation',async t=>{
 const f=await fixture(t),alias=join(f.root,'root-alias');await symlink(f.root,alias);f.io.root=alias;f.state.native.path=f.root;await assert.rejects(f.service.prepare(f.root),/runtime\/root/);
 const g=await fixture(t);let clock=Date.now(),approved=false;t.mock.method(Date,'now',()=>clock);const p=await g.service.prepare(g.project);g.io.stopped=async()=>{if(approved)clock=p.expires;};await assert.rejects(g.service.execute(p.id,async()=>{approved=true;return true;}),/expired/);assert.deepEqual(g.state.calls,[]);const db=g.db();assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM cleanup_fences').get().n,0);db.close();
});
test('work admitted between snapshot and fence transaction blocks archival; late work blocks binding retirement',async t=>{
 const f=await fixture(t),p=await f.service.prepare(f.project),transaction=Store.prototype.transaction;let raced=false;
 const patch=t.mock.method(Store.prototype,'transaction',function(body){if(!raced){raced=true;this.db.prepare("INSERT INTO jobs(id,project,persona,state) VALUES('raced',?,'mira','pending')").run(f.project);}return transaction.call(this,body);});
 await assert.rejects(f.service.execute(p.id,async()=>true),/outstanding/);assert.deepEqual(f.state.calls,[]);const db=f.db();assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM cleanup_fences').get().n,0);db.close();patch.mock.restore();
 const g=await fixture(t),q=await g.service.prepare(g.project);g.io.archive=async()=>{const late=g.db();late.db.prepare("INSERT INTO jobs(id,project,persona,state) VALUES('late',?,'mira','pending')").run(g.project);late.close();return {};};await assert.rejects(g.service.execute(q.id,async()=>true),/outstanding/);assert.equal((await g.service.status(q.id)).state,'uncertain');const remains=g.db();assert.equal(remains.db.prepare('SELECT COUNT(*) AS n FROM bindings WHERE project=?').get(g.project).n,1);remains.close();
});

test('cleanup previews name the complete target, destructive effects and retained data',async t=>{
 const f=await fixture(t),p=await f.service.prepare(f.project),view=describePlan(p);
 assert.deepEqual(view.project,{id:'workspace',title:'Test project',path:f.project});
 assert.deepEqual(view.sessions,[{id:'m',title:'Mira',already_archived:false},{id:'c',title:'Mira Clone',already_archived:false}]);
 assert.deepEqual(view.effects,{archive_sessions:true,remove_project_registration:true,retire_team_directory:p.retirement,remove_future_bindings:p.snapshot.bindings});
 assert.deepEqual(view.preserved,['DSH session histories','project files','historical jobs and reports','committed evidence']);
});

test('a freshly allocated plan ID cannot replace an existing plan and plan writes are private from creation',async t=>{
 const previousMask=process.umask(0o022);t.after(()=>process.umask(previousMask));const f=await fixture(t),crypto=await import('node:crypto'),fs=await import('node:fs/promises'),id='11111111-1111-4111-8111-111111111111';let writes=0;
 t.mock.module('node:crypto',{namedExports:{createHash:crypto.createHash,randomUUID:()=>id}});
 t.mock.module('node:fs/promises',{namedExports:{...fs,writeFile:async(path,data,options)=>{await fs.writeFile(path,data,options);if(String(path).includes('cleanup-plans/')){writes++;assert.equal((await fs.stat(path)).mode&0o777,0o600,'plan must be private before chmod/rename');}}}});
 const {ProjectCleanup:Cleanup}=await import('../src/cleanup/service.ts?exclusive-plan');const service=new Cleanup(f.io),p=await service.prepare(f.project),file=join(f.root,'.runtime/cleanup-plans',p.id+'.json'),saved=await readFile(file,'utf8');
 f.state.native.title='Different target';await assert.rejects(service.prepare(f.project),/EEXIST/);assert.equal(await readFile(file,'utf8'),saved);
 f.state.native.title='Test project';await assert.rejects(service.execute(p.id,async()=>false),/not granted/);assert.equal((await service.status(p.id)).state,'refused');assert.equal(writes,3);
});

test('failed plan updates preserve the previous complete record and cannot reach approval or archival',async t=>{
 const f=await fixture(t),p=await f.service.prepare(f.project),fs=await import('node:fs/promises'),file=join(f.root,'.runtime/cleanup-plans',p.id+'.json'),saved=await readFile(file,'utf8');
 t.mock.module('node:fs/promises',{namedExports:{...fs,writeFile:async(path,data,options)=>{if(String(path).includes(p.id)){await fs.writeFile(path,'partial write',options);throw Object.assign(Error('plan disk failure'),{code:'EIO'});}return fs.writeFile(path,data,options);}}});
 const {ProjectCleanup:Cleanup}=await import('../src/cleanup/service.ts?failed-plan-update');
 await assert.rejects(new Cleanup(f.io).execute(p.id,async()=>assert.fail('no approval after failed persistence')),/plan disk failure/);assert.equal(await readFile(file,'utf8'),saved);assert.deepEqual(f.state.calls,[]);
});

test('a self-consistent plan with a noncanonical project alias is rejected',async t=>{
 const f=await fixture(t),p=await f.service.prepare(f.project),{digest}=await import('../src/host/cleanup.ts'),alias=join(f.root,'project-alias');await symlink(f.project,alias);
 p.snapshot.native.path=alias;p.retirement=join(alias,'.dsh-team.retired-'+p.id);p.fingerprint=digest(p.snapshot);
 await writeFile(join(f.root,'.runtime/cleanup-plans',p.id+'.json'),JSON.stringify(p));await assert.rejects(f.service.status(p.id),/integrity/);assert.deepEqual(f.state.calls,[]);
});

test('unchanged team files have the same fingerprint despite filesystem enumeration order',async t=>{
 const f=await fixture(t),fs=await import('node:fs/promises');await writeFile(join(f.project,'.dsh-team/a.json'),'first');await writeFile(join(f.project,'.dsh-team/z.json'),'last');let scans=0;
 t.mock.module('node:fs/promises',{namedExports:{...fs,readdir:async(...args)=>{const entries=await fs.readdir(...args);return ++scans%2?entries.reverse():entries;}}});
 const {ProjectCleanup:Cleanup}=await import('../src/cleanup/service.ts?ordered-snapshot'),service=new Cleanup(f.io),p=await service.prepare(f.project);
 assert.equal((await service.execute(p.id,async()=>true)).state,'completed');assert.equal(f.state.calls.length,1);
});

test('legacy cleanup plans preserve their original retirement path without authorizing a different destination', async t => {
  const {digest} = await import('../src/host/cleanup.ts');
  const f = await fixture(t);
  const plan = await f.service.prepare(f.project);
  const path = join(f.root, '.runtime/cleanup-plans', plan.id + '.json');
  delete plan.snapshot.directory;
  plan.fingerprint = digest(plan.snapshot);
  plan.retirement = join(f.project, '.dhs-team.retired-' + plan.id);
  await writeFile(path, JSON.stringify(plan));
  assert.deepEqual(await f.service.status(plan.id), JSON.parse(JSON.stringify(plan)));
  plan.retirement = join(f.project, '.dsh-team.retired-' + plan.id);
  await writeFile(path, JSON.stringify(plan));
  await assert.rejects(f.service.status(plan.id), /integrity/);
  assert.deepEqual(f.state.calls, []);
});
