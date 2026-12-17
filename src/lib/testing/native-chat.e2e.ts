/** Exercise the Agent app with OpenCode 2.4.4-shaped fixtures and the real dashboard UI. */
import { expect, test, type Page } from '@playwright/test';
import { loginTerminalTest } from './terminalFixtures';

interface Fixture {
	sessions: Record<string, unknown>[];
	messages: Record<string, unknown>[];
	permissions: Record<string, unknown>[];
	calls: Record<string, unknown>[];
}

const ARTIFACT = 'artifacts/example/index.html';
const DEFAULT_TOOLS = { devharbour: 'ask', openwork: 'ask', web: 'allow' };

const HOUR = 3_600_000;
const MODELS = {
	data: [
		{
			id: 'big-pickle',
			providerID: 'opencode',
			name: 'Big Pickle',
			provider: 'OpenCode Zen',
			context: 200_000
		},
		{
			id: 'sonnet',
			providerID: 'anthropic',
			name: 'Claude Sonnet',
			provider: 'Anthropic',
			context: 1_000_000
		}
	],
	default: { id: 'big-pickle', providerID: 'opencode' }
};

/** One session row as the bridge returns it. */
function session(id: string, title: string, updated: number, extra: Record<string, unknown> = {}) {
	return {
		id,
		title,
		created: updated,
		updated,
		worksIn: [],
		agent: 'build',
		busy: false,
		asks: 0,
		...extra
	};
}

/** Stub only the OpenCode bridge and its event stream; keep authentication and the UI real. */
async function setup(page: Page, sessions: Record<string, unknown>[] = []): Promise<Fixture> {
	const state: Fixture = { sessions, messages: [], permissions: [], calls: [] };
	await page.addInitScript(() => {
		class FakeEvents {
			onopen: (() => void) | null = null;
			onmessage: ((event: { data: string }) => void) | null = null;
			onerror: (() => void) | null = null;
			close() {}
		}
		Object.defineProperty(window, 'EventSource', { value: FakeEvents, configurable: true });
	});
	await loginTerminalTest(page);
	await page.route('**/api/ai/chat**', async (route) => {
		const request = route.request();
		if (request.method() === 'GET') {
			const query = new URL(request.url()).searchParams;
			const action = query.get('action');
			if (action === 'models') return route.fulfill({ json: MODELS });
			if (action === 'sessions') return route.fulfill({ json: { data: state.sessions } });
			if (action === 'artifacts')
				return route.fulfill({
					json: { data: [{ path: ARTIFACT, name: 'Example chart', size: 24, updated: Date.now() }] }
				});
			if (action === 'artifact' && query.get('path') === ARTIFACT)
				return route.fulfill({ json: { html: '<h1>Example chart</h1>' } });
			if (action === 'snapshot') {
				const s = state.sessions.find((x) => x.id === query.get('session'));
				return route.fulfill({
					json: {
						messages: [...state.messages].reverse(),
						permissions: state.permissions,
						inbox: [],
						busy: state.permissions.length > 0,
						info: {
							id: s?.id,
							title: s?.title,
							model: s?.model,
							agent: s?.agent,
							worksIn: s?.worksIn ?? [],
							tools: s?.tools ?? DEFAULT_TOOLS
						}
					}
				});
			}
			return route.fulfill({ status: 404, json: { message: 'Not in this fixture.' } });
		}
		const body = request.postDataJSON();
		state.calls.push(body);
		if (body.action === 'create') {
			state.sessions = [session('ses_new', '', Date.now()), ...state.sessions];
			return route.fulfill({ json: { data: { id: 'ses_new' } } });
		}
		if (body.action === 'prompt') {
			state.messages.push({
				id: body.id,
				type: 'user',
				text: body.text,
				files: [{ name: 'devharbour-works-in.txt' }]
			});
			state.sessions = state.sessions.map((s) =>
				s.id === body.session ? { ...s, title: 'Explain grants' } : s
			);
			return route.fulfill({ json: { data: { id: body.id } } });
		}
		if (body.action === 'archive') {
			const target = state.sessions.find((s) => s.id === body.session);
			if (body.archived) state.sessions = state.sessions.filter((s) => s.id !== body.session);
			else if (target === undefined)
				state.sessions = [session(body.session, 'Restored', Date.now()), ...state.sessions];
		}
		if (body.action === 'rename')
			state.sessions = state.sessions.map((s) =>
				s.id === body.session ? { ...s, title: body.title } : s
			);
		if (body.action === 'tools')
			state.sessions = state.sessions.map((s) =>
				s.id === body.session ? { ...s, tools: body.tools } : s
			);
		if (body.action === 'permission') state.permissions = [];
		return route.fulfill({ json: {} });
	});
	return state;
}

