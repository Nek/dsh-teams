import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';

execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--project', 'tsconfig.build.json'], {stdio: 'inherit'});
for (const [input, output] of [['src/host/plugin.ts', 'dist/host-plugin.mjs'], ['src/host/register.ts', 'dist/register.mjs'], ['src/host/cleanup.ts', 'dist/cleanup.mjs']]) {
  await build({entryPoints: [input], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: true});
}
