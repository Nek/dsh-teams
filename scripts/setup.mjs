import {execFileSync} from 'node:child_process';
import {constants, copyFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

process.chdir(import.meta.dirname + '/..');
const entry = join(process.cwd(), 'dist/mcp/coordinator.js');
const skills = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'skills');
const skill = join(skills, 'dsh-teams/SKILL.md');
const codex = (...args) => execFileSync('codex', args, {encoding: 'utf8'});

function install() {
  const queue = codex('queue', '--help');
  if (!queue.includes('--thread') || !queue.includes('--message')) throw Error('Need codex queue --thread … --message …');
  const servers = JSON.parse(codex('mcp', 'list', '--json'));
  const existing = servers.find(s => s.name === 'dsh-teams');
  if (servers.some(s => s.name === 'dhs-teams') || (existing && (!existing.enabled ||
      existing.transport.args?.length !== 1 || existing.transport.args[0] !== entry))) {
    throw Error('Review the existing registration with codex mcp list before installing.');
  }
  if (existsSync(join(skills, 'dhs-teams')) ||
      (existsSync(skill) && !readFileSync(skill).equals(readFileSync('docs/SKILL.md')))) {
    throw Error('Review the existing skill before installing. See docs/install.md.');
  }

  if (existing) {
    if (!existsSync(entry)) throw Error('Registered build is missing. See docs/install.md.');
    console.log('Keeping the existing Codex registration and build.');
  } else {
    // Keep an installed desktop bridge and its native dependencies intact.
    if (existsSync('.runtime/host-registration.txt')) throw Error('Existing desktop bridge found. See docs/install.md.');
    process.env.NODE_GYP_FORCE_PYTHON = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], {encoding: 'utf8'}).trim();
    execFileSync('npm', ['run', 'setup'], {stdio: 'inherit'});
    execFileSync('npm', ['run', 'test:package'], {stdio: 'inherit'});
    codex('mcp', 'add', 'dsh-teams', '--', process.execPath, entry);
  }
  if (!existsSync(skill)) {
    mkdirSync(join(skills, 'dsh-teams'), {recursive: true});
    copyFileSync('docs/SKILL.md', skill, constants.COPYFILE_EXCL);
  }
  console.log('Open DeepSeek Harness desktop and sign in. Open your project folder in a fresh Codex chat and ask DSH Teams to create a team.');
}

try {
  install();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
