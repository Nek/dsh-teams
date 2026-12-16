import {test} from 'node:test';
import {inspectRows} from '../src/reporting/store.ts';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
test('read-only inspections release their database on successful reads and SQL errors',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dsh-inspect-close-')),path=join(dir,'db'),opened=[];
  const db=new DatabaseSync(path);db.exec('CREATE TABLE example (value TEXT); INSERT INTO example VALUES (\'present\')');db.close();
  t.after(async()=>{for(const db of opened)if(db.isOpen)db.close();await rm(dir,{recursive:true,force:true});});
  const prepare=DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype,'prepare',function(...args){opened.push(this);return prepare.apply(this,args);});
  for(let i=0;i<10;i++){assert.deepEqual(inspectRows(path,'SELECT * FROM example'),[{value:'present'}]);assert.equal(opened.at(-1).isOpen,false);}
  assert.throws(()=>inspectRows(path,'SELECT * FROM absent'),/no such table/);assert.equal(opened.at(-1).isOpen,false);assert.equal(opened.length,11);
});

test('project fence inspection waits for a concurrent SQLite writer rather than treating contention as absence',async t=>{
 const {assertProjectOpen,Store}=await import('../src/reporting/store.ts');const {Worker}=await import('node:worker_threads');const {once}=await import('node:events');
 const dir=await mkdtemp(join(tmpdir(),'dsh-fence-contention-')),path=join(dir,'db');const store=new Store(path);store.close();
 let writer,exited,writers=0;t.after(async()=>{await writer?.terminate();await rm(dir,{recursive:true,force:true});});
 const prepare=DatabaseSync.prototype.prepare;
 t.mock.method(DatabaseSync.prototype,'prepare',function(sql,...args){
  if(sql.startsWith('SELECT 1 FROM cleanup_fences')){
   writers++;const flag=new Int32Array(new SharedArrayBuffer(4));
   writer=new Worker(`const {workerData}=require('node:worker_threads');const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(workerData.path);db.exec('BEGIN EXCLUSIVE');Atomics.store(workerData.flag,0,1);Atomics.notify(workerData.flag,0);setTimeout(()=>{db.exec('COMMIT');db.close();},150);`,{eval:true,workerData:{path,flag}});
   exited=once(writer,'exit');assert.notEqual(Atomics.wait(flag,0,0,3000),'timed-out');assert.equal(Atomics.load(flag,0),1);
  }
  return prepare.call(this,sql,...args);
 });
 assert.doesNotThrow(()=>assertProjectOpen(path,'/project'));assert.equal(writers,1);assert.deepEqual(await exited,[0]);
 assert.deepEqual(inspectRows(path,'SELECT * FROM cleanup_fences'),[]);
});
