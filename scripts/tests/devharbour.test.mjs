// DevHarbour CLI and installer regressions. Docker is a per-test fake executable.
// Run with `npm run test:cli`. These tests do not establish real Docker behavior.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = join(root, 'scripts/devharbour.py');
const installer = join(root, 'scripts/install-devharbour.sh');
const secret = 'fixture-secret-never-print';

// Prepare private per-test configuration and a stateful, fully isolated Docker fake.
function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), 'devharbour-cli-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	const config = join(dir, 'config.json');
	const password = join(dir, 'password');
	writeFileSync(password, secret + '\n', { mode: 0o600 });
	const log = join(dir, 'docker-calls');
	writeFileSync(log, '');
	const state = join(dir, 'docker-state');
	writeFileSync(
		join(bin, 'docker'),
		`#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
a=sys.argv[1:]
with open(os.environ['CLI_CALLS'],'a') as f: f.write(json.dumps(a)+'\\n')
p=Path(os.environ['CLI_STATE'])
c=json.loads(p.read_text()) if p.exists() else None
if a[:2]==['container','inspect']:
 if c: print(json.dumps([c]))
 else: print('Error: No such container',file=sys.stderr); sys.exit(1)
elif a[0]=='ps':
 if os.environ.get('VOLUME_IN_USE'): print('other-container')
elif a[:2]==['volume','inspect']:
 if os.environ.get('EXISTING_VOLUMES'): print('[]')
 else: sys.exit(1)
elif a[:2]==['image','inspect']:
 if os.environ.get('MISSING_IMAGE'): sys.exit(1)
 if '{{json .Config.Labels}}' in a: print(os.environ.get('IMAGE_LABELS','null'))
 elif '--format' in a: print(os.environ.get('IMAGE_ID',''))
elif a[0]=='create':
 if os.environ.get('IMAGE_CLI'): print('c'*64)
elif a[0]=='cp':
 import tarfile
 with tarfile.open(fileobj=sys.stdout.buffer,mode='w|') as t: t.add(os.environ['IMAGE_CLI'],arcname='scripts')
elif a[0]=='run':
 if os.environ.get('FAIL_RUN'): sys.exit(2)
 labels={a[i+1].split('=',1)[0]:a[i+1].split('=',1)[1] for i,v in enumerate(a) if v=='--label'}
 image=a[-1] if a[-1]!='dev-bootstrap' else a[-2]
 c={'Id':'fixture-container','Config':{'Labels':labels,'Image':image},'State':{'Status':'running'},'Mounts':[{'Type':'volume','Name':a[i+1].split(':')[0],'Destination':a[i+1].split(':')[1]} for i,v in enumerate(a) if v=='--volume']}
 p.write_text(json.dumps(c)); print('fixture-container')
elif a[0]=='start':
 c['State']['Status']='running'; p.write_text(json.dumps(c))
elif a[0]=='stop':
 c['State']['Status']='exited'; p.write_text(json.dumps(c))
elif a[0]=='rm':
 if 'c'*64 not in a: p.unlink()
elif a[0]=='exec':
 if 'ssh-add' in a: sys.exit(int(os.environ.get('AGENT_STATUS','0')))
 if os.environ.get('FAIL_READY'): sys.exit(1)
elif a[0]=='info' and os.environ.get('FAIL_DOCKER'): sys.exit(1)
elif a[0]=='info' and '--format' in a: print(os.environ.get('DOCKER_OSTYPE',''))
`,
		{ mode: 0o755 }
	);
	const env = {
		...process.env,
		PATH: bin + ':' + process.env.PATH,
		CLI_CALLS: log,
		CLI_STATE: state
	};
	const flags = ['--config', config, '--non-interactive'];
	const identity = [
		'--host-user',
		'operator',
		'--host-uid',
		'2345',
		'--host-gid',
		'3456',
		'--host-home',
		'/home/operator',
		'--ssh-agent-socket',
		'/run/user/2345/agent',
		'--password-file',
		password,
		'--no-create-workspace',
		'--workspace',
		'/home/operator/workspaces'
	];
	return {
		dir,
		bin,
		config,
		password,
		log,
		state,
		env,
		flags,
		identity,
		// The command has no setting flags. A test passes settings as flag-style
		// arguments; the fixture writes them to the configuration file and runs the
		// command with the remaining arguments. `configure` writes the file only.
		exec(args = [], extra = {}) {
			const rest = writeSettings(config, args);
			if (rest[0] === 'configure') return { status: 0, stdout: '', stderr: '' };
			return spawnSync('python3', [cli, ...flags, ...rest], {
				env: { ...env, ...extra },
				encoding: 'utf8',
				detached: true,
				timeout: 15000
			});
		},
		read() {
			return JSON.parse(readFileSync(config, 'utf8'));
		},
		calls() {
			return readFileSync(log, 'utf8')
				.trim()
				.split('\n')
				.filter(Boolean)
				.map((v) => JSON.parse(v));
		},
		save(value) {
			writeFileSync(config, JSON.stringify(value), { mode: 0o600 });
		},
		container(value) {
			writeFileSync(state, JSON.stringify(value));
		}
	};
}

const schema = JSON.parse(readFileSync(join(root, 'scripts/devharbour.schema.json'), 'utf8'))
	.properties.settings.properties;
const COMMAND_OPTIONS = new Set([
	'--non-interactive',
	'--replace',
	'--adopt',
	'--allow-exposure',
	'--rebuild'
]);

const SETTING_OPTIONS = new Set(['--instance-name', '--restart-policy', '--clear']);

// Move flag-style settings into the configuration file and return the other arguments.
function writeSettings(path, args) {
	const rest = [];
	if (
		!args.some((arg) => arg.startsWith('--') && (schema[arg.slice(2)] || SETTING_OPTIONS.has(arg)))
	)
		return args;
	const value = existsSync(path)
		? JSON.parse(readFileSync(path, 'utf8'))
		: { schemaVersion: 1, instanceName: 'devharbour', restartPolicy: 'always', settings: {} };
	let changed = false;
	let envFiles;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const key = arg.startsWith('--') ? arg.slice(2) : undefined;
		if (!key || COMMAND_OPTIONS.has(arg)) {
			rest.push(arg);
			continue;
		}
		if (arg === '--branch' || arg === '--config') {
			rest.push(arg, args[++i]);
			continue;
		}
		if (key === 'env-file') {
			envFiles = [...(envFiles ?? []), args[++i]];
			continue;
		}
		if (key === 'instance-name') value.instanceName = args[++i];
		else if (key === 'restart-policy') value.restartPolicy = args[++i];
		else if (key === 'clear') delete value.settings[args[++i]];
		else if (schema[key]?.type === 'boolean') value.settings[key] = true;
		else if (schema[key]?.type === 'integer') value.settings[key] = Number(args[++i]);
		else if (schema[key]) value.settings[key] = args[++i];
		else {
			rest.push(arg);
			continue;
		}
		changed = true;
	}
	if (envFiles) {
		value.settings['env-file'] = envFiles;
		changed = true;
	}
	if (changed) writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
	return rest;
}

