/** Verify the mobile viewer and app Home Screen launcher against a disposable compiled server. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';
import { createPageLibrary } from '../../build/lib/server/artifacts/pages.js';

const id = '1'.repeat(64);
const commit = '2'.repeat(40);
const launch = `/artifact-app/${id}/`;
const customId = '4'.repeat(64);
const icon = `${launch}icon.png`;
const manifest = `${launch}manifest.webmanifest`;
const password = randomUUID();

/** Reserve a loopback port for the fixture. */
async function localOrigin() {
	const socket = createServer().listen(0, '127.0.0.1');
	await once(socket, 'listening');
	const { port } = socket.address();
	await new Promise((done) => socket.close(done));
	return new URL(`http://127.0.0.1:${port}`);
}

/** Wait for the compiled server, without requiring Docker. */
async function ready(origin, server) {
	for (let attempt = 0; attempt < 100; attempt++) {
		assert.equal(server.exitCode, null);
		const response = await fetch(new URL('/healthz', origin)).catch(() => null);
		if (response?.ok) return;
		await sleep(100);
	}
	throw new Error('The compiled DevHarbour server did not start.');
}

/** Seed a selected release with a committed custom icon. */
async function customIconFixture(artifacts) {
	const root = join(artifacts, customId);
	const repo = join(root, 'repo.git');
	await mkdir(root, { recursive: true });
	const image = await readFile('static/apple-touch-icon.png');
	execFileSync('git', ['init', '--bare', '--quiet', '--template=', '--object-format=sha1', repo]);
	const git = (args, input) =>
		execFileSync('git', ['--git-dir', repo, ...args], { input, encoding: 'utf8' }).trim();
	const blob = git(['hash-object', '-w', '--stdin'], image);
	const colour = git(['hash-object', '-w', '--stdin'], '#0B1220\n');
	const tree = git(
		['mktree'],
		`100644 blob ${blob}\tapple-touch-icon.png\n100644 blob ${colour}\ttheme-color.txt\n`
	);
	const selected = git([
		'-c',
		'user.name=Fixture',
		'-c',
		'user.email=fixture@example.test',
		'commit-tree',
		tree,
		'-m',
		'Fixture icon'
	]);
	await writeFile(
		join(root, 'webapp.json'),
		JSON.stringify({
			id: customId,
			commit: selected,
			name: 'Custom icon fixture',
			bindings: [],
			manifest: { kind: 'webapp', templateVersion: 1, needs: [] }
		})
	);
}

/** Seed one stopped web app and one active Page, without starting a runner. */
async function fixtures(artifacts, sessions) {
	await mkdir(sessions);
	await customIconFixture(artifacts);
	await mkdir(join(artifacts, id), { recursive: true });
	await writeFile(
		join(artifacts, id, 'webapp.json'),
		JSON.stringify({
			id,
			commit,
			name: 'Weather fixture',
			bindings: [],
			manifest: { kind: 'webapp', templateVersion: 1, needs: [] }
		})
	);
	return await createPageLibrary(artifacts, sessions).create(
		'Viewport fixture',
		'<h1>Frame content</h1>'
	);
}

