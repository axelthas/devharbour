// The first start pulls the published image, so that a stale local copy of a moving tag
// such as `latest` is not used. An old copy has no setup page for the setup link.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scripts = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_IMAGE = 'registry.example/devharbour:latest';

// Call refresh_image with a fake command module. `results` holds the exit code of each
// Docker call in order. The last output line lists the Docker calls.
const PROGRAM = `
import json, sys, types
sys.path.insert(0, sys.argv[1])
import devharbour_quickstart as quickstart
results = json.loads(sys.argv[3])
calls = []
def run(arguments, capture=False, check=True):
    calls.append(arguments)
    return types.SimpleNamespace(returncode=results.pop(0))
cli = types.SimpleNamespace(run=run, DEFAULTS={'image': '${DEFAULT_IMAGE}'})
quickstart.refresh_image(cli, json.loads(sys.argv[2]))
print(json.dumps(calls))
`;

// Run the Python program and return the Docker calls and the lines printed before them.
function refresh(config, results) {
	const input = [scripts, JSON.stringify(config), JSON.stringify(results)];
	const run = spawnSync('python3', ['-c', PROGRAM, ...input], { encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
	const lines = run.stdout.trim().split('\n');
	return { calls: JSON.parse(lines.pop()), output: lines.join('\n') };
}

test('a first start pulls the default image even when a local copy can exist', () => {
	const { calls, output } = refresh({ settings: {} }, [0]);
	assert.deepEqual(calls, [['docker', 'pull', '--quiet', DEFAULT_IMAGE]]);
	assert.match(output, /Pulled/);
});

test('a first start pulls the image that the use command selected', () => {
	const image = 'registry.example/devharbour:2.0.0';
	const { calls } = refresh({ settings: { image } }, [0]);
	assert.deepEqual(calls, [['docker', 'pull', '--quiet', image]]);
});

test('a failed pull keeps the local copy and says that it can be old', () => {
	const { calls, output } = refresh({ settings: {} }, [1, 0]);
	assert.deepEqual(calls[1], ['docker', 'image', 'inspect', DEFAULT_IMAGE]);
	assert.match(output, /copy on this host, which can be old/);
});

test('a failed pull without a local copy leaves the report to the command', () => {
	const { calls, output } = refresh({ settings: {} }, [1, 1]);
	assert.equal(calls.length, 2);
	assert.doesNotMatch(output, /Pulled|copy on this host/);
});

test('a local build pulls nothing', () => {
	const { calls } = refresh({ settings: {}, source: { mode: 'build', ref: 'main' } }, []);
	assert.deepEqual(calls, []);
});