// Assert command status with diagnostics only on failure.
function ok(result) {
	assert.equal(result.status, 0, result.stdout + '\n' + result.stderr);
}
function fails(result, pattern) {
	assert.notEqual(result.status, 0);
	assert.match(result.stdout + result.stderr, pattern);
}
function base(f) {
	ok(f.exec(['configure', ...f.identity]));
}

test('help and version require neither config nor Docker', (t) => {
	const f = fixture(t);
	ok(f.exec(['--help'], { PATH: '/usr/bin:/bin' }));
	const version = f.exec(['--version'], { PATH: '/usr/bin:/bin' });
	ok(version);
	assert.match(version.stdout, /^DevHarbour latest/);
	assert.equal(existsSync(f.config), false);
	assert.deepEqual(f.calls(), []);
	// With Docker, --version only reads the labels of the image.
	ok(f.exec(['--version']));
	assert.ok(f.calls().every((a) => a[0] === 'image' && a[1] === 'inspect'));
});
for (const [name, change] of [
	['unknown key', (c) => (c.settings.typo = true)],
	['wrong boolean type', (c) => (c.settings.bootstrap = 'yes')],
	['boolean as integer', (c) => (c.settings.port = true)],
	['unsupported schema', (c) => (c.schemaVersion = 2)],
	['unknown top-level key', (c) => (c.extra = 1)],
	['invalid port', (c) => (c.settings.port = 70000)],
	['identity zero', (c) => (c.settings['host-uid'] = 0)],
	['invalid instance', (c) => (c.instanceName = '../bad')]
])
	test(name + ' fails without changing existing configuration', (t) => {
		const f = fixture(t);
		base(f);
		const c = f.read();
		change(c);
		f.save(c);
		const before = readFileSync(f.config, 'utf8');
		assert.notEqual(f.exec([]).status, 0);
		assert.equal(readFileSync(f.config, 'utf8'), before);
		assert.ok(!f.calls().some((a) => a[0] === 'run'));
	});
