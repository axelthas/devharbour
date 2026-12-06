/**
 * Editor smoke test against a real Docker daemon.
 *
 * It starts disposable containers, runs editor sessions in them through the compiled
 * session module, and talks to code-server through the loopback bridge. It checks the
 * copied runtime, the runtime volume, the bridge key, a WebSocket upgrade, reuse of a
 * live editor, Open VSX installation, the Alpine refusal and Stop. With
 * EDITOR_SMOKE_WORKSPACE_IMAGE (a DevHarbour image) it also checks the user account of
 * the workspace editor.
 *
 * Usage: npm run build:server && node scripts/tests/editor-smoke.mjs
 * Needs: Docker, the images ubuntu:latest and alpine (any tag), and network access for
 * the runtime download unless EDITOR_CACHE_DIR already holds the release archive.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';

const moduleUrl =
	process.env.EDITOR_MODULE_URL ??
	new URL('../../build/lib/server/editor/sessions.js', import.meta.url).href;
const editor = await import(moduleUrl);
const workspace = await import(new URL('./workspace.js', moduleUrl).href);
const WORKSPACE_IMAGE = process.env.EDITOR_SMOKE_WORKSPACE_IMAGE;
const GLIBC_IMAGE = process.env.EDITOR_SMOKE_IMAGE ?? 'ubuntu:latest';
const MUSL_IMAGE = process.env.EDITOR_SMOKE_MUSL_IMAGE ?? 'alpine:3.16.3';
const PREFIX = `dh-editor-smoke-${process.pid}`;
const VOLUME = `${PREFIX}-runtime`;
const containers = [];

/** Run the Docker CLI and return its trimmed output. */
function docker(...args) {
	return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

/** Start one disposable container that only sleeps, and return its full ID. */
function startContainer(name, image, extra = []) {
	const command = extra.includes('--entrypoint') ? ['3600'] : ['sleep', '3600'];
	const id = docker('run', '-d', '--name', `${PREFIX}-${name}`, ...extra, image, ...command);
	containers.push(id);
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

/** Wait until the session leaves the `starting` state, and return its public view. */
async function settled(id, timeoutMs = 600_000) {
	const deadline = Date.now() + timeoutMs;
	let last = '';
	for (;;) {
		const view = editor.editorSession(id);
		assert.ok(view, 'the session exists while it starts');
		const active = view.steps.find((step) => step.state === 'active')?.text ?? '';
		if (active && active !== last) console.log(`    ${active}`);
		last = active;
		if (view.state !== 'starting') return view;
		assert.ok(Date.now() < deadline, 'the session settles in time');
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
}

/** Send one HTTP request to the bridge of a session. */
function request(sessionId, path, withKey = true) {
	const port = Number(
		editor.inspectEditor(sessionId).NetworkSettings.Ports[`${editor.EDITOR_SERVICE_PORT}/tcp`][0]
			.HostPort
	);
	const headers = withKey ? editor.editorUpstreamHeaders(sessionId) : {};
	return new Promise((resolve, reject) => {
		const call = http.request({ host: '127.0.0.1', port, path, headers, agent: false }, (res) => {
			let body = '';
			res.setEncoding('utf8');
			res.on('data', (chunk) => (body += chunk));
			res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
		});
		call.on('error', reject);
		call.end();
	});
}

/** Open a WebSocket handshake through the bridge and return the socket and the status line. */
function upgrade(sessionId) {
	const port = Number(
		editor.inspectEditor(sessionId).NetworkSettings.Ports[`${editor.EDITOR_SERVICE_PORT}/tcp`][0]
			.HostPort
	);
	const key = Object.entries(editor.editorUpstreamHeaders(sessionId))[0];
	return new Promise((resolve, reject) => {
		const socket = net.connect(port, '127.0.0.1', () => {
			socket.write(
				[
					'GET /?reconnectionToken=smoke&reconnection=false&skipWebSocketFrames=false HTTP/1.1',
					'Host: 127.0.0.1',
					'Connection: Upgrade',
					'Upgrade: websocket',
					'Sec-WebSocket-Version: 13',
					'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
					`${key[0]}: ${key[1]}`,
					'',
					''
				].join('\r\n')
			);
		});
		socket.once('data', (chunk) => resolve({ socket, status: chunk.toString().split('\r\n')[0] }));
		socket.once('error', reject);
	});
}

/** True while a code-server process of the release runs in the container. */
function runsCodeServer(id) {
	return /code-server/.test(docker('top', id));
}

try {
	docker('volume', 'create', VOLUME);

	console.log('1. Copied runtime, non-root user without a passwd entry');
	let started = Date.now();
	const copyId = startContainer('copy', GLIBC_IMAGE, ['--user', '1234:1234', '--workdir', '/tmp']);
	let view = editor.startEditor(
		spec(copyId, 'copy', {
			user: '1234:1234',
			env: ['HOME=/tmp/home'],
			extensions: ['redhat.vscode-yaml', 'ms-vscode.cpptools']
		})
	);
	assert.equal(editor.startEditor(spec(copyId, 'copy')).id, view.id, 'one session per container');
	view = await settled(view.id);
	assert.equal(view.state, 'running', view.message);
	assert.equal(view.runtime, 'copied');
	assert.equal(view.user, '1234');
	console.log(`    running after ${Math.round((Date.now() - started) / 1000)} s`);
	assert.equal((await request(view.id, '/healthz', false)).status, 403, 'the bridge needs the key');
	const health = await request(view.id, '/healthz');
	assert.equal(health.status, 200);
	assert.match(health.body, /status/);
	const page = await request(view.id, '/?folder=/tmp');
	assert.equal(page.status, 200);
	assert.match(page.body, /<html/i);
	const ws = await upgrade(view.id);
	assert.match(ws.status, /^HTTP\/1\.1 101/);
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(editor.editorSession(view.id).clients, 1, 'an upgrade counts as a client');
	ws.socket.destroy();
	await new Promise((resolve) => setTimeout(resolve, 500));
	assert.equal(editor.editorSession(view.id).clients, 0);
	assert.ok(editor.editorSession(view.id).idleSince, 'the last disconnect is recorded');
	const key = JSON.stringify(editor.editorUpstreamHeaders(view.id));
	assert.ok(!JSON.stringify(editor.listEditors()).includes(key.slice(30, 60)), 'no key in views');
	const deadline = Date.now() + 240_000;
	while (editor.editorSession(view.id).extensions.some((item) => item.state === 'pending')) {
		assert.ok(Date.now() < deadline, 'extension installation ends');
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	console.log('    extensions:', JSON.stringify(editor.editorSession(view.id).extensions));
	assert.equal(
		editor.editorSession(view.id).extensions.find((item) => item.id === 'ms-vscode.cpptools').state,
		'unavailable'
	);

	console.log('2. Reuse of a live editor after the bridges close');
	editor.closeEditorBridges();
	assert.equal(editor.listEditors().length, 0);
	assert.ok(runsCodeServer(copyId), 'code-server survives a DevHarbour stop');
	started = Date.now();
	view = await settled(
		editor.startEditor(spec(copyId, 'copy', { user: '1234:1234', env: ['HOME=/tmp/home'] })).id
	);
	assert.equal(view.state, 'running', view.message);
	console.log(`    running after ${Math.round((Date.now() - started) / 1000)} s`);
	assert.equal((await request(view.id, '/healthz')).status, 200);

	console.log('3. Stop');
	assert.equal(await editor.stopEditor(view.id), true);
	assert.equal(editor.editorSession(view.id), undefined);
	assert.ok(!runsCodeServer(copyId), 'no code-server process remains');

	console.log('4. Runtime volume, filled once and shared read-only');
	const mount = ['--mount', `type=volume,source=${VOLUME},target=/opt/devharbour/editor,readonly`];
	started = Date.now();
	const firstId = startContainer('volume-a', GLIBC_IMAGE, mount);
	view = await settled(editor.startEditor(spec(firstId, 'volume-a')).id);
	assert.equal(view.state, 'running', view.message);
	assert.equal(view.runtime, 'mounted');
	assert.equal(view.user, 'root');
	console.log(`    first container running after ${Math.round((Date.now() - started) / 1000)} s`);
	started = Date.now();
	const secondId = startContainer('volume-b', GLIBC_IMAGE, mount);
	const second = await settled(editor.startEditor(spec(secondId, 'volume-b')).id);
	assert.equal(second.state, 'running', second.message);
	assert.equal(second.runtime, 'mounted');
	console.log(`    second container running after ${Math.round((Date.now() - started) / 1000)} s`);
	assert.equal((await request(second.id, '/healthz')).status, 200);
	assert.equal(editor.listEditors().length, 2);

	console.log('5. Alpine image');
	const muslId = startContainer('musl', MUSL_IMAGE);
	const musl = await settled(editor.startEditor(spec(muslId, 'musl')).id);
	assert.equal(musl.state, 'failed');
	assert.match(musl.message, /Alpine/);
	assert.equal(editor.inspectEditor(musl.id), undefined, 'a failed session is no service');

	if (WORKSPACE_IMAGE) {
		console.log('6. User account of the workspace editor');
		const companionId = startContainer('workspace', WORKSPACE_IMAGE, ['--entrypoint', 'sleep']);
		const asUser = (user, ...command) =>
			docker('exec', '--user', user, '--env', 'HOME=/home/editor', companionId, ...command);
		assert.throws(() => asUser('4242:4343', 'ssh', '-V'), 'the image has no account for the user');
		const account = await workspace.prepareWorkspaceUser(companionId, 4242, 4343, 'operator');
		assert.deepEqual(account, { user: '4242:4343', env: ['HOME=/home/editor'] });
		assert.equal(asUser(account.user, 'id', '-un'), 'operator');
		assert.equal(asUser(account.user, 'stat', '-c', '%u:%g', '/home/editor'), '4242:4343');
		asUser(account.user, 'test', '-f', '/home/editor/.zshrc');
		// OpenSSH stops with "No user exists for uid" when the user ID has no account.
		asUser(account.user, 'ssh', '-V');
		asUser(account.user, 'zsh', '-ic', 'true');
		await workspace.prepareWorkspaceUser(companionId, 4242, 4343, 'operator');
		assert.equal(
			asUser('0', 'getent', 'passwd', '4242').split(':')[0],
			'operator',
			'a second run changes nothing'
		);
		await workspace.prepareWorkspaceUser(companionId, 4243, 4343, 'operator');
		assert.equal(
			asUser('4243:4343', 'id', '-un'),
			'editor-4243',
			'a name of another account is not reused'
		);
	} else {
		console.log('6. Skipped: set EDITOR_SMOKE_WORKSPACE_IMAGE to a DevHarbour image.');
	}

	console.log('Editor smoke test passed.');
} finally {
	editor.closeEditorBridges();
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
