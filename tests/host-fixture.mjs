import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
export function fixture(HostSessions,timeout=1000,plugins=[]) {
  const events=new EventEmitter();const calls=[];const disposed=[];
  const agents=new Map(['mira','ivo'].map(id=>[id,{status:'idle',inbox:{nextTurn:[],nextStep:[]},session:{id}}]));
  const ctx={agents:{get:id=>agents.get(id)},on:(name,fn)=>{events.on(name,fn);return()=>events.off(name,fn);},sessionController:{
    inspect:async()=>({meta:{cwd:process.cwd()}}),resolveAgent:async id=>({agent:agents.get(id)}),
    prompt:async p=>{assert.equal(p.mode,'queue');calls.push(p);return {accepted:true};}}};
  const host=new HostSessions(ctx,async(agent,server)=>({dispose:async()=>disposed.push([agent.session.id,server.name])}),timeout,plugins);
  const attach=(id='mira')=>host.attach({sessionId:id,cwd:process.cwd(),mcpServers:[{name:'peer'}],clientId:id+'-client'});
  const prompt=(id='mira',requestId='r1',text='hi')=>host.prompt({sessionId:id,clientId:id+'-client',requestId,prompt:[{type:'text',text}]});
  const claim=(id='mira',requestId='r1',turn=1)=>events.emit('agent/inbox/claimed',{agent:agents.get(id),message:{source:{rpcId:requestId}},turn});
  const emit=(id,type,data)=>events.emit('session/event',agents.get(id).session,{type,data});
  const complete=(id='mira',text='answer',turn=1,kind='completed')=>{emit(id,'assistant/message',{turn,message:{content:[{type:'thinking',text:'private'},{type:'text',text}]}});emit(id,'turn/end',{turn,reason:{kind}});};
  return {host,ctx,agents,calls,disposed,attach,prompt,claim,complete,events,emit};
}
export const tick=async()=>{for(let n=0;n<12;n++)await new Promise(resolve=>setImmediate(resolve));};