test('malformed JSON fails without echoing contents', (t) => {
	const f = fixture(t);
	writeFileSync(f.config, '{' + secret, { mode: 0o600 });
	const r = f.exec(['status']);
	fails(r, /Invalid JSON/);
	assert.equal((r.stdout + r.stderr).includes(secret), false);
});
test('insecure config permissions and symlinks are rejected', (t) => {
	const f = fixture(t);
	base(f);
	chmodSync(f.config, 0o644);
	fails(f.exec(['status']), /0600/);
	rmSync(f.config);
	symlinkSync(f.password, f.config);
	fails(f.exec(['status']), /0600/);
});
test('password files must be private, regular and nonempty', (t) => {
	const f = fixture(t);
	chmodSync(f.password, 0o644);
	fails(f.exec(f.identity), /0600/);
	chmodSync(f.password, 0o600);
	writeFileSync(f.password, '');
	fails(f.exec([]), /empty/);
	assert.ok(!f.calls().some((a) => a[0] === 'run'));
});
test('a missing env file fails before a container starts', (t) => {
	const f = fixture(t);
	base(f);
	fails(f.exec(['--env-file', 'missing.env']), /readable regular file/);
	assert.ok(!f.calls().some((a) => a[0] === 'run'));
});
test('remote access requires explicit approval in unattended mode', (t) => {
	const f = fixture(t);
	base(f);
	fails(f.exec(['--bind-address', '0.0.0.0']), /Not approved/);
	assert.ok(!f.calls().some((a) => a[0] === 'run'));
	ok(f.exec(['--allow-exposure']));
	assert.ok(f.calls().some((a) => a[0] === 'run'));
});
test('first run creates one detached owned instance and verifies application and Docker separately', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	const calls = f.calls();
	const launch = calls.find((a) => a[0] === 'run');
	assert.equal(launch[launch.indexOf('--name') + 1], 'devharbour');
	assert.ok(launch.includes('devharbour_data:/data'));
	assert.ok(launch.includes('devharbour_history:/dashboard-history'));
	assert.ok(launch.includes('type=volume,source=devharbour_ai,target=/dashboard-ai'));
	assert.ok(launch.includes('--detach'));
	assert.ok(launch.includes('--restart'));
	assert.ok(launch.includes('always'));
	assert.ok(!launch.includes('--rm'));
	assert.ok(calls.some((a) => a[0] === 'exec' && a.some((v) => v.includes("path:'/_ping'"))));
	assert.ok(calls.some((a) => a.includes('ssh-add')));
	assert.ok(existsSync(f.config + '.state.json'));
	assert.equal(JSON.stringify(calls).includes(secret), false);
});
test('a run without an SSH agent mounts no agent and skips the agent check', (t) => {
	const f = fixture(t);
	const at = f.identity.indexOf('--ssh-agent-socket');
	ok(f.exec([...f.identity.slice(0, at), ...f.identity.slice(at + 2)]));
	const calls = f.calls();
	const launch = calls.find((a) => a[0] === 'run');
	assert.ok(launch);
	assert.equal(JSON.stringify(launch).includes('SSH_AUTH_SOCK'), false);
	assert.ok(!calls.some((a) => a.includes('ssh-add')));
	assert.ok(existsSync(f.config + '.state.json'));
});
test('a pending first setup prints the setup link at the next successful start, once', (t) => {
	const f = fixture(t);
	base(f);
	writeFileSync(f.config + '.setup-pending', '{"schemaVersion":1}\n', { mode: 0o600 });
	const result = f.exec([]);
	ok(result);
	assert.match(result.stdout, /Open {2}http:\/\/127\.0\.0\.1:3000\/setup#[A-Za-z0-9_-]{40,}/);
	assert.equal(existsSync(f.config + '.setup-pending'), false);
	assert.ok(existsSync(f.config + '.setup.json'));
	const again = f.exec([]);
	ok(again);
	assert.equal(again.stdout.includes('/setup#'), false);
	assert.match(again.stdout, /Open {2}http:\/\/127\.0\.0\.1:3000\n/);
});
test('reset-password prints a one-time link and changes neither config nor Docker', (t) => {
	const f = fixture(t);
	base(f);
	const before = readFileSync(f.config, 'utf8');
	const result = f.exec(['reset-password']);
	ok(result);
	const link = result.stdout.split(/\s+/).find((word) => word.startsWith('http'));
	assert.match(link, /^http:\/\/127\.0\.0\.1:3000\/setup#[A-Za-z0-9_-]{40,}$/);
	const record = JSON.parse(readFileSync(f.config + '.setup.json', 'utf8'));
	assert.match(record.digest, /^[a-f0-9]{64}$/);
	assert.equal(JSON.stringify(record).includes(link.split('#')[1]), false);
	assert.equal(statSync(f.config + '.setup.json').mode & 0o777, 0o600);
	assert.equal(readFileSync(f.config, 'utf8'), before);
	assert.equal(f.calls().length, 0);
});
test('first managed run uses the default workspace when none is configured', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity.slice(0, -2)));
	const launch = f.calls().find((a) => a[0] === 'run');
	assert.ok(
		launch.includes(
			'type=bind,source=/home/operator/devharbour-workspaces,target=/home/operator/devharbour-workspaces'
		)
	);
});
test('unchanged run reuses the same instance without pulling or recreating', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	writeFileSync(f.log, '');
	ok(f.exec());
	assert.equal(
		f.calls().some((a) => ['run', 'pull', 'start', 'rm'].includes(a[0])),
		false
	);
});
test('stopped unchanged instance resumes without a new container', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	ok(f.exec(['stop']));
	writeFileSync(f.log, '');
	ok(f.exec());
	assert.ok(f.calls().some((a) => a[0] === 'start'));
	assert.equal(
		f.calls().some((a) => a[0] === 'run'),
		false
	);
});
test('changed settings save desired state but require explicit replacement', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	const state = readFileSync(f.config + '.state.json', 'utf8');
	writeFileSync(f.log, '');
	fails(f.exec(['--port', '3010']), /Not approved/);
	assert.equal(f.read().settings.port, 3010);
	assert.equal(readFileSync(f.config + '.state.json', 'utf8'), state);
	assert.equal(
		f.calls().some((a) => a[0] === 'rm'),
		false
	);
	ok(f.exec(['--replace']));
	assert.ok(f.calls().some((a) => a[0] === 'rm' && !a.includes('-v')));
});
test('secret changes require recreation but never print the secret', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	writeFileSync(f.password, secret + '-changed\n');
	const r = f.exec();
	fails(r, /replacement/);
	assert.equal((r.stdout + r.stderr).includes(secret), false);
});
test('foreign container is not adopted, stopped or removed implicitly', (t) => {
	const f = fixture(t);
	base(f);
	f.container({
		Id: 'foreign',
		Config: { Labels: {}, Image: 'legacy' },
		State: { Status: 'running' },
		Mounts: []
	});
	fails(f.exec(), /not owned/);
	fails(f.exec(['--replace', '--adopt']), /volume mapping/);
	assert.equal(
		f.calls().some((a) => a[0] === 'rm' || a[0] === 'stop'),
		false
	);
});
test('retained volumes require an explicit adoption decision', (t) => {
	const f = fixture(t);
	fails(f.exec(f.identity, { EXISTING_VOLUMES: '1' }), /Retained volume/);
	assert.equal(
		f.calls().some((a) => a[0] === 'run'),
		false
	);
	ok(f.exec(['--adopt', '--replace'], { EXISTING_VOLUMES: '1' }));
});
test('existing image is not refreshed; missing image is pulled', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	assert.equal(
		f.calls().some((a) => a[0] === 'pull'),
		false
	);
	const g = fixture(t);
	ok(g.exec(g.identity, { MISSING_IMAGE: '1' }));
	assert.ok(g.calls().some((a) => a[0] === 'pull'));
});
test('launch failure saves desired config but not last-applied state', (t) => {
	const f = fixture(t);
	fails(f.exec(f.identity, { FAIL_RUN: '1' }), /not confirmed ready/);
	assert.ok(existsSync(f.config));
	assert.equal(existsSync(f.config + '.state.json'), false);
});
test('readiness timeout never claims success or writes applied state', (t) => {
	const f = fixture(t);
	const r = f.exec([...f.identity, '--health-timeout', '1'], { FAIL_READY: '1' });
	fails(r, /Readiness timed out/);
	assert.equal(r.stdout.includes('Ready:'), false);
	assert.equal(existsSync(f.config + '.state.json'), false);
});
test('stale agent on a reused instance fails, empty agent is distinct', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	fails(f.exec([], { AGENT_STATUS: '2' }), /stale or inaccessible/);
	const r = f.exec([], { AGENT_STATUS: '1' });
	ok(r);
	assert.match(r.stdout, /no loaded identities/);
});
test('Docker failure occurs before a first config save', (t) => {
	const f = fixture(t);
	fails(f.exec([], { FAIL_DOCKER: '1' }), /Command failed/);
	assert.equal(existsSync(f.config), false);
});
test('management commands never modify config, and the command has no setting options', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	const before = readFileSync(f.config, 'utf8');
	ok(f.exec(['status']));
	ok(f.exec(['logs']));
	fails(f.exec(['status', '--replace']), /changes nothing/);
	for (const args of [
		['status', '--port', '3010'],
		['configure'],
		['setup'],
		['build'],
		['--image-source', 'build'],
		['start', 'v1']
	]) {
		const r = spawnSync('python3', [cli, '--config', f.config, ...args], {
			env: f.env,
			encoding: 'utf8'
		});
		assert.notEqual(r.status, 0, args.join(' '));
	}
	assert.equal(readFileSync(f.config, 'utf8'), before);
});
test('use selects a published version or a source branch', (t) => {
	const f = fixture(t);
	base(f);
	const program = `import importlib.util,sys,json\nfrom pathlib import Path\nspec=importlib.util.spec_from_file_location('cli',sys.argv[1]);c=importlib.util.module_from_spec(spec);spec.loader.exec_module(c)\ndef use(config,*a):\n args=c.parser().parse_args(['use',*a]);c.select_version(config,args);return config\nbase=lambda: {'settings':{}}\nassert use(base(),'v1.4.2')['settings']['image']=='ghcr.io/axelthas/devharbour:v1.4.2'\nassert use(base(),'registry.example/x/y:1')['settings']['image']=='registry.example/x/y:1'\nbuilt=use(base(),'--branch','feat/x');assert built['source']=={'mode':'build','ref':'feat/x'}\nback=use(built,'latest');assert back['source']=={'mode':'published'} and back['settings']['image'].endswith(':latest')\nfor bad in ([],['v1','--branch','main'],['--branch','--x'],['a b'],['-x']):\n try:\n  use(base(),*bad)\n except (c.CliError,Exception) as e:\n  assert not isinstance(e,AssertionError)\n else:\n  raise AssertionError(bad)\n`;
	ok(spawnSync('python3', ['-c', program, cli], { env: f.env, encoding: 'utf8' }));
});
test('restart applies saved settings that wait for recreation', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	fails(f.exec(['restart']), /Not approved/);
	ok(f.exec(['restart', '--replace']));
	assert.ok(f.calls().some((a) => a[0] === 'restart'));
	assert.equal(f.calls().filter((a) => a[0] === 'run').length, 1);
	fails(f.exec(['restart', '--port', '3010']), /Not approved/);
	ok(f.exec(['restart', '--replace']));
	assert.equal(f.calls().filter((a) => a[0] === 'run').length, 2);
	assert.match(f.exec(['status']).stdout, /match this deployment/);
});
test('installer supports paths with spaces, repeated installation and command independence', (t) => {
	const f = fixture(t);
	const bin = join(f.dir, 'local bin');
	const data = join(f.dir, 'runtime data');
	const args = [
		installer,
		'--source',
		root,
		'--bin-dir',
		bin,
		'--data-dir',
		data,
		'--config-dir',
		join(f.dir, 'config')
	];
	ok(spawnSync('bash', args, { env: f.env, encoding: 'utf8' }));
	ok(spawnSync('bash', args, { env: f.env, encoding: 'utf8' }));
	const command = join(bin, 'devharbour');
	ok(spawnSync(command, ['--version'], { cwd: '/', env: f.env, encoding: 'utf8' }));
	assert.equal(existsSync(f.config), false);
	assert.equal(statSync(command).mode & 0o777, 0o755);
});
test('installer refuses unrelated executables and symlinks', (t) => {
	const f = fixture(t);
	const data = join(f.dir, 'installed');
	const destination = join(f.bin, 'devharbour');
	writeFileSync(destination, '#!/bin/sh\necho unrelated\n', { mode: 0o755 });
	const args = [
		installer,
		'--source',
		root,
		'--bin-dir',
		f.bin,
		'--data-dir',
		data,
		'--config-dir',
		join(f.dir, 'config')
	];
	assert.notEqual(spawnSync('bash', args, { env: f.env }).status, 0);
	assert.match(readFileSync(destination, 'utf8'), /unrelated/);
	rmSync(destination);
	symlinkSync(f.password, destination);
	assert.notEqual(spawnSync('bash', args, { env: f.env }).status, 0);
});
test('replacement refuses a volume used by another container before stopping anything', (t) => {
	const f = fixture(t);
	ok(f.exec(f.identity));
	writeFileSync(f.log, '');
	fails(f.exec(['--port', '3010', '--replace'], { VOLUME_IN_USE: '1' }), /another container/);
	assert.equal(
		f.calls().some((a) => a[0] === 'stop' || a[0] === 'rm'),
		false
	);
});
test('null config is rejected, not silently replaced', (t) => {
	const f = fixture(t);
	f.save(null);
	fails(f.exec(['status']), /null/);
	assert.equal(f.read(), null);
});
test('argument errors do not echo credential values', (t) => {
	const f = fixture(t);
	const r = f.exec(['status', '--password', secret]);
	fails(r, /Invalid command arguments/);
	assert.equal((r.stdout + r.stderr).includes(secret), false);
});
test('a held configuration lock refuses a concurrent update', async (t) => {
	const f = fixture(t);
	base(f);
	const child = spawn(
		'python3',
		[
			'-c',
			`import fcntl,os,sys,time\nf=os.fdopen(os.open(sys.argv[1],os.O_RDWR|os.O_CREAT,0o600),'w'); fcntl.flock(f,fcntl.LOCK_EX); print('locked',flush=True); time.sleep(15)`,
			f.config + '.lock'
		],
		{ env: f.env }
	);
	t.after(() => child.kill());
	await new Promise((resolve, reject) => {
		child.stdout.once('data', resolve);
		child.once('error', reject);
	});
	fails(f.exec(['status']), /Another devharbour/);
	child.kill();
});

