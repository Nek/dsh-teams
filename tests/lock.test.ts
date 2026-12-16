import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { acquire } from '../src/runtime/lock.ts';
test('independent OS-lock processes exclude each other and release the same inode on close', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lock-')),
    path = join(dir, 'worker.lock');
  try {
    const hold = spawn(process.execPath, ['--input-type=module', '-e', "import fs from 'node:fs';import ext from 'fs-ext';const fd=fs.openSync(process.argv[1],'a');ext.flockSync(fd,'ex');console.log('locked');process.stdin.resume();process.stdin.on('end',()=>fs.closeSync(fd));", path]);
    t.after(() => hold.kill());
    await once(hold.stdout, 'data');
    assert.equal(await acquire(path, true), null);
    const exited = once(hold, 'exit');
    hold.stdin.end();
    assert.deepEqual(await exited, [0, null]);
    const owner = await acquire(path, true);
    assert.ok(owner);
    const refused = spawnSync(process.execPath, ['--input-type=module', '-e', "import fs from 'node:fs';import ext from 'fs-ext';const fd=fs.openSync(process.argv[1],'a');try{ext.flockSync(fd,'exnb');fs.closeSync(fd);}catch(e){console.error(e.code);process.exitCode=23;}", path]);
    assert.equal(refused.status, 23);
    assert.match(refused.stderr.toString(), /EAGAIN|EWOULDBLOCK/);
    await owner.close();
    const again = await acquire(path, true);
    assert.ok(again);
    await again.close();
  } finally {
    await rm(dir, {
      recursive: true,
      force: true
    });
  }
});
test('lock wrapper releases after both success and failure; filesystem errors stay errors', async () => {
  const {
    locked
  } = await import('../src/runtime/lock.ts');
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lock-')),
    path = join(dir, 'scope.lock');
  try {
    assert.equal(await locked(path, async () => 42), 42);
    await assert.rejects(locked(path, async () => {
      throw Error('body failed');
    }), /body failed/);
    const owner = await acquire(path, true);
    assert.ok(owner);
    await owner.close();
    await assert.rejects(acquire(join(dir, 'missing', 'lock'), true), /ENOENT/);
  } finally {
    await rm(dir, {
      recursive: true,
      force: true
    });
  }
});

test('contended default locks leave filesystem I/O available and serialize every waiting body', async () => {
  const {execFile} = await import('node:child_process');
  const {promisify} = await import('node:util');
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lock-contention-'));
  const source = `import assert from 'node:assert/strict';
import {appendFile,readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {acquire,locked} from ${JSON.stringify(new URL('../src/runtime/lock.ts', import.meta.url).href)};
const path=process.argv[1], owner=await acquire(path);let active=0;
const waiting=Array.from({length:6},(_,i)=>locked(path,async()=>{assert.equal(active++,0);await appendFile(path+'.events',i+'\\n');await delay(10);active--;}));
await delay(100);await owner.close();await Promise.all(waiting);
assert.deepEqual((await readFile(path+'.events','utf8')).trim().split('\\n').map(Number).sort(),[0,1,2,3,4,5]);console.log('six serialized bodies');`;
  try {
    const result = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source, join(dir, 'shared.lock')], {
      env: {...process.env, UV_THREADPOOL_SIZE: '4'}, timeout: 4000
    });
    assert.equal(result.stdout.trim(), 'six serialized bodies');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
