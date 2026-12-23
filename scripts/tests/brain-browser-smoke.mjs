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

const actingTools = new Set([
	'navigate_browser',
	'start_display_recording',
	'stop_display_recording',
	'act_in_browser',
	'execute',
	'interact_display'
]);
let workId;

/** Call one MCP tool and return its result. */
async function tool(name, args = {}) {
	if (actingTools.has(name)) {
		if (!workId) {
			const session = await tool('set_session', {
				agent: 'Browser smoke test',
				goal: 'Verify DevHarbour browser access.'
			});
			workId = session.structuredContent.work_id;
		}
		args = { goal: `Verify ${name} in the browser smoke test.`, ...args, work_id: workId };
	}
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
	assert.deepEqual(shot.structuredContent.display, { width: 1920, height: 1080 });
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
	const read = await tool('read_browser_page', { target_id: targetId });
	assert.match(read.content[0].text, /^Page "/, 'read_browser_page returned no page read');
	const acted = await tool('act_in_browser', {
		target_id: targetId,
		actions: [
			{ type: 'scroll', direction: 'down', amount: 1 },
			{ type: 'wait', ms: 200 }
		]
	});
	assert.equal(acted.isError, undefined, acted.content[0].text);
	assert.match(acted.content[0].text, /^Done: scroll down; wait 200 ms\./);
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
	assert.ok(
		status.actions?.some((entry) => entry.action === 'scroll down'),
		`The recording has no action log: ${JSON.stringify(status.actions)}`
	);
	return { frames: status.frames, bytes: bytes.length };
}

/** Read the first part of the operator live view and confirm it carries a JPEG. */
async function checkLiveView(cookie) {
	const stop = new AbortController();
	const response = await fetch(new URL('/api/brain/browser/live', BASE), {
		headers: { Cookie: cookie },
		signal: stop.signal
	});
	assert.equal(response.status, 200);
	assert.match(response.headers.get('content-type') ?? '', /^multipart\/x-mixed-replace/);
	const reader = response.body.getReader();
	let received = Buffer.alloc(0);
	while (received.length < 4096) {
		const { value, done } = await reader.read();
		if (done) break;
		received = Buffer.concat([received, Buffer.from(value)]);
	}
	stop.abort();
	assert.ok(received.includes('Content-Type: image/jpeg'), 'The live view sent no JPEG part');
	assert.ok(received.includes(Buffer.from([0xff, 0xd8, 0xff])), 'The live view part is not a JPEG');
}

/** Grant, use, revoke, and confirm that a capture-only grant refuses input. */
async function main() {
	assert.ok(PASSWORD && TOKEN, 'Set SMOKE_PASSWORD and SMOKE_MCP_TOKEN');
	const cookie = await signIn();
	const request = {
		minutes: 15,
		size: { width: 1920, height: 1080 },
		allowInput: true,
		startPath: '/',
		acceptRisks: false
	};
	// A size outside the offered list is refused before any browser starts.
	const odd = await operator(cookie, '/api/brain/browser', {
		method: 'POST',
		body: JSON.stringify({ ...request, size: { width: 1000, height: 700 }, acceptRisks: true })
	});
	assert.equal(odd.status, 400);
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
	// The Brain browser acts as the operator but cannot manage Brain access.
	const guarded = await tool('navigate_browser', {
		target_id: target.target_id,
		path: '/api/brain/grants'
	});
	assert.equal(guarded.structuredContent?.status, 403, JSON.stringify(guarded));
	await checkLiveView(cookie);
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
