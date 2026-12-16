import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
test('installation checks for conflicts before building or changing Codex',t=>{
 const dir=mkdtempSync(join(tmpdir(),'dsh-installer-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const cmd=join(dir,'codex'), log=join(dir,'calls');
 writeFileSync(cmd,'#!/bin/sh\necho "$@" >> "$LOG"\ncase "$*" in\n "mcp list --json") echo "$CONFIG";;\n "queue --help") echo "$QUEUE";;\nesac\n',{mode:0o755});
 writeFileSync(join(dir,'npm'),'#!/bin/sh\necho npm >> "$LOG"\nexit 1\n',{mode:0o755});
 function run(config,queue='--thread --message'){
  const r=spawnSync(process.execPath,['scripts/setup.mjs'],{encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,CODEX_HOME:dir,LOG:log,CONFIG:JSON.stringify(config),QUEUE:queue}});
  assert.equal(r.status,1);
  return r.stderr;
 }
 assert.match(run([],'--thread'),/--message/);
 for(const name of ['dsh-teams','dhs-teams'])assert.match(run([{name,enabled:true,transport:{args:['/other']}}]),/existing registration/i);
 const skill=join(dir,'skills/dsh-teams');
 mkdirSync(skill,{recursive:true});
 writeFileSync(join(skill,'SKILL.md'),'custom');
 assert.match(run([]),/existing skill/i);
 assert.equal(readFileSync(join(skill,'SKILL.md'),'utf8'),'custom');
 assert.doesNotMatch(readFileSync(log,'utf8'),/npm|mcp add/);
});
