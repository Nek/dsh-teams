import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmod, stat, mkdir, mkdtemp, readFile, readlink, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const installAdapter = cwd => promisify(execFile)(process.execPath, [join(import.meta.dirname, '../scripts/install-adapter.mjs')], {cwd});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'adapter-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const target = join(root, '.runtime/acp-connector');
  const dist = join(root, 'node_modules/acp-connector/dist');
  await mkdir(dist, {recursive:true});
  for (const name of ['index.js', 'a2a-mcp.js', 'reminders-mcp.js'])
    await writeFile(join(dist, name), name);
  return {root, target, dist};
}

test('the adapter link survives staging and can be installed twice', async t => {
  const {root, target} = await fixture(t);
  await installAdapter(root);
  assert.equal((await stat(join(root,'.runtime'))).mode & 0o777, 0o700);
  await installAdapter(root);
  assert.equal(await readlink(target), '../node_modules/acp-connector');
  const live = join(root,'live');
  await mkdir(join(live,'.runtime'), {recursive:true});
  await rename(join(root,'node_modules'),join(live,'node_modules'));
  await rename(target,join(live,'.runtime/acp-connector'));
  assert.equal(await readFile(join(live,'.runtime/acp-connector/dist/index.js'),'utf8'),'index.js');
});

for (const name of ['index.js', 'a2a-mcp.js', 'reminders-mcp.js']) {
  test('missing '+name+' prevents installation', async t => {
    const {root, target, dist} = await fixture(t);
    await rm(join(dist, name));
    await assert.rejects(installAdapter(root), /ENOENT/);
    await assert.rejects(readlink(target), {code:'ENOENT'});
  });
}

test('unrelated links and existing checkouts are preserved', async t => {
  const {root, target} = await fixture(t);
  await mkdir(join(root,'.runtime'));
  await symlink('../elsewhere', target);
  await assert.rejects(installAdapter(root), error => /Error: Existing adapter differs, refusing to overwrite/.test(error.stderr));
  assert.equal(await readlink(target), '../elsewhere');
  await rm(target);
  await mkdir(target);
  await writeFile(join(target,'local'),'keep');
  await assert.rejects(installAdapter(root), error => /Error: Existing adapter differs, refusing to overwrite/.test(error.stderr));
  assert.equal(await readFile(join(target,'local'),'utf8'),'keep');
});

test('permission failures are propagated', async t => {
  const {root} = await fixture(t);
  const runtime = join(root,'.runtime');
  await mkdir(runtime, {mode:0o500});
  try {
    await assert.rejects(installAdapter(root), /EACCES/);
  } finally { await chmod(runtime,0o700); }
});
