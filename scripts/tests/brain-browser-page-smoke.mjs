/**
 * Real Chromium check of page reading and ref actions: a fixture stage page with a Maximize
 * button and a cross-origin app frame. It reads both documents, clicks Maximize, fills and
 * submits a field inside the frame, and checks the drawn pointer, the live JPEG and the log.
 * The frame also opens a WebSocket the way noVNC does: it must get a native socket to its own
 * origin, and a socket to another port or host must be refused.
 * Run inside the built runtime image as root from /app:
 *   node scripts/tests/brain-browser-page-smoke.mjs
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import * as browser from '../../build/lib/server/brain/browser.js';
import * as page from '../../build/lib/server/brain/browserPage.js';

const GRANT = 'g_page_smoke';

/** Serve one HTML document on a free port of all interfaces and return the port. */
async function serve(html) {
	const server = createServer((request, response) => {
		response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
		response.end(html(request));
	});
	// Accept WebSockets too, for the socket guard check.
	new WebSocketServer({ server });
	await new Promise((resolve) => server.listen(0, resolve));
	return { server, port: server.address().port };
}

/** Find the ref of the first element whose `role name` matches. */
function ref(read, pattern) {
	const element = read.frames
		.flatMap((frame) => frame.elements)
		.find((item) => pattern.test(`${item.role} ${item.name}`));
	assert.ok(element, `No element matches ${pattern}:\n${page.formatPageRead(read)}`);
	return element.ref;
}

/** Run the fixture flow and stop both servers and the browser at the end. */
async function main() {
	const board = await serve(
		() => `<!doctype html><title>Board</title><h2>Departures</h2>
<label>Search <input id="q"></label>
<button onclick="document.getElementById('out').textContent = 'Found ' + q.value">Find</button>
<p id="out"></p><p id="socket"></p><p id="refused"></p>
<script>
	// noVNC accepts a socket only when these properties are on the object or its prototype.
	const socket = new WebSocket('ws://' + location.host + '/');
	const names = [...Object.keys(socket), ...Object.getOwnPropertyNames(Object.getPrototypeOf(socket))];
	const native = ['send', 'close', 'binaryType', 'onopen', 'onmessage', 'protocol', 'readyState'].every((name) => names.includes(name));
	socket.onopen = () => (document.getElementById('socket').textContent = 'native ' + native + ', open');
	const refusal = (url) => { try { new WebSocket(url); return 'created'; } catch (cause) { return cause.name; } };
	document.getElementById('refused').textContent = [
		refusal('ws://127.0.0.1:' + location.port + '/'),
		refusal('wss://example.com/'),
		refusal('ws://192.0.2.1:9/'),
		(() => { try { new socket.constructor('wss://example.com/'); return 'created'; } catch (cause) { return cause.name; } })()
	].join(' ');
</script>`
	);
	const stage = await serve(
		() => `<!doctype html><title>Stage</title><h1>Stage</h1>
<button aria-label="Maximize" onclick="document.title = 'Maximized'; this.setAttribute('aria-label', 'Restore')">[ ]</button>
<iframe src="http://board.localhost:${board.port}/" style="width:900px;height:500px;border:0"></iframe>`
	);
	const session = await browser.openBrowserSession({
		startPath: '/',
		cookie: { name: 'devharbour_session', value: 'fixture' },
		revokeAuth: () => {},
		viewport: { width: 2560, height: 1440 },
		env: { ORIGIN: `http://127.0.0.1:${stage.port}` }
	});
	browser.bindBrowserSession(session, GRANT);
	const authorize = async () => {};
	try {
		await sleep(1000);
		const first = await page.readBrowserPage(GRANT);
		assert.deepEqual(first.viewport, { width: 2560, height: 1440 });
		const text = page.formatPageRead(first);
		assert.match(text, /button "Maximize"/);
		assert.match(text, /Frame http:\/\/board\.localhost:\d+\/ at /);
		assert.match(text, /heading level 2 "Departures"/);
		const maximized = await page.actInBrowser(
			GRANT,
			[{ type: 'click', ref: ref(first, /^button Maximize$/), button: 'left', count: 1 }],
			{ settleMs: 300, authorize }
		);
		assert.deepEqual(maximized.done, ['click button "Maximize"']);
		assert.equal(maximized.read.title, 'Maximized');
		ref(maximized.read, /^button Restore$/);
		const searched = await page.actInBrowser(
			GRANT,
			[
				{ type: 'fill', ref: ref(maximized.read, /^textbox Search$/), text: 'LHR' },
				{ type: 'click', ref: ref(maximized.read, /^button Find$/), button: 'left', count: 1 }
			],
			{ settleMs: 300, authorize }
		);
		assert.match(page.formatPageRead(searched.read), /textbox "Search" value "LHR"/);
		const frame = session.page.frames().find((item) => item.url().includes('board.localhost'));
		assert.equal(await frame.evaluate(`document.getElementById('out').textContent`), 'Found LHR');
		assert.equal(
			await frame.evaluate(`document.getElementById('socket').textContent`),
			'native true, open'
		);
		assert.equal(
			await frame.evaluate(`document.getElementById('refused').textContent`),
			'SecurityError SecurityError SecurityError SecurityError'
		);
		assert.equal(
			await session.page.evaluate(`Boolean(document.getElementById('__devharbour_brain_pointer'))`),
			true
		);
		const live = await page.liveBrowserFrame(GRANT);
		assert.deepEqual([...live.subarray(0, 2)], [0xff, 0xd8]);
		const log = browser.browserActionLog(GRANT, 0, Date.now()).map((entry) => entry.action);
		assert.deepEqual(log, [
			'click button "Maximize"',
			'type "LHR" into textbox "Search"',
			'click button "Find"'
		]);
		await assert.rejects(
			page.actInBrowser(GRANT, [{ type: 'hover', ref: 'e999' }], { settleMs: 0, authorize }),
			/not in the latest page read/
		);
		console.log(
			'PASS: read the stage and its app frame, clicked Maximize, searched in the frame, drew the pointer, kept native sockets and refused other addresses'
		);
	} finally {
		await browser.closeBrowserSession(GRANT);
		stage.server.close();
		board.server.close();
	}
}

main().catch((cause) => {
	console.error(cause);
	process.exit(1);
});