test('explicit false does not silently enable a feature through a dependent option', (t) => {
	const f = fixture(t);
	base(f);
	const c = f.read();
	c.settings.brain = false;
	c.settings['brain-port'] = 3111;
	f.save(c);
	fails(f.exec([]), /brain=false conflicts/);
	assert.ok(!f.calls().some((a) => a[0] === 'run'));
});
test('atomic write failure preserves the previous configuration and removes temporary files', (t) => {
	const f = fixture(t);
	base(f);
	const before = readFileSync(f.config, 'utf8');
	const program = `import importlib.util,sys\nfrom pathlib import Path\nspec=importlib.util.spec_from_file_location('cli',sys.argv[1]); cli=importlib.util.module_from_spec(spec);spec.loader.exec_module(cli)\np=Path(sys.argv[2]); previous=p.read_bytes()\ndef fail(*args): raise OSError('simulated publication failure')\ncli.os.replace=fail\ntry: cli.atomic_json(p,{'new':'value'})\nexcept OSError: pass\nassert p.read_bytes()==previous\nassert not list(p.parent.glob('.config.json*'))\n`;
	ok(spawnSync('python3', ['-c', program, cli, f.config], { env: f.env, encoding: 'utf8' }));
	assert.equal(readFileSync(f.config, 'utf8'), before);
});
test('default download installation uses a pinned archive without running Git', (t) => {
	const f = fixture(t);
	const bin = join(f.dir, 'download-bin');
	const data = join(f.dir, 'download-data');
	const program = `import io,json,sys,tarfile,urllib.request\nfrom pathlib import Path\nroot=Path(sys.argv[1]); revision='a'*40; archive=io.BytesIO()\nwith tarfile.open(fileobj=archive,mode='w:gz') as t:\n for name in ['devharbour.schema.json','devharbour_schema.py','devharbour_quickstart.py','devharbour_settings.py','devharbour.py','devharbour_source.py','devharbour_env.py','devharbour_banner.py','devharbour_selfupdate.py','run-dashboard.sh']:\n  body=(root/'scripts'/name).read_bytes();info=tarfile.TarInfo('devharbour-'+revision+'/scripts/'+name); info.size=len(body);t.addfile(info,io.BytesIO(body))\n defbody=b'not extracted'; info=tarfile.TarInfo('../../escape');info.size=len(defbody);t.addfile(info,io.BytesIO(defbody))\ncalls=[]\ndef fetch(request,**kwargs):\n url=request.full_url if hasattr(request,'full_url') else request;calls.append(url)\n return io.BytesIO(json.dumps({'sha':revision}).encode() if '/commits/' in url else archive.getvalue())\nurllib.request.urlopen=fetch\nsource=(root/'scripts/install-devharbour.sh').read_text().split("<<'PY'\\n",1)[1].rsplit('\\nPY',1)[0]\nsys.argv=['installer','--no-env-file','--bin-dir',sys.argv[2],'--data-dir',sys.argv[3],'--ref','feature/test']\ndefinitions=source.split('\\ntry:\\n    main()',1)[0]\nscope={}\nexec(compile(definitions,'installer','exec'),scope)\n# This test covers archive installation; do not install menu libraries from PyPI.\nscope['python_environment']=lambda args,runtime: Path(sys.executable)\ndef disallow_subprocess(*args,**kwargs):\n raise AssertionError('Default installation must not invoke Git or Docker')\nscope['subprocess'].run=disallow_subprocess\nscope['main']()\nassert calls==['https://api.github.com/repos/axelthas/devharbour/commits/feature%2Ftest', 'https://codeload.github.com/axelthas/devharbour/tar.gz/'+revision]\n`;
	ok(spawnSync('python3', ['-c', program, root, bin, data], { env: f.env, encoding: 'utf8' }));
	const r = spawnSync(join(bin, 'devharbour'), ['--version'], { env: f.env, encoding: 'utf8' });
	ok(r);
	assert.match(r.stdout, /aaaaaaaa/);
	assert.equal(existsSync(join(data, 'source')), false);
	assert.deepEqual(JSON.parse(readFileSync(join(data, 'a'.repeat(40), 'SOURCE.json'), 'utf8')), {
		repository: 'https://github.com/axelthas/devharbour.git',
		revision: 'a'.repeat(40),
		ref: 'feature/test'
	});
});

