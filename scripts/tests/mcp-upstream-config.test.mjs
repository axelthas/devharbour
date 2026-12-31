/** Run after npm run build and npm run build:server. Only temporary files and loopback sockets are used. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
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
	const server = createServer(async (request, response) => {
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
	return { url: `http://127.0.0.1:${server.address().port}/mcp`, toolCalls };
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

test('built Settings requires a human session and an existing connection ID', async (t) => {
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
	await writeFile(manifest, JSON.stringify([{ id: 'fixture', url: upstream.url }]), {
		mode: 0o600
	});
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const server = spawn(process.execPath, ['build/index.js'], {
		env: {
			PATH: process.env.PATH,
			HOME: home,
			HOST: '127.0.0.1',
			PORT: String(port),
			ORIGIN: origin,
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
	assert.deepEqual(await list.json(), [
		{ id: 'fixture', enabled: false, audiences: [], allowed: [] }
	]);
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
});
