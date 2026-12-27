/** Verify the Artifacts Inspector in Chromium against a compiled dashboard and disposable data. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';
import { createPageLibrary } from '../../build/lib/server/artifacts/pages.js';

const route = '/apps/devharbour/artifacts';

/** Reserve a loopback origin for this fixture. */
async function localOrigin() {
	const socket = createServer().listen(0, '127.0.0.1');
	await once(socket, 'listening');
	const { port } = socket.address();
	await new Promise((done) => socket.close(done));
	return new URL(`http://127.0.0.1:${port}`);
}

/** Seed one published Page without a GitLab network dependency. */
async function seedPage(artifacts, sessions) {
	await mkdir(sessions);
	const library = createPageLibrary(artifacts, sessions);
	const entry = await library.create('Inspector fixture Page', '<h1>Fixture preview</h1>');
	const work = await library.stage(entry.id, '<h1>Updated fixture preview</h1>');
	const { commit } = await library.commitWorking(entry.id, work.revision);
	const file = join(artifacts, entry.id, 'page.json');
	const record = JSON.parse(await readFile(file, 'utf8'));
	record.sourceLink = {
		projectId: 1,
		path: 'fixture/inspector',
		host: 'gitlab.com',
		branch: 'main',
		pushed: commit,
		versions: { v2: { commit, workingCommit: commit, published: true } }
	};
	await writeFile(file, JSON.stringify(record));
	return entry.id;
}

/** Wait for the fixture server to accept browser requests. */
async function ready(origin, server) {
	for (let i = 0; i < 100; i++) {
		assert.equal(server.exitCode, null);
		const response = await fetch(new URL('/healthz', origin)).catch(() => null);
		if (response?.ok) return;
		await sleep(100);
	}
	throw new Error('Dashboard did not become ready.');
}

/** Log in and create a stopped web app without launching a runner. */
async function enter(page, origin, password) {
	const login = await page.request.post(new URL('/login', origin).href, {
		form: { password, next: route },
		headers: { Origin: origin.origin, Accept: 'text/html' },
		maxRedirects: 0
	});
	assert.equal(login.status(), 303);
	const create = await page.request.post(new URL(`${route}?/create`, origin).href, {
		form: { name: 'Inspector fixture app' },
		headers: { Origin: origin.origin, Accept: 'text/html' },
		maxRedirects: 0
	});
	assert.equal(create.status(), 303, (await create.text()).slice(0, 300));
	return new URL(create.headers().location, origin).searchParams.get('app');
}

