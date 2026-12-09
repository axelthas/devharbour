/**
 * Browser smoke test of the Editor with local app viewing, against a real Docker daemon.
 *
 * It starts one disposable container and one editor session through the compiled session
 * module. It serves the session on a `.localhost` app origin of the compiled local service
 * dock, inside the same wrapper frame as production. Chromium then opens the workbench,
 * opens a Markdown file and opens its preview. The preview is a webview: it renders only
 * when the webview service worker registers and the WebSocket to the extension host works.
 *
 * Usage: npm run build:server && node scripts/tests/editor-local-dock-smoke.mjs
 * Needs: Docker, the image ubuntu:latest, Playwright Chromium, and network access for the
 * runtime download unless EDITOR_CACHE_DIR already holds the release archive.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { createSession, revokeSession } from '../../build/lib/server/auth.js';
import { dockFrameResponse } from '../../src/lib/server/dockFrame.ts';
import * as editor from '../../build/lib/server/editor/sessions.js';
import { createLocalServiceDock } from '../../build/lib/server/localServiceDock.js';

const IMAGE = process.env.EDITOR_SMOKE_IMAGE ?? 'ubuntu:latest';
const NAME = `dh-editor-dock-smoke-${process.pid}`;

/** Run the Docker CLI and return its trimmed output. */
function docker(...args) {
	return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

/** Start the disposable container with one Markdown file, and return its full ID. */
function startContainer() {
	const id = docker('run', '-d', '--name', NAME, IMAGE, 'sleep', '3600');
	docker('exec', id, 'sh', '-c', 'mkdir -p /work && printf "# Hello dock\\n" > /work/README.md');
	return id;
}

/** Wait until the session leaves the `starting` state, and return its public view. */
async function settled(id) {
	const deadline = Date.now() + 600_000;
	for (;;) {
		const view = editor.editorSession(id);
		assert.ok(view, 'the session exists while it starts');
		if (view.state !== 'starting') return view;
		assert.ok(Date.now() < deadline, 'the session settles in time');
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
}

/** Resolve an editor session as the production server does for the local dock. */
async function resolveEditor(id, port) {
	const info = editor.inspectEditor(id);
	if (!info || port !== editor.EDITOR_SERVICE_PORT) throw new Error('Port is not enabled.');
	const binding = info.NetworkSettings.Ports[`${editor.EDITOR_SERVICE_PORT}/tcp`];
	return { id: info.Id, protocol: 'http', port: Number(binding[0].HostPort) };
}

/** Serve a dashboard page that frames the editor session, and return its address. */
async function startDashboard(sessionId, token) {
	const state = {};
	const server = createServer(async (request, response) => {
		if (!state.local.isDashboard(request)) return state.local.handle(request, response);
		if (request.url === '/frame') {
			state.target = await state.local.launch(
				new URL(state.dashboard),
				sessionId,
				editor.EDITOR_SERVICE_PORT,
				'/?folder=%2Fwork',
				request.headers.cookie,
				true
			);
			const wrapper = dockFrameResponse(state.target, { editor: true });
			response.writeHead(wrapper.status, Object.fromEntries(wrapper.headers));
			response.end(await wrapper.text());
			return;
		}
		response.setHeader(
			'set-cookie',
			`devcontainer-dashboard-session=${token}; Path=/; HttpOnly; SameSite=Strict`
		);
		response.setHeader('content-type', 'text/html');
		response.end(
			'<style>html,body,iframe{width:100%;height:100%;margin:0;border:0}</style><iframe src="/frame"></iframe>'
		);
	});
	server.on('upgrade', (request, socket, head) => state.local.upgrade(request, socket, head));
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const port = server.address().port;
	state.dashboard = `http://localhost:${port}`;
	state.local = createLocalServiceDock(port, resolveEditor, {
		upstreamHeaders: editor.editorUpstreamHeaders,
		workerScripts: editor.editorWorkerScripts
	});
	state.server = server;
	return state;
}

/** Wait until the quick input shows a row with the text. */
async function row(frame, text) {
	await frame
		.locator('.quick-input-list .monaco-list-row:visible', { hasText: text })
		.first()
		.waitFor({ timeout: 15_000 });
}

/** Open the Markdown file and its preview with the keyboard, as an operator does. */
async function openPreview(page, frame) {
	await frame.locator('.monaco-workbench').waitFor({ timeout: 90_000 });
	const trust = frame.getByRole('button', { name: /Yes, I trust/ });
	if (await trust.isVisible({ timeout: 8000 }).catch(() => false)) await trust.click();
	await frame.locator('.monaco-workbench').click({ position: { x: 600, y: 300 } });
	await page.keyboard.press('Control+P');
	await page.keyboard.type('README.md', { delay: 30 });
	await row(frame, 'README.md');
	await page.keyboard.press('Enter');
	await frame.locator('.tab', { hasText: 'README.md' }).first().waitFor({ timeout: 15_000 });
	await page.keyboard.press('F1');
	await page.keyboard.type('Markdown: Open Preview to the Side', { delay: 20 });
	await row(frame, 'Open Preview to the Side');
	await page.keyboard.press('Enter');
}

/** Wait for a frame below the editor that shows the text, and return it. */
async function frameWithText(page, origin, text) {
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		for (const candidate of page.frames()) {
			if (!candidate.url().startsWith(origin) || !candidate.url().includes('/webview/')) continue;
			const found = await candidate
				.getByRole('heading', { name: text })
				.isVisible()
				.catch(() => false);
			if (found) return candidate;
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	return undefined;
}

/** Run the smoke test and remove everything that it started. */
async function main() {
	const token = createSession();
	let container, browser, dashboard, sessionId;
	const refused = [];
	try {
		container = startContainer();
		console.log('1. Start the editor session');
		const started = editor.startEditor({
			kind: 'container',
			containerId: container,
			containerName: NAME,
			title: 'smoke',
			folder: '/work',
			extensions: []
		});
		sessionId = started.id;
		const view = await settled(sessionId);
		assert.equal(view.state, 'running', view.message);

		console.log('2. Open the workbench in the app frame of the local dock');
		dashboard = await startDashboard(sessionId, token);
		browser = await chromium.launch();
		const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
		page.on('response', (response) => {
			if (response.status() >= 400) refused.push(`${response.status()} ${response.url()}`);
		});
		await page.goto(dashboard.dashboard);
		const frame = page.frameLocator('iframe').frameLocator('iframe');
		await openPreview(page, frame);
		assert.match(dashboard.target.hostname, /^app-[a-f0-9]+\.devharbour\.localhost$/);

		console.log('3. The Markdown preview (a webview) renders');
		const preview = await frameWithText(page, dashboard.target.origin, 'Hello dock');
		if (process.env.EDITOR_SMOKE_SCREENSHOT)
			await page.screenshot({ path: process.env.EDITOR_SMOKE_SCREENSHOT });
		assert.ok(preview, `the preview shows the heading. Refused requests: ${refused.join(', ')}`);
		const appFrame = page.frames().find((item) => item.url().startsWith(dashboard.target.origin));
		const workers = await appFrame.evaluate(async () =>
			(await navigator.serviceWorker.getRegistrations()).map((item) => new URL(item.scope).pathname)
		);
		assert.ok(
			workers.some((scope) => scope.endsWith('/webview/browser/pre/')),
			'the webview service worker is registered'
		);
		console.log(`   refused requests: ${refused.length ? refused.join(', ') : 'none'}`);
		console.log('Editor local dock smoke test passed.');
	} finally {
		revokeSession(token);
		await browser?.close();
		if (sessionId) await editor.stopEditor(sessionId);
		dashboard?.server.closeAllConnections();
		dashboard?.server.close();
		if (container) docker('rm', '-f', container);
	}
}

await main();
process.exit(0);
