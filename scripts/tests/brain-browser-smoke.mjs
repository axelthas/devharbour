/**
 * End-to-end smoke check of a Brain browser grant against a disposable built dashboard. It
 * signs in with the fixture password, grants a browser, uses it through the MCP listener,
 * records it, checks the unprivileged browser process, and revokes the grant.
 * Run inside the dashboard container, with SMOKE_PASSWORD and SMOKE_MCP_TOKEN set. Never run
 * it against a shared deployment: it creates and revokes real grants.
 */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3000';
const MCP = process.env.SMOKE_MCP_URL ?? 'http://127.0.0.1:3100/mcp';
const PASSWORD = process.env.SMOKE_PASSWORD;
const TOKEN = process.env.SMOKE_MCP_TOKEN;
let rpcId = 0;

/** Sign in like a browser form and return the session cookie. */
async function signIn() {
	const response = await fetch(`${BASE}/login`, {
		method: 'POST',
		redirect: 'manual',
		headers: { Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ password: PASSWORD, next: '/' })
	});
	const cookie = response.headers.getSetCookie().find((value) => value.includes('session='));
	assert.ok(cookie, `Sign-in returned no session cookie (${response.status})`);
	return cookie.split(';')[0];
}

/** Call an operator API as the signed-in dashboard. */
async function operator(cookie, path, init = {}) {
	const response = await fetch(`${BASE}${path}`, {
		...init,
		headers: { Origin: BASE, Cookie: cookie, 'Content-Type': 'application/json' }
	});
	const body = await response.json().catch(() => ({}));
	return { status: response.status, body };
}

/** Call one MCP tool and return its result. */
async function tool(name, args = {}) {
	const response = await fetch(MCP, {
		method: 'POST',
		headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: ++rpcId,
			method: 'tools/call',
			params: { name, arguments: args }
		})
	});
	const reply = await response.json();
	assert.ok(reply.result, `${name} failed: ${JSON.stringify(reply)}`);
	return reply.result;
}

/** Process IDs whose command line runs the browser host. */
async function browserHosts() {
	const hosts = [];
	for (const pid of (await readdir('/proc')).filter((entry) => /^\d+$/.test(entry))) {
		const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
		if (command.includes('browser-host.mjs')) hosts.push(pid);
	}
	return hosts;
}

/** Check that the browser host runs without root and without supplementary groups. */
async function checkHostIdentity() {
	const [pid] = await browserHosts();
	assert.ok(pid, 'No browser host process runs');
	const status = await readFile(`/proc/${pid}/status`, 'utf8');
	assert.match(status, /^Uid:\s+65534\s+65534/m);
	assert.match(status, /^Groups:\s*$/m);
}

/** Capture, navigate, click and record through the MCP tools of an input grant. */
async function driveBrowser(targetId) {
	const shot = await tool('capture_screenshot', {
		target_id: targetId,
		delivery: 'inline',
		quality: 'compact'
	});
	const image = shot.content.find((part) => part.type === 'image');
	assert.ok(image, `No inline image: ${JSON.stringify(shot.content[0])}`);
	assert.equal(Buffer.from(image.data, 'base64').subarray(0, 2).toString('hex'), 'ffd8');
	assert.deepEqual(shot.structuredContent.display, { width: 1440, height: 900 });
	const opened = await tool('navigate_browser', {
		target_id: targetId,
		path: '/apps/devharbour/settings'
	});
	assert.equal(opened.isError, undefined, opened.content[0].text);
	assert.equal(opened.structuredContent.location, '/apps/devharbour/settings');
	const blocked = await tool('navigate_browser', { target_id: targetId, path: '//example.com/' });
	assert.equal(blocked.isError, true);
	const recording = await tool('start_display_recording', {
		target_id: targetId,
		max_seconds: 3,
		fps: 5
	});
	const recordingId = recording.structuredContent.recording_id;
	const moved = await tool('interact_display', {
		target_id: targetId,
		delivery: 'inline',
		quality: 'compact',
		actions: [
			{ type: 'move', x: 700, y: 450 },
			{ type: 'scroll', x: 700, y: 450, direction: 'down', amount: 2 }
		]
	});
	assert.equal(moved.isError, undefined, moved.content[0].text);
	return recordingId;
}

/** Wait for a recording to finish and download its MP4 through the MCP listener. */
async function checkRecording(recordingId) {
	let status;
	for (let attempt = 0; attempt < 40; attempt++) {
		status = (await tool('get_display_recording', { recording_id: recordingId })).structuredContent;
		if (status.status === 'ready' || status.status === 'failed') break;
		await sleep(500);
	}
	assert.equal(status.status, 'ready', JSON.stringify(status));
	const video = await fetch(new URL(status.file.path, MCP), {
		headers: { Authorization: `Bearer ${TOKEN}` }
	});
	const bytes = Buffer.from(await video.arrayBuffer());
	assert.equal(video.status, 200);
	assert.equal(bytes.subarray(4, 8).toString('ascii'), 'ftyp');
	return { frames: status.frames, bytes: bytes.length };
}

/** Grant, use, revoke, and confirm that a capture-only grant refuses input. */
async function main() {
	assert.ok(PASSWORD && TOKEN, 'Set SMOKE_PASSWORD and SMOKE_MCP_TOKEN');
	const cookie = await signIn();
	const request = { minutes: 15, allowInput: true, startPath: '/', acceptRisks: false };
	assert.equal(
		(
			await operator(cookie, '/api/brain/browser', {
				method: 'POST',
				body: JSON.stringify(request)
			})
		).status,
		400
	);
	const granted = await operator(cookie, '/api/brain/browser', {
		method: 'POST',
		body: JSON.stringify({ ...request, acceptRisks: true })
	});
	assert.equal(granted.status, 201, JSON.stringify(granted.body));
	const { targets } = (await tool('list_targets')).structuredContent;
	const target = targets.find((entry) => entry.kind === 'browser');
	assert.equal(target?.input_allowed, true);
	await checkHostIdentity();
	const shell = await tool('execute', {
		target_id: target.target_id,
		command: 'id',
		goal: 'Show the user.'
	});
	assert.equal(shell.isError, true);
	const recording = await checkRecording(await driveBrowser(target.target_id));
	assert.equal(
		(await operator(cookie, `/api/brain/grants/${granted.body.id}`, { method: 'DELETE' })).status,
		200
	);
	for (let attempt = 0; attempt < 20 && (await browserHosts()).length; attempt++) await sleep(250);
	assert.deepEqual(await browserHosts(), [], 'The browser host still runs after revocation');
	assert.equal((await tool('list_targets')).structuredContent.targets.length, 0);
	const view = await operator(cookie, '/api/brain/browser', {
		method: 'POST',
		body: JSON.stringify({ minutes: 15, allowInput: false, startPath: '/', acceptRisks: false })
	});
	assert.equal(view.status, 201, JSON.stringify(view.body));
	const refused = await tool('interact_display', {
		target_id: view.body.id,
		actions: [{ type: 'click', x: 10, y: 10 }]
	});
	assert.match(refused.content[0].text, /did not allow display input/);
	await operator(cookie, '/api/brain/grants', { method: 'DELETE' });
	console.log(
		`PASS: browser grant captured, navigated, recorded ${recording.frames} frames (${recording.bytes} bytes) and closed on revoke`
	);
}

await main();
