/** Exercise the inbox scripts in an isolated temporary home, without Docker or a live grant. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex, Readable } from 'node:stream';
import docker from '../../build/lib/server/docker.js';
import { storeContainerUpload, uploadName } from '../../build/lib/server/containerUpload.js';
import { UploadTickets } from '../../build/lib/server/brain/uploads.js';
import { dashboardUpload } from '../../build/lib/server/containerUploadHttp.js';
import { createBrainServer } from '../../build/lib/server/brain/gateway.js';
import { createSession, AUTH_COOKIE_NAME } from '../../build/lib/server/auth.js';
import { browserAuthTokens } from '../../build/lib/server/brain/browser.js';
import { brainState } from '../../build/lib/server/brain/state.js';

const home = await mkdtemp(join(tmpdir(), 'devharbour-inbox-test-'));
after(() => rm(home, { recursive: true, force: true }));
const target = { containerId: '1234567890ab', startedAt: 'start' };
const inspect = async () => ({
	Id: target.containerId,
	Config: { Labels: {}, User: '' },
	State: { Running: true, StartedAt: target.startedAt }
});
docker.getContainer = () => ({
	inspect,
	async exec(options) {
		let exit;
		return {
			async start() {
				const child = spawn(options.Cmd[0], options.Cmd.slice(1), {
					env: { ...process.env, HOME: home },
					stdio: ['pipe', 'pipe', 'ignore']
				});
				exit = new Promise((resolve) => child.once('close', resolve));
				return options.AttachStdin
					? Duplex.from({ readable: child.stdout, writable: child.stdin })
					: child.stdout;
			},
			async inspect() {
				return { ExitCode: await exit };
			}
		};
	}
});
docker.modem.demuxStream = (input, output) => input.on('data', (chunk) => output.write(chunk));

const bytes = Buffer.from([0, 255, 10, 13, 0, 1]);
const source = () => Readable.from([bytes]);
const check = async () => {};

test('writes exact bytes and never replaces an existing file', async () => {
	const first = await storeContainerUpload(target, source(), 'fixture.bin', bytes.length, check);
	const second = await storeContainerUpload(target, source(), 'fixture.bin', bytes.length, check);
	assert.equal(second.name, 'fixture-2.bin');
	assert.deepEqual(await readFile(first.path), bytes);
	assert.deepEqual(await readFile(second.path), bytes);
});

test('rejects an incomplete body and does not publish on revoked access', async () => {
	await assert.rejects(
		storeContainerUpload(target, source(), 'short.bin', bytes.length + 1, check),
		/not received in full/
	);
	let checks = 0;
	await assert.rejects(
		storeContainerUpload(target, source(), 'revoked.bin', bytes.length, async () => {
			if (++checks === 3) throw new Error('Grant revoked');
		}),
		/Grant revoked/
	);
	const day = new Date().toISOString().slice(0, 10);
	assert.deepEqual((await readdir(join(home, '.devharbour', 'inbox', day))).sort(), [
		'fixture-2.bin',
		'fixture.bin'
	]);
	assert.throws(() => uploadName('../file'), /valid filename/);
});

test('manual and automatic grants issue the same one-shot upload contract', async () => {
	const tickets = new UploadTickets();
	for (const automatic of [false, true]) {
		const grant = {
			...target,
			id: `grant-${automatic}`,
			kind: 'service',
			automatic,
			expiresAt: Date.now() + 10000
		};
		const ticket = tickets.issue(grant, 'test.bin', bytes.length);
		const key = ticket.path.split('/').pop();
		// An absent grant cannot be redeemed; denied redemption still consumes the ticket.
		brainState.grants.delete(grant.id);
		await assert.rejects(
			tickets.redeem(key, { headers: {} }, new AbortController().signal),
			/Unknown or expired/
		);
		await assert.rejects(
			tickets.redeem(key, { headers: {} }, new AbortController().signal),
			/link unavailable/
		);
	}
});

/** Use a disposable loopback listener and close every test connection. */
async function withListener(server, run) {
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	try {
		await run(`http://127.0.0.1:${server.address().port}`);
	} finally {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	}
}

