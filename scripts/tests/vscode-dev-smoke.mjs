/**
 * vscode.dev tunnel smoke test against a real Docker daemon.
 *
 * It starts disposable containers and runs tunnel sessions in them through the compiled
 * tunnel module. It needs no GitHub account: each tunnel stops at the device sign-in, and
 * the test stops it there. It checks the copied CLI on a glibc image and on an Alpine
 * image, the runtime volume, the device code, the reuse of a live tunnel process, a user
 * without a home directory, an image without CA certificates, and Stop.
 *
 * Usage: npm run build:server && node scripts/tests/vscode-dev-smoke.mjs
 * Needs: Docker, the images ubuntu:latest and alpine (any tag), the CA certificate bundle
 * of this machine in /etc/ssl/certs/ca-certificates.crt, network access from the
 * containers to GitHub, and network access for the CLI download unless EDITOR_CACHE_DIR
 * already holds the release archive.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const moduleUrl =
	process.env.VSCODE_DEV_MODULE_URL ??
	new URL('../../build/lib/server/vscodeDev/tunnels.js', import.meta.url).href;
const tunnels = await import(moduleUrl);
const GLIBC_IMAGE = process.env.EDITOR_SMOKE_IMAGE ?? 'ubuntu:latest';
const MUSL_IMAGE = process.env.EDITOR_SMOKE_MUSL_IMAGE ?? 'alpine:3.16.3';
const PREFIX = `dh-vscode-dev-smoke-${process.pid}`;
const VOLUME = `${PREFIX}-runtime`;
const CERTIFICATES = '/etc/ssl/certs/ca-certificates.crt';
const containers = [];

/** Run the Docker CLI and return its trimmed output. */
function docker(...args) {
	return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

/** Start one disposable container that only sleeps, and return its full ID. */
function startContainer(name, image, extra = []) {
	const id = docker('run', '-d', '--name', `${PREFIX}-${name}`, ...extra, image, 'sleep', '3600');
	containers.push(id);
	return id;
}

/** Start a glibc container and give it the CA certificates of this machine. */
function startWithCertificates(name, extra = []) {
	const id = startContainer(name, GLIBC_IMAGE, extra);
	docker('exec', '--user', '0', id, 'mkdir', '-p', '/etc/ssl/certs');
	docker('cp', CERTIFICATES, `${id}:${CERTIFICATES}`);
	return id;
}

/** Build the specification that a route handler would resolve from Docker. */
function spec(id, name, extra = {}) {
	return {
		kind: 'container',
		containerId: id,
		containerName: `${PREFIX}-${name}`,
		title: name,
		folder: '/tmp',
		extensions: [],
		...extra
	};
}

/** Wait until the session asks for the sign-in or leaves the `starting` state. */
async function settled(id, timeoutMs = 120_000) {
	const deadline = Date.now() + timeoutMs;
	let last = '';
	for (;;) {
		const view = tunnels.tunnelSession(id);
		assert.ok(view, 'the session exists while it starts');
		const active = view.steps.find((step) => step.state === 'active')?.text ?? '';
		if (active && active !== last) console.log(`    ${active}`);
		last = active;
		if (view.state !== 'starting' || view.signIn) return view;
		assert.ok(Date.now() < deadline, 'the session settles in time');
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
}

/** True while a process of the VS Code CLI runs in the container. */
function runsCli(id) {
	return /vscode-cli/.test(docker('top', id));
}

/** Check a session that waits for the device sign-in. */
function assertSignIn(view) {
	assert.equal(view.state, 'starting', view.message);
	assert.equal(view.signIn.url, 'https://github.com/login/device');
	assert.match(view.signIn.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
	assert.equal(view.steps[3].state, 'active');
	assert.equal(view.url, undefined, 'no vscode.dev address before the tunnel connects');
}

try {
	docker('volume', 'create', VOLUME);

	console.log('1. Copied CLI, non-root user without a passwd entry');
	const user = { user: '1234:1234', env: ['HOME=/tmp/home'] };
	const copyId = startWithCertificates('copy', ['--user', '1234:1234', '--workdir', '/tmp']);
	let view = tunnels.startTunnel(spec(copyId, 'copy', user));
	assert.equal(view.name, `dh-copy-${copyId.slice(0, 4)}`);
	assert.equal(
		tunnels.startTunnel(spec(copyId, 'copy', user)).id,
		view.id,
		'one session per container'
	);
	view = await settled(view.id);
	assertSignIn(view);
	assert.equal(view.user, '1234');
	assert.ok(runsCli(copyId), 'the tunnel process runs');
	assert.equal(
		docker(
			'exec',
			'--user',
			'1234:1234',
			copyId,
			'stat',
			'-c',
			'%a',
			'/tmp/home/.devharbour/vscode-cli'
		),
		'700',
		'only the user can enter the CLI data directory'
	);
	assert.equal(
		docker('exec', copyId, 'sh', '-c', 'stat -c %u:%a /opt/devharbour/editor/vscode-cli-*/code'),
		'0:755',
		'the program belongs to root'
	);
	const firstCode = view.signIn.code;

	console.log('2. Reuse of a live tunnel process');
	tunnels.forgetTunnels();
	assert.equal(tunnels.listTunnels().length, 0);
	assert.ok(runsCli(copyId), 'the tunnel process survives a DevHarbour stop');
	view = await settled(tunnels.startTunnel(spec(copyId, 'copy', user)).id);
	assertSignIn(view);
	assert.equal(view.steps[2].text, 'Tunnel process found');
	assert.equal(view.signIn.code, firstCode, 'the same process still waits for the same code');

	console.log('3. Stop');
	assert.deepEqual(await tunnels.stopTunnel(view.id), { unregistered: false });
	assert.equal(tunnels.tunnelSession(view.id), undefined);
	assert.ok(!runsCli(copyId), 'no CLI process remains');
	assert.equal(await tunnels.stopTunnel(view.id), undefined, 'a second stop finds no session');

	console.log('4. Alpine image');
	const muslId = startContainer('musl', MUSL_IMAGE);
	view = await settled(tunnels.startTunnel(spec(muslId, 'musl')).id);
	assertSignIn(view);
	assert.equal(view.user, 'root');

	console.log('5. Remove without a sign-in');
	assert.deepEqual(await tunnels.stopTunnel(view.id, true), { unregistered: true });
	assert.ok(!runsCli(muslId), 'no CLI process remains');

	console.log('6. Runtime volume, shared read-only');
	const mount = ['--mount', `type=volume,source=${VOLUME},target=/opt/devharbour/editor,readonly`];
	const firstId = startWithCertificates('volume-a', mount);
	view = await settled(tunnels.startTunnel(spec(firstId, 'volume-a')).id);
	assertSignIn(view);
	assert.match(view.steps[1].text, /read-only mount/);
	const secondId = startWithCertificates('volume-b', mount);
	const second = await settled(tunnels.startTunnel(spec(secondId, 'volume-b')).id);
	assertSignIn(second);
	assert.equal(second.steps[1].text, 'VS Code CLI found (read-only mount)');
	assert.equal(tunnels.listTunnels().length, 2);
	assert.ok(!JSON.stringify(tunnels.listTunnels()).includes('token'), 'no token in views');

	console.log('7. User without a writable home directory');
	const homelessId = startContainer('homeless', GLIBC_IMAGE, ['--user', '1234:1234']);
	const homeless = await settled(
		tunnels.startTunnel(spec(homelessId, 'homeless', { user: '1234:1234' })).id
	);
	assert.equal(homeless.state, 'failed');
	assert.match(homeless.message, /home directory/);

	console.log('8. Image without CA certificates');
	const bareId = startContainer('bare', GLIBC_IMAGE);
	const bare = await settled(tunnels.startTunnel(spec(bareId, 'bare')).id);
	assert.equal(bare.state, 'failed');
	assert.match(bare.message, /CA certificates/);
	assert.ok(!runsCli(bareId), 'the failed tunnel process ended');

	console.log('9. A stopped container');
	docker('kill', firstId);
	await assert.doesNotReject(tunnels.stopTunnel(view.id));

	console.log('vscode.dev smoke test passed.');
} finally {
	tunnels.forgetTunnels();
	for (const id of containers) {
		try {
			docker('rm', '-f', '-v', id);
		} catch {
			// Report the test result, not a cleanup failure.
		}
	}
	try {
		docker('volume', 'rm', '-f', VOLUME);
	} catch {
		// The volume may still be in use if a removal failed above.
	}
}
