// DevHarbour brand vector regressions. The vectors are generated from the CLI banner.
// Run with `npm run test:cli`. Needs Python 3 and no npm dependencies.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('brand vectors match the pixel puffin and lettering of the CLI banner', () => {
	const result = spawnSync('python3', [join(root, 'scripts/generate-brand-svgs.py'), '--check'], {
		cwd: root,
		encoding: 'utf8'
	});
	assert.equal(result.status, 0, result.stderr);
});
