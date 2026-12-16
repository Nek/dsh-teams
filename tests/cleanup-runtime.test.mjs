import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
test('transient filesystem and process permission failures never mean absent configuration or a stopped adapter',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'dsh-cleanup-errors-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const state={native:null,failStat:null,failRead:null,killError:'ESRCH',effects:[]};let serial=0;
 t.mock.module(new URL('../src/runtime/paths.ts',import.meta.url).href,{namedExports:{ROOT:root,DATABASE:join(root,'reporting.sqlite3'),projectPath:p=>p}});
 t.mock.module(new URL('../src/team/registration.ts',import.meta.url).href,{namedExports:{native:async(payload,bundle)=>{assert.equal(bundle,'cleanup');if(payload.action==='inspect')return structuredClone(state.native);state.effects.push(payload);return{archived:['s'],unregistered:true};}}});
 t.mock.module(new URL('../src/team/prompt.ts',import.meta.url).href,{namedExports:{health:async()=>null}});
 t.mock.module(new URL('../src/host/client.ts',import.meta.url).href,{namedExports:{call:async()=>({sessions:[]})}});
 t.mock.module('node:fs/promises',{namedExports:{...fs,lstat:async path=>{if(state.failStat?.(path))throw Object.assign(Error('stat access denied'),{code:'EACCES'});return fs.lstat(path);},readFile:async(...args)=>{if(state.failRead?.(args[0]))throw Object.assign(Error('read access denied'),{code:'EACCES'});return fs.readFile(...args);}}});
 t.mock.method(process,'kill',(_pid,signal)=>{assert.equal(signal,0);throw Object.assign(Error('process permission denied'),{code:state.killError});});
 const {cleanup}=await import('../src/cleanup/runtime.ts?errors');
 async function project(){const path=join(root,'project-'+serial++),directory=join(path,'.dsh-team/mira');await fs.mkdir(directory,{recursive:true});await fs.writeFile(join(path,'.dsh-team/team.json'),JSON.stringify({personas:{mira:{directory,sessionId:'s',httpPort:1}}}));await fs.writeFile(join(directory,'host-client.json'),' {"sessionId":"s"}');await fs.writeFile(join(directory,'acp-connector.jsonc'),'{"sessionId":"s"}');await fs.writeFile(join(directory,'pid'),'2147483647');state.native={id:'w',path,title:'Test',sessions:[{id:'s',title:'Mira',history:'unchanged',archived:false}]};return path;}
 for(const failOn of [1,2]){const path=await project();let calls=0;state.failStat=p=>p===join(path,'.dsh-team')&&++calls===failOn;await assert.rejects(cleanup.prepare(path),/stat access denied/);state.failStat=null;}
 {const path=await project();let once=true;state.failRead=p=>p.endsWith('/pid')&&once&&(once=false,true);await assert.rejects(cleanup.prepare(path),/read access denied/);state.failRead=null;}
 {const path=await project();state.killError='EPERM';await assert.rejects(cleanup.prepare(path),/process permission denied/);state.killError='ESRCH';await fs.writeFile(join(path,'.dsh-team/mira/pid'),'0');await assert.rejects(cleanup.prepare(path),/Invalid adapter PID/);}
 assert.deepEqual(state.effects,[]);
 {const path=await project(),plan=await cleanup.prepare(path);state.failStat=p=>p===plan.retirement;await assert.rejects(cleanup.execute(plan.id,async()=>true),/stat access denied/);assert.equal((await cleanup.status(plan.id)).state,'uncertain');assert.equal((await fs.stat(join(path,'.dsh-team'))).isDirectory(),true);assert.equal(state.effects.length,1);}
});
