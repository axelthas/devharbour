/** Run after npm run build and npm run build:server. Only temporary files and loopback sockets are used. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	listGatewayConnections,
	loadGatewayProviders,
	probeGatewayConnection
} from '../../build/lib/server/brain/upstreamConfig.js';

/** Create one isolated managed config directory. */
async function files(t) {
	const root = await mkdtemp(join(tmpdir(), 'dh-mcp-config-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	return { config: join(root, 'config.json'), manifest: join(root, 'mcp-upstreams.json') };
}

/** Serve one status tool without accessing a real upstream. */
async function fixture(t) {
	const toolCalls = [];
	const requests = [];
	let available = true;
	const server = createServer(async (request, response) => {
		requests.push(request.method);
		if (!available) return response.writeHead(503).end();
		if (request.method !== 'POST') return response.writeHead(405).end();
		let body = '';
		for await (const chunk of request) body += chunk;
		const { id, method, params } = JSON.parse(body);
		if (id === undefined) return response.writeHead(202).end();
		let result;
		if (method === 'initialize')
			result = {
				protocolVersion: params.protocolVersion,
				capabilities: { tools: {} },
				serverInfo: { name: 'fixture', version: '1' }
			};
		if (method === 'tools/list')
			result = { tools: [{ name: 'getStatus', inputSchema: { type: 'object' } }] };
		if (method === 'tools/call') {
			toolCalls.push(params.name);
			result = { content: [{ type: 'text', text: 'ready' }] };
		}
		return response
			.writeHead(200, { 'Content-Type': 'application/json' })
			.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => {
		server.closeAllConnections();
		return new Promise((resolve) => server.close(resolve));
	});
	return {
		url: `http://127.0.0.1:${server.address().port}/mcp`,
		toolCalls,
		requests,
		offline: () => {
			available = false;
		}
	};
}

test('host configuration defaults to no exposure; a probe discovers but never calls tools', async (t) => {
	const { config, manifest } = await files(t);
	const upstream = await fixture(t);
	assert.deepEqual(await listGatewayConnections(config), []);
	await writeFile(manifest, JSON.stringify([{ id: 'fixture', url: upstream.url }]), {
		mode: 0o600
	});
	assert.deepEqual(await listGatewayConnections(config), [
		{ id: 'fixture', enabled: false, audiences: [], allowed: [] }
	]);
	assert.deepEqual(await probeGatewayConnection('fixture', config), { tools: ['getStatus'] });
	assert.equal(await probeGatewayConnection('missing', config), null);
	assert.deepEqual(await loadGatewayProviders(config), []);
	assert.deepEqual(upstream.toolCalls, []);
	await writeFile(
		manifest,
		JSON.stringify([
			{
				id: 'needs-token',
				url: 'https://example.invalid/mcp',
				auth: 'bearer',
				enabled: true,
				audiences: ['local'],
				allowed: ['getStatus']
			},
			{
				id: 'fixture',
				url: upstream.url,
				enabled: true,
				audiences: ['local'],
				allowed: ['getStatus']
			}
		])
	);
	const loaded = await loadGatewayProviders(config);
	assert.deepEqual(
		loaded.map((row) => row.prefix),
		['fixture']
	);
	assert.deepEqual(loaded[0].audiences, ['local']);
	assert.deepEqual(upstream.toolCalls, []);
});

test('rejects manifests that are symlinked or accessible to other users', async (t) => {
	const { config, manifest } = await files(t);
	const other = `${manifest}.other`;
	await writeFile(other, '[]', { mode: 0o600 });
	await symlink(other, manifest);
	await assert.rejects(listGatewayConnections(config), /invalid or unreadable/);
	await rm(manifest);
	await writeFile(manifest, '[]', { mode: 0o644 });
	await assert.rejects(listGatewayConnections(config), /invalid or unreadable/);
});

/** Return an available loopback port for the disposable dashboard. */
async function freePort() {
	const server = createServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const port = server.address().port;
	await new Promise((resolve) => server.close(resolve));
	return port;
}

test('built Settings applies and persists approved policies on the running MCP listener', async (t) => {
	const { config, manifest } = await files(t);
	const upstream = await fixture(t);
	const home = join(config, '..');
	const password = 'local-settings-fixture-password';
	await writeFile(
		config,
		JSON.stringify({
			schemaVersion: 1,
			instanceName: 'devharbour',
			restartPolicy: 'always',
			settings: {
				'host-user': 'operator',
				'host-uid': process.getuid(),
				'host-gid': process.getgid(),
				'host-home': home,
				'password-file': 'password'
			}
		}),
		{ mode: 0o600 }
	);
	await writeFile(join(home, 'password'), password, { mode: 0o600 });
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const mcpPort = await freePort();
	const token = 'gateway-fixture-token-not-for-production';
	const server = spawn(process.execPath, ['build/server.js'], {
		env: {
			PATH: process.env.PATH,
			HOME: home,
			HOST: '127.0.0.1',
			PORT: String(port),
			LOCAL_SERVICE_DOCK: '1',
			BRAIN_MCP_PORT: String(mcpPort),
			BRAIN_MCP_TOKEN: token,
			WORKSPACE_ROOT: home,
			DEVHARBOUR_CONFIG: config,
			DASHBOARD_PASSWORD: password,
			DOCKER_HOST: `unix://${join(home, 'unused.sock')}`
		},
		stdio: 'ignore'
	});
	t.after(async () => {
		if (server.exitCode !== null || server.signalCode !== null) return;
		const done = once(server, 'exit');
		server.kill('SIGTERM');
		await done;
	});
	let ready = false;
	for (let attempt = 0; attempt < 50; attempt++) {
		try {
			if ((await fetch(origin + '/healthz')).ok) {
				ready = true;
				break;
			}
		} catch {
			/* Wait for the fixture. */
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	assert.ok(ready, 'the isolated dashboard did not start');
	const api = origin + '/api/settings/mcp-gateway';
	const oauthApi = `${api}/oauth`;
	const callback = await fetch(
		`${oauthApi}/callback?state=${'x'.repeat(43)}&code=%22%3Cexample%3E`
	);
	assert.equal(callback.status, 200);
	assert.equal(callback.headers.get('cache-control'), 'no-store');
	const callbackHtml = await callback.text();
	assert.match(callbackHtml, /section=mcp-gateway#gatewayOAuth=1/);
	assert.doesNotMatch(callbackHtml, /<example>/);
	assert.equal(
		(
			await fetch(oauthApi, {
				method: 'POST',
				headers: { Origin: origin, 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'start', id: 'fixture' })
			})
		).status,
		401
	);

	assert.equal((await fetch(api)).status, 401);
	const login = await fetch(origin + '/login', {
		method: 'POST',
		headers: { Origin: origin, Accept: 'text/html' },
		body: new URLSearchParams({ password }),
		redirect: 'manual'
	});
	const cookie = login.headers.get('set-cookie');
	assert.ok(cookie, 'fixture sign-in did not issue a session');
	const Cookie = cookie.split(';', 1)[0];
	const list = await fetch(api, { headers: { Cookie } });
	const empty = await list.json();
	assert.equal(empty.editable, true);
	assert.deepEqual(empty.connections, []);
	const add = (body, site = origin) =>
		fetch(api, {
			method: 'PATCH',
			headers: { Cookie, Origin: site, 'Content-Type': 'application/json' },
			body: JSON.stringify({ action: 'add', revision: empty.revision, ...body })
		});
	const connection = { id: 'fixture', url: upstream.url, auth: 'none' };
	assert.equal((await add(connection, 'https://untrusted.invalid')).status, 403);
	assert.equal((await add({ ...connection, url: 'file:///tmp/server' })).status, 400);
	assert.equal(
		(await add({ ...connection, url: 'https://user:pass@example.invalid/mcp' })).status,
		400
	);
	assert.equal((await add({ ...connection, auth: 'bearer' })).status, 400);
	assert.equal((await add({ ...connection, token: 'not-accepted' })).status, 400);
	assert.equal((await add({ ...connection, enabled: true })).status, 400);
	assert.equal(upstream.requests.length, 0);
	const created = await add(connection);
	assert.equal(created.status, 200);
	const initial = await created.json();
	assert.deepEqual(initial.connections, [
		{ id: 'fixture', enabled: false, audiences: [], allowed: [] }
	]);
	assert.equal(upstream.requests.length, 0);
	assert.equal((await stat(manifest)).mode & 0o777, 0o600);
	assert.equal((await add({ ...connection, revision: initial.revision })).status, 409);

	/** Post one probe to the fixture dashboard. */
	const post = (value, site = origin) =>
		fetch(api, {
			method: 'POST',
			headers: { Cookie, Origin: site, 'Content-Type': 'application/json' },
			body: JSON.stringify(value)
		});
	assert.equal((await post({ id: 'fixture' }, 'https://untrusted.invalid')).status, 403);
	assert.equal((await post({ id: 'fixture', url: 'http://example.invalid' })).status, 400);
	assert.equal((await post({ id: 'missing' })).status, 404);
	const probed = await post({ id: 'fixture' });
	assert.equal(probed.status, 200);
	assert.deepEqual(await probed.json(), { tools: ['getStatus'] });
	assert.deepEqual(upstream.toolCalls, []);
	/** Apply an edit through the authenticated browser route, not through MCP. */
	const patch = (value, site = origin) =>
		fetch(api, {
			method: 'PATCH',
			headers: { Cookie, Origin: site, 'Content-Type': 'application/json' },
			body: JSON.stringify(value)
		});
	/** Read or call a tool on the original running MCP listener. */
	const rpc = async (method, params) => {
		const result = await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
		});
		assert.equal(result.status, 200);
		return result.json();
	};
	const named = async () =>
		(await rpc('tools/list')).result.tools.some(({ name }) => name === 'fixture__getStatus');
	const edit = {
		...initial.connections[0],
		revision: initial.revision,
		enabled: true,
		audiences: ['remote'],
		allowed: ['getStatus'],
		confirmRemote: false
	};
	assert.equal(await named(), false);
	assert.equal((await patch(edit, 'https://untrusted.invalid')).status, 403);
	assert.equal((await patch({ ...edit, url: 'http://example.invalid' })).status, 400);
	assert.equal((await patch(edit)).status, 422);
	assert.equal((await patch({ ...edit, confirmRemote: true, allowed: ['unknown'] })).status, 422);
	assert.equal(await named(), false);
	const saved = await patch({ ...edit, confirmRemote: true });
	assert.equal(saved.status, 200);
	const current = await saved.json();
	assert.equal(await named(), true);
	assert.equal(
		(await rpc('tools/call', { name: 'fixture__getStatus', arguments: {} })).result.content[0].text,
		'ready'
	);
	assert.deepEqual(upstream.toolCalls, ['getStatus']);
	const [persisted] = JSON.parse(await readFile(manifest, 'utf8'));
	assert.equal(persisted.url, upstream.url);
	assert.deepEqual(persisted.allowed, ['getStatus']);
	assert.equal((await stat(manifest)).mode & 0o777, 0o600);
	assert.equal((await patch({ ...edit, confirmRemote: true })).status, 409);
	const changed = await patch({
		action: 'edit',
		id: 'fixture',
		revision: current.revision,
		url: 'https://replacement.example.invalid/mcp',
		auth: 'none'
	});
	assert.equal(changed.status, 200);
	const changedView = await changed.json();
	assert.deepEqual(
		changedView.connections.find(({ id }) => id === 'fixture'),
		{ id: 'fixture', enabled: false, audiences: [], allowed: [] }
	);
	assert.equal(await named(), false);
	const restored = await patch({
		action: 'edit',
		id: 'fixture',
		revision: changedView.revision,
		url: upstream.url,
		auth: 'none'
	});
	assert.equal(restored.status, 200);
	const reenabled = await patch({
		...edit,
		revision: (await restored.json()).revision,
		confirmRemote: true
	});
	assert.equal(reenabled.status, 200);
	let reenabledRevision = (await reenabled.json()).revision;

	// Removal unpublishes the tools at once and is revision-checked like every other edit.
	assert.equal(await named(), true);
	const removal = { action: 'remove', id: 'fixture', revision: reenabledRevision };
	assert.equal((await patch(removal, 'https://untrusted.invalid')).status, 403);
	assert.equal((await patch({ ...removal, url: upstream.url })).status, 400);
	assert.equal((await patch({ ...removal, id: 'missing' })).status, 404);
	assert.equal((await patch({ ...removal, revision: initial.revision })).status, 409);
	assert.equal(await named(), true);
	const removed = await patch(removal);
	assert.equal(removed.status, 200);
	const removedView = await removed.json();
	assert.deepEqual(removedView.connections, []);
	assert.equal(await named(), false);
	assert.ok((await rpc('tools/call', { name: 'fixture__getStatus', arguments: {} })).error);
	assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), []);
	assert.deepEqual(upstream.toolCalls, ['getStatus']);
	// Add the connection again for the revocation checks below.
	const readded = await add({ ...connection, revision: removedView.revision });
	assert.equal(readded.status, 200);
	const republished = await patch({
		...edit,
		revision: (await readded.json()).revision,
		confirmRemote: true
	});
	assert.equal(republished.status, 200);
	assert.equal(await named(), true);
	reenabledRevision = (await republished.json()).revision;

	upstream.offline();
	const revoked = await patch({ ...edit, revision: reenabledRevision, audiences: [] });
	assert.equal(revoked.status, 200);
	assert.equal(await named(), false);
	assert.ok((await rpc('tools/call', { name: 'fixture__getStatus' })).error);
	let revision = (await revoked.json()).revision;
	const credentials = [
		{ id: 'bearer', auth: 'bearer', credential: 'fixture-token-not-production' },
		{ id: 'basic', auth: 'basic', username: 'fixture-reader', credential: 'fixture password ' }
	];
	const beforeCredentials = upstream.requests.length;
	for (const details of credentials) {
		const created = await add({ ...details, revision, url: 'https://fixture.example.invalid/mcp' });
		assert.equal(created.status, 200);
		const text = await created.text();
		assert.ok(!text.includes(details.credential));
		const view = JSON.parse(text);
		assert.deepEqual(
			view.connections.find(({ id }) => id === details.id),
			{
				id: details.id,
				enabled: false,
				audiences: [],
				allowed: []
			}
		);
		revision = view.revision;
		const secret = join(home, `mcp-upstream-${details.id}.credential`);
		assert.equal((await stat(secret)).mode & 0o777, 0o600);
		assert.equal(await readFile(secret, 'utf8'), details.credential);
		assert.ok(!(await readFile(manifest, 'utf8')).includes(details.credential));
		assert.ok(
			!(await (await fetch(api, { headers: { Cookie } })).text()).includes(details.credential)
		);
	}
	const detailsUrl = `${api}?edit=basic`;
	assert.equal((await fetch(detailsUrl)).status, 401);
	const detailsResponse = await fetch(detailsUrl, { headers: { Cookie } });
	assert.equal(detailsResponse.status, 200);
	const details = await detailsResponse.json();
	assert.deepEqual(details, {
		auth: 'basic',
		username: 'fixture-reader',
		url: 'https://fixture.example.invalid/mcp',
		revision
	});
	const rotate = { action: 'edit', id: 'basic', ...details, credential: 'new fixture password ' };
	assert.equal((await patch(rotate, 'https://untrusted.invalid')).status, 403);
	const rotated = await patch(rotate);
	assert.equal(rotated.status, 200);
	const rotationText = await rotated.text();
	assert.ok(!rotationText.includes(rotate.credential));
	assert.equal((await patch(rotate)).status, 409);
	revision = JSON.parse(rotationText).revision;
	const rotatedRow = JSON.parse(await readFile(manifest, 'utf8')).find(({ id }) => id === 'basic');
	assert.match(rotatedRow.credentialVersion, /^[a-f0-9]{32}$/);
	const rotatedPath = join(home, `mcp-upstream-basic-${rotatedRow.credentialVersion}.credential`);
	assert.equal(await readFile(rotatedPath, 'utf8'), rotate.credential);
	assert.equal((await stat(rotatedPath)).mode & 0o777, 0o600);
	await assert.rejects(readFile(join(home, 'mcp-upstream-basic.credential')), { code: 'ENOENT' });
	assert.equal(
		(
			await patch({
				...rotate,
				revision,
				url: 'https://changed.example.invalid/mcp',
				credential: undefined
			})
		).status,
		400
	);

	assert.equal(
		(
			await add({
				id: 'insecure',
				revision,
				url: upstream.url,
				auth: 'basic',
				username: 'reader',
				credential: 'fixture'
			})
		).status,
		400
	);
	assert.equal(upstream.requests.length, beforeCredentials);
	const oauth = await add({
		id: 'oauth-fixture',
		auth: 'oauth',
		revision,
		url: 'https://mcp.example.invalid/mcp',
		oauth: { issuer: 'https://issuer.example.invalid', clientId: 'public-test' }
	});
	assert.equal(oauth.status, 200);
	assert.deepEqual(
		(await oauth.json()).connections.find(({ id }) => id === 'oauth-fixture'),
		{
			id: 'oauth-fixture',
			enabled: false,
			audiences: [],
			allowed: [],
			usesOAuth: true
		}
	);
	const rejected = await fetch(oauthApi, {
		method: 'POST',
		headers: { Cookie, Origin: origin, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			action: 'finish',
			id: 'oauth-fixture',
			state: 'x'.repeat(43),
			code: 'invalid'
		})
	});
	assert.equal(rejected.status, 422);

	// Removal deletes the credentials that Settings wrote and keeps host-supplied token files.
	const hostToken = join(home, 'mcp-upstream-bearer.token');
	await writeFile(hostToken, 'host-token-not-production', { mode: 0o600 });
	let view = await (await fetch(api, { headers: { Cookie } })).json();
	for (const id of ['basic', 'bearer', 'oauth-fixture']) {
		const response = await patch({ action: 'remove', id, revision: view.revision });
		assert.equal(response.status, 200);
		view = await response.json();
		assert.ok(!view.connections.some((row) => row.id === id));
	}
	await assert.rejects(readFile(rotatedPath), { code: 'ENOENT' });
	await assert.rejects(readFile(join(home, 'mcp-upstream-bearer.credential')), {
		code: 'ENOENT'
	});
	assert.equal(await readFile(hostToken, 'utf8'), 'host-token-not-production');
	assert.deepEqual(
		JSON.parse(await readFile(manifest, 'utf8')).map(({ id }) => id),
		['fixture']
	);
});