test('a new session starts empty, creates itself on the first send and joins the history', async ({
	page
}) => {
	const state = await setup(page, [session('ses_old', 'Older work', Date.now() - 30 * 24 * HOUR)]);
	await page.getByRole('link', { name: 'Brimi' }).click();
	await expect(page.getByRole('heading', { name: 'What are we working on?' })).toBeVisible();
	const dock = page.getByRole('navigation', { name: 'DevHarbour app dock' });
	await expect(dock.locator('a[aria-label="Home"] + a')).toHaveAccessibleName('Brimi');
	const composer = page.locator('[data-brimi-composer]');
	const puffin = page.locator('[data-brimi-perch]');
	await expect(composer.getByRole('textbox', { name: 'Message to Brimi' })).toBeVisible();
	await expect(composer.getByRole('button', { name: 'Choose containers' })).toBeVisible();
	await expect(puffin).toBeVisible();
	const frame = await composer.boundingBox();
	const avatar = await puffin.boundingBox();
	if (!frame || !avatar) throw new Error('Brimi and the composer must be visible');
	expect(Math.abs(frame.y - (avatar.y + avatar.height))).toBeLessThanOrEqual(1);
	await expect(page.getByText('Empty scratch folder')).toHaveCount(0);
	await page
		.getByRole('button', { name: 'Explain how DevHarbour grants limit what you can do' })
		.click();
	await page.getByRole('button', { name: 'Send' }).click();
	await expect.poll(() => state.calls.map((c) => c.action)).toEqual(['create', 'prompt']);
	expect(state.calls[0]).toMatchObject({
		worksIn: [],
		agent: 'build',
		model: MODELS.default,
		tools: DEFAULT_TOOLS
	});
	expect(state.calls[1]).toMatchObject({
		session: 'ses_new',
		text: 'Explain how DevHarbour grants limit what you can do'
	});
	expect(String(state.calls[1].id)).toMatch(/^msg_/);
	const rail = page.getByRole('complementary', { name: 'Agent sessions' });
	await expect(rail.getByRole('button', { name: /^Explain grants/ })).toBeVisible();
	await expect(page.getByLabel('Your message')).toHaveText(
		'Explain how DevHarbour grants limit what you can do'
	);
	await expect(page.getByText('devharbour-works-in.txt')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add container' })).toBeVisible();
	await expect(page.getByText('Empty scratch folder')).toHaveCount(0);
});

test('the history groups sessions, puts waiting ones first, searches, renames and archives with undo', async ({
	page
}) => {
	const now = Date.now();
	const state = await setup(page, [
		session('ses_wait', 'Restart the FIXM adapter', now - HOUR, { busy: true, asks: 1 }),
		session('ses_today', 'AMQP smoke test', now - 60_000, { busy: true }),
		session('ses_month', 'Jama export notes', now - 40 * 24 * HOUR)
	]);
	await page.getByRole('link', { name: 'Brimi' }).click();
	const rail = page.getByRole('complementary', { name: 'Agent sessions' });
	const headings = rail.getByRole('heading');
	await expect(headings.first()).toContainText('Needs your answer');
	await expect(headings.nth(1)).toHaveText('Today');
	await expect(rail.getByText('Working')).toBeVisible();
	await rail.getByLabel('Search sessions').fill('amqp');
	await expect(rail.getByRole('button', { name: /^AMQP smoke test/ })).toBeVisible();
	await expect(rail.getByRole('button', { name: /^Jama export notes/ })).toHaveCount(0);
	await rail.getByLabel('Clear search').click();

	await rail.getByRole('button', { name: 'Actions for Jama export notes' }).click();
	await rail.getByRole('menuitem', { name: 'Rename' }).click();
	const title = page.getByLabel('Session title');
	await title.fill('Jama export plan');
	await title.press('Enter');
	await expect
		.poll(() => state.calls.find((c) => c.action === 'rename'))
		.toMatchObject({ session: 'ses_month', title: 'Jama export plan' });

	await rail.getByRole('button', { name: 'Actions for Jama export plan' }).click();
	await rail.getByRole('menuitem', { name: 'Archive' }).click();
	await expect(rail.getByRole('button', { name: /^Jama export plan/ })).toHaveCount(0);
	await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
	await expect
		.poll(() => state.calls.filter((c) => c.action === 'archive').map((c) => c.archived))
		.toEqual([true, false]);
});

test('the model picker groups providers, filters, and switches the session model', async ({
	page
}) => {
	const state = await setup(page, [
		session('ses_m', 'Model test', Date.now(), { model: MODELS.default })
	]);
	await page.getByRole('link', { name: 'Brimi' }).click();
	await page.getByRole('button', { name: /^Model test/ }).click();
	await page.getByRole('button', { name: /Big Pickle/ }).click();
	const list = page.getByRole('listbox', { name: 'Models' });
	await expect(list.getByText('OpenCode Zen')).toBeVisible();
	await expect(list.getByText('Anthropic')).toBeVisible();
	await page.getByLabel('Search models').fill('sonnet');
	await expect(list.getByRole('option')).toHaveCount(1);
	await list.getByRole('option', { name: /Claude Sonnet/ }).click();
	await expect
		.poll(() => state.calls.find((c) => c.action === 'model'))
		.toMatchObject({
			session: 'ses_m',
			model: { id: 'sonnet', providerID: 'anthropic' }
		});
	await page.getByRole('radio', { name: 'Plan' }).click();
	await expect
		.poll(() => state.calls.find((c) => c.action === 'agent'))
		.toMatchObject({ agent: 'plan' });
});

test('the transcript folds reasoning, groups commands by container, and asks before a command', async ({
	page
}) => {
	const state = await setup(page, [
		session('ses_t', 'Transcript', Date.now(), { busy: true, asks: 1 })
	]);
	state.messages = [
		{ id: 'msg_u', type: 'user', text: 'Why does the check fail?' },
		{
			id: 'msg_a',
			type: 'assistant',
			content: [
				{ type: 'reasoning', text: 'Run the type check first.' },
				{
					type: 'tool',
					id: 't1',
					name: 'devharbour_execute',
					state: {
						status: 'completed',
						input: { target_id: 'g_fixture', command: 'npm run check', goal: 'Type-check.' },
						content: [
							{
								type: 'text',
								text: JSON.stringify({
									status: 'exited',
									exit_code: 1,
									output: 'svelte-check found 1 error'
								})
							}
						]
					}
				},
				{
					type: 'text',
					text: 'Rename the read:\n\n```diff\n- state.retired\n+ state.retiredIds\n```'
				}
			]
		}
	];
	state.permissions = [
		{
			id: 'per_1',
			sessionID: 'ses_t',
			action: 'devharbour_execute',
			resources: ['*'],
			metadata: {
				input: { target_id: 'g_fixture', command: 'npm run check', goal: 'Check again.' }
			}
		}
	];
	await page.getByRole('link', { name: 'Brimi' }).click();
	await page.getByRole('button', { name: /^Transcript/ }).click();
	await expect(page.getByRole('button', { name: 'Reasoning' })).toBeVisible();
	await expect(page.getByText('Run the type check first.')).toHaveCount(0);
	const card = page.getByRole('region', { name: /Commands in/ });
	await expect(card).toContainText('Worked in');
	await expect(card).toContainText('npm run check');
	await expect(card).toContainText('exit 1');
	await expect(page.locator('.code-block .code-lang')).toHaveText('diff');
	await expect(page.locator('.code-block .diff-add')).toHaveText('+ state.retiredIds');
	await expect(page.getByRole('button', { name: 'Copy' })).toBeVisible();
	const ask = page.getByRole('region', { name: 'Permission request' });
	await expect(ask).toContainText('Check again.');
	await ask.getByRole('button', { name: 'Allow for this session' }).click();
	await expect
		.poll(() => state.calls.find((c) => c.action === 'permission'))
		.toMatchObject({ permission: 'per_1', decision: 'session' });
});

test('OpenWork sign-in shows the device code, waits for approval and then offers only OpenWork models', async ({
	page
}) => {
	await setup(page);
	let signedIn = false;
	let polls = 0;
	const openworkModels = {
		data: [
			{
				id: 'gwm_sonnet',
				providerID: 'ipr_tern',
				name: 'Claude Sonnet via OpenWork',
				provider: 'OpenWork',
				context: 1_000_000
			}
		],
		default: { id: 'gwm_sonnet', providerID: 'ipr_tern' },
		policy: 'openwork'
	};
	// Registered after setup, so it answers OpenWork requests first and passes the rest on.
	await page.route('**/api/ai/chat**', async (route) => {
		const request = route.request();
		const query = new URL(request.url()).searchParams;
		if (request.method() === 'GET' && query.get('action') === 'openwork')
			return route.fulfill({ json: { available: true, connected: signedIn } });
		if (request.method() === 'GET' && query.get('action') === 'models' && signedIn)
			return route.fulfill({ json: openworkModels });
		if (request.method() === 'GET' && query.get('action') === 'openworkAttempt') {
			polls += 1;
			signedIn = polls >= 2;
			return route.fulfill({ json: { status: signedIn ? 'complete' : 'pending' } });
		}
		if (request.method() === 'POST' && request.postDataJSON().action === 'openworkLogin')
			return route.fulfill({
				json: {
					attempt: 'con_test1',
					url: 'https://app.openworklabs.com/device?user_code=ABCD1234',
					instructions: 'Open the link and confirm the code ABCD-1234'
				}
			});
		return route.fallback();
	});
	await page.getByRole('link', { name: 'Brimi' }).click();
	const panel = page.getByRole('region', { name: 'OpenWork sign-in' });
	await expect(panel).toBeVisible();
	await panel.getByRole('button', { name: 'Sign in to OpenWork' }).click();
	await expect(panel.locator('[data-openwork-code]')).toHaveText('ABCD-1234');
	await expect(panel.getByRole('link', { name: 'Open sign-in page' })).toHaveAttribute(
		'href',
		'https://app.openworklabs.com/device?user_code=ABCD1234'
	);
	await expect(panel).toContainText('Signed in to OpenWork', { timeout: 10_000 });
	await expect(page.getByRole('button', { name: /Claude Sonnet via OpenWork/ })).toBeVisible({
		timeout: 10_000
	});
	await page.getByRole('button', { name: /Claude Sonnet via OpenWork/ }).click();
	await expect(page.getByText('Only OpenWork models are offered, by Tern policy.')).toBeVisible();
	await expect(page.getByRole('option', { name: /Big Pickle/ })).toHaveCount(0);
});

test('the Session panel shows usage, defaults Gateway to Ask and saves tool changes', async ({
	page
}) => {
	const state = await setup(page, [
		session('ses_usage', 'Usage test', Date.now(), { model: MODELS.default })
	]);
	state.messages = [
		{ id: 'msg_u', type: 'user', text: 'Show the usage.' },
		{
			id: 'msg_a',
			type: 'assistant',
			content: [{ type: 'text', text: 'Done.' }],
			cost: 0.04,
			tokens: { input: 200, output: 20 },
			time: { created: 1000, completed: 3000 }
		}
	];
	await page.getByRole('link', { name: 'Brimi' }).click();
	await page.getByRole('button', { name: /^Usage test/ }).click();
	await page.getByRole('button', { name: 'Session usage and tools' }).click();
	const panel = page.getByRole('complementary', { name: 'Session', exact: true });
	await expect(panel.getByRole('region', { name: 'Usage' })).toContainText('$0.04');
	const gateway = panel.getByRole('radiogroup', { name: 'OpenWork Gateway access' });
	await expect(gateway.getByRole('radio', { name: 'Ask' })).toBeChecked();
	await gateway.getByRole('radio', { name: 'Off' }).click();
	await expect
		.poll(() => state.calls.find((c) => c.action === 'tools'))
		.toMatchObject({ session: 'ses_usage', tools: { ...DEFAULT_TOOLS, openwork: 'off' } });
	await expect(gateway.getByRole('radio', { name: 'Off' })).toBeChecked();
	await panel.getByRole('button', { name: /Example chart/ }).click();
	const artifact = page.getByRole('region', { name: 'Artifact example' });
	await expect(
		artifact.frameLocator('iframe').getByRole('heading', { name: 'Example chart' })
	).toBeVisible();
	await expect(artifact.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
	await artifact.getByRole('radio', { name: 'Code' }).click();
	await expect(artifact.locator('pre')).toHaveText('<h1>Example chart</h1>');
});

test('one reply combines tool steps and renders an isolated HTML preview', async ({ page }) => {
	const state = await setup(page, [session('ses_preview', 'Preview test', Date.now())]);
	const tool = (id: string, name: string, input: object, result: object) => ({
		type: 'tool',
		id,
		name,
		state: { status: 'completed', input, content: [{ type: 'text', text: JSON.stringify(result) }] }
	});
	state.messages = [
		{ id: 'msg_u', type: 'user', text: 'Build the demo.' },
		{
			id: 'msg_a1',
			type: 'assistant',
			content: [
				tool(
					't1',
					'devharbour_execute',
					{ command: 'npm run build' },
					{ execution_id: 'x_fixture', status: 'running', output: '[1/2] Start' }
				)
			]
		},
		{
			id: 'msg_a2',
			type: 'assistant',
			content: [
				tool(
					't2',
					'devharbour_read_output',
					{ execution_id: 'x_fixture' },
					{ status: 'exited', exit_code: 0, output: '[2/2] Done' }
				),
				{ type: 'text', text: '```html\n<h1>Build complete</h1>\n```' }
			]
		}
	];
	await page.getByRole('link', { name: 'Brimi' }).click();
	await page.getByRole('button', { name: /^Preview test/ }).click();
	const reply = page.getByRole('article', { name: 'Brimi response' });
	await expect(reply).toHaveCount(1);
	await expect(reply.getByText('read output ×1')).toBeVisible();
	await expect(reply.getByText('Running', { exact: true })).toHaveCount(0);
	await expect(
		reply.frameLocator('iframe').getByRole('heading', { name: 'Build complete' })
	).toBeVisible();
	await reply.getByRole('button', { name: 'Code', exact: true }).click();
	await expect(reply.locator('pre')).toHaveText('<h1>Build complete</h1>');
});
