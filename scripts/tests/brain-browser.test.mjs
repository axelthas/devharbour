import { callWithWork } from './brain-harness.mjs';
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

test('the browser process resolves only the hosts of the allowed origins', () => {
	const { browserHostRules } = brain.browser;
	assert.equal(
		browserHostRules(new URL('https://dash.example.ts.net')),
		'MAP * ~NOTFOUND, EXCLUDE dash.example.ts.net, EXCLUDE *.example.ts.net'
	);
	assert.equal(
		browserHostRules(new URL('http://127.0.0.1:3000')),
		'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE *.localhost'
	);
	assert.equal(
		browserHostRules(new URL('http://localhost:3000')),
		'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE *.localhost'
	);
	assert.equal(
		browserHostRules(new URL('https://dash.example.com')),
		'MAP * ~NOTFOUND, EXCLUDE dash.example.com'
	);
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
	const listed = await callWithWork(brain, 'list_targets', {});
	const [target] = listed.structuredContent.targets;
	assert.equal(target.target_id, grant.id);
	assert.equal(target.kind, 'browser');
	assert.equal(target.location, '/apps');
	assert.equal(target.screenshot_allowed, true);
	assert.equal(target.input_allowed, undefined);
	const command = await callWithWork(brain, 'execute', {
		target_id: grant.id,
		command: 'id',
		goal: 'Show the user.'
	});
	assert.equal(command.isError, true);
	assert.match(command.content[0].text, /without a shell/);
	const shell = await callWithWork(brain, 'open_shell', { target_id: grant.id });
	assert.match(shell.content[0].text, /without a shell/);
	const navigation = await callWithWork(brain, 'navigate_browser', {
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

test('page actions accept refs and named keys and name the field to fix', () => {
	const { parsePageActions } = brain.browserPage;
	assert.deepEqual(
		parsePageActions([
			{ type: 'click', ref: 'e4' },
			{ type: 'fill', ref: 'e7', text: 'LHR' },
			{ type: 'press', key: 'enter', modifiers: ['ctrl', 'ctrl'] },
			{ type: 'scroll' },
			{ type: 'wait', ms: 500 }
		]),
		[
			{ type: 'click', ref: 'e4', button: 'left', count: 1 },
			{ type: 'fill', ref: 'e7', text: 'LHR' },
			{ type: 'press', key: 'enter', modifiers: ['ctrl'] },
			{ type: 'scroll', ref: undefined, direction: 'down', amount: 3 },
			{ type: 'wait', ms: 500 }
		]
	);
	for (const [actions, message] of [
		[[], /1 to 10 actions/],
		[[{ type: 'click', ref: '#maximize' }], /actions\[0\]\.ref/],
		[[{ type: 'click', ref: 'e1', x: 4 }], /does not take x/],
		[[{ type: 'press', key: 'hyper' }], /actions\[0\]\.key/],
		[[{ type: 'fill', ref: 'e1', text: 'x'.repeat(501) }], /at most 500/],
		[
			[
				{ type: 'wait', ms: 2000 },
				{ type: 'wait', ms: 2000 },
				{ type: 'wait', ms: 2000 }
			],
			/total/
		],
		[[{ type: 'drag', ref: 'e1' }], /type must be/]
	])
		assert.throws(() => parsePageActions(actions), message);
});

test('a page read lists refs by frame with states and positions', () => {
	const text = brain.browserPage.formatPageRead({
		title: 'DevHarbour',
		location: '/apps/abc/8080',
		viewport: { width: 1440, height: 900 },
		pointer: { x: 10, y: 20 },
		truncated: false,
		frames: [
			{ elements: [{ ref: 'e1', role: 'button', name: 'Maximize', states: [], x: 1203, y: 58 }] },
			{
				url: 'https://flight.example.ts.net/board',
				box: { x: 64, y: 96, width: 1376, height: 804 },
				elements: [
					{ ref: 'e2', role: 'heading', level: 2, name: 'Departures', states: [], x: 300, y: 140 },
					{
						ref: 'e3',
						role: 'textbox',
						name: 'Search',
						value: 'LHR',
						states: ['covered'],
						x: 500,
						y: 180
					}
				]
			}
		]
	});
	assert.match(
		text,
		/^Page "DevHarbour" at \/apps\/abc\/8080 · viewport 1440 x 900 · pointer 10,20/
	);
	assert.match(text, /Top page:\n {2}e1 button "Maximize" at 1203,58/);
	assert.match(text, /Frame https:\/\/flight\.example\.ts\.net\/board at 64,96 \(1376 x 804\):/);
	assert.match(text, /e2 heading level 2 "Departures" at 300,140/);
	assert.match(text, /e3 textbox "Search" value "LHR" \[covered\] at 500,180/);
});

test('a browser recording window selects the timed actions inside it', () => {
	const { grant, session } = browserGrant(true);
	brain.browser.logBrowserAction(session, 'before');
	session.actions[0].at = 1_000;
	session.actions.push(
		{ at: 5_400, text: 'click button "Maximize"' },
		{ at: 9_000, text: 'after' }
	);
	assert.deepEqual(brain.browser.browserActionLog(grant.id, 2_000, 8_000), [
		{ at_seconds: 3.4, action: 'click button "Maximize"' }
	]);
});

test('page tools need a browser target, and act_in_browser needs input', async () => {
	const { grant } = browserGrant(false);
	const act = await callWithWork(brain, 'act_in_browser', {
		target_id: grant.id,
		actions: [{ type: 'click', ref: 'e1' }]
	});
	assert.equal(act.isError, true);
	assert.match(act.content[0].text, /did not allow input/);
	const bad = await callWithWork(brain, 'act_in_browser', {
		target_id: grant.id,
		actions: [{ type: 'click', ref: 'nope' }]
	});
	assert.equal(bad.isError, true);
	assert.match(bad.content[0].text, /ref such as e4/);
});

test('a browser grant accepts only the offered screen sizes', async () => {
	const types = await import('../../src/lib/brainTypes.ts');
	assert.deepEqual(types.BRAIN_BROWSER_DEFAULT_SIZE, { width: 1920, height: 1080 });
	assert.equal(types.brainBrowserSize({ width: 2560, height: 1440 }), types.BRAIN_BROWSER_SIZES[2]);
	for (const value of [
		{ width: 1000, height: 700 },
		{ width: '1920', height: 1080 },
		null,
		'large'
	])
		assert.equal(types.brainBrowserSize(value), undefined);
});