/** Check that the app's identity is private and login and start stay scoped to this app. */
async function checkLaunch(page, origin) {
	const rejected = await page.request.post(`${launch}?/start`, {
		headers: { Origin: origin.origin, Accept: 'application/json', 'x-sveltekit-action': 'true' },
		form: { commit },
		maxRedirects: 0
	});
	assert.equal((await rejected.json()).status, 401);
	assert.equal((await page.request.get(manifest, { maxRedirects: 0 })).status(), 303);
	assert.equal((await page.request.get(icon, { maxRedirects: 0 })).status(), 303);
	await page.goto(`${launch}?install=1`);
	await expect(page).toHaveTitle('Sign in to DevHarbour');
	await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
	await page.getByLabel('DevHarbour password').fill(password);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page).toHaveURL(new URL(`${launch}?install=1`, origin).href);
	await expect(page.getByRole('heading', { name: 'Weather fixture' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Add to Home Screen' })).toBeVisible();
	await expect(page.getByText('Open DevHarbour over HTTPS', { exact: false })).toBeVisible();
	await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', manifest);
	const response = await page.request.get(manifest);
	assert.equal(response.status(), 200);
	const app = await response.json();
	assert.deepEqual([app.id, app.start_url, app.scope], [launch, launch, launch]);
	assert.equal(app.name, 'Weather fixture');
	assert.equal(app.display, 'standalone');
	assert.deepEqual(app.icons, [{ src: icon, sizes: '180x180', type: 'image/png' }]);
	await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveJSProperty(
		'href',
		new URL(icon, origin).href
	);
	await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute(
		'content',
		'black-translucent'
	);
	const fallback = await page.request.get(icon);
	assert.equal(fallback.headers()['content-type'], 'image/png');
	assert.equal(fallback.headers()['cache-control'], 'private, no-store');
	const fallbackImage = await fallback.body();
	assert.equal(fallbackImage.readUInt32BE(16), 180);
	assert.equal(fallbackImage.readUInt32BE(20), 180);
	assert.deepEqual(
		await page.evaluate(async (path) => {
			const image = new Image();
			image.src = path;
			await image.decode();
			return [image.naturalWidth, image.naturalHeight];
		}, icon),
		[180, 180]
	);
	const custom = await page.request.get(`/artifact-app/${customId}/icon.png`);
	assert.equal(custom.status(), 200);
	assert.deepEqual(await custom.body(), await readFile('static/apple-touch-icon.png'));
	assert.notDeepEqual(fallbackImage, await custom.body());
	await page.getByRole('link', { name: 'Open app' }).click();
	await expect(page.getByRole('button', { name: 'Start app' })).toBeVisible();
	await expect(page.locator('iframe')).toHaveCount(0);
	const changed = await page.request.post(`${launch}?/start`, {
		headers: { Origin: origin.origin, Accept: 'application/json', 'x-sveltekit-action': 'true' },
		form: { commit: '3'.repeat(40) }
	});
	assert.equal((await changed.json()).status, 409);
	await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
	await page.goto(`${launch}?install=1`);
	await expect(page).toHaveURL(new URL(launch, origin).href);
	await expect(page.getByRole('button', { name: 'Start app' })).toBeVisible();
}

/** Confirm that the selected release declares its own colour, without leaking onto the library. */
async function checkAppTheme(page) {
	await page.goto(`/artifact-app/${customId}/`);
	await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0b1220');
	await page.goto('/mobile/artifacts');
	await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute(
		'content',
		'black-translucent'
	);
	await expect(page.getByTestId('mobile-top-safe-area')).toBeVisible();
	await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1);
	await expect(page.locator('meta[name="theme-color"]')).not.toHaveAttribute('content', '#0b1220');
}

/** Check standalone-only header clearance without shrinking the artifact frame. */
async function checkStatusClearance(page) {
	await page.goto('/mobile/artifacts');
	await page.getByTestId('mobile-app').evaluate((element) => {
		element.style.setProperty('--mobile-safe-area-top', '59px');
	});
	const header = page.getByTestId('mobile-nav-bar');
	await expect(header).toHaveCSS('padding-top', '87px');
	await expect(header).toHaveCSS('backdrop-filter', 'none');
	await expect(page.getByTestId('mobile-top-safe-area')).toHaveCSS('height', '59px');
}

/** Check the exact URL, no navigation, and a selectable fallback on copy failure. */
async function checkCopyAppLink(page, origin) {
	const library = new URL('/mobile/artifacts', origin).href;
	const expected = new URL(launch, origin).href;
	await page
		.context()
		.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: origin.origin });
	await page.goto(library);
	await page.locator('summary').filter({ hasText: 'for Weather fixture' }).click();
	const button = page.getByRole('button', { name: 'Copy app link for Weather fixture' });
	await button.click();
	await expect(page.getByText('Link copied. Paste it in Safari to open the app.')).toBeVisible();
	assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
	await expect(page).toHaveURL(library);
	assert.equal(page.context().pages().length, 1);
	await page.evaluate(() => {
		navigator.clipboard.writeText = () => Promise.reject(new Error('Copy not allowed'));
	});
	await button.click();
	await expect(page.getByLabel('Copy this link and paste it in Safari.')).toHaveValue(expected);
}

