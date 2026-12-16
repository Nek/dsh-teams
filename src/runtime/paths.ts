import { fileURLToPath } from 'node:url';
import { resolve, join, dirname, basename, isAbsolute } from 'node:path';
import { realpathSync, lstatSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
export const ROOT = resolve(process.env.DSH_TEAM_ROOT ?? process.env.DHS_TEAM_ROOT ?? fileURLToPath(new URL('../../', import.meta.url)));
export const DSH = resolve(process.env.DSH_PROFILE_ROOT ?? process.env.DHS_PROFILE_ROOT ?? join(homedir(), '.dsh'));
export const ADAPTER = join(ROOT, '.runtime/acp-connector/dist/index.js');
export const DATABASE = join(ROOT, '.runtime/reporting.sqlite3');
export function projectPath(path: string): string {
  const expanded = path === '~' ? homedir() : path.startsWith('~/') ? homedir() + path.slice(1) : path;
  let candidate = isAbsolute(expanded) ? expanded : process.cwd() + '/' + expanded;
  const suffix: string[] = [];
  for (;;) {
    try { return join(realpathSync.native(candidate), ...suffix); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // Preserve canonical project identity even before a new directory exists.
      if (lstatSync(candidate, {throwIfNoEntry: false})?.isSymbolicLink()) {
        candidate = resolve(dirname(candidate), readlinkSync(candidate));
        continue;
      }
      const parent = dirname(candidate);
      if (parent === candidate) throw error;
      suffix.unshift(basename(candidate));
      candidate = parent;
    }
  }
}
