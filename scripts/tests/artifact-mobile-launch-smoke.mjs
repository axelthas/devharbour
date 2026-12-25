/** Test compiled mobile launch routes and the private gateway over disposable HTTPS.
 * Run after npm run build && npm run build:server.
 * Optional: METAR_STATE_FILE=/path/to/copied/webapp.json METAR_HOST=node.tailnet.ts.net
 * connects to the real METAR runners by their verified Docker identities. It does not write their state.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import { createServer as createTls } from 'node:https';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices, expect } from '@playwright/test';
import { isCookieHeaderAuthenticated } from '../../build/lib/server/auth.js';
import { allocateServePort } from '../../build/lib/server/tailscaleServe.js';
import { startTailscaleServices } from '../../build/lib/server/tailscaleServiceRuntime.js';
import {
	artifactUpstreamHeaders,
	closeArtifactBridges,
	inspectArtifactBridge
} from '../../build/lib/server/artifacts/bridge.js';

const live = Boolean(process.env.METAR_STATE_FILE);
const host = process.env.METAR_HOST ?? 'mobile-launch.example.ts.net';
const password = randomUUID();
const runnerIds = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(64));
const selectedCommit = '2'.repeat(40);
const oldCommit = '3'.repeat(40);

/** Start an isolated listener and register cleanup. */
async function listen(server, cleanups, port = 0) {
	await new Promise((resolve, reject) => {
		server.once('error', reject).listen(port, '127.0.0.1', resolve);
	});
	cleanups.push(
		() =>
			new Promise((resolve) => {
				server.close(resolve);
				server.closeAllConnections();
			})
	);
	return server.address().port;
}

/** Simulate the Tailscale TLS reverse proxy while preserving the real browser origin. */
function forward(port, req, res) {
	const peer = request(
		{ hostname: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers },
		(upstream) => {
			res.writeHead(upstream.statusCode, upstream.headers);
			upstream.pipe(res);
		}
	);
	peer.on('error', () => res.writeHead(502).end());
	res.on('close', () => peer.destroy());
	req.pipe(peer);
}

/** Reserve contiguous HTTPS origins without touching the actual Tailscale daemon. */
async function appListeners(tls, cleanups, proxy) {
	for (let i = 0; i < 12; i++) {
		const first = 20000 + Math.floor(Math.random() * 20000);
		const batch = [];
		try {
			for (let offset = 0; offset < 6; offset++)
				await listen(createTls(tls, proxy), batch, first + offset);
			cleanups.push(...batch);
			return first;
		} catch {
			for (const close of batch.reverse()) await close();
		}
	}
	throw new Error('No isolated HTTPS ports available');
}

/** Seed the portable fixture, or copy only the test inputs for the live case. */
async function seed(directory) {
	const root = join(directory, 'artifacts');
	const state = live
		? JSON.parse(await readFile(process.env.METAR_STATE_FILE, 'utf8'))
		: {
				id: '1'.repeat(64),
				commit: selectedCommit,
				name: 'Weather fixture',
				created: Date.now(),
				bindings: [],
				manifest: { kind: 'webapp', templateVersion: 1, needs: [] },
				branches: {
					'working-copy': { active: true, container: runnerIds[1], base: selectedCommit }
				},
				versions: [oldCommit],
				installedVersions: { v1: oldCommit, v2: selectedCommit },
				running: { id: runnerIds[0], build: {} },
				runners: { [oldCommit]: { id: runnerIds[2], build: {} } }
			};
	const file = join(root, state.id, 'webapp.json');
	await mkdir(join(root, state.id), { recursive: true });
	await writeFile(file, JSON.stringify(state));
	return { root, state, file };
}