test('managed launch explicitly pins the application port after env files', (t) => {
	const f = fixture(t);
	writeFileSync(join(f.dir, 'override.env'), 'PORT=9999\n');
	ok(f.exec([...f.identity, '--env-file', 'override.env']));
	const launch = f.calls().find((a) => a[0] === 'run');
	assert.ok(launch.includes('PORT=3000'));
	assert.ok(launch.indexOf('PORT=3000') > launch.indexOf('--env-file'));
});

test('configuration paths are literal data, not shell expressions', (t) => {
	const f = fixture(t);
	const workspace = join(f.dir, '$(touch never-execute)');
	ok(f.exec([...f.identity, '--workspace', workspace]));
	const launch = f.calls().find((a) => a[0] === 'run');
	assert.ok(launch.some((v) => v.includes('source=' + workspace)));
	assert.equal(existsSync(join(root, 'never-execute')), false);
});

// Run the Python wizard in isolation, replacing only its terminal input boundary.
function wizardProbe(f, body) {
	const setup = `import importlib.util,json,sys\nfrom pathlib import Path\nspec=importlib.util.spec_from_file_location('cli',sys.argv[1]); c=importlib.util.module_from_spec(spec);spec.loader.exec_module(c)\npath=Path(sys.argv[2]); config=c.read_json(path); args=c.parser().parse_args(['--config',str(path)])\nprompts=[]\ndef defaults(message,default=None,secret=False):\n prompts.append((message,default));return default\nc.ask=defaults\n`;
	return spawnSync('python3', ['-c', setup + body, cli, f.config], {
		env: f.env,
		encoding: 'utf8',
		timeout: 10000
	});
}

