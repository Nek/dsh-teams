import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, copyFile, rename, rm, access, lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
export const revision = '7bd71099e49eb5d9f1113f5b38ac77173c4f965a';
export async function installAdapter(root, run = execFileSync) {
  const runtime = join(root, '.runtime');
  const target = join(runtime, 'acp-connector');
  const lock = join(root, 'dependencies/acp-connector/package-lock.json');
  const outputs = ['index.js', 'a2a-mcp.js', 'reminders-mcp.js'];
  await mkdir(runtime, {recursive: true, mode: 0o700});
  const existing = await lstat(target).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (existing) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) throw Error('Adapter directory must not be a symlink');
    if (String(run('git', ['rev-parse', 'HEAD'], {cwd: target, encoding: 'utf8'})).trim() !== revision) throw Error('Existing adapter has a different revision; refusing to overwrite');
    run('git', ['diff', '--quiet', 'HEAD'], {cwd: target});
    if (!(await readFile(join(target, 'package-lock.json'))).equals(await readFile(lock))) throw Error('Existing adapter lock differs; refusing to overwrite');
    for (const file of outputs) await access(join(target, 'dist', file));
    return target;
  }
  const temporary = await mkdtemp(join(runtime, 'adapter-install-'));
  try {
    run('git', ['clone', '--no-checkout', 'https://github.com/galiprandi/acp-connector.git', temporary], {stdio: 'inherit'});
    run('git', ['checkout', '--detach', revision], {cwd: temporary, stdio: 'inherit'});
    await copyFile(lock, join(temporary, 'package-lock.json'));
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: temporary, stdio: 'inherit'});
    run('npm', ['run', 'build'], {cwd: temporary, stdio: 'inherit'});
    for (const file of outputs) await access(join(temporary, 'dist', file));
    await rename(temporary, target);
    return target;
  } finally {
    await rm(temporary, {recursive: true, force: true});
  }
}
if (import.meta.main) {
  await installAdapter(fileURLToPath(new URL('../', import.meta.url)));
  console.log('Pinned adapter, peer MCP and reminder MCP are ready. No desktop configuration changed.');
}
