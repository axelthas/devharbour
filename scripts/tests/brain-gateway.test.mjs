/**
 * HTTP regressions for the dedicated Brain MCP listener: configuration, bearer
 * authentication, browser-origin refusal, methods, media type and body limits.
 * Run: node --experimental-strip-types --test scripts/tests/brain-gateway.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fakeDocker, loadBrain, runningContainer, target } from './brain-harness.mjs';

const TOKEN = 'a'.repeat(40);
let brain;
before(async () => {
	brain = await loadBrain();
});
after(() => brain.cleanup());

/** Start a listener on an ephemeral loopback port and close it after the test. */
async function listen(t, handle, settings = {}, localOnly = false) {
	const server = brain.gateway.createBrainServer(
		{ token: TOKEN, port: 0, ...settings },
		handle,
		true,
		localOnly
	);
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	return `http://127.0.0.1:${server.address().port}`;
}

/** POST a JSON-RPC body with optional header overrides. */
function post(base, body, headers = {}, path = '/mcp') {
	return fetch(`${base}${path}`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${TOKEN}`,
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
			...headers
		},
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});
}

test('settings are opt-in and reject weak or ambiguous credentials', async (t) => {
	const { brainSettings } = brain.gateway;
	assert.equal(brainSettings({}), null);
	assert.throws(() => brainSettings({ BRAIN_MCP_TOKEN: 'short' }), /32 to 512/);
	assert.throws(
		() => brainSettings({ BRAIN_MCP_TOKEN: TOKEN, BRAIN_MCP_TOKEN_FILE: '/x' }),
		/not both/
	);
	assert.throws(() => brainSettings({ BRAIN_MCP_TOKEN_FILE: 'relative' }), /absolute/);
	assert.throws(() => brainSettings({ BRAIN_MCP_TOKEN: TOKEN, BRAIN_MCP_PORT: '70000' }), /PORT/);
	assert.throws(
		() =>
			brainSettings({ BRAIN_MCP_TOKEN: TOKEN, BRAIN_MCP_PUBLIC_URL: 'http://example.test/mcp' }),
		/HTTPS/
	);
	assert.deepEqual(brainSettings({ BRAIN_MCP_TOKEN: TOKEN }), {
		token: TOKEN,
		port: 3100,
		publicUrl: undefined
	});
	const directory = await mkdtemp(join(tmpdir(), 'ddash-brain-token-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const file = join(directory, 'token');
	await writeFile(file, `${TOKEN}\n`);
	assert.equal(brainSettings({ BRAIN_MCP_TOKEN_FILE: file, BRAIN_MCP_PORT: '3200' }).token, TOKEN);
});

test('bearer comparison accepts only the exact token', () => {
	const { bearerMatches } = brain.gateway;
	assert.equal(bearerMatches(`Bearer ${TOKEN}`, TOKEN), true);
	assert.equal(bearerMatches(`bearer ${TOKEN}`, TOKEN), true);
	assert.equal(bearerMatches(`Bearer ${TOKEN}x`, TOKEN), false);
	assert.equal(bearerMatches(TOKEN, TOKEN), false);
	assert.equal(bearerMatches(undefined, TOKEN), false);
});

test('requests without the token never reach the MCP handler', async (t) => {
	let calls = 0;
	const base = await listen(t, async () => {
		calls++;
		return null;
	});
	for (const authorization of ['', 'Bearer wrong', `Basic ${TOKEN}`]) {
		const response = await post(
			base,
			{ jsonrpc: '2.0', method: 'ping', id: 1 },
			{ Authorization: authorization }
		);
		assert.equal(response.status, 401);
		assert.match(response.headers.get('www-authenticate'), /Bearer/);
	}
	assert.equal(calls, 0);
});

test('only authenticated JSON POSTs to /mcp are handled', async (t) => {
	let calls = 0;
	const base = await listen(t, async (message) => {
		calls++;
		return message.id === undefined ? null : { jsonrpc: '2.0', id: message.id, result: {} };
	});
	assert.equal((await post(base, {}, {}, '/')).status, 404);
	assert.equal((await post(base, {}, { Origin: 'https://evil.test' })).status, 403);
	const get = await fetch(`${base}/mcp`, { headers: { Authorization: `Bearer ${TOKEN}` } });
	assert.equal(get.status, 405);
	assert.equal(get.headers.get('allow'), 'POST');
	assert.equal((await post(base, '{}', { 'Content-Type': 'text/plain' })).status, 415);
	const malformed = await post(base, '{');
	assert.equal(malformed.status, 400);
	assert.equal((await malformed.json()).error.code, -32700);
	assert.equal(calls, 0);
	const reply = await post(base, { jsonrpc: '2.0', id: 3, method: 'ping' });
	assert.equal(reply.status, 200);
	assert.deepEqual(await reply.json(), { jsonrpc: '2.0', id: 3, result: {} });
	assert.equal(
		(await post(base, { jsonrpc: '2.0', method: 'notifications/initialized' })).status,
		202
	);
	assert.equal(calls, 2);
});

test('oversized bodies are refused before parsing', async (t) => {
	let calls = 0;
	const base = await listen(t, async () => {
		calls++;
		return null;
	});
	const response = await post(base, `"${'x'.repeat(1_100_000)}"`);
	assert.equal(response.status, 413);
	assert.equal(calls, 0);
});

test('the listener marks the endpoint enabled only while it exists', async () => {
	const server = brain.gateway.createBrainServer({
		token: TOKEN,
		port: 0,
		publicUrl: 'https://n.ts.net/mcp'
	});
	assert.deepEqual(brain.access.brainStatus().enabled, true);
	assert.equal(brain.access.brainStatus().publicUrl, 'https://n.ts.net/mcp');
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	await new Promise((resolve) => server.close(resolve));
	assert.equal(brain.access.brainStatus().enabled, false);
});

test('local AI listener uses an independent token and shares the grant-aware MCP server', async (t) => {
	const external = await listen(t, async (message) => ({
		jsonrpc: '2.0',
		id: message.id,
		result: {}
	}));
	const local = await brain.local.startLocalAiMcp(false);
	t.after(() => local.close());
	const url = new URL(local.url);
	assert.equal(url.hostname, '127.0.0.1');
	assert.equal(url.pathname, '/mcp');
	assert.notEqual(local.token, TOKEN);
	assert.equal(brain.state.brainState.gateway.localOnly, false);
	assert.equal(
		(
			await post(
				external,
				{ jsonrpc: '2.0', id: 1, method: 'ping' },
				{ Authorization: `Bearer ${local.token}` }
			)
		).status,
		401
	);
	const body = {
		jsonrpc: '2.0',
		id: 2,
		method: 'tools/call',
		params: { name: 'list_targets', arguments: {} }
	};
	const noAuth = await post(url.origin, body, { Authorization: `Bearer ${TOKEN}` });
	assert.equal(noAuth.status, 401);
	const auth = await post(url.origin, body, { Authorization: `Bearer ${local.token}` });
	assert.equal(auth.status, 200);
	const result = await auth.json();
	assert.deepEqual(result.result.structuredContent.targets, []);
	await local.close();
	assert.equal(brain.state.brainState.gateway.localOnly, false);
});

test('local AI listener enables grant controls without enabling an external endpoint', async () => {
	const local = await brain.local.startLocalAiMcp(true);
	try {
		assert.equal(brain.state.brainState.gateway.localOnly, true);
		assert.equal(brain.access.brainStatus().enabled, true);
		assert.equal(brain.access.brainStatus().localOnly, true);
		assert.equal(brain.access.brainStatus().publicUrl, undefined);
	} finally {
		await local.close();
	}
	assert.equal(brain.access.brainStatus().enabled, false);
});

/** Issue one file through the authenticated request context with a fake Docker target. */
async function screenshotFixture(t) {
	const id = '2'.repeat(64);
	const info = runningContainer(id);
	brain.state.resetBrainStateForTesting(fakeDocker(new Map([[id, info]])));
	const grant = brain.access.createGrant(target(id, { allowScreenshot: true }), 60);
	const bytes = Buffer.alloc(800_000, 123); // Above the inline MCP cap.
	const base = await listen(t, async ({ id: requestId, expired }) => {
		const store = brain.screenshotFiles.screenshotFileScope.getStore();
		const file = store.issue(grant, bytes, expired ? Date.now() - 121_000 : Date.now());
		return { jsonrpc: '2.0', id: requestId, result: { structuredContent: { file } } };
	});
	return { base, bytes, grant, info };
}

/** Request file metadata via MCP, not through an unauthenticated download. */
async function issueScreenshot(base, expired = false) {
	const reply = await post(base, { jsonrpc: '2.0', id: 1, expired });
	assert.equal(reply.status, 200);
	return (await reply.json()).result.structuredContent.file;
}

const fileHeaders = { Authorization: `Bearer ${TOKEN}` };

test('screenshot references are private, listener-scoped and usable only once', async (t) => {
	const { base, bytes } = await screenshotFixture(t);
	const peer = await listen(t, async () => null);
	const file = await issueScreenshot(base);
	const url = base + file.path;
	assert.match(file.path, /^\/mcp\/screenshot-files\/[0-9a-f]{48}$/);
	assert.equal(file.sizeBytes, bytes.length);
	assert.equal((await fetch(url)).status, 401);
	assert.equal((await fetch(url, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
	assert.equal(
		(await fetch(url, { headers: { ...fileHeaders, Origin: 'https://example.test' } })).status,
		403
	);
	assert.equal((await fetch(peer + file.path, { headers: fileHeaders })).status, 404);
	const results = await Promise.all([
		fetch(url, { headers: fileHeaders }),
		fetch(url, { headers: fileHeaders })
	]);
	assert.deepEqual(results.map((response) => response.status).sort(), [200, 404]);
	const image = results.find((response) => response.ok);
	assert.equal(image.headers.get('content-type'), file.mimeType);
	assert.equal(image.headers.get('cache-control'), 'no-store');
	assert.match(image.headers.get('content-disposition'), /container-screenshot\.jpg/);
	assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
});

test('expired screenshot references and restarted or revoked grants cannot release bytes', async (t) => {
	const { base, grant, info } = await screenshotFixture(t);
	const checkDenied = async (file) => {
		const response = await fetch(base + file.path, { headers: fileHeaders });
		assert.equal(response.status, 404);
		assert.deepEqual(await response.json(), { error: 'Screenshot unavailable' });
	};
	await checkDenied(await issueScreenshot(base, true));
	const restarted = await issueScreenshot(base);
	info.State.StartedAt = 'changed';
	await checkDenied(restarted);
	assert.equal(brain.state.brainState.grants.has(grant.id), false);
	info.State.StartedAt = grant.startedAt;
	const next = brain.access.createGrant(target(grant.containerId, { allowScreenshot: true }), 60);
	const files = new brain.screenshotFiles.ScreenshotFiles();
	const revoked = files.issue(next, Buffer.from('private'));
	brain.access.revokeGrant(next.id, 'Test revocation');
	assert.equal(await files.redeem(revoked.path.split('/').at(-1)), undefined);
});

test('dashboard screenshot links allow repeat views only while their grant is current', async () => {
	const { screenshotDashboardOrigin, screenshotViews } = brain.screenshotFiles;
	assert.equal(
		screenshotDashboardOrigin('https://dashboard.example:8443/'),
		'https://dashboard.example:8443'
	);
	assert.equal(screenshotDashboardOrigin('https://dashboard.example/mcp'), undefined);
	assert.equal(screenshotDashboardOrigin('https://user:secret@dashboard.example'), undefined);
	const id = '3'.repeat(64);
	const info = runningContainer(id);
	brain.state.resetBrainStateForTesting(fakeDocker(new Map([[id, info]])));
	const grant = brain.access.createGrant(target(id, { allowScreenshot: true }), 60);
	const bytes = Buffer.from('screenshot fixture');
	try {
		const { path } = screenshotViews.issue(grant, bytes);
		assert.match(path, /^\/screenshots\/[a-f0-9]{48}$/);
		const ref = path.split('/').at(-1);
		assert.deepEqual(await screenshotViews.redeem(ref), bytes);
		assert.deepEqual(await screenshotViews.redeem(ref), bytes);
		const expired = screenshotViews
			.issue(grant, bytes, Date.now() - 301_000)
			.path.split('/')
			.at(-1);
		assert.equal(await screenshotViews.redeem(expired), undefined);
		brain.access.revokeGrant(grant.id, 'Test revocation');
		assert.equal(await screenshotViews.redeem(ref), undefined);
	} finally {
		screenshotViews.clear();
	}
});

test('public screenshots only enable from an explicit true in managed JSON', async (t) => {
	const { brainSettings } = brain.gateway;
	const directory = await mkdtemp(join(tmpdir(), 'ddash-screenshot-settings-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const path = join(directory, 'config.json');
	const env = { BRAIN_MCP_TOKEN: TOKEN, BRAIN_MCP_PUBLIC_SCREENSHOTS: '1' };
	assert.equal(brainSettings(env).publicScreenshotLinks, undefined);
	assert.equal(brainSettings({ ...env, DEVHARBOUR_CONFIG: path }).publicScreenshotLinks, undefined);
	for (const [value, enabled] of [
		[undefined, undefined],
		[false, undefined],
		['true', undefined],
		[true, true]
	]) {
		await writeFile(
			path,
			JSON.stringify({ schemaVersion: 1, settings: { 'brain-public-screenshots': value } })
		);
		assert.equal(brainSettings({ ...env, DEVHARBOUR_CONFIG: path }).publicScreenshotLinks, enabled);
	}
	await writeFile(path, '{');
	assert.equal(brainSettings({ ...env, DEVHARBOUR_CONFIG: path }).publicScreenshotLinks, undefined);
});

/** Issue a public reference using the same request-local store as capture_screenshot. */
async function publicFixture(t, enabled = true, localOnly = false) {
	const id = '4'.repeat(64);
	const info = runningContainer(id);
	brain.state.resetBrainStateForTesting(fakeDocker(new Map([[id, info]])));
	const grant = brain.access.createGrant(target(id, { allowScreenshot: true }), 60);
	const bytes = Buffer.from('fixture');
	const base = await listen(
		t,
		async ({ expired }) => {
			const context = brain.screenshotFiles.publicScreenshotScope.getStore();
			return {
				origin: context?.origin,
				file: context?.files.issue(grant, bytes, Date.now() - (expired ? 61_000 : 0))
			};
		},
		{ publicScreenshotLinks: enabled, publicUrl: 'https://gateway.example:10000/mcp' },
		localOnly
	);
	return { base, grant, bytes };
}

test('public screenshot routes are off by default and unavailable on the local listener', async (t) => {
	for (const [enabled, local] of [
		[false, false],
		[true, true]
	]) {
		const { base } = await publicFixture(t, enabled, local);
		assert.deepEqual(await (await post(base, {})).json(), {});
		assert.equal((await fetch(base + '/mcp/screenshot-download/' + 'a'.repeat(48))).status, 404);
	}
});

test('public screenshot download needs only its link; it is single-use and grant-bound', async (t) => {
	const { base, grant, bytes } = await publicFixture(t);
	assert.equal((await post(base, {}, { Authorization: '' })).status, 401);
	const { origin, file } = await (await post(base, {})).json();
	assert.equal(origin, 'https://gateway.example:10000');
	assert.match(file.path, /^\/mcp\/screenshot-download\/[a-f0-9]{48}$/);
	assert.ok(Date.parse(file.expiresAt) - Date.now() <= 60_000);
	assert.equal((await fetch(base + file.path, { method: 'HEAD' })).status, 405);
	const results = await Promise.all([fetch(base + file.path), fetch(base + file.path)]);
	assert.deepEqual(results.map((r) => r.status).sort(), [200, 404]);
	const download = results.find((r) => r.ok);
	assert.equal(download.headers.get('cache-control'), 'no-store');
	assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
	const expired = (await (await post(base, { expired: true })).json()).file;
	assert.equal((await fetch(base + expired.path)).status, 404);
	const revoked = (await (await post(base, {})).json()).file;
	brain.access.revokeGrant(grant.id, 'Test revocation');
	assert.equal((await fetch(base + revoked.path)).status, 404);
});

test('recording downloads require bearer authentication and stream the right media type', async (t) => {
	const directory = await mkdtemp(join(tmpdir(), 'ddash-recording-download-'));
	const path = join(directory, 'display.mp4');
	await writeFile(path, 'test video');
	t.after(() => rm(directory, { recursive: true, force: true }));
	const id = `r_${'a'.repeat(48)}`;
	const controller = new AbortController();
	const original = brain.recordings.DisplayRecordings.prototype.download;
	brain.recordings.DisplayRecordings.prototype.download = async (key) =>
		key === id ? { path, size: 10, signal: controller.signal } : undefined;
	t.after(() => {
		brain.recordings.DisplayRecordings.prototype.download = original;
	});
	const base = await listen(t);
	const url = `${base}/mcp/recording-files/${id}`;
	const headers = { Authorization: `Bearer ${TOKEN}` };
	assert.equal((await fetch(url)).status, 401);
	assert.equal(
		(await fetch(url, { headers: { ...headers, Origin: 'https://example.test' } })).status,
		403
	);
	const response = await fetch(url, { headers });
	assert.equal(response.status, 200);
	assert.equal(response.headers.get('content-type'), 'video/mp4');
	assert.equal(response.headers.get('cache-control'), 'no-store');
	assert.equal(await response.text(), 'test video');
	controller.abort();
	assert.equal((await fetch(url, { headers })).status, 404);
});

test('public recording routes only on an opted-in external HTTPS endpoint', async (t) => {
	const directory = await mkdtemp(join(tmpdir(), 'ddash-public-recording-'));
	const path = join(directory, 'display.mp4');
	await writeFile(path, 'test video');
	t.after(() => rm(directory, { recursive: true, force: true }));
	const configuredPath = join(directory, 'config.json');
	await writeFile(
		configuredPath,
		JSON.stringify({ schemaVersion: 1, settings: { 'brain-public-recordings': true } })
	);
	const configured = brain.gateway.brainSettings({
		BRAIN_MCP_TOKEN: TOKEN,
		DEVHARBOUR_CONFIG: configuredPath
	});
	assert.equal(configured.publicRecordingLinks, true);
	assert.equal(configured.publicScreenshotLinks, undefined);
	const token = 'a'.repeat(48);
	let redeemed = 0;
	const original = brain.recordings.DisplayRecordings.prototype.redeemPublic;
	brain.recordings.DisplayRecordings.prototype.redeemPublic = async (key) => {
		if (key !== token || redeemed++) return undefined;
		return { path, size: 10, signal: new AbortController().signal };
	};
	t.after(() => {
		brain.recordings.DisplayRecordings.prototype.redeemPublic = original;
	});
	const route = `/mcp/recording-download/${token}`;
	const publicUrl = 'https://devharbour.example:10000/mcp';
	for (const [settings, local] of [
		[{ publicUrl, publicScreenshotLinks: true }, false],
		[{ publicRecordingLinks: true }, false],
		[{ publicRecordingLinks: true, publicUrl }, true]
	]) {
		const base = await listen(t, undefined, settings, local);
		assert.equal((await fetch(base + route)).status, 404);
	}
	const base = await listen(t, undefined, { publicRecordingLinks: true, publicUrl });
	assert.equal((await fetch(base + route, { method: 'HEAD' })).status, 405);
	assert.equal(
		(await fetch(base + route, { headers: { Origin: 'https://example.test' } })).status,
		403
	);
	assert.equal((await fetch(`${base}${route}?extra=1`)).status, 404);
	const response = await fetch(base + route);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get('content-type'), 'video/mp4');
	assert.equal(response.headers.get('cache-control'), 'no-store');
	assert.equal(await response.text(), 'test video');
	assert.equal((await fetch(base + route)).status, 404);
	assert.equal((await fetch(`${base}/mcp/recording-files/r_${token}`)).status, 401);
});

/** An in-memory upstream with one approved candidate and one unapproved tool. */
function fakeProvider(prefix, call) {
	return {
		prefix,
		enabled: true,
		audiences: ['local'],
		allowed: ['getStatus'],
		tools: ['getStatus', 'triggerBuild'].map((name) => ({
			name,
			title: name,
			description: 'Fixture tool',
			inputSchema: { type: 'object' }
		})),
		call
	};
}

test('the same /mcp listener lists and routes approved upstream tools; policy also guards calls', async (t) => {
	const calls = [];
	const registry = brain.upstreams.createMcpUpstreams();
	const provider = fakeProvider('jenkins', async (name, input) => {
		calls.push({ name, input });
		return { content: [{ type: 'text', text: 'idle' }] };
	});
	registry.replace([provider]);
	const local = await listen(t, registry.handler('local'), {}, true);
	const remote = await listen(t, registry.handler('remote'));
	/** Send one MCP request to an authenticated fixture listener. */
	async function rpc(base, method, params) {
		const reply = await post(base, { jsonrpc: '2.0', id: 1, method, params });
		assert.equal(reply.status, 200);
		return reply.json();
	}
	const listed = (await rpc(local, 'tools/list')).result.tools.map((tool) => tool.name);
	assert.ok(listed.includes('list_targets'));
	assert.ok(listed.includes('jenkins__getStatus'));
	assert.ok(!listed.includes('jenkins__triggerBuild'));
	const params = { name: 'jenkins__getStatus', arguments: { job: 'example' } };
	assert.equal((await rpc(local, 'tools/call', params)).result.content[0].text, 'idle');
	assert.equal((await rpc(remote, 'tools/call', params)).error.code, -32602);
	assert.equal(
		(await rpc(local, 'tools/call', { name: 'jenkins__triggerBuild' })).error.code,
		-32602
	);
	assert.deepEqual(calls, [{ name: 'getStatus', input: { job: 'example' } }]);
	assert.throws(() => registry.replace([provider, provider]), /duplicate/);
	assert.equal((await rpc(local, 'tools/call', params)).result.content[0].text, 'idle');
	registry.replace([{ ...provider, allowed: [] }]);
	assert.equal((await rpc(local, 'tools/call', params)).error.code, -32602);
	assert.equal(calls.length, 2);
});

test('an upstream failure is redacted and does not affect built-ins or another upstream', async (t) => {
	const registry = brain.upstreams.createMcpUpstreams();
	registry.replace([
		fakeProvider('offline', async () => {
			throw new Error('private connection diagnostic');
		}),
		fakeProvider('healthy', async () => ({ content: [{ type: 'text', text: 'healthy' }] }))
	]);
	const base = await listen(
		t,
		registry.handler('local', async () => ({
			content: [{ type: 'text', text: 'built-in' }]
		})),
		{},
		true
	);
	/** Call one tool through the fixture's MCP listener. */
	async function call(name) {
		const reply = await post(base, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name }
		});
		assert.equal(reply.status, 200);
		return (await reply.json()).result;
	}
	assert.deepEqual(await call('offline__getStatus'), {
		isError: true,
		content: [{ type: 'text', text: 'Upstream MCP server unavailable.' }]
	});
	assert.equal((await call('healthy__getStatus')).content[0].text, 'healthy');
	assert.equal((await call('list_targets')).content[0].text, 'built-in');
});
