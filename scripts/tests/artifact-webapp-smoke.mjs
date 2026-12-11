/** Exercise the compiled dashboard and runner on disposable local state, not a live install. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Reserve a candidate loopback port without using another dashboard's port. */
async function portForTest() {
	const reservation = createServer().listen(0, '127.0.0.1');
	await once(reservation, 'listening');
	const { port } = reservation.address();
	await new Promise((done) => reservation.close(done));
	return port;
}

/** Send a local request to a synthetic localhost subdomain without relying on OS DNS. */
function localApp(url, headers = {}) {
	return new Promise((done, reject) => {
		const req = request(
			{
				host: '127.0.0.1',
				port: url.port,
				path: url.pathname + url.search,
				headers: { host: url.host, ...headers }
			},
			(response) => {
				let body = '';
				response.setEncoding('utf8');
				response.on('data', (chunk) => (body += chunk));
				response.on('end', () =>
					done({ status: response.statusCode, headers: response.headers, body })
				);
			}
		);
		req.on('error', reject);
		req.setTimeout(5000, () => req.destroy(new Error('Local app response timed out.')));
		req.end();
	});
}

/** Wait for the compiled dashboard's health check. */
async function ready(base, child) {
	for (let attempt = 0; attempt < 80; attempt++) {
		assert.equal(child.exitCode, null, 'compiled server exited before readiness');
		const result = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(750) }).catch(
			() => null
		);
		if (result?.ok) return;
		await sleep(100);
	}
	throw new Error('Dashboard did not become ready.');
}

/** Exercise real form actions, the one-use handoff, and Page rendering. */
async function main() {
	const temp = await mkdtemp(join(tmpdir(), 'devharbour-artifact-webapp-'));
	const agentPath = join(temp, 'agent');
	const pagePath = join(agentPath, randomUUID(), 'artifacts', 'smoke');
	await mkdir(pagePath, { recursive: true });
	await writeFile(join(pagePath, 'index.html'), '<p>Smoke Page</p>');
	const port = await portForTest();
	const base = `http://127.0.0.1:${port}`;
	const path = '/apps/devharbour/artifacts';
	const password = randomUUID();
	const child = spawn(process.execPath, ['build/server.js'], {
		env: {
			PATH: process.env.PATH,
			HOME: temp,
			TMPDIR: temp,
			PORT: String(port),
			DASHBOARD_PASSWORD: password,
			WORKSPACE_ROOT: temp,
			LOCAL_SERVICE_DOCK: '1',
			DASHBOARD_AGENT_ROOT: agentPath,
			DASHBOARD_ARTIFACT_ROOT: join(temp, 'artifacts'),
			DEVHARBOUR_APP_TEMPLATE: resolve('integrations/artifact-runner/template'),
			DEVHARBOUR_APP_RUNNER_IMAGE:
				process.env.DEVHARBOUR_ARTIFACT_TEST_IMAGE ?? 'devharbour/app-runner:template-v1'
		},
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let logs = '';
	child.stdout.on('data', (chunk) => (logs += chunk));
	child.stderr.on('data', (chunk) => (logs += chunk));
	let app;
	let cookie;
	try {
		await ready(base, child);
		const unauthenticated = await fetch(`${base}/api/artifacts/${'a'.repeat(64)}/frame`);
		assert.equal(unauthenticated.status, 401);
		const session = await fetch(`${base}/login`, {
			method: 'POST',
			headers: { accept: 'text/html', origin: base },
			body: new URLSearchParams({ password, next: path }),
			redirect: 'manual'
		});
		assert.equal(session.status, 303);
		cookie = session.headers.getSetCookie()[0].split(';')[0];
		const library = await fetch(`${base}${path}`, { headers: { cookie } });
		const html = await library.text();
		assert.equal(library.status, 200, html.slice(0, 400));
		assert.match(html, /New web app/);
		const id = /\?page=([a-f0-9]{64})/.exec(html)?.[1];
		assert.ok(id, 'legacy Page was imported');
		const page = await fetch(`${base}${path}?page=${id}`, { headers: { cookie } });
		assert.match(await page.text(), /sandbox="allow-scripts"/);
		const created = await fetch(`${base}${path}?/create`, {
			method: 'POST',
			headers: { accept: 'text/html', origin: base, cookie },
			body: new URLSearchParams({ name: 'Smoke app' }),
			redirect: 'manual'
		});
		assert.equal(created.status, 303, (await created.text()).slice(0, 400));
		app = new URL(created.headers.get('location'), base).searchParams.get('app');
		const started = await fetch(`${base}${path}?/start&app=${app}`, {
			method: 'POST',
			headers: { accept: 'text/html', origin: base, cookie },
			body: new URLSearchParams({ id: app }),
			redirect: 'manual'
		});
		assert.equal(started.status, 303, (await started.text()).slice(0, 400));
		const frame = await fetch(`${base}/api/artifacts/${app}/frame`, { headers: { cookie } });
		assert.equal(frame.status, 200);
		const handoff = new URL(/<iframe src="([^"]+)"/.exec(await frame.text())[1]);
		assert.notEqual(handoff.origin, base);
		assert.match(handoff.hostname, /\.localhost$/);
		assert.equal((await localApp(new URL('/', handoff))).status, 403);
		const bootstrap = await localApp(handoff, { 'sec-fetch-dest': 'iframe' });
		assert.equal(bootstrap.status, 200);
		const appCookie = bootstrap.headers['set-cookie'][0].split(';')[0];
		const running = await localApp(new URL('/', handoff), {
			cookie: appCookie,
			'sec-fetch-site': 'same-origin'
		});
		assert.equal(running.status, 200);
		assert.match(running.body, /Your app is running/);
		console.log(
			'Artifacts smoke: imported a Page, created a web app, built it, and served it on an authenticated isolated origin.'
		);
	} catch (cause) {
		console.error(logs.slice(-6000));
		throw cause;
	} finally {
		try {
			if (app && cookie) {
				const stopped = await fetch(`${base}${path}?/stop&app=${app}`, {
					method: 'POST',
					headers: { accept: 'text/html', origin: base, cookie },
					body: new URLSearchParams({ id: app }),
					redirect: 'manual'
				});
				assert.equal(stopped.status, 303);
			}
		} finally {
			if (child.exitCode === null && !child.signalCode) {
				const exited = once(child, 'exit');
				child.kill();
				await exited;
			}
			await rm(temp, { recursive: true, force: true });
		}
	}
}

await main();
