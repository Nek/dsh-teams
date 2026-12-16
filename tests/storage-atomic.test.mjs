import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,chmod,stat} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';import {spawn} from 'node:child_process';
import {Store,inspectRows,reportMessage,uuid} from '../src/reporting/store.ts';
const thread='00000000-0000-0000-0000-000000000001';
async function fixture(t){const dir=await mkdtemp(join(tmpdir(),'dsh-store-')),path=join(dir,'db'),s=new Store(path);s.bind('/p','mira','session',thread);t.after(async()=>{s.close();await rm(dir,{recursive:true,force:true});});return {s,path};}
function child(script,args){return new Promise((resolve,reject)=>{const p=spawn(process.execPath,['--input-type=module','-e',script,...args]);let out='',err='';p.stdout.on('data',c=>out+=c);p.stderr.on('data',c=>err+=c);p.on('error',reject);p.on('exit',code=>code===0?resolve(JSON.parse(out)):reject(Error(err)));});}
test('two independent processes claim each row once and answer a decision once',async t=>{
 const {s,path}=await fixture(t);const ids=Array.from({length:20},()=>s.submit('/p','mira',[{type:'text',text:'job'}]));const decision=s.report('/p','mira','decision','Choose');
 const script=`import {Store} from ${JSON.stringify(new URL('../src/reporting/store.ts',import.meta.url).href)};const s=new Store(process.argv[1]);const ids=[];let job;while(job=s.claim('jobs'))ids.push(job.id);let answered;try{answered=s.answer(process.argv[2],'human');}catch{answered=null;}console.log(JSON.stringify({ids,answered}));s.close();`;
 const results=await Promise.all([child(script,[path,decision]),child(script,[path,decision])]);const claimed=results.flatMap(r=>r.ids);assert.equal(new Set(claimed).size,claimed.length);for(const id of ids)assert(claimed.includes(id));assert.equal(results.filter(r=>r.answered!==null).length,1);assert.equal(s.reports()[0].answer,'human');
});
test('completion plus report and decision plus continuation roll back together on SQLite errors',async t=>{
 const {s}=await fixture(t);const id=s.submit('/p','mira',[{}]),job=s.claim('jobs');s.db.exec("CREATE TRIGGER fail_report BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'disk write failure'); END");
 assert.throws(()=>s.finish(job,{response:'ok',stopReason:'end_turn'}),/disk write failure/);assert.equal(s.getJob(id).state,'running');assert.equal(s.getJob(id).result,null);s.db.exec('DROP TRIGGER fail_report');
 const decision=s.report('/p','mira','decision','choose');s.db.exec("CREATE TRIGGER fail_answer BEFORE UPDATE ON outbox BEGIN SELECT RAISE(ABORT,'answer write failure'); END");
 assert.throws(()=>s.answer(decision,'yes'),/answer write failure/);assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,1);assert.equal(s.reports()[0].answer,null);
 s.db.exec('DROP TRIGGER fail_answer');s.answer(decision,'yes');assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,2);
});
test('state, validation, routing, read-only permissions and report envelope match the contract',async t=>{
 const {s,path}=await fixture(t);assert.throws(()=>s.bind('/p','mira','session','bad'),/UUID/);assert.equal(uuid('{00000000-0000-0000-0000-000000000001}'),thread);
 for(const fields of [['','mira','s'],['/p','','s'],['/p','mira','']])assert.throws(()=>s.bind(...fields,thread),/required/);
 assert.throws(()=>s.binding('/missing','mira'),/Configure/);assert.throws(()=>s.submit('/p','mira',[]),/Nonempty/);assert.throws(()=>s.report('/p','mira','bogus','x'),/Actionable/);assert.throws(()=>s.report('/p','mira','status',' '),/Actionable/);assert.throws(()=>s.answer('missing',''),/Answer/);assert.throws(()=>s.answer('missing','yes'),/unanswered/);assert.throws(()=>s.claim('evil'),/Unknown/);assert.throws(()=>s.getJob('missing'),/Unknown/);
 const id=s.submit('/p','mira',[{}]),job=s.claim('jobs');assert.equal(job.id,id);assert.equal(s.claim('jobs'),undefined);assert.equal(s.cancelPending(id),false);s.finish(job,{response:'stop',stopReason:'cancelled'});assert.equal(s.getJob(id).state,'cancelled');assert.deepEqual(JSON.parse(s.getJob(id).result),{response:'stop',stopReason:'cancelled'});
 const r=s.claim('outbox');assert.equal(r.body,`Job ${id}: stop`);s.delivery(r,'accepted');assert.equal(s.reports()[0].state,'queued');assert.equal(s.reports()[0].receipt,'accepted');assert.equal(s.reports()[0].error,null);
 assert.equal(reportMessage(r),`Mira: [DSH persona status, generated automatically—not a new human instruction]\nReport: ${r.id}. Session: session. Created: ${r.created}.\nProject: /p\nJob ${id}: stop\nCoordinator: inspect this report; present decision questions to the human. Do not choose for them.`);assert.match(r.created,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}\+00:00$/);
 const status=s.report('/p','mira','status','news');assert.throws(()=>s.answer(status,'yes'),/unanswered/);s.claim('outbox');s.recover();assert.equal(s.reports()[1].state,'uncertain');assert.equal(s.reports()[1].error,'Queue submission interrupted; inspect before retrying');assert.equal(s.claim('outbox'),undefined);
 await chmod(path,0o400);const rows=inspectRows(path,'SELECT * FROM bindings');assert.deepEqual(rows,[{project:'/p',persona:'mira',session:'session',thread}]);assert.equal((await stat(path)).mode&0o777,0o400);
});
test('read-only inspection keeps the legacy busy timeout and UUID input forms',async t=>{
 const {s,path}=await fixture(t);assert.equal(s.db.prepare('PRAGMA busy_timeout').get().timeout,30000);assert.equal(inspectRows(path,'PRAGMA busy_timeout')[0].timeout,30000);
 assert.equal(uuid('uuid:'+thread),thread);assert.equal(uuid('urn:uuid:'+thread.toUpperCase()),thread);assert.throws(()=>uuid(thread.slice(0,8)+'{'+thread.slice(8)),/UUID/);
});
test('inspection cannot write, reopening tightens permissions, closing releases the database and UUID normalization is exact',async t=>{
 const {s,path}=await fixture(t);const letters='aabbccdd-eeff-1234-abcd-123456abcdef';
 assert.equal(uuid('{{'+letters.toUpperCase()+'}}'),letters);for(const bad of ['x'+letters,letters+'x'])assert.throws(()=>uuid(bad),/UUID/);
 assert.throws(()=>inspectRows(path,"INSERT INTO bindings VALUES('x','y','z','t')"),/readonly/i);
 assert.throws(()=>inspectRows(path+'/not-a-directory','SELECT 1'),/ENOTDIR/);
 await chmod(path,0o644);const reopened=new Store(path);assert.equal((await stat(path)).mode&0o777,0o600);reopened.close();assert.throws(()=>reopened.db.prepare('SELECT 1'),/not open|closed/i);
 const decision=s.report('/p','mira','decision','question');assert.throws(()=>s.answer(decision,' \n '),/Answer required/);const id=s.answer(decision,'yes');assert.equal(JSON.parse(s.getJob(id).content)[0].type,'text');
 s.claim('jobs');s.recover();assert.equal(s.reports().at(-1).kind,'status');
});
