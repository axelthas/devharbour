/** Browser regression for the compiled local app gateway. No Docker daemon required. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { WebSocketServer } from 'ws';
import { createSession, revokeSession } from '../../build/lib/server/auth.js';
import { dockFrameResponse } from '../../src/lib/server/dockFrame.ts';
import { createLocalServiceDock } from '../../build/lib/server/localServiceDock.js';

/** Start a test server on its own IPv4 loopback port. */
async function listen(server) {
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	return server.address().port;
}

test('isolated HTTP app roots serve assets and WebSockets without dashboard cookies', async () => {
	const received = [];
	/** Record the request that the upstream actually receives. */
	function record(request) {
		received.push([request.url, request.headers.cookie]);
	}
	const app = createServer((request, response) => {
		record(request);
		if (request.url === '/asset.js') {
			response.setHeader('content-type', 'text/javascript');
			response.end(
				'const live=new WebSocket(`ws://${location.host}/live`); live.onmessage = ({data}) => document.body.textContent = data;'
			);
		} else {
			response.setHeader('content-type', 'text/html');
			response.end('<body>Connecting<script src="/asset.js"></script>');
		}
	});
	const ws = new WebSocketServer({ server: app });
	ws.on('connection', (socket, request) => {
		record(request);
		socket.send('live connection');
	});
	const appPort = await listen(app);
	const token = createSession();
	const auth = `devcontainer-dashboard-session=${token}`;
	let local, dashboard, target;
	const server = createServer(async (request, response) => {
		if (!local.isDashboard(request)) return local.handle(request, response);
		if (request.url === '/frame') {
			target = await local.launch(
				new URL(dashboard),
				'a'.repeat(64),
				'4096',
				'/',
				request.headers.cookie,
				true
			);
			const wrapper = dockFrameResponse(target);
			response.writeHead(wrapper.status, Object.fromEntries(wrapper.headers));
			response.end(await wrapper.text());
			return;
		}
		response.setHeader('set-cookie', `${auth}; Path=/; HttpOnly; SameSite=Strict`);
		response.setHeader('content-type', 'text/html');
		response.end('<iframe src="/frame"></iframe>');
	});
	server.on('upgrade', (request, socket, head) => local.upgrade(request, socket, head));
	const port = await listen(server);
	dashboard = `http://localhost:${port}`;
	let binding = appPort;
	local = createLocalServiceDock(port, async () => ({
		id: 'a'.repeat(64),
		protocol: 'http',
		port: binding
	}));
	let browser;
	try {
		browser = await chromium.launch();
		const page = await browser.newPage();
		await page.goto(dashboard);
		await page
			.frameLocator('iframe')
			.frameLocator('iframe')
			.getByText('live connection')
			.waitFor({ timeout: 5000 });
		assert.match(target.hostname, /^app-[a-f0-9]+\.devharbour\.localhost$/);
		assert.deepEqual(received, [
			['/', undefined],
			['/asset.js', undefined],
			['/live', undefined]
		]);
		const isolated = await browser.newPage();
		assert.equal((await isolated.goto(target.origin)).status(), 403);
		assert.equal((await isolated.goto(target.href)).status(), 403);
		const appFrame = page.frames().find((frame) => frame.url().startsWith(target.origin));
		binding = appPort + 1;
		assert.equal(await appFrame.evaluate(async () => (await fetch('/asset.js')).status), 502);
		revokeSession(token);
		assert.equal(await appFrame.evaluate(async () => (await fetch('/asset.js')).status), 403);
	} finally {
		revokeSession(token);
		await browser?.close();
		ws.close();
		server.closeAllConnections();
		app.closeAllConnections();
		await Promise.all([
			new Promise((resolve) => server.close(resolve)),
			new Promise((resolve) => app.close(resolve))
		]);
	}
});

/** Open one app that registers a service worker, and report what the frame shows. */
async function ownedApp(workerScripts) {
	const keys = new Set();
	const app = createServer((request, response) => {
		keys.add(request.headers['x-test-key']);
		if (request.url === '/worker.js') {
			response.setHeader('content-type', 'text/javascript');
			response.end('self.addEventListener("install", () => self.skipWaiting());');
		} else {
			response.setHeader('content-type', 'text/html');
			response.end(
				'<body>Waiting<script>navigator.serviceWorker.register("/worker.js").then(() => document.body.textContent = "worker registered", () => document.body.textContent = "worker refused")</script>'
			);
		}
	});
	const appPort = await listen(app);
	const token = createSession();
	let local, dashboard;
	const server = createServer(async (request, response) => {
		if (!local.isDashboard(request)) return local.handle(request, response);
		if (request.url === '/frame') {
			const target = await local.launch(
				new URL(dashboard),
				'b'.repeat(64),
				'13337',
				'/?folder=%2Fwork',
				request.headers.cookie,
				true
			);
			const wrapper = dockFrameResponse(target, { editor: true });
			response.writeHead(wrapper.status, Object.fromEntries(wrapper.headers));
			response.end(await wrapper.text());
			return;
		}
		response.setHeader(
			'set-cookie',
			`devcontainer-dashboard-session=${token}; Path=/; HttpOnly; SameSite=Strict`
		);
		response.setHeader('content-type', 'text/html');
		response.end('<iframe src="/frame"></iframe>');
	});
	const port = await listen(server);
	dashboard = `http://localhost:${port}`;
	local = createLocalServiceDock(
		port,
		async () => ({ id: 'b'.repeat(64), protocol: 'http', port: appPort }),
		{ upstreamHeaders: () => ({ 'x-test-key': 'bridge-key' }), workerScripts }
	);
	let browser;
	try {
		browser = await chromium.launch();
		const page = await browser.newPage();
		await page.goto(dashboard);
		const body = page.frameLocator('iframe').frameLocator('iframe').locator('body');
		await body.getByText(/^worker (registered|refused)$/).waitFor({ timeout: 5000 });
		return { text: await body.textContent(), keys: [...keys] };
	} finally {
		revokeSession(token);
		await browser?.close();
		server.closeAllConnections();
		app.closeAllConnections();
		await Promise.all([
			new Promise((resolve) => server.close(resolve)),
			new Promise((resolve) => app.close(resolve))
		]);
	}
}

test('an app that DevHarbour owns gets its upstream key and may register a service worker', async () => {
	assert.deepEqual(await ownedApp(() => /^\/worker\.js$/), {
		text: 'worker registered',
		keys: ['bridge-key']
	});
});

test('other apps and other scripts cannot register a service worker', async () => {
	assert.equal((await ownedApp(undefined)).text, 'worker refused');
	assert.equal((await ownedApp(() => /^\/other\.js$/)).text, 'worker refused');
});
