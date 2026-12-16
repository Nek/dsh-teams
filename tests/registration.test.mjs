import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, name, inject } from '../src/host/register.ts';

async function fixture(t, request) {
  const directory=await mkdtemp(join(tmpdir(),'dsh-register-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const config={request:join(directory,'request.json'),result:join(directory,'result.json')};
  await writeFile(config.request,JSON.stringify(request));
  return async ctx=>{await apply(ctx,config);return JSON.parse(await readFile(config.result,'utf8'));};
}

test('list projects includes durable membership without creating anything',async t=>{
  const run=await fixture(t,{action:'list'});
  const workspace={id:'w',title:'Cedar',path:'/project',sessionIds:['m','i'],internal:'not exposed'};
  assert.deepEqual(await run({workspaceRegistry:{list:()=>[workspace]}}),[{id:'w',title:'Cedar',path:'/project',sessionIds:['m','i']}]);
});

function registrationHost({missingRow=false,missingMembership=false}={}) {
  const calls=[];
  const workspace={id:'w',title:'Cedar',path:'/project',sessionIds:[],attachSession:async id=>{calls.push(['attach',id]);if(!missingMembership)workspace.sessionIds.push(id);},setTitle:async title=>calls.push(['refresh',title])};
  const row={sessionId:'m'};const snapshot={values:{title:'Mira'},seq:12};const events=[{type:'test'}];
  const ctx={workspaceRegistry:{create:async(path,title)=>{calls.push(['create',path,title]);return workspace;}},
    sessionController:{inspect:async id=>{calls.push(['inspect',id]);return{meta:{cwd:'/project'},inheritedEventCount:3,events};},listState:{list:async signal=>{assert(signal instanceof AbortSignal);return missingRow?[]:[{sessionId:'unrelated'},row];}}},
    sessionProjectionCache:{coldSnapshot:(meta,count,ev)=>{assert.deepEqual(meta,{cwd:'/project'});assert.equal(count,3);assert.equal(ev,events);return snapshot;}},
    emit:(name,value)=>{assert.equal(value,row);calls.push(['emit',name]);}};
  return {ctx,calls,row,snapshot};
}

test('registration attaches real session, publishes title, and verifies membership',async t=>{
  const run=await fixture(t,{path:'/project',title:'Cedar',sessionIds:['m']});const h=registrationHost();
  assert.deepEqual(await run(h.ctx),{workspaceId:'w',title:'Cedar',path:'/project',sessionIds:['m'],sessions:[{sessionId:'m',title:'Mira',cwd:'/project',eventCount:1}]});
  assert.deepEqual(h.row.projections,{kind:'sequenced',...h.snapshot});
  assert.deepEqual(h.calls,[['create','/project','Cedar'],['attach','m'],['inspect','m'],['emit','api-session/added'],['refresh','Cedar']]);
});

test('missing session row fails instead of claiming visibility',async t=>{
  const run=await fixture(t,{path:'/project',title:'Cedar',sessionIds:['m']});const h=registrationHost({missingRow:true});
  assert.match((await run(h.ctx)).error,/Session not listed: m/);
  assert(!h.calls.some(c=>c[0]==='emit'));
});

test('missing durable membership fails verification',async t=>{
  const run=await fixture(t,{path:'/project',title:'Cedar',sessionIds:['m']});const h=registrationHost({missingMembership:true});
  assert.match((await run(h.ctx)).error,/Project membership validation failed/);
});


test('one missing member among several still fails registration',async t=>{
  const run=await fixture(t,{path:'/project',title:'Cedar',sessionIds:['m','i']});
  const h=registrationHost();let workspace;
  const create=h.ctx.workspaceRegistry.create;
  h.ctx.workspaceRegistry.create=async(...args)=>{
    workspace=await create(...args);
    workspace.attachSession=async id=>{if(id==='m')workspace.sessionIds.push(id);};
    return workspace;
  };
  h.ctx.sessionController.listState.list=async()=>[{sessionId:'m'},{sessionId:'i'}];
  h.ctx.emit=()=>{};
  assert.match((await run(h.ctx)).error,/Project membership validation failed/);
});

test('legacy takeover request is rejected without changing desktop state',async t=>{
 const run=await fixture(t,{action:'release',sessionIds:['m']});
 assert.match((await run({})).error,/Unsupported registration action/);
});

test('registration declares only its public service dependencies',()=>{assert.equal(name,'dsh-team-registration');assert.deepEqual(inject,['workspaceRegistry','sessionController','sessionProjectionCache']);});

test('Harness 0.3 registration publishes only exact snapshots and uses the public session list',async t=>{
  const run=await fixture(t,{path:'/project',title:'Cedar',sessionIds:['m']});
  const h=registrationHost();
  h.ctx.get=name=>{
    assert.equal(name,'sessionQuery');
    return {readSession:async id=>{assert.equal(id,'m');return {session:{cwd:'/project'},events:[1,2]};}};
  };
  let snapshot={...h.snapshot,kind:'sequenced'};
  h.ctx.sessionController={
    projections:async({sessionId},signal)=>{assert.equal(sessionId,'m');assert(signal instanceof AbortSignal);return snapshot;},
    list:async(request,signal)=>{assert.deepEqual(request,{});assert(signal instanceof AbortSignal);return {items:[h.row]};}
  };
  const result=await run(h.ctx);
  assert.deepEqual(result.sessions,[{sessionId:'m',title:'Mira',cwd:'/project',eventCount:2}]);
  assert.deepEqual(h.row.projections,snapshot);
  for(snapshot of [null,{kind:'migration-required',values:{title:'cached'}}]){
    assert.match((await run(h.ctx)).error,/sequenced/);
  }
  assert.equal(h.calls.filter(c=>c[0]==='emit').length,1);
});
