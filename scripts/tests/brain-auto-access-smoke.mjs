/**
 * End-to-end smoke check of automatic access against a disposable built dashboard. The
 * operator authorizes one container; Brain then lists it, grants itself access, runs one
 * read-only command, releases access, and the operator stops the authorization.
 * Run inside a development container with SMOKE_PASSWORD, SMOKE_MCP_TOKEN and
 * SMOKE_CONTAINER (a full container ID) set. SMOKE_SCREENSHOT saves the home dashboard
 * with the login banner. Never run it against a shared deployment.
 */
import assert from 'node:assert/strict';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3000';
const MCP = process.env.SMOKE_MCP_URL ?? 'http://127.0.0.1:3100/mcp';
const PASSWORD = process.env.SMOKE_PASSWORD;
const TOKEN = process.env.SMOKE_MCP_TOKEN;
const CONTAINER = process.env.SMOKE_CONTAINER;
let rpcId = 0;
let workId;

/** Sign in like a browser form and return the session cookie. */
async function signIn() {
	const response = await fetch(`${BASE}/login`, {
		method: 'POST',
		redirect: 'manual',
		headers: { Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ password: PASSWORD, next: '/' })
	});
	const cookie = response.headers.getSetCookie().find((value) => value.includes('session='));
	assert.ok(cookie, `Sign-in returned no session cookie (${response.status})`);
	return cookie.split(';')[0];
}

/** Call an operator API as the signed-in dashboard. */
async function operator(cookie, path, init = {}) {
	const response = await fetch(`${BASE}${path}`, {
		...init,
		headers: { Origin: BASE, Cookie: cookie, 'Content-Type': 'application/json' }
	});
	return { status: response.status, body: await response.json().catch(() => ({})) };
}

/** Call one MCP tool with a work session and return its result. */
async function tool(name, args = {}) {
	if (name !== 'set_session' && !workId)
		workId = (
			await tool('set_session', {
				agent: 'Automatic access smoke test',
				goal: 'Verify automatic Brain access.'
			})
		).structuredContent.work_id;
	if (name !== 'set_session') args = { goal: `Verify ${name}.`, work_id: workId, ...args };
	const response = await fetch(MCP, {
		method: 'POST',
		headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: ++rpcId,
			method: 'tools/call',
			params: { name, arguments: args }
		})
	});
	const reply = await response.json();
	assert.ok(reply.result, `${name} failed: ${JSON.stringify(reply)}`);
	return reply.result;
}

/** Save the signed-in home dashboard, which must show the automatic access banner. */
async function screenshot(cookie, path) {
	const { chromium } = await import('playwright');
	const browser = await chromium.launch();
	try {
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		const [name, value] = cookie.split('=');
		await context.addCookies([{ name, value, url: BASE }]);
		const page = await context.newPage();
		await page.goto(`${BASE}/`);
		const banner = page.getByTestId('brain-auto-access-banner');
		await banner.waitFor({ timeout: 15_000 });
		await page.screenshot({ path });
		await banner.screenshot({ path: path.replace(/\.png$/, '-banner.png') });
	} finally {
		await browser.close();
	}
}

/** Run the operator and Brain steps in order. */
async function main() {
	assert.ok(
		PASSWORD && TOKEN && CONTAINER,
		'Set SMOKE_PASSWORD, SMOKE_MCP_TOKEN and SMOKE_CONTAINER'
	);
	const cookie = await signIn();
	const preview = await operator(cookie, `/api/brain/targets/${CONTAINER.slice(0, 12)}`);
	assert.equal(preview.status, 200, JSON.stringify(preview.body));
	const authorized = await operator(cookie, '/api/brain/auto-access', {
		method: 'POST',
		body: JSON.stringify({
			containerId: CONTAINER.slice(0, 12),
			startedAt: preview.body.startedAt,
			hours: 8,
			acceptRisks: true
		})
	});
	assert.equal(authorized.status, 201, JSON.stringify(authorized.body));

	const listed = (await tool('list_targets')).structuredContent;
	const available = listed.available?.find((item) => item.access_id === authorized.body.id);
	assert.ok(available, `Not available: ${JSON.stringify(listed)}`);
	const acquired = await tool('acquire_access', { access_id: available.access_id, minutes: 15 });
	assert.equal(acquired.isError, undefined, acquired.content[0].text);
	const targetId = acquired.structuredContent.target_id;
	const ran = await tool('execute', { target_id: targetId, command: 'pwd', wait_seconds: 10 });
	assert.equal(ran.structuredContent.exit_code, 0, JSON.stringify(ran.structuredContent));

	const status = await operator(cookie, '/api/brain');
	assert.equal(status.body.autoAccess[0].grantId, targetId);
	assert.equal(status.body.grants[0].autoAccessId, authorized.body.id);
	if (process.env.SMOKE_SCREENSHOT) await screenshot(cookie, process.env.SMOKE_SCREENSHOT);

	const released = await tool('release_access', { target_id: targetId });
	assert.equal(released.structuredContent.released, true);
	const after = await operator(cookie, '/api/brain');
	assert.equal(after.body.grants.length, 0);
	assert.equal(after.body.autoAccess.length, 1);
	const stopped = await operator(cookie, `/api/brain/auto-access/${authorized.body.id}`, {
		method: 'DELETE'
	});
	assert.equal(stopped.status, 200);
	const refused = await tool('acquire_access', { access_id: available.access_id });
	assert.equal(refused.isError, true);
	console.log('automatic access smoke test passed');
}

await main();
