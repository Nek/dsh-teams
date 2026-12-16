import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findPrivate} from '../scripts/check-privacy.mjs';

test('privacy check detects private paths, credentials and personal email without returning the values',()=>{
 const samples=[['local path','/'+['Users','someone','repo'].join('/')],['local path','/'+['home','someone','repo'].join('/')],['local path','/'+['private','var','folders','ab','private'].join('/')],['email','person'+'@'+'mail.test'],['credential','sk-'+'a'.repeat(32)],['credential','ghp_'+'b'.repeat(36)],['credential','token="'+'c'.repeat(40)+'"'],['credential',['https://', 'account', ':', 'password', '@', 'host.test'].join('')],['private key','-----BEGIN '+'OPENSSH PRIVATE KEY-----']];
 for(const [kind,value] of samples){const result=findPrivate(Buffer.from(value));assert(result.includes(kind),kind);assert(!JSON.stringify(result).includes(value));}
 assert.deepEqual(findPrivate(Buffer.from('fixture-token user@example.invalid https://github.com/galiprandi/acp-connector.git $HOME/.dsh /Applications/DeepSeek Harness.app')),[]);
});

test('command checks deleted historical content and compressed members, without disclosing values',async t=>{
 const {mkdtemp,writeFile,rm,mkdir}=await import('node:fs/promises');
 const {join}=await import('node:path');const {tmpdir}=await import('node:os');
 const {execFileSync,spawnSync}=await import('node:child_process');
 const root=await mkdtemp(join(tmpdir(),'dsh-privacy-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const env={...process.env,GIT_AUTHOR_NAME:'Test',GIT_COMMITTER_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_EMAIL:'test@example.invalid'};
 const git=(...args)=>execFileSync('git',args,{cwd:root,env,stdio:'pipe'});
 const script=new URL('../scripts/check-privacy.mjs',import.meta.url).pathname;
 const check=(history=false)=>spawnSync(process.execPath,[script,...history?['--history']:[]],{cwd:root,encoding:'utf8'});
 git('init','-q');await writeFile(join(root,'README.md'),'synthetic fixture');git('add','.');git('commit','-qm','clean');assert.equal(check(true).status,0);
 const secret='sk-'+'x'.repeat(32);
 await writeFile(join(root,'removed.txt'),secret);git('add','.');git('commit','-qm','historical fixture');
 git('rm','-q','removed.txt');git('commit','-qm','remove fixture');assert.equal(check().status,0);
 const history=check(true);assert.equal(history.status,1);assert.match(history.stderr,/Git history removed.txt: credential/);assert(!history.stderr.includes(secret));
 await mkdir(join(root,'archive'));await writeFile(join(root,'archive','secret.txt'),'/'+['Users','fixture','private'].join('/'));
 execFileSync('tar',['-czf','bundle.tgz','-C','archive','.'],{cwd:root});git('add','bundle.tgz');assert.match(check().stderr,/bundle.tgz: local path/);
 await writeFile(join(root,'.env'),'placeholder');git('add','.env');assert.match(check().stderr,/\.env: private file/);
 await writeFile(join(root,'unknown.bin'),Buffer.from([0,1,2]));git('add','unknown.bin');assert.match(check().stderr,/unknown.bin: unreviewed binary/);
});

test('credential and email boundaries include each supported form but allow documented placeholders',()=>{
 const path=(...parts)=>'/'+parts.join('/');
 for(const value of [path('var','folders','ab'),path('private','var','folders','ab'),path('Users','x'),path('home','x')])assert(findPrivate(Buffer.from(value)).includes('local path'));
 for(const type of ['', 'RSA ', 'EC ', 'OPENSSH '])assert(findPrivate(Buffer.from('-----BEGIN '+type+'PRIVATE KEY-----')).includes('private key'));
 for(const prefix of ['sk-','ghp_','gho_','ghu_','ghs_','ghr_','github_pat_','Bearer ']){
  assert(findPrivate(Buffer.from(prefix+'a'.repeat(20))).includes('credential'));
  assert(!findPrivate(Buffer.from(prefix+'a'.repeat(19))).includes('credential'));
 }
 for(const protocol of ['http','https'])assert(findPrivate(Buffer.from(protocol+'://user'+':pass'+'@host.test')).includes('credential'));
 for(const key of ['token','password','apiKey','api_key','secret'])for(const q of ['', '"', "'"])for(const sep of [':','=']){
  assert(findPrivate(Buffer.from(q+key+q+'  '+sep+'  "'+'a'.repeat(24)+'"')).includes('credential'));
  assert(!findPrivate(Buffer.from(q+key+q+sep+'"'+'a'.repeat(23)+'"')).includes('credential'));
 }
 for(const host of ['example.com','example.org','example.invalid','users.noreply.github.com'])assert.deepEqual(findPrivate(Buffer.from('test'+'@'+host)),[]);
 for(const host of ['prefixexample.com','example.com.attacker','mail.test'])assert(findPrivate(Buffer.from('Long.Name+suffix'+'@'+host)).includes('email'));
 assert.deepEqual(findPrivate(Buffer.from('author'+'@'+'upstream.test'),true),[]);
 assert(findPrivate(Buffer.from('sk-'+'a'.repeat(32)),true).includes('credential'));
});

test('privacy command handles clean large dependency archives, metadata, filenames and side-effect-free imports',async t=>{
 const {mkdtemp,writeFile,rm,mkdir}=await import('node:fs/promises');const {join}=await import('node:path');const {tmpdir}=await import('node:os');
 const {execFileSync,spawnSync}=await import('node:child_process');const root=await mkdtemp(join(tmpdir(),'dsh-privacy-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const env={...process.env,GIT_AUTHOR_NAME:'Test',GIT_COMMITTER_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_EMAIL:'test@example.invalid'};
 const git=(...args)=>execFileSync('git',args,{cwd:root,env,stdio:'pipe'});
 const script=new URL('../scripts/check-privacy.mjs',import.meta.url);
 const check=(history=false)=>spawnSync(process.execPath,[script.pathname,...history?['--history']:[]],{cwd:root,encoding:'utf8'});
 const imported=spawnSync(process.execPath,['--input-type=module','-e',`await import(${JSON.stringify(script.href)})`],{cwd:root,encoding:'utf8'});assert.equal(imported.status,0,imported.stderr);assert.equal(imported.stdout,'');
 git('init','-q');await writeFile(join(root,'README.md'),'clean fixture');git('add','.');git('commit','-qm','clean');
 await writeFile(join(root,'contact.txt'),['person','mail.test'].join('@'));git('add','contact.txt');assert.match(check().stderr,/contact.txt: email/);git('rm','-f','--cached','contact.txt');
 assert.equal(check().stdout,'Privacy checks passed for tracked files.\n');assert.equal(check(true).stdout,'Privacy checks passed for tracked files and reachable Git history.\n');
 await mkdir(join(root,'archive'));await mkdir(join(root,'dependencies'));
 await writeFile(join(root,'archive','LICENSE'),'public upstream attribution '+('author'+'@'+'upstream.test')+'\n'+'public text\n'.repeat(100000));
 execFileSync('tar',['-czf','dependencies/upstream.tgz','-C','archive','.'],{cwd:root});git('add','dependencies/upstream.tgz');assert.equal(check().status,0,check().stderr);
 for(const name of ['.dsh-team','.dsh-team.retired-x','.dhs-team','.dhs-team.retired-x','state.sqlite','config.db','credential.pem','credential.key']){
  await writeFile(join(root,name),'synthetic');git('add',name);assert(check().stderr.includes(name+': private file'));git('rm','-f','--cached','--',name);
 }
 await writeFile(join(root,'database.sqlite-example'),'safe');git('add','database.sqlite-example');assert.equal(check().status,0);
 for(const bytes of [[0x1f,0,0],[0,0x8b,0]]){await writeFile(join(root,'unknown.bin'),Buffer.from(bytes));git('add','unknown.bin');assert.match(check().stderr,/unknown.bin: unreviewed binary/);}
 git('rm','-f','--cached','unknown.bin');
 env.GIT_AUTHOR_EMAIL=['person','mail.test'].join('@');git('commit','-qm','metadata fixture');
 assert.match(check(true).stderr,/Git commit metadata: email/);
 const direct=spawnSync(process.execPath,['--input-type=module','-e',`const {checkPrivacy}=await import(${JSON.stringify(script.href)}); console.log(JSON.stringify(checkPrivacy()))`],{cwd:root,encoding:'utf8'});assert.equal(direct.status,0,direct.stderr);assert.equal(direct.stdout,'[]\n');
});

test('multiple findings and historical filenames remain readable without exposing private values',async t=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');const {join}=await import('node:path');const {tmpdir}=await import('node:os');const {execFileSync,spawnSync}=await import('node:child_process');
 const root=await mkdtemp(join(tmpdir(),'dsh-privacy-multiple-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const env={...process.env,GIT_AUTHOR_NAME:'Test',GIT_COMMITTER_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_EMAIL:'test@example.invalid'};
 const git=(...args)=>execFileSync('git',args,{cwd:root,env,stdio:'pipe'});git('init','-q');
 const path='/'+['Users','fixture','private'].join('/'),email=['person','mail.test'].join('@'),secret='sk-'+'x'.repeat(32);
 await writeFile(join(root,'one file.txt'),path+' '+secret);await writeFile(join(root,'two.txt'),email);git('add','.');git('commit','-qm','synthetic sensitive fixture');
 const script=new URL('../scripts/check-privacy.mjs',import.meta.url).pathname;const check=()=>spawnSync(process.execPath,[script,'--history'],{cwd:root,encoding:'utf8'});
 let result=check();assert.equal(result.status,1);assert(result.stderr.split('\n').includes('one file.txt: local path, credential'));assert(result.stderr.split('\n').includes('two.txt: email'));
 assert(result.stderr.split('\n').includes('Git history one file.txt: local path, credential'));
 for(const value of [path,email,secret])assert(!result.stderr.includes(value));
 git('rm','-q','one file.txt','two.txt');env.GIT_AUTHOR_EMAIL=email;git('commit','-qm',path);result=check();assert(result.stderr.split('\n').includes('Git commit metadata: local path, email'));assert(!result.stderr.includes(path));
});

test('privacy checks inspect archive member names and large historical blobs independently of their contents',async t=>{
 const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises');const {join}=await import('node:path');const {tmpdir}=await import('node:os');const {execFileSync,spawnSync}=await import('node:child_process');
 const root=await mkdtemp(join(tmpdir(),'dsh-privacy-members-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const env={...process.env,GIT_AUTHOR_NAME:'Test',GIT_COMMITTER_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_EMAIL:'test@example.invalid'};
 const git=(...args)=>execFileSync('git',args,{cwd:root,env,stdio:'pipe'});git('init','-q');
 const script=new URL('../scripts/check-privacy.mjs',import.meta.url).pathname,check=()=>spawnSync(process.execPath,[script,'--history'],{cwd:root,encoding:'utf8'});
 await writeFile(join(root,'large.txt'),'public text\n'.repeat(100000));git('add','large.txt');git('commit','-qm','large clean fixture');assert.equal(check().status,0,check().stderr);
 const member=join('Users','synthetic','private');await mkdir(join(root,'archive',member),{recursive:true});await writeFile(join(root,'archive',member,'content.txt'),'safe content');
 execFileSync('tar',['-czf','members.tgz','-C','archive','.'],{cwd:root});git('add','members.tgz');const result=check();assert.equal(result.status,1);assert.match(result.stderr,/members.tgz: local path/);assert(!result.stderr.includes('synthetic'));
});

test('privacy scan flags a possible Codex thread ID without printing it',()=>{
 const thread = ['01234567','89ab','7c3e','8f1f','0123456789ab'].join('-');
 assert.deepEqual(findPrivate(Buffer.from('THREAD="'+thread+'"')),['possible thread ID']);
 assert.deepEqual(findPrivate(Buffer.from('00000000-0000-0000-0000-000000000001')),[]);
});