/** Simulate a device with a Home indicator and verify the browser applies the inset. */
async function emulateBottomInset(page) {
	const session = await page.context().newCDPSession(page);
	await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } });
	assert.equal(
		await page.evaluate(() => {
			const probe = document.createElement('div');
			probe.style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
			document.body.append(probe);
			const inset = getComputedStyle(probe).paddingBottom;
			probe.remove();
			return inset;
		}),
		'34px'
	);
}

/** Check the active frame size and reachable controls in portrait and landscape. */
async function checkViewer(page, pageId) {
	await page.goto(`/mobile/artifacts/view?id=${pageId}&kind=page`);
	const frame = page.locator('iframe[title="Viewport fixture"]');
	const response = await page.request.get(`/api/artifacts/pages/${pageId}/open`);
	const policy = response.headers()['content-security-policy'];
	assert.match(policy, /sandbox allow-scripts/);
	assert.match(policy, /frame-ancestors 'self'/);
	await expect(frame.contentFrame().getByRole('heading', { name: 'Frame content' })).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Sections' })).toHaveCount(0);
	await emulateBottomInset(page);
	for (const viewport of [
		{ width: 393, height: 852 },
		{ width: 852, height: 393 }
	]) {
		await page.setViewportSize(viewport);
		await expect.poll(() => frame.boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
	}
	await page.getByRole('button', { name: 'Artifact controls' }).click();
	const sheet = page.getByRole('dialog');
	await expect(sheet.getByRole('link', { name: 'Back to Artifacts' })).toBeVisible();
	await expect(sheet.getByRole('button', { name: 'Reload' })).toBeVisible();
	await expect(frame).toHaveCount(1);
	if (await page.evaluate(() => document.fullscreenEnabled)) {
		await sheet.getByRole('button', { name: 'Enter native fullscreen' }).click();
		await expect
			.poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute('data-testid')))
			.toBe('artifact-viewer');
		await page.getByRole('button', { name: 'Artifact controls' }).click();
		await sheet.getByRole('button', { name: 'Exit native fullscreen' }).click();
		await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
	}
}

/** Create, test and remove only the fixture resources owned by this process. */
async function main() {
	const temp = await mkdtemp(join(tmpdir(), 'devharbour-mobile-launch-'));
	let server;
	let browser;
	try {
		const artifacts = join(temp, 'artifacts');
		const sessions = join(temp, 'sessions');
		const item = await fixtures(artifacts, sessions);
		const origin = await localOrigin();
		server = spawn(process.execPath, ['build/server.js'], {
			env: {
				...process.env,
				DASHBOARD_PASSWORD: password,
				DASHBOARD_ARTIFACT_ROOT: artifacts,
				DASHBOARD_AGENT_ROOT: sessions,
				ORIGIN: origin.origin,
				HOST: '127.0.0.1',
				PORT: origin.port,
				TAILSCALE_SOCKET: '',
				LOCAL_SERVICE_DOCK: ''
			},
			stdio: 'inherit'
		});
		await ready(origin, server);
		browser = await chromium.launch();
		const page = await browser.newPage({ baseURL: origin.origin, isMobile: true, hasTouch: true });
		await checkLaunch(page, origin);
		await checkCopyAppLink(page, origin);
		await checkAppTheme(page);
		await checkStatusClearance(page);
		await checkViewer(page, item.id);
		console.log('Mobile artifact launch smoke passed.');
	} finally {
		await browser?.close();
		if (server && server.exitCode === null && server.signalCode === null) {
			const stopped = once(server, 'exit');
			server.kill();
			await stopped;
		}
		await rm(temp, { recursive: true, force: true });
	}
}

await main();
