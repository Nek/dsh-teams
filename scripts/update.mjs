import {execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {homedir} from 'node:os';
import {backup, DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const run = (cmd, args, opts={}) => execFileSync(cmd, args, {cwd: root, encoding: 'utf8', ...opts})?.trim();
const git = (...args) => run('git', args);
const read = path => readFileSync(path, 'utf8');
const json = path => JSON.parse(read(path));

export function latest(refs, current) {
  const versions = refs.split('\n').map(line => line.split('\trefs/tags/')[1])
    .filter(tag => /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag));
  if (!versions.length) throw Error('No stable release tags on origin');
  const compare = (a,b) => a.localeCompare(b, 'en', {numeric:true});
  const tag = versions.sort(compare).at(-1);
  return compare(tag, 'v'+current)>0 ? tag : null;
}

export function checkWork(db) {
  if (db.prepare("SELECT 1 FROM jobs WHERE state IN ('pending','running')").get() ||
      db.prepare("SELECT 1 FROM outbox WHERE state IN ('pending','sending')").get())
    throw Error('Wait for pending and active work before updating');
}

// Only generated directories and an unchanged skill are swapped. The database stays in place.
export async function promote(paths, saved, verify) {
  const moves = [];
  function move(from, to) {
    renameSync(from,to);
    moves.push([from,to]);
  }
  try {
    for (const [live, next] of paths) {
      move(live, join(saved,basename(live)));
      move(next,live);
    }
    await verify();
  } catch (error) {
    for (const [from,to] of moves.reverse()) renameSync(to,from);
    throw error;
  }
}

async function install(next, revision, before) {
  const {acquire} = await import('../dist/runtime/lock.js');
  const {projectLock} = await import('../dist/cleanup/project-lock.js');
  const {adapterSession} = await import(join(next,'dist/team/adapter.js'));
  const {load, health} = await import('../dist/team/prompt.js');
  const {call} = await import('../dist/host/client.js');
  const {DSH, DATABASE, ROOT} = await import('../dist/runtime/paths.js');
  if (ROOT !== root) throw Error('Unexpected installation root');
  const runtime = join(root,'.runtime');
  const db = existsSync(DATABASE) ? new DatabaseSync(DATABASE) : null;
  const locks = [];
  const hold = handle => {
    if (!handle) throw Error('Another operation is active');
    locks.push(handle);
  };
  const skill = join(process.env.CODEX_HOME || join(homedir(),'.codex'),'skills/dsh-teams/SKILL.md');
  const registration = join(runtime,'host-registration.txt');
  const patch = join(DSH,'profiles/desktop/cordis.patch.yml');
  const previous = existsSync(registration) ? read(registration) : null;
  if (previous!==null && (!previous || read(patch).split(previous).length!==2))
    throw Error('Desktop registration differs from the installed bridge');
  const config = JSON.parse(run('codex',['mcp','get','dsh-teams','--json']));
  const {type,command,args} = config.transport;
  if (!config.enabled || type!=='stdio' || args?.length!==1 || args[0]!==join(root,'dist/mcp/coordinator.js'))
    throw Error('Expected the enabled Codex registration for this installation');
  const assertClean = expectedSkill => {
    if (git('rev-parse','HEAD')!==before || git('status','--porcelain') ||
        lstatSync(skill).isSymbolicLink() || read(skill)!==read(join(expectedSkill,'docs/SKILL.md')))
      throw Error('Checkout or installed skill changed. Preserve local edits before updating.');
  };
  const bindings = () => db?.prepare('SELECT project,persona,session,thread FROM bindings ORDER BY project,persona').all() ?? [];
  const original = bindings();
  async function idle(expectedSkill=root) {
    assertClean(expectedSkill);
    if (db) checkWork(db);
    if (JSON.stringify(bindings())!==JSON.stringify(original)) throw Error('Reporting bindings changed');
    if (previous && (await call(root,'/status',{})).sessions.length) throw Error('Stop attached teams before updating');
    for (const project of new Set(original.map(row=>row.project))) {
      const {manifest} = await load(project);
      for (const row of original.filter(r=>r.project===project)) {
        const p = manifest.personas[row.persona];
        if (!p || p.sessionId!==row.session || json(join(p.directory,'host-client.json')).sessionId!==row.session ||
            await adapterSession(p.directory)!==row.session)
          throw Error('Saved team identity mismatch');
        if (existsSync(join(p.directory,'pid')) || await health(p)) throw Error('Stop team adapters before updating');
      }
    }
  }
  const workerLock = () => acquire(join(runtime,'reporting.lock'),true);
  let restart = false;
  try {
    hold(await acquire(join(runtime,'update.lock'),true));
    for (const project of new Set(original.map(row=>row.project))) hold(await projectLock(root,project,true));
    await idle();
    const saved = mkdtempSync(join(runtime,'rollback-'));
    console.log('Private backup:',saved);
    writeFileSync(join(saved,'commit'),before+'\n');
    if (db) await backup(db,join(saved,'reporting.sqlite3'));
    if (previous) {
      copyFileSync(registration,join(saved,'host-registration.txt'));
      copyFileSync(patch,join(saved,'cordis.patch.yml'));
    }
    let handle = await workerLock();
    if (!handle) {
      const pid=Number(read(join(runtime,'reporting.pid')));
      if (!Number.isSafeInteger(pid) || pid<=0 ||
          !run('ps',['-p',String(pid),'-o','command=']).endsWith(' '+join(root,'dist/worker/main.js')))
        throw Error('Cannot verify reporting worker ownership');
      process.kill(pid,'SIGTERM');
      restart=true;
      for(let i=0;!handle && i<100;i++){await delay(100);handle=await workerLock();}
    }
    hold(handle);
    db?.exec('BEGIN IMMEDIATE');
    await idle();
    const paths = ['dist','node_modules','.runtime/acp-connector'].map(path=>[join(root,path),join(next,path)]);
    const copy = join(next,'SKILL.md');
    copyFileSync(join(next,'docs/SKILL.md'),copy);
    paths.push([skill,copy]);
    const ensure = () => run(command,['--input-type=module','-e',
      "import {ensure} from './dist/host/install.js'; await ensure(process.cwd(),process.argv[1])", DSH]);
    try {
      await promote(paths,saved,async()=>{
        run(command,['dist/cli.js','--help']);
        if (previous) ensure();
        await idle(next);
        if (revision!==before) git('merge','--ff-only','--no-overwrite-ignore',revision);
      });
    } catch (error) {
      if (previous && read(patch)!==read(join(saved,'cordis.patch.yml'))) {
        // A failed load can leave the profile without a live endpoint for ensure().
        const prior = read(join(saved,'cordis.patch.yml'));
        const current = read(patch);
        const block = read(registration);
        if (current===prior.replace(previous,'') || current===prior.replace(previous,'')+block) {
          copyFileSync(join(saved,'cordis.patch.yml'),patch);
          copyFileSync(join(saved,'host-registration.txt'),registration);
          ensure();
        } else throw Error('Desktop profile changed concurrently. Inspect the private backup.', {cause:error});
      }
      throw error;
    }
  } finally {
    db?.close();
    for(const handle of locks.reverse()) await handle.close();
    if (restart) await (await import('../dist/worker/launch.js')).ensureWorker();
  }
}

async function update() {
  if (!existsSync(join(root,'.git'))) throw Error('Automatic updates require a Git checkout. See docs/install.md.');
  if (git('status','--porcelain')) throw Error('Preserve local edits before updating');
  const before=git('rev-parse','HEAD');
  const current=json(join(root,'package.json')).version;
  const refs=git('ls-remote','--tags','--refs','origin','v*');
  const tag=latest(refs,current);
  if (!tag) return console.log('Already up to date: v'+current);
  git('fetch','--no-tags','origin','refs/tags/'+tag);
  const object=git('rev-parse','FETCH_HEAD');
  if (!refs.split('\n').includes(object+'\trefs/tags/'+tag)) throw Error('Release tag changed during fetch');
  const revision=git('rev-parse',object+'^{commit}');
  git('merge-base','--is-ancestor',before,revision);
  const runtime=join(root,'.runtime');
  const database=join(runtime,'reporting.sqlite3');
  if (existsSync(database)) {
    const db=new DatabaseSync(database,{readOnly:true});
    try {checkWork(db);} finally {db.close();}
  }
  if (existsSync(join(runtime,'host-registration.txt'))) {
    const {call}=await import('../dist/host/client.js');
    if ((await call(root,'/status',{})).sessions.length) throw Error('Stop attached teams before updating');
  }
  mkdirSync(runtime,{recursive:true,mode:0o700});
  const next=mkdtempSync(join(runtime,'update-'));
  try {
    const tar=execFileSync('git',['archive',revision],{cwd:root,maxBuffer:128*1024*1024});
    run('tar',['-xf','-'],{input:tar,cwd:next});
    const pkg=json(join(next,'package.json'));
    if(pkg.name!=='dsh-teams'||'v'+pkg.version!==tag) throw Error('Package and release tag disagree');
    const env={...process.env,NODE_GYP_FORCE_PYTHON:run('python3',['-c','import sys; print(sys.executable)'])};
    for (const script of ['setup','test:package']) run('npm',['run',script],{cwd:next,env,stdio:'inherit'});
    await install(next,revision,before);
    console.log('Installed '+tag+'.');
  } finally {
    rmSync(next,{recursive:true,force:true});
  }
}

if (import.meta.main) {
  await update();
  console.log('Ask Codex to call get_version in your chat. If missing or outdated, use Settings → MCP servers → dsh-teams → Restart or switch that server off and on.');
  console.log('Check again. If needed, fully quit and reopen Codex, resume the same chat and retry get_version.');
}