test('dashboard upload needs a same-origin operator session, not a Brain grant', async () => {
	process.env.DASHBOARD_PASSWORD = 'local-test-only';
	const token = createSession();
	const browserToken = createSession();
	browserAuthTokens.add(browserToken);
	await withListener(
		createServer((req, res) => dashboardUpload(req, res, target.containerId)),
		async (base) => {
			process.env.ORIGIN = base;
			const post = (origin, session) =>
				fetch(base, {
					method: 'POST',
					body: bytes,
					headers: {
						origin,
						cookie: `${AUTH_COOKIE_NAME}=${session}`,
						'content-type': 'application/octet-stream',
						'x-devharbour-filename': 'operator.bin'
					}
				});
			assert.equal((await post('https://other.invalid', token)).status, 403);
			assert.equal((await post(base, 'unknown')).status, 401);
			assert.equal((await post(base, browserToken)).status, 403);
			const response = await post(base, token);
			assert.equal(response.status, 201, await response.clone().text());
			assert.deepEqual(await readFile((await response.json()).path), bytes);
		}
	);
});

test('MCP prepares and redeems one binary upload without an approval prompt', async () => {
	const grant = {
		...target,
		id: 'upload-grant',
		kind: 'service',
		containerName: 'fixture',
		expiresAt: Date.now() + 30_000
	};
	brainState.grants.set(grant.id, grant);
	const token = 'test-only-mcp-token-1234567890abcdef';
	await withListener(
		createBrainServer({ token, publicUrl: 'https://fixture.invalid/mcp', port: 0 }),
		async (base) => {
			const call = async (name, args) => {
				const response = await fetch(`${base}/mcp`, {
					method: 'POST',
					headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
					body: JSON.stringify({
						jsonrpc: '2.0',
						id: 1,
						method: 'tools/call',
						params: { name, arguments: args }
					})
				});
				return (await response.json()).result;
			};
			const { work_id } = (
				await call('set_session', { agent: 'fixture', goal: 'Test an inbox upload' })
			).structuredContent;
			const ready = await call('prepare_file_upload', {
				target_id: grant.id,
				filename: 'agent.bin',
				size_bytes: bytes.length,
				goal: 'Send the fixture',
				work_id
			});
			assert.equal(ready.isError, undefined, JSON.stringify(ready));
			const ticket = new URL(ready.structuredContent.upload_url);
			assert.equal(ticket.origin, 'https://fixture.invalid');
			const put = () =>
				fetch(base + ticket.pathname, {
					method: 'PUT',
					headers: { 'content-type': 'application/octet-stream' },
					body: bytes
				});
			const response = await put();
			assert.equal(response.status, 201, await response.clone().text());
			assert.deepEqual(await readFile((await response.json()).path), bytes);
			assert.equal((await put()).status, 404);
			assert.equal(JSON.stringify(brainState.audit).includes(ticket.pathname), false);
			process.env.BRAIN_AUTOGRANT = '1';
			const automatic = { ...grant, id: 'upload-autogrant', automatic: true };
			brainState.grants.set(automatic.id, automatic);
			const autoReady = await call('prepare_file_upload', {
				target_id: automatic.id,
				filename: 'autogrant.bin',
				size_bytes: bytes.length,
				goal: 'Send the automatic grant fixture',
				work_id
			});
			assert.equal(autoReady.isError, undefined, JSON.stringify(autoReady));
			const autoResponse = await fetch(
				base + new URL(autoReady.structuredContent.upload_url).pathname,
				{ method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: bytes }
			);
			assert.equal(autoResponse.status, 201, await autoResponse.clone().text());
			assert.deepEqual(await readFile((await autoResponse.json()).path), bytes);
		}
	);
});