test('host discovery ignores forwarded SSH_AUTH_SOCK and deduplicates /var/run-style aliases', (t) => {
	const f = fixture(t);
	base(f);
	ok(
		wizardProbe(
			f,
			`import os,socket,struct,threading\nroot=path.parent/'runtime';(root/'gcr').mkdir(parents=True); alias=path.parent/'runtime-alias';alias.symlink_to(root)\nagent=root/'gcr/ssh'; listener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);listener.bind(str(agent));listener.listen(1)\nrequests=[]\ndef respond():\n with listener.accept()[0] as connection:\n  requests.append(c.receive_exact(connection,5)); reply=bytes([12])+struct.pack('>I',0);connection.sendall(struct.pack('>I',len(reply))+reply)\nworker=threading.Thread(target=respond,daemon=True);worker.start()\nc.agent_process=lambda pid: 'gcr-ssh-agent'\nos.environ['SSH_AUTH_SOCK']='/tmp/ssh-forwarded/agent.123'\nfound,reason=c.discover_host_agents(os.getuid(),str(path.parent/'home'),[root,alias])\nworker.join(2);listener.close()\nassert reason is None and len(found)==1\nassert found[0]['path']==str(agent.resolve()) and found[0]['identities']==0\nassert requests==[struct.pack('>I',1)+bytes([11])]\nassert all('ssh-forwarded' not in item['path'] for item in found)\n`
		)
	);
});
test('a socket served by sshd is never autodiscovered as the host agent', (t) => {
	const f = fixture(t);
	base(f);
	ok(
		wizardProbe(
			f,
			`import os,socket,threading\nroot=path.parent/'runtime';(root/'gcr').mkdir(parents=True);agent=root/'gcr/ssh'\nlistener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);listener.bind(str(agent));listener.listen(1)\nreceived=[]\ndef respond():\n with listener.accept()[0] as connection: received.append(connection.recv(5))\nworker=threading.Thread(target=respond,daemon=True);worker.start()\nc.agent_process=lambda pid: 'sshd-session'\nfound,reason=c.discover_host_agents(os.getuid(),str(path.parent/'home'),[root])\nworker.join(2);listener.close()\nassert not found and received==[b'']\n`
		)
	);
});
test('agent discovery rejects missing, stale, non-socket and wrong-owner paths', (t) => {
	const f = fixture(t);
	base(f);
	ok(
		wizardProbe(
			f,
			`import os,socket\nroot=path.parent/'runtime';root.mkdir(); candidate=root/'agent'\nassert c.probe_host_agent(candidate,os.getuid(),[root])[0] is None\ncandidate.write_text('not a socket');assert c.probe_host_agent(candidate,os.getuid(),[root])[0] is None;candidate.unlink()\nlistener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);listener.bind(str(candidate));listener.close()\nassert c.probe_host_agent(candidate,os.getuid()+1,[root])[0] is None\nassert c.probe_host_agent(candidate,os.getuid(),[root])[0] is None\n`
		)
	);
});
test('known host-agent path cannot redirect discovery into a forwarded temporary socket', (t) => {
	const f = fixture(t);
	base(f);
	ok(
		wizardProbe(
			f,
			`import os,socket\nroot=path.parent/'runtime';(root/'gcr').mkdir(parents=True);outside=path.parent/'forwarded-agent'\nlistener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);listener.bind(str(outside));listener.listen(1)\n(root/'gcr/ssh').symlink_to(outside)\nfound,reason=c.discover_host_agents(os.getuid(),str(path.parent/'home'),[root]);listener.close()\nassert not found\n`
		)
	);
});
test('malformed agent protocol is rejected even for a recognized peer', (t) => {
	const f = fixture(t);
	base(f);
	ok(
		wizardProbe(
			f,
			`import os,socket,struct,threading\nroot=path.parent/'runtime';root.mkdir();agent=root/'ssh-agent.socket'\nlistener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);listener.bind(str(agent));listener.listen(1)\ndef respond():\n with listener.accept()[0] as connection:\n  c.receive_exact(connection,5);connection.sendall(struct.pack('>I',999999))\nworker=threading.Thread(target=respond,daemon=True);worker.start();c.agent_process=lambda pid: 'ssh-agent'\nassert c.probe_host_agent(agent,os.getuid(),[root])[0] is None\nworker.join(2);listener.close()\n`
		)
	);
});

test('a disposable real OpenSSH agent is discoverable even with protected process metadata', (t) => {
	const f = fixture(t);
	base(f);
	ok(
		wizardProbe(
			f,
			`import os,socket,subprocess,tempfile,time\nwith tempfile.TemporaryDirectory(prefix='dh-agent-fixture-') as directory:\n root=Path(directory); agent=root/'ssh-agent.socket'\n process=subprocess.Popen(['ssh-agent','-D','-a',str(agent)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)\n try:\n  for _ in range(100):\n   if agent.exists(): break\n   time.sleep(0.02)\n  found,reason=c.probe_host_agent(agent,os.getuid(),[root])\n  assert found is not None,reason\n  assert found['provider']=='ssh-agent' and found['identities']==0\n finally:\n  process.terminate();process.wait(timeout=5)\n`
		)
	);
});

test('source image preparation occurs before instance replacement', (t) => {
	const f = fixture(t);
	base(f);
	const program = `import importlib.util,sys\nfrom pathlib import Path\nspec=importlib.util.spec_from_file_location('cli',sys.argv[1]);c=importlib.util.module_from_spec(spec);sys.modules['cli']=c;spec.loader.exec_module(c)\nimport devharbour_source as source\ncalls=[]\ndef build(*args,**kwargs):\n calls.append('build');raise source.SourceError('fixture build failed')\nsource.prepare_image=build\nc.ensure_instance=lambda *a: calls.append('container-lifecycle')\nsys.argv=['devharbour','use','--branch','main','--config',sys.argv[2],'--non-interactive']\ntry:c.main();raise AssertionError('failure expected')\nexcept source.SourceError:pass\nassert calls==['build']\n`;
	ok(spawnSync('python3', ['-c', program, cli, f.config], { env: f.env, encoding: 'utf8' }));
	assert.equal(
		f.calls().some((a) => a[0] === 'stop' || a[0] === 'rm'),
		false
	);
});

test('rebuild requires local build mode instead of silently doing nothing', (t) => {
	const f = fixture(t);
	base(f);
	fails(f.exec(['--rebuild']), /requires a local build/);
});
test('installer creates a private devcontainer env file once and never overwrites it', (t) => {
	const f = fixture(t);
	const config = join(f.dir, 'config');
	const args = [
		installer,
		'--source',
		root,
		'--bin-dir',
		join(f.dir, 'bin2'),
		'--data-dir',
		join(f.dir, 'data2'),
		'--config-dir',
		config
	];
	const first = spawnSync('bash', args, { env: f.env, encoding: 'utf8' });
	ok(first);
	assert.match(first.stdout, /Created the devcontainer environment file/);
	const path = join(config, 'devcontainer.env');
	const text = readFileSync(path, 'utf8');
	for (const line of ['TERN_USE_CCACHE=1', 'OPENCODE_SKIP_START=true', 'OPENCODE_PORT=4096'])
		assert.ok(text.includes(line), line);
	assert.match(text, /OPENCODE_PASSWORD=\S{24,}/);
	assert.equal(statSync(path).mode & 0o777, 0o600);
	assert.equal(first.stdout.includes(text.match(/OPENCODE_PASSWORD=(\S+)/)[1]), false);
	writeFileSync(path, 'CUSTOM=1\n', { mode: 0o600 });
	const again = spawnSync('bash', args, { env: f.env, encoding: 'utf8' });
	ok(again);
	assert.equal(readFileSync(path, 'utf8'), 'CUSTOM=1\n');
	assert.match(again.stdout, /Kept the existing devcontainer environment file/);
});
test('default instances use devharbour_ volumes and keep old volumes that exist', (t) => {
	const f = fixture(t);
	base(f);
	ok(
		wizardProbe(
			f,
			`new=('devharbour_data','devharbour_history','devharbour_ai')\nold=('dashboard_data','ddash_zsh_data','dashboard_ai')\nfor name in ('devharbour','devcontainer-dashboard'):\n config['instanceName']=name\n c._VOLUME_EXISTS.clear(); c._VOLUME_EXISTS.update({v:False for v in new+old})\n assert c.resource_names(config)==new and c.volume_names(config)==new\n c._VOLUME_EXISTS.update({v:True for v in old})\n assert c.resource_names(config)==new and c.volume_names(config)==old\n c._VOLUME_EXISTS['devharbour_data']=True\n assert c.volume_names(config)==('devharbour_data','ddash_zsh_data','dashboard_ai')\nconfig['instanceName']='separate'\nassert c.resource_names(config)==('separate-data','separate-history','separate-ai')\n`
		)
	);
});

