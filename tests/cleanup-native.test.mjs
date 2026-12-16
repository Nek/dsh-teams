import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {snapshot,archiveProject,apply,name,inject} from '../src/host/cleanup.ts';
function host(){
 const w={id:'project-id',title:'Test project',path:'/test',sessionIds:['clone','mira']},calls=[],archived=[],events={mira:[{text:'keep Mira history'}],clone:[{text:'keep Clone history'}]};
 const state={workspaces:[w],busy:[],fail:null,drift:false};
 const ctx={workspaceRegistry:{list:()=>state.workspaces,archivedSessionIds:archived,archiveSession:async(...args)=>{assert.equal(args.length,1,'must not force stop');const[id]=args;if(state.busy.includes(id)||state.fail===id)throw Error('active or failed');calls.push(['archive',id]);if(!archived.includes(id))archived.push(id);if(state.drift)w.title='Changed title';},enqueueOperation:async operation=>{if(state.queuedDrift)w.title="changed in queue";return operation();},deleteKnown:async id=>{calls.push(['delete',id]);state.workspaces=state.workspaces.filter(w=>w.id!==id);return true;}},sessionController:{inspect:async id=>({meta:{cwd:state.cwd??'/test'},events:events[id],inheritedEventCount:0})},sessionProjectionCache:{coldSnapshot:(_m,_n,ev)=>({values:{title:ev===events.mira?'Mira':'Mira Clone'}})},waterfall:async(event,{sessionId},fallback)=>{assert.equal(event,'workspace/session-activity');return state.busy.includes(sessionId)?['work']:fallback();}};
 return{ctx,state,w,calls,events,archived};
}
test('native preview resolves names without effects; archival preserves histories and removes exact registration',async()=>{
 const f=host(),before=structuredClone(f.events),plan=await snapshot(f.ctx,'/test');assert.deepEqual(plan.sessions.map(s=>s.title),['Mira Clone','Mira']);assert.deepEqual(f.calls,[]);f.w.sessionIds.reverse();
 assert.deepEqual(await archiveProject(f.ctx,plan),{archived:['clone','mira'],unregistered:true,historiesRetained:true});assert.deepEqual(f.calls,[['archive','clone'],['archive','mira'],['delete','project-id']]);assert.deepEqual(f.events,before);
});
test('native snapshot rejects unknown, shared, wrong-cwd and active sessions',async()=>{
 const f=host();await assert.rejects(snapshot(f.ctx,'/missing'),/exactly one/);
 f.state.workspaces.push({...f.w,id:'other'});await assert.rejects(snapshot(f.ctx,'/test'),/exactly one/);f.state.workspaces[1].path='/other';await assert.rejects(snapshot(f.ctx,'/test'),/another project/);f.state.workspaces.pop();
 f.state.cwd='/other';await assert.rejects(snapshot(f.ctx,'/test'),/identity/);delete f.state.cwd;f.state.busy.push('mira');await assert.rejects(snapshot(f.ctx,'/test'),/active work/);assert.deepEqual(f.calls,[]);
});
test('native execution rejects title/history/membership/archive drift before any mutation',async()=>{
 for(const change of [f=>f.w.title='changed',f=>f.events.mira.push({text:'new'}),f=>f.w.sessionIds.pop(),f=>f.archived.push('mira')]){const f=host(),plan=await snapshot(f.ctx,'/test');change(f);await assert.rejects(archiveProject(f.ctx,plan),/changed/);assert.deepEqual(f.calls,[]);}
});
test('native failure and post-archive drift never remove project or claim success',async()=>{
 const f=host(),plan=await snapshot(f.ctx,'/test');f.state.fail='mira';await assert.rejects(archiveProject(f.ctx,plan),/incomplete.*clone/s);assert.deepEqual(f.calls,[['archive','clone']]);
 const g=host(),expected=await snapshot(g.ctx,'/test');g.state.drift=true;await assert.rejects(archiveProject(g.ctx,expected),/changed during archival/);assert(!g.calls.some(c=>c[0]==='delete'));
 const h=host(),p=await snapshot(h.ctx,'/test');h.ctx.workspaceRegistry.deleteKnown=async()=>false;await assert.rejects(archiveProject(h.ctx,p),/disappeared/);
});
test('temporary cleanup extension only dispatches supported operations and writes failures',async t=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-cleanup-native-'));t.after(()=>rm(root,{recursive:true,force:true}));const config={request:join(root,'request'),result:join(root,'result')},f=host();
 const run=async value=>{await writeFile(config.request,JSON.stringify(value));await apply(f.ctx,config);return JSON.parse(await readFile(config.result,'utf8'));};
 assert.match((await run({action:'delete-everything'})).error,/Unsupported/);const p=await run({action:'inspect',project:'/test'});assert.equal(p.title,'Test project');assert.deepEqual(f.calls,[]);assert.equal((await run({action:'archive-project',expected:p})).unregistered,true);
});

test('registration validation runs inside the native queue and missing native support refuses before archival',async()=>{
 const f=host(),p=await snapshot(f.ctx,'/test');f.state.queuedDrift=true;await assert.rejects(archiveProject(f.ctx,p),/changed during archival/);assert(!f.calls.some(c=>c[0]==='delete'));
 for(const key of ['enqueueOperation','deleteKnown']){const g=host(),q=await snapshot(g.ctx,'/test');delete g.ctx.workspaceRegistry[key];await assert.rejects(archiveProject(g.ctx,q),/unavailable/);assert.deepEqual(g.calls,[]);}
});

test('temporary extension declares its required native services and replacement marker',()=>{
 assert.equal(name,'dsh-team-registration');assert.deepEqual(inject,['workspaceRegistry','sessionController','sessionProjectionCache']);
});

test('Harness 0.3 snapshots keep full history and reject changed events before archival',async()=>{
 const f=host();
 f.ctx.get=name=>{
  assert.equal(name,'sessionQuery');
  return {readSession:async id=>({session:{cwd:'/test'},events:f.events[id],inheritedEventCount:0})};
 };
 f.ctx.sessionController={projections:async({sessionId})=>({kind:'sequenced',values:{title:sessionId}})};
 const before=await snapshot(f.ctx,'/test');
 assert.deepEqual(before.sessions.map(s=>s.title),['clone','mira']);
 f.events.mira.push({text:'new'});
 await assert.rejects(archiveProject(f.ctx,before),/changed/);
 assert.deepEqual(f.calls,[]);
});