/** Return a fixture representing the actual app-owned HTML and root resources. */
async function fixtureRunner(label, cleanups) {
	const icon = await readFile('static/apple-touch-icon.png');
	return listen(
		createServer((req, res) => {
			assert.ok(!req.headers.cookie?.includes('devcontainer-dashboard-session='));
			if (req.url === '/manifest.webmanifest') {
				res.writeHead(200, { 'content-type': 'application/manifest+json' }).end(
					JSON.stringify({
						id: '/',
						start_url: '/',
						scope: '/',
						display: 'standalone',
						name: 'Weather fixture',
						icons: [{ src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }]
					})
				);
			} else if (req.url === '/apple-touch-icon.png') {
				res.writeHead(200, { 'content-type': 'image/png' }).end(icon);
			} else {
				res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html><head>
				<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
				<meta name="theme-color" content="#0b1220"><title>App document</title>
				<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
				<link rel="apple-touch-icon" href="/apple-touch-icon.png"></head>
				<body style="background-color:#0b1220;color:white"><main style="min-height:200vh"><h1>${label}</h1></main></body></html>`);
			}
		}),
		cleanups
	);
}

/** Verify clipboard writes without changing tabs and return the copied private URL. */
async function copy(page, origin, appName, label) {
	await page.goto(`${origin}/mobile/artifacts`);
	await page.locator('summary').filter({ hasText: appName }).click();
	const opened = page.context().pages().length;
	await page.getByRole('button', { name: `${label} for ${appName}`, exact: true }).click();
	await expect(page.getByText(/Link copied|Branch link copied/i)).toBeVisible();
	assert.equal(page.context().pages().length, opened);
	assert.equal(new URL(page.url()).origin, origin);
	return page.evaluate(() => navigator.clipboard.readText());
}

/** Confirm each navigation reaches app HTML in the tab, not an operator wrapper. */
async function assertDocument(page, marker) {
	assert.equal(await page.evaluate(() => window === window.top), true);
	await expect(page.locator('iframe')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Artifact controls' })).toHaveCount(0);
	if (marker) await expect(page.getByText('WORKING COPY', { exact: false })).toBeVisible();
	else await expect(page.getByText('WORKING COPY', { exact: false })).toHaveCount(0);
}

/** Start only disposable listeners, test both identities, then remove fixture files. */
async function main() {
	const directory = await mkdtemp(join(tmpdir(), 'devharbour-mobile-launch-'));
	const cleanups = [];
	let gateway;
	let browser;
	let page;
	try {
		const { root, state } = await seed(directory);
		const cert = join(directory, 'cert.pem');
		const key = join(directory, 'key.pem');
		execFileSync(
			'openssl',
			[
				'req',
				'-x509',
				'-newkey',
				'rsa:2048',
				'-noenc',
				'-days',
				'1',
				'-subj',
				`/CN=${host}`,
				'-keyout',
				key,
				'-out',
				cert
			],
			{ stdio: 'ignore' }
		);
		const tls = { cert: await readFile(cert), key: await readFile(key) };
		let handler;
		const dashboardPort = await listen(
			createTls(tls, (req, res) => handler(req, res)),
			cleanups
		);
		const origin = `https://${host}:${dashboardPort}`;
		Object.assign(process.env, {
			ORIGIN: origin,
			DASHBOARD_PASSWORD: password,
			DASHBOARD_ARTIFACT_ROOT: root,
			TAILSCALE_SOCKET: '/fixture/unused.sock'
		});
		({ handler } = await import('../../build/handler.js'));
		const { resolveWebAppLaunchRunner } =
			await import('../../build/lib/server/artifacts/webapps.js');
		let config = {};
		const client = {
			get: async () => ({ config: structuredClone(config), etag: '' }),
			update: async (merge) => {
				config = (await merge(structuredClone(config))) ?? config;
				return config;
			}
		};
		const first = await appListeners(tls, cleanups, (req, res) => {
			const target = config.Web?.[req.headers.host]?.Handlers['/']?.Proxy;
			if (!target) return res.writeHead(404).end();
			forward(Number(new URL(target).port), req, res);
		});
		const temporary = createServer();
		const gatewayPort = await listen(temporary, []);
		await new Promise((resolve) => temporary.close(resolve));
		const labels = ['Selected release', 'WORKING COPY', 'Pinned version v1', 'Replacement release'];
		const ports = live
			? []
			: await Promise.all(labels.map((label) => fixtureRunner(label, cleanups)));
		let current = runnerIds[0];
		let working = runnerIds[1];
		gateway = await startTailscaleServices({
			settings: {
				origin,
				hostname: host,
				stateFile: join(directory, 'state.json'),
				socket: '/fixture/unused.sock',
				first,
				last: first + 1,
				appRange: { first: first + 2, last: first + 5 },
				listenPort: gatewayPort
			},
			allocate: allocateServePort,
			client,
			ports: { 13338: 'http' },
			authenticated: isCookieHeaderAuthenticated,
			inspect: async (id) =>
				live
					? inspectArtifactBridge(id)
					: {
							Id: id,
							State: { Running: true },
							NetworkSettings: {
								Ports: {
									'13338/tcp': [
										{ HostIp: '127.0.0.1', HostPort: `${ports[runnerIds.indexOf(id)]}` }
									]
								}
							}
						},
			resolveArtifact: live
				? resolveWebAppLaunchRunner
				: async (_id, launch) =>
						launch.kind === 'branch' ? working : launch.kind === 'version' ? runnerIds[2] : current,
			upstreamHeaders: artifactUpstreamHeaders
		});
		browser = await chromium.launch({
			args: [`--host-resolver-rules=MAP ${host} 127.0.0.1`, '--no-proxy-server']
		});
		const context = await browser.newContext({
			...devices['iPhone 13'],
			ignoreHTTPSErrors: true,
			permissions: ['clipboard-read', 'clipboard-write']
		});
		page = await context.newPage();
		page.setDefaultTimeout(10_000);
		const library = `${origin}/mobile/artifacts`;
		await page.goto(library);
		await page.locator('input[name=password]').fill(password);
		await page.getByRole('button', { name: 'Sign in' }).click();
		await expect(page).toHaveURL(library);
		const release = await copy(page, origin, state.name, 'Copy app link');
		const branch = await copy(page, origin, state.name, 'Copy working-copy link');
		assert.notEqual(new URL(release).origin, new URL(branch).origin);
		for (const [url, marked] of [
			[branch, true],
			[release, false]
		]) {
			await page.goto(url);
			await assertDocument(page, marked);
			assert.equal(page.url(), url);
		}
		await page.goto(library);
		await page.getByRole('link', { name: `Open ${state.name}`, exact: true }).click();
		await expect(page).toHaveURL(release);
		await assertDocument(page, false);
		const releaseHeading = await page.getByRole('heading', { level: 1 }).first().innerText();
		await page.goto(library);
		await page.locator('summary').filter({ hasText: state.name }).click();
		await page.getByRole('link', { name: 'Open working-copy', exact: true }).click();
		await expect(page).toHaveURL(branch);
		await assertDocument(page, true);
		await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0b1220');
		await expect(page.locator('meta[name="viewport"]')).toHaveCount(1);
		const manifest = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
		assert.equal(manifest.display, 'standalone');
		assert.equal(manifest.start_url, '/');
		assert.equal(
			await page.evaluate(async (icon) => (await fetch(icon)).status, manifest.icons[0].src),
			200
		);
		const signedOut = await browser.newContext({ ignoreHTTPSErrors: true });
		const privatePage = await signedOut.newPage();
		await privatePage.goto(branch);
		await expect(privatePage.getByRole('heading', { name: 'Sign in to DevHarbour' })).toBeVisible();
		await expect(privatePage.locator('iframe')).toHaveCount(0);
		await signedOut.close();
		if (live) {
			const desktop = await browser.newContext({
				ignoreHTTPSErrors: true,
				storageState: await context.storageState()
			});
			const canvas = await desktop.newPage();
			await canvas.goto(`${origin}/apps/devharbour/artifacts?app=${state.id}`);
			await expect(canvas.locator('iframe').filter({ visible: true }).first()).toBeVisible();
			await expect(
				canvas
					.frameLocator(`iframe[title="${state.name}"]`)
					.first()
					.frameLocator('iframe[title="Container service"]')
					.getByRole('heading', { name: releaseHeading, exact: true })
			).toBeVisible();
			await desktop.close();
		} else {
			await page.goto(library);
			await page.locator('summary').filter({ hasText: state.name }).click();
			await page.getByRole('link', { name: 'Open v1', exact: true }).click();
			await expect(page.getByRole('heading', { name: labels[2] })).toBeVisible();
			current = runnerIds[3];
			await page.goto(release);
			await expect(page.getByRole('heading', { name: labels[3] })).toBeVisible();
			assert.equal(page.url(), release);
			working = undefined;
			await page.goto(branch);
			await expect(page.getByText('Branch: working-copy')).toBeVisible();
			await expect(page.getByRole('button', { name: 'Start runner' })).toBeVisible();
			await expect(page.locator('iframe')).toHaveCount(0);
		}
		if (live) console.log(`Installed release heading: ${releaseHeading}`);
		console.log(
			`Mobile HTTPS launch browser smoke passed (${live ? 'live METAR runners' : 'disposable runners'}).`
		);
	} catch (cause) {
		if (page)
			console.error(
				page.url(),
				(
					await page
						.locator('body')
						.innerText()
						.catch(() => '')
				).slice(0, 1500)
			);
		throw cause;
	} finally {
		await browser?.close();
		await gateway?.close();
		await closeArtifactBridges();
		for (const close of cleanups.reverse()) await close();
		await rm(directory, { recursive: true, force: true });
	}
}

await main();