// Evaluate the normalized settings of a configuration without Docker.
function normalizedSettings(settings) {
	const code =
		'import json, sys, pathlib; sys.path.insert(0, sys.argv[1]); import devharbour as cli; ' +
		"print(json.dumps(cli.normalized({'settings': json.loads(sys.argv[2])}, pathlib.Path('/tmp'))))";
	const result = spawnSync(
		'python3',
		['-c', code, join(root, 'scripts'), JSON.stringify(settings)],
		{ encoding: 'utf8' }
	);
	assert.equal(result.status, 0, result.stderr);
	return JSON.parse(result.stdout);
}

test('access mode selects the default of local app viewing and of services on all interfaces', () => {
	const socket = '/var/run/tailscale/tailscaled.sock';
	const local = normalizedSettings({});
	assert.equal(local['local-service-dock'], true);
	assert.equal(local['local-allow-wildcard-bindings'], true);
	assert.equal(local['tailscale-allow-wildcard-bindings'], undefined);
	const tailscale = normalizedSettings({ 'tailscale-socket': socket });
	assert.equal(tailscale['tailscale-allow-wildcard-bindings'], true);
	assert.equal(tailscale['local-service-dock'], undefined);
	assert.equal(tailscale['local-allow-wildcard-bindings'], undefined);
	for (const other of [
		{ origin: 'https://dev.example' },
		{ gateway: true },
		{ 'bind-address': '0.0.0.0' }
	])
		assert.equal(normalizedSettings(other)['local-service-dock'], undefined);
	// Without local app viewing there is no all-interfaces default.
	const dockOff = normalizedSettings({ 'local-service-dock': false });
	assert.equal(dockOff['local-allow-wildcard-bindings'], undefined);
	const narrow = normalizedSettings({ 'local-allow-wildcard-bindings': false });
	assert.equal(narrow['local-allow-wildcard-bindings'], false);
	assert.equal(narrow['local-service-dock'], true);
	// An explicit false stays false.
	assert.equal(normalizedSettings({ 'local-service-dock': false })['local-service-dock'], false);
	const explicit = { 'tailscale-socket': socket, 'tailscale-allow-wildcard-bindings': false };
	assert.equal(normalizedSettings(explicit)['tailscale-allow-wildcard-bindings'], false);
});

test('local app viewing starts by default only on a native Linux Docker daemon', (t) => {
	const launch = (f) => f.calls().find((a) => a[0] === 'run');
	const linux = fixture(t);
	ok(linux.exec([...linux.identity], { DOCKER_OSTYPE: 'linux' }));
	assert.ok(launch(linux).includes('LOCAL_SERVICE_DOCK=1'));
	assert.ok(launch(linux).includes('LOCAL_ALLOW_WILDCARD_BINDINGS=1'));
	const other = fixture(t);
	ok(other.exec([...other.identity]));
	assert.ok(launch(other).includes('LOCAL_SERVICE_DOCK=0'));
	assert.ok(launch(other).includes('LOCAL_ALLOW_WILDCARD_BINDINGS=0'));
	const off = fixture(t);
	base(off);
	const config = off.read();
	config.settings['local-service-dock'] = false;
	off.save(config);
	ok(off.exec([], { DOCKER_OSTYPE: 'linux' }));
	assert.ok(launch(off).includes('LOCAL_SERVICE_DOCK=0'));
	assert.ok(launch(off).includes('LOCAL_ALLOW_WILDCARD_BINDINGS=0'));
});

/** Install the command from this checkout and return its paths. */
function installed(f) {
	const bin = join(f.dir, 'sync-bin');
	const data = join(f.dir, 'sync-data');
	ok(
		spawnSync(
			'bash',
			[installer, '--source', root, '--bin-dir', bin, '--data-dir', data, '--no-env-file'],
			{ env: f.env, encoding: 'utf8' }
		)
	);
	return { command: join(bin, 'devharbour'), data };
}

/** Write the command files of an image: this checkout plus one changed file. */
function imageCommandFiles(f, { withSync = true } = {}) {
	const image = join(f.dir, 'image-scripts');
	mkdirSync(image);
	for (const name of readdirSync(join(root, 'scripts')))
		if (/^(devharbour[a-z_]*\.py|devharbour\.schema\.json|run-dashboard\.sh)$/.test(name))
			writeFileSync(join(image, name), readFileSync(join(root, 'scripts', name)));
	writeFileSync(
		join(image, 'devharbour_banner.py'),
		readFileSync(join(image, 'devharbour_banner.py'), 'utf8') + '\n# A newer revision.\n'
	);
	writeFileSync(join(image, 'unrelated.sh'), 'echo never installed\n');
	if (!withSync) rmSync(join(image, 'devharbour_selfupdate.py'));
	return image;
}

test('the installed command installs the command files of the selected image and continues', (t) => {
	const f = fixture(t);
	base(f);
	const { command, data } = installed(f);
	const before = readFileSync(command, 'utf8');
	const env = { ...f.env, IMAGE_CLI: imageCommandFiles(f) };
	const options = { env, encoding: 'utf8', timeout: 20000 };
	const first = spawnSync(command, f.flags, options);
	ok(first);
	assert.match(first.stdout, /Updated the devharbour command to the revision of the image/);
	assert.match(first.stdout, /DevHarbour is running/);
	assert.notEqual(readFileSync(command, 'utf8'), before);
	const version = spawnSync(command, ['--version'], options);
	assert.match(version.stdout, /Command revision: image-[a-f0-9]{20}\n/);
	const revision = version.stdout.match(/image-[a-f0-9]{20}/)[0];
	assert.match(
		readFileSync(join(data, revision, 'devharbour_banner.py'), 'utf8'),
		/newer revision/
	);
	assert.equal(existsSync(join(data, revision, 'unrelated.sh')), false);
	assert.equal(existsSync(join(data, revision, 'SOURCE.json')), true);
	// The new revision started the instance once, and no image container stays.
	assert.equal(f.calls().filter((a) => a[0] === 'run').length, 1);
	assert.ok(f.calls().some((a) => a[0] === 'rm' && a.includes('c'.repeat(64))));
	// The next start finds the same files and changes nothing.
	const second = spawnSync(command, f.flags, options);
	ok(second);
	assert.doesNotMatch(second.stdout, /Updated the devharbour command/);
	assert.match(spawnSync(command, ['--version'], options).stdout, new RegExp(revision));
});

