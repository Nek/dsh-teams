import {access, mkdir, readlink, symlink} from 'node:fs/promises';
import {join} from 'node:path';

async function ensureLink(source, target) {
  try {
    await symlink(source, target);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (await readlink(target).catch(() => null) !== source)
      throw Error('Existing adapter differs, refusing to overwrite. See docs/install.md.');
  }
}

// npm runs this from the package root. The updater moves both the link and
// node_modules from staging to the live checkout, so the link must be relative.
const source = '../node_modules/acp-connector';
for (const file of ['index.js', 'a2a-mcp.js', 'reminders-mcp.js'])
  await access(join('.runtime', source, 'dist', file));
await mkdir('.runtime', {recursive: true, mode: 0o700});
await ensureLink(source, '.runtime/acp-connector');
