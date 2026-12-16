import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,symlink,rm,realpath,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir,homedir} from 'node:os';import {projectPath} from '../src/runtime/paths.ts';
test('project paths keep Python-compatible canonical identity through symlinks and home expansion',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'dsh-path-')));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'real'));await symlink(join(root,'real'),join(root,'alias'));
 assert.equal(projectPath(join(root,'alias')),join(root,'real'));assert.equal(projectPath(join(root,'alias/new/project')),join(root,'real/new/project'));assert.equal(projectPath('~'),homedir());await symlink(join(root,'real/missing'),join(root,'dangling'));assert.equal(projectPath(join(root,'dangling/child')),join(root,'real/missing/child'));await writeFile(join(root,'file'),'data');assert.throws(()=>projectPath(join(root,'file/child')),e=>e.code==='ENOTDIR');assert.equal(projectPath('~/project'),join(homedir(),'project'));
});

test('team directories default to DSH and preserve a unique legacy installation', async t => {
  const {teamDirectory} = await import('../src/runtime/team-directory.ts');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-layout-')));
  t.after(() => rm(root, {recursive: true, force: true}));
  const current = join(root, '.dsh-team');
  const legacy = join(root, '.dhs-team');
  assert.equal(teamDirectory(root), current);
  await mkdir(legacy);
  assert.equal(teamDirectory(root), legacy);
  await mkdir(current);
  assert.throws(() => teamDirectory(root), /Both/);
  await rm(legacy, {recursive: true});
  assert.equal(teamDirectory(root), current);
});