test('an image without the sync keeps the installed command, and a failed read does not stop the start', (t) => {
	const f = fixture(t);
	base(f);
	const { command } = installed(f);
	const before = readFileSync(command, 'utf8');
	const old = { ...f.env, IMAGE_CLI: imageCommandFiles(f, { withSync: false }) };
	ok(spawnSync(command, f.flags, { env: old, encoding: 'utf8', timeout: 20000 }));
	assert.equal(readFileSync(command, 'utf8'), before);
	// Docker returns no container for the read: the start continues with a note.
	const failed = spawnSync(command, f.flags, { env: f.env, encoding: 'utf8', timeout: 20000 });
	ok(failed);
	assert.match(failed.stdout, /command was not updated from the image/);
	assert.equal(readFileSync(command, 'utf8'), before);
});

test('a checkout never syncs itself from the image', (t) => {
	const f = fixture(t);
	ok(f.exec([...f.identity], { IMAGE_CLI: imageCommandFiles(f) }));
	assert.ok(!f.calls().some((a) => a[0] === 'create' || a[0] === 'cp'));
});

test('update pulls the newest image and replaces a container that runs an older one', (t) => {
	const f = fixture(t);
	fails(f.exec(['update']), /No saved config/);
	ok(f.exec([...f.identity, '--image', 'ghcr.io/axelthas/devharbour:v1.0.0']));
	fails(f.exec(['update', 'v2.0.0']), /update takes no version/);
	const pulls = () => f.calls().filter((a) => a[0] === 'pull').length;
	const runs = () => f.calls().filter((a) => a[0] === 'run').length;
	// A pinned published version moves to latest; the changed setting needs approval.
	fails(f.exec(['update']), /.*/);
	ok(f.exec(['update', '--replace']));
	assert.equal(f.read().settings.image, 'ghcr.io/axelthas/devharbour:latest');
	assert.ok(pulls() >= 1);
	assert.equal(runs(), 2);
	// The same image: update pulls and keeps the container.
	const pulled = pulls();
	const same = f.exec(['update']);
	ok(same);
	assert.match(same.stdout, /already runs the newest image/);
	assert.equal(pulls(), pulled + 1);
	assert.equal(runs(), 2);
	// A newer image of the same name: update replaces the container after approval.
	fails(f.exec(['update'], { IMAGE_ID: 'sha256:' + 'b'.repeat(64) }), /.*/);
	assert.equal(runs(), 2);
	ok(f.exec(['update', '--replace'], { IMAGE_ID: 'sha256:' + 'b'.repeat(64) }));
	assert.equal(runs(), 3);
	// A full reference of another repository stays as it is.
	const c = f.read();
	c.settings.image = 'registry.example/team/devharbour:stable';
	f.save(c);
	ok(f.exec(['update', '--replace']));
	assert.equal(f.read().settings.image, 'registry.example/team/devharbour:stable');
});

test('a command that an older installer installed without the sync module still starts', (t) => {
	const f = fixture(t);
	base(f);
	const { command, data } = installed(f);
	for (const entry of readdirSync(data, { withFileTypes: true }))
		if (entry.isDirectory())
			rmSync(join(data, entry.name, 'devharbour_selfupdate.py'), { force: true });
	const r = spawnSync(command, f.flags, {
		env: { ...f.env, IMAGE_CLI: imageCommandFiles(f) },
		encoding: 'utf8',
		timeout: 20000
	});
	ok(r);
	assert.match(r.stdout, /cannot update the devharbour command from the image/);
	assert.match(r.stdout, /DevHarbour is running/);
	assert.ok(!f.calls().some((a) => a[0] === 'create'));
});

test('the banner states the version and commit of the selected published image', (t) => {
	const f = fixture(t);
	base(f);
	const labels = {
		'org.opencontainers.image.version': '2.0.0',
		'org.opencontainers.image.revision': '0aa5eafeafed8df87265bbe6b228cf33c9542f26'
	};
	const r = f.exec([], { IMAGE_LABELS: JSON.stringify(labels) });
	ok(r);
	assert.match(r.stdout, /Your harbour for devcontainers {3}latest 2\.0\.0 \(0aa5eafeafed\)/);
	// Without labels only the tag is known.
	const version = f.exec(['--version'], { IMAGE_LABELS: JSON.stringify(labels) });
	ok(version);
	assert.match(version.stdout, /^DevHarbour latest 2\.0\.0 \(0aa5eafeafed\)\nCommand revision: /);
	const plain = f.exec([]);
	ok(plain);
	assert.match(plain.stdout, /Your harbour for devcontainers {3}latest\n/);
});

test('the version label of a source build is the ref and the commit of the last build', () => {
	const program = `import sys,json
sys.path.insert(0, sys.argv[1])
import devharbour as c
c.image_labels = lambda image: {'org.opencontainers.image.version': '24.04', 'org.opencontainers.image.revision': 'f' * 40}
build = {'settings': {'image': 'devharbour-local:42d2936'}, 'source': {'mode': 'build', 'ref': 'feat/x', 'revision': '42d293653d6ffaa703d18c0f67219bbb71d9afe2'}}
print(json.dumps([
 c.version_label(build),
 c.version_label({'settings': {}, 'source': {'mode': 'build', 'ref': 'feat/x'}}),
 c.version_label({'settings': {'image': c.IMAGE_REPOSITORY + ':2.0.0'}}),
 c.version_label({'settings': {'image': 'example.test/other:1'}}),
]))`;
	const r = spawnSync('python3', ['-c', program, join(import.meta.dirname, '..')], {
		encoding: 'utf8'
	});
	assert.equal(r.status, 0, r.stderr);
	const [built, unbuilt, pinned, foreign] = JSON.parse(r.stdout);
	assert.equal(built, 'feat/x (42d293653d6f)');
	assert.equal(unbuilt, 'feat/x');
	// A base-image version label is not a DevHarbour release.
	assert.equal(pinned, '2.0.0 24.04 (ffffffffffff)');
	assert.equal(foreign, 'example.test/other:1 (ffffffffffff)');
});
