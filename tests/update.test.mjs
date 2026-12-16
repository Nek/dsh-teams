import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {latest, checkWork, promote} from '../scripts/update.mjs';

function workspace(t) {
  const root=mkdtempSync(join(tmpdir(),'dsh-update-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}

test('updates use the newest stable SemVer tag and never downgrade',()=>{
  const refs=['v1.2.0','v1.10.0','v9.0.0-rc.1','other','v01.20.1'].map(tag=>'a'.repeat(40)+'\trefs/tags/'+tag).join('\n');
  assert.equal(latest(refs,'1.2.1'),'v1.10.0');
  assert.equal(latest(refs,'1.10.0'),null);
  assert.equal(latest(refs,'2.0.0'),null);
  assert.throws(()=>latest('','1.0.0'),/stable/);
});

test('updates block active jobs and reports and preserve uncertain history',t=>{
  const db=new DatabaseSync(join(workspace(t),'test.sqlite3'));
  t.after(()=>db.close());
  db.exec("CREATE TABLE jobs(state); CREATE TABLE outbox(state); INSERT INTO jobs VALUES ('uncertain')");
  checkWork(db);
  for (const [table,state] of [['jobs','pending'],['jobs','running'],['outbox','pending'],['outbox','sending']]){
    db.prepare('INSERT INTO '+table+' VALUES (?)').run(state);
    assert.throws(()=>checkWork(db),/work/);
    db.prepare('DELETE FROM '+table+' WHERE state=?').run(state);
  }
  assert.equal(db.prepare('SELECT state FROM jobs').get().state,'uncertain');
});

for (const failure of ['none','verify','missing']) test('distribution and skill swap: '+failure,async t=>{
  const root=workspace(t);
  const old=join(root,'backup'), next=join(root,'next');
  for(const path of [old,next,join(root,'dist'),join(next,'dist')])mkdirSync(path);
  const paths=['dist','SKILL.md'];
  writeFileSync(join(root,'dist/plugin'),'old');
  writeFileSync(join(next,'dist/plugin'),'new');
  writeFileSync(join(root,'SKILL.md'),'old');
  if(failure!=='missing') writeFileSync(join(next,'SKILL.md'),'new');
  const read=(dir,name)=>readFileSync(join(dir,name),'utf8');
  const apply=()=>promote(paths.map(name=>[join(root,name),join(next,name)]),old,async()=>{
    assert.equal(read(root,'dist/plugin'),'new');
    if(failure==='verify') throw Error('failed check');
  });
  if(failure==='none') await apply();
  else await assert.rejects(apply(), failure==='verify'?/failed check/:/ENOENT/);
  const expected=failure==='none'?'new':'old';
  assert.equal(read(root,'dist/plugin'),expected);
  assert.equal(read(root,'SKILL.md'),expected);
  if(failure==='none') assert(existsSync(join(old,'dist','plugin')));
});
