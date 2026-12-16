#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/posipaki-build.XXXXXX")
git clone --quiet https://github.com/muromec/posipaki.git "$work/dsh-posipaki-review"
cd "$work/dsh-posipaki-review"
git checkout --quiet --detach 91461cd1e97fb152d96e5a6452d7c7f478f039f4
cp "$here/build-package-lock.json" package-lock.json
npm ci --ignore-scripts --workspaces=false --cache "$work/npm-cache"
git apply "$here/upstream.patch"
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
const p=JSON.parse(readFileSync('package.json','utf8'));p.version='0.47.0-retention.1';
writeFileSync('package.json',JSON.stringify(p,null,2)+'\n');
writeFileSync('src/version.ts',readFileSync('src/version.ts','utf8').replace('"0.47.0"','"0.47.0-retention.1"'));
JS
./node_modules/.bin/tsdown
POSIPAKI_MODULE="$PWD/dist/index.js" node --expose-gc --test --test-timeout=5000 "$here/retention.test.mjs"
npm pack --ignore-scripts --cache "$work/npm-cache" --pack-destination "$work"
printf 'Build workspace retained at %s\n' "$work"