/** Exercise the shared Inspector and confirm it does not obscure the Page preview. */
async function checkPage(page, id) {
	const panel = page.getByRole('complementary', { name: 'Artifact Inspector' });
	const frame = page.locator('iframe[title="Inspector fixture Page"]');
	const card = page.getByRole('listitem').filter({ hasText: 'Inspector fixture Page' });
	await expect(card.getByRole('link', { name: 'Synced', exact: true })).toBeVisible();
	await card.getByRole('link', { name: 'Synced', exact: true }).click();
	await expect(panel.getByRole('button', { name: 'Details' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(panel.getByRole('button', { name: 'Networks' })).toHaveCount(0);
	await expect(
		frame.contentFrame().getByRole('heading', { name: 'Updated fixture preview' })
	).toBeVisible();
	const previewBox = await frame.boundingBox();
	const panelBox = await panel.boundingBox();
	assert.ok(
		previewBox && panelBox && previewBox.x + previewBox.width <= panelBox.x + 1,
		'Inspector is docked beside the preview'
	);
	await page.getByRole('button', { name: 'v2', exact: true }).click();
	await expect(panel.locator('[data-current-version]')).toContainText('v2');
	await expect(panel.getByRole('link', { name: 'v2' })).toBeVisible();
	await expect(panel.getByRole('region', { name: 'Commits' })).toHaveCount(0);
	if (process.env.INSPECTOR_SCREENSHOT_DIR)
		await page.screenshot({ path: join(process.env.INSPECTOR_SCREENSHOT_DIR, 'versions.png') });
	await panel.getByRole('button', { name: 'Details' }).click();
	const dataUrl = await page.evaluate(() => {
		const canvas = document.createElement('canvas');
		canvas.width = 160;
		canvas.height = 100;
		return canvas.toDataURL('image/png');
	});
	const image = Buffer.from(dataUrl.split(',')[1], 'base64');
	await panel
		.getByLabel('Upload image')
		.setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: image });
	await expect(panel.getByRole('status')).toHaveText('Card image saved.');
	await expect(page).toHaveURL(new RegExp(`page=${id}`));
	await panel.getByRole('button', { name: 'Close Inspector' }).click();
	await expect(panel).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Artifact Inspector' })).toBeFocused();
}

/** Check that the web app reuses the panel and keeps runtime actions available. */
async function checkWebApp(page, origin, id) {
	await page.goto(new URL(`${route}?app=${id}`, origin).href);
	const panel = page.getByRole('complementary', { name: 'Artifact Inspector' });
	await expect(panel).toHaveCount(0);
	await page.getByRole('button', { name: 'Artifact Inspector' }).click();
	await expect(panel.getByRole('button', { name: 'Capture preview' })).toBeDisabled();
	await expect(panel.getByLabel('Upload image')).toBeEnabled();
	await panel.getByRole('button', { name: 'Versions' }).click();
	await expect(panel.getByRole('button', { name: 'Run v1' })).toHaveText('Run');
	await expect(panel.getByText('Viewing', { exact: true })).toHaveCount(1);
	await expect(panel.getByText('Stopped', { exact: true })).toHaveCount(2);
	await expect(panel.getByRole('button', { name: 'Run v2' })).toHaveText('Run');
	await expect(panel.getByText('Running', { exact: true })).toHaveCount(0);
	await expect(panel.getByText('Updates', { exact: true })).toHaveCount(0);
	await expect(panel.getByText('Earlier revisions', { exact: true })).toHaveCount(0);
	if (process.env.INSPECTOR_SCREENSHOT_DIR)
		await page.screenshot({ path: join(process.env.INSPECTOR_SCREENSHOT_DIR, 'app-versions.png') });
	await checkResize(page, panel);
	await panel.getByRole('button', { name: 'Networks' }).click();
	await expect(panel.getByRole('heading', { name: 'Service connections' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Start', exact: true }).first()).toBeEnabled();
	await page.setViewportSize({ width: 700, height: 820 });
	const previewBox = await page.getByText('Web app stopped', { exact: true }).boundingBox();
	const panelBox = await panel.boundingBox();
	assert.ok(
		previewBox && panelBox && panelBox.y > previewBox.y,
		'Inspector stacks below the preview at narrow widths'
	);
}

/** Drag the Inspector edge: the width follows, stays after a reload, and the rows fit the minimum width. */
async function checkResize(page, panel) {
	const splitter = page.getByRole('separator', { name: 'Resize the Inspector' });
	const width = async () => Math.round((await panel.boundingBox()).width);
	/** Drag the handle by a horizontal distance in pixels. */
	const drag = async (distance) => {
		const box = await splitter.boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2 + distance, box.y + box.height / 2, { steps: 5 });
		await page.mouse.up();
	};
	assert.equal(await width(), 384, 'the Inspector starts at its default width');
	await drag(-100);
	assert.equal(await width(), 484, 'the Inspector follows the drag');
	await page.reload();
	if (!(await panel.count()))
		await page.getByRole('button', { name: 'Artifact Inspector' }).click();
	await panel.getByRole('button', { name: 'Versions' }).click();
	await expect(panel.getByRole('button', { name: 'Run v1' })).toBeVisible();
	assert.equal(await width(), 484, 'the width stays after a reload');
	await drag(-900);
	const preview = await page
		.getByText('Web app stopped', { exact: true })
		.locator('..')
		.boundingBox();
	assert.ok(preview.width >= 320, 'the preview keeps its minimum width');
	await drag(600);
	assert.equal(await width(), 280, 'the Inspector stops at its minimum width');
	const overflow = await panel
		.locator('> div')
		.last()
		.evaluate((node) => node.scrollWidth - node.clientWidth);
	assert.equal(overflow, 0, 'the version rows fit the minimum width');
	if (process.env.INSPECTOR_SCREENSHOT_DIR)
		await page.screenshot({ path: join(process.env.INSPECTOR_SCREENSHOT_DIR, 'app-narrow.png') });
	await splitter.focus();
	await page.keyboard.press('ArrowLeft');
	assert.equal(await width(), 296, 'arrow keys move the edge');
	await splitter.dblclick();
	assert.equal(await width(), 384, 'a double-click restores the default width');
}

/** Build the fixture, run the browser checks and clean up only the disposable state. */
async function main() {
	const root = await mkdtemp(join(tmpdir(), 'devharbour-inspector-'));
	const artifacts = join(root, 'artifacts');
	const sessions = join(root, 'sessions');
	let server;
	let browser;
	let output = '';
	try {
		const id = await seedPage(artifacts, sessions);
		const origin = await localOrigin();
		const password = randomUUID();
		server = spawn(process.execPath, ['build/server.js'], {
			env: {
				PATH: process.env.PATH,
				HOME: root,
				TMPDIR: root,
				PORT: origin.port,
				ORIGIN: origin.origin,
				DASHBOARD_PASSWORD: password,
				DASHBOARD_ARTIFACT_ROOT: artifacts,
				DASHBOARD_AGENT_ROOT: sessions,
				WORKSPACE_ROOT: root,
				DEVHARBOUR_APP_TEMPLATE: resolve('integrations/artifact-runner/template')
			},
			stdio: ['ignore', 'pipe', 'pipe']
		});
		server.stdout.on('data', (data) => (output += data));
		server.stderr.on('data', (data) => (output += data));
		await ready(origin, server);
		browser = await chromium.launch();
		const page = await browser.newPage({
			viewport: { width: 1440, height: 900 },
			colorScheme: 'dark'
		});
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		const app = await enter(page, origin, password);
		assert.ok(app);
		const metadata = join(artifacts, app, 'webapp.json');
		const appRecord = JSON.parse(await readFile(metadata, 'utf8'));
		appRecord.sourceLink = {
			projectId: 1,
			path: 'fixture/app',
			host: 'gitlab.com',
			versions: {
				v1: { commit: appRecord.commit, published: true },
				v2: { commit: 'a'.repeat(40), published: true }
			}
		};
		await writeFile(metadata, JSON.stringify(appRecord));
		await page.goto(new URL(route, origin).href);
		await expect(page.getByRole('button', { name: /details for/i })).toHaveCount(0);
		if (process.env.INSPECTOR_SCREENSHOT_DIR)
			await page.screenshot({ path: join(process.env.INSPECTOR_SCREENSHOT_DIR, 'library.png') });
		// The card version menu opens inside its card and lists one row per version.
		const menu = page.locator('[data-version-menu]');
		const cardItem = page.locator('li').filter({ has: menu });
		await cardItem.locator('summary').click();
		await expect(menu.getByRole('button')).toHaveText(['v2 · Stopped', '✓ v1 · Stopped']);
		const [menuBox, cardBox] = await Promise.all([menu.boundingBox(), cardItem.boundingBox()]);
		assert.ok(
			menuBox &&
				cardBox &&
				menuBox.x >= cardBox.x &&
				menuBox.x + menuBox.width <= cardBox.x + cardBox.width,
			'the version menu stays inside its card'
		);
		const top = await menu.evaluate((node) => {
			const box = node.getBoundingClientRect();
			return node.contains(document.elementFromPoint(box.x + 8, box.y + 8));
		});
		assert.ok(top, 'the version menu is not covered');
		if (process.env.INSPECTOR_SCREENSHOT_DIR)
			await cardItem.screenshot({
				path: join(process.env.INSPECTOR_SCREENSHOT_DIR, 'card-menu.png')
			});
		await page.keyboard.press('Escape');
		await checkPage(page, id);
		await checkWebApp(page, origin, app);
		assert.deepEqual(errors, []);
		console.log('Artifact Inspector smoke passed.');
	} catch (error) {
		console.error(output.slice(-5000));
		throw error;
	} finally {
		await browser?.close();
		if (server && server.exitCode === null) {
			server.kill();
			await once(server, 'exit');
		}
		await rm(root, { recursive: true, force: true });
	}
}

await main();
