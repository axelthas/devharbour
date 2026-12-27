/**
 * Browser grant regressions: origin policy, dashboard paths, key names, and the tool rules for
 * a browser target. A fake session replaces Chromium; the runtime smoke test covers Chromium.
 * Run: node --experimental-strip-types --test scripts/tests/brain-browser.test.mjs
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { loadBrain } from './brain-harness.mjs';

let brain;
before(async () => {
	brain = await loadBrain();
});
after(() => brain.cleanup());
beforeEach(() => {
	brain.state.resetBrainStateForTesting();
	brain.browser.browserSessions.clear();
});

/** A started browser session with fake Playwright objects, and a record of what ended it. */
function fakeSession(url = 'https://dash.example.ts.net/apps') {
	const ended = { auth: 0, context: 0 };
	const session = {
		origin: new URL('https://dash.example.ts.net'),
		startedAt: Date.now(),
		home: '/nonexistent/devharbour-browser-test',
		child: { exitCode: null, signalCode: null, stdin: { end() {} }, kill() {}, once() {} },
		browser: { isConnected: () => true, close: async () => {} },
		context: {
			close: async () => {
				ended.context++;
			}
		},
		page: { isClosed: () => false, url: () => url },
		revokeAuth: () => {
			ended.auth++;
		},
		closed: false,
		queue: Promise.resolve()
	};
	return { session, ended };
}

/** Create a browser grant bound to a fake session. */
function browserGrant(allowInput = false) {
	const { session, ended } = fakeSession();
	const grant = brain.access.createGrant(
		{
			containerId: brain.browser.BROWSER_TARGET_ID,
			containerName: brain.browser.BROWSER_TARGET_NAME,
			kind: 'browser',
			startedAt: new Date(session.startedAt).toISOString(),
			user: 'your dashboard session',
			userSource: 'a sign-in created for this grant',
			exposure: [],
			allowScreenshot: true,
			allowInput
		},
		15
	);
	brain.browser.bindBrowserSession(session, grant.id);
	return { grant, session, ended };
}

test('the browser opens ORIGIN, or the loopback listener without one', () => {
	const { browserOrigin } = brain.browser;
	assert.equal(
		browserOrigin({ ORIGIN: 'https://dash.example.ts.net/x' }).href,
		'https://dash.example.ts.net/'
	);
	assert.equal(browserOrigin({ PORT: '4173' }).href, 'http://127.0.0.1:4173/');
});

test('the browser loads only the dashboard and DevHarbour services next to it', () => {
	const { browserMayLoad } = brain.browser;
	const tailnet = new URL('https://dash.example.ts.net');
	assert.ok(browserMayLoad('https://dash.example.ts.net/api/containers', tailnet));
	assert.ok(browserMayLoad('wss://dash.example.ts.net/api/terminal', tailnet));
	assert.ok(browserMayLoad('https://app-1.example.ts.net/', tailnet));
	assert.ok(browserMayLoad('data:image/png;base64,AAAA', tailnet));
	assert.equal(browserMayLoad('http://app-1.example.ts.net/', tailnet), false);
	assert.equal(browserMayLoad('https://example.com/', tailnet), false);
	assert.equal(browserMayLoad('https://evil.example.ts.net.attacker.test/', tailnet), false);
	assert.equal(browserMayLoad('file:///etc/passwd', tailnet), false);
	const loopback = new URL('http://127.0.0.1:3000');
	assert.ok(browserMayLoad('http://127.0.0.1:3000/', loopback));
	assert.ok(browserMayLoad('http://app.devharbour.localhost:3000/', loopback));
	assert.equal(browserMayLoad('http://127.0.0.1:8080/', loopback), false);
	assert.equal(browserMayLoad('https://example.com/', loopback), false);
});

test('navigation accepts only dashboard paths', () => {
	const { dashboardUrl } = brain.browser;
	const origin = new URL('https://dash.example.ts.net');
	assert.equal(
		dashboardUrl('/apps/devharbour/settings?tab=ai', origin).href,
		'https://dash.example.ts.net/apps/devharbour/settings?tab=ai'
	);
	for (const path of [
		'',
		'apps',
		'//example.com/',
		'/\\example.com',
		'https://example.com/',
		'/a\nb',
		7
	])
		assert.throws(() => dashboardUrl(path, origin), /dashboard path/);
});

test('display keys map to Playwright key names', () => {
	const { playwrightKey } = brain.browser;
	assert.equal(playwrightKey('return'), 'Enter');
	assert.equal(playwrightKey('Page_Down'), 'PageDown');
	assert.equal(playwrightKey('f12'), 'F12');
	assert.equal(playwrightKey('a'), 'a');
});

test('a browser target lists its page and refuses shells and navigation without input', async () => {
	const { grant } = browserGrant(false);
	const listed = await brain.tools.callTool('list_targets', {});
	const [target] = listed.structuredContent.targets;
	assert.equal(target.target_id, grant.id);
	assert.equal(target.kind, 'browser');
	assert.equal(target.location, '/apps');
	assert.equal(target.screenshot_allowed, true);
	assert.equal(target.input_allowed, undefined);
	const command = await brain.tools.callTool('execute', {
		target_id: grant.id,
		command: 'id',
		goal: 'Show the user.'
	});
	assert.equal(command.isError, true);
	assert.match(command.content[0].text, /without a shell/);
	const shell = await brain.tools.callTool('open_shell', { target_id: grant.id });
	assert.match(shell.content[0].text, /without a shell/);
	const navigation = await brain.tools.callTool('navigate_browser', {
		target_id: grant.id,
		path: '/'
	});
	assert.equal(navigation.isError, true);
	assert.match(navigation.content[0].text, /did not allow input/);
});

test('revoking a browser grant closes the browser and ends its sign-in', async () => {
	const { grant, ended } = browserGrant(true);
	assert.equal(brain.access.revokeGrant(grant.id, 'Revoked by the operator'), true);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(brain.browser.browserSessions.size, 0);
	assert.deepEqual(ended, { auth: 1, context: 1 });
});

test('a closed browser page ends the grant', async () => {
	const { grant, session, ended } = browserGrant(true);
	assert.equal((await brain.access.liveGrant(grant.id)).id, grant.id);
	session.page.isClosed = () => true;
	await assert.rejects(brain.access.liveGrant(grant.id), /browser session closed/);
	assert.equal(brain.state.brainState.grants.size, 0);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(ended.auth, 1);
});
