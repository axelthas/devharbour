/** Phone-level regressions for the Brimi chat and the combined Docker list. */
import { expect, test, type Page } from '@playwright/test';
import type { ContainerData } from '$lib/types';

test.use({
	viewport: { width: 393, height: 852 },
	isMobile: true,
	hasTouch: true,
	userAgent:
		'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
});

const TOOLS = { devharbour: 'ask', openwork: 'ask', web: 'allow' };
const containers: ContainerData[] = [
	{
		id: 'aaaaaaaaaaaa',
		name: '/devbox',
		projectName: 'devharbour',
		state: 'running',
		isDevcontainer: true,
		ports: {},
		image: 'devbox'
	},
	{
		id: 'bbbbbbbbbbbb',
		name: '/ice-atm',
		projectName: 'ice-atm',
		state: 'running',
		isDevcontainer: false,
		composeProject: 'ice-stack',
		composeService: 'atm',
		ports: { '3000': '43000' },
		image: 'ice'
	},
	{
		id: 'cccccccccccc',
		name: '/ice-db',
		projectName: 'ice-db',
		state: 'exited',
		isDevcontainer: false,
		composeProject: 'ice-stack',
		composeService: 'database',
		ports: {},
		image: 'postgres'
	},
	{
		id: 'dddddddddddd',
		name: '/registry',
		projectName: 'registry',
		state: 'running',
		isDevcontainer: false,
		ports: { '5000': '45000' },
		image: 'registry'
	}
];

/** Sign in to the real server, but replace Docker and OpenCode data with fixtures. */
async function setup(page: Page) {
	const state: {
		calls: Record<string, unknown>[];
		sessions: Record<string, unknown>[];
		messages: Record<string, unknown>[];
		permissions: Record<string, unknown>[];
		busy: boolean;
	} = { calls: [], sessions: [], messages: [], permissions: [], busy: false };
	await page.addInitScript(() => {
		class FakeEvents {
			onopen: (() => void) | null = null;
			onmessage: ((event: { data: string }) => void) | null = null;
			onerror: (() => void) | null = null;
			close() {}
		}
		Object.defineProperty(window, 'EventSource', { value: FakeEvents, configurable: true });
	});
	const baseURL = test.info().project.use.baseURL;
	if (!baseURL) throw new Error('The Brimi tests require a baseURL.');
	await page.request.post('/login', {
		form: { password: 'playwright-test-password' },
		headers: { Origin: new URL(baseURL).origin, 'x-sveltekit-action': 'true' }
	});
	await page.route('**/api/containers', (route) => route.fulfill({ json: containers }));
	await page.route('**/api/brain', (route) =>
		route.fulfill({ json: { enabled: true, grants: [], executions: [], audit: [] } })
	);
	await page.route('**/api/brain/targets/*', (route) =>
		route.fulfill({
			json: {
				containerId: 'aaaaaaaaaaaa',
				containerName: 'devbox',
				kind: 'devcontainer',
				startedAt: '2026-01-01T00:00:00Z',
				user: 'axel',
				userSource: 'the image user',
				exposure: []
			}
		})
	);
	await page.route('**/api/ai/chat**', async (route) => {
		const request = route.request();
		if (request.method() === 'GET') {
			const action = new URL(request.url()).searchParams.get('action');
			if (action === 'sessions') return route.fulfill({ json: { data: state.sessions } });
			if (action === 'models')
				return route.fulfill({
					json: {
						data: [{ id: 'fixture', providerID: 'test', name: 'Fixture model' }],
						default: { id: 'fixture', providerID: 'test' }
					}
				});
			if (action === 'openwork')
				return route.fulfill({ json: { available: false, connected: false } });
			if (action === 'artifacts') return route.fulfill({ json: { data: [] } });
			if (action === 'snapshot')
				return route.fulfill({
					json: {
						messages: [...state.messages].reverse(),
						permissions: state.permissions,
						inbox: [],
						busy: state.busy,
						info: {
							id: 'ses_mobile',
							title: 'Explain grants',
							agent: 'build',
							worksIn: ['devbox'],
							tools: TOOLS,
							model: { id: 'fixture', providerID: 'test' }
						}
					}
				});
			return route.fulfill({ status: 404, json: { message: 'Not in fixture.' } });
		}
		const body = request.postDataJSON();
		state.calls.push(body);
		if (body.action === 'create') {
			state.sessions = [
				{
					id: 'ses_mobile',
					title: 'Explain grants',
					created: Date.now(),
					updated: Date.now(),
					worksIn: body.worksIn,
					agent: 'build',
					busy: true,
					asks: 0
				}
			];
			return route.fulfill({ json: { data: { id: 'ses_mobile' } } });
		}
		if (body.action === 'prompt') {
			state.messages.push({ id: body.id, type: 'user', text: body.text });
			state.busy = true;
			return route.fulfill({ json: { data: { id: body.id } } });
		}
		if (body.action === 'permission') state.permissions = [];
		return route.fulfill({ json: {} });
	});
	return state;
}

/** Simulate the VisualViewport events that a phone keyboard sends; desktop Playwright has no IME. */
async function mockKeyboard(page: Page) {
	await page.addInitScript(() => {
		let height: number | undefined;
		let offsetTop = 0;
		const viewport = new EventTarget();
		Object.defineProperties(viewport, {
			height: { get: () => height ?? window.innerHeight },
			offsetTop: { get: () => offsetTop }
		});
		Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
		window.addEventListener('brimi-test-viewport', (event) => {
			({ height, offsetTop } = (event as CustomEvent).detail);
			viewport.dispatchEvent(new Event('resize'));
			viewport.dispatchEvent(new Event('scroll'));
		});
	});
	return (height: number, offsetTop = 0) =>
		page.evaluate(
			(detail) => window.dispatchEvent(new CustomEvent('brimi-test-viewport', { detail })),
			{ height, offsetTop }
		);
}

for (const existing of [false, true]) {
	test(`keyboard keeps the ${existing ? 'existing' : 'new'} chat composer above the keyboard`, async ({
		page
	}) => {
		const state = await setup(page);
		const viewport = await mockKeyboard(page);
		if (existing) {
			state.sessions = [{ id: 'ses_mobile', title: 'Keyboard history', worksIn: [] }];
			state.messages = Array.from({ length: 60 }, (_, index) => ({
				id: `message-${index}`,
				type: 'user',
				text: `History message ${index}`
			}));
		}
		await page.goto('/mobile/brimi');
		const nav = page.getByRole('navigation', { name: 'Sections' });
		const scroll = page.locator('[data-brimi-scroll]');
		const input = page.getByRole('textbox', { name: 'Message to Brimi' });
		const send = page.getByRole('button', { name: 'Send', exact: true });
		const bottomGap = () =>
			scroll.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
		if (existing) {
			await page.getByRole('button', { name: 'Sessions' }).click();
			await page.getByRole('button', { name: /Keyboard history/ }).click();
			await expect(page.getByText('History message 59', { exact: true })).toBeVisible();
			await expect.poll(bottomGap).toBeLessThanOrEqual(1);
		} else {
			await expect(nav).toBeVisible();
			await expect(scroll.getByRole('heading', { name: 'What are we working on?' })).toBeVisible();
		}
		const screen = page.getByTestId('mobile-brimi');
		await expect(page.locator('body')).toHaveCSS('position', 'fixed');
		const beforeFocus = await input.boundingBox();
		await input.tap();
		// Safari can focus and pan before dispatching the viewport resize.
		await expect(nav).toBeHidden();
		await expect(input).toBeFocused();
		expect((await input.boundingBox())?.y).toBe(beforeFocus?.y);
		// 852 - 440 - 340 = 72px below the viewport, less than the old keyboard threshold.
		await viewport(440, 340);
		await input.fill('First line\nSecond line\nThird line\nFourth line\nFifth line\nSixth line');
		await expect(input).toHaveCSS('font-size', '16px');
		await expect.poll(async () => (await screen.boundingBox())?.y).toBe(340);
		for (const control of [input, send]) {
			const box = await control.boundingBox();
			expect(box).not.toBeNull();
			expect(box!.y).toBeGreaterThanOrEqual(340);
			expect(box!.y + box!.height).toBeLessThanOrEqual(780);
			expect(
				await control.evaluate((element) => {
					const { x, y, width, height } = element.getBoundingClientRect();
					return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
				})
			).toBe(true);
		}
		const composer = await page.locator('[data-brimi-composer]').boundingBox();
		expect(composer!.y + composer!.height).toBeCloseTo(772, 0);
		await page.evaluate(() => window.scrollTo(0, 300));
		expect(await page.evaluate(() => window.scrollY)).toBe(0);
		if (existing) {
			await expect.poll(bottomGap).toBeLessThanOrEqual(1);
			await scroll.evaluate((element) => (element.scrollTop = 240));
			await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(240);
		}
		await input.blur();
		// Keep the tabs hidden until the shrinking keyboard has cleared the viewport.
		await expect(nav).toBeHidden();
		await viewport(852);
		await expect(input).toHaveValue(/^First line/);
		if (existing) {
			await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(240);
		} else {
			await expect(nav).toBeVisible();
			await nav.getByRole('link', { name: 'Containers' }).click();
			await expect(page).toHaveURL(/\/mobile\/containers$/);
			await expect(page.locator('body')).not.toHaveCSS('position', 'fixed');
		}
	});
}

test('Brimi starts a real session, shows thinking and retains reviewed grants', async ({
	page
}) => {
	const state = await setup(page);
	await page.goto('/mobile/brimi');
	await expect(page.getByRole('heading', { name: 'Brimi', level: 1 })).toBeVisible();
	await expect(page.locator('[data-brimi-perch]')).toHaveCount(0);
	await expect(
		page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Brimi' })
	).toHaveAttribute('aria-current', 'page');
	await expect(page.getByRole('link', { name: 'Brain', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Choose containers' }).click();
	const sheet = page.getByRole('dialog', { name: 'Works in' });
	await expect(sheet).toBeVisible();
	await expect(sheet.getByText('devharbour')).toBeVisible();
	await sheet.getByRole('button', { name: /devharbour/ }).click();
	await sheet.getByRole('button', { name: 'Review grant' }).first().click();
	const review = page.getByRole('dialog', { name: 'Grant Brain access' });
	await expect(review).toBeVisible();
	await expect(review.getByText('axel', { exact: true }).first()).toBeVisible();
	// Opening review must never create a grant on its own.
	await review.getByRole('button', { name: 'Close' }).click();
	await page.getByRole('textbox', { name: 'Message to Brimi' }).fill('Explain grants');
	await page.getByRole('button', { name: 'Send', exact: true }).click();
	await expect.poll(() => state.calls.map((call) => call.action)).toEqual(['create', 'prompt']);
	expect(state.calls[0]).toMatchObject({ worksIn: ['devbox'], agent: 'build', tools: TOOLS });
	await expect(page.getByText('Brimi is thinking')).toBeVisible();
	await page.evaluate(() =>
		document.documentElement.style.setProperty('--visual-viewport-height', '520px')
	);
	const composer = await page.locator('[data-brimi-composer]').boundingBox();
	expect(composer && composer.y + composer.height).toBeLessThanOrEqual(521);
	await page.evaluate(() =>
		document.documentElement.style.removeProperty('--visual-viewport-height')
	);
	await expect(page.getByRole('navigation', { name: 'Sections' })).toHaveCount(0);
	await expect(page.locator('[data-brimi-perch]')).toHaveCount(0);
	await page.getByRole('button', { name: 'Session settings' }).click();
	await expect(
		page.getByRole('dialog', { name: 'Session settings' }).getByLabel('Model', { exact: true })
	).toBeVisible();
	await page
		.getByRole('dialog', { name: 'Session settings' })
		.getByRole('button', { name: 'Done' })
		.click();
	await page.goBack();
	await expect(page.getByRole('heading', { name: 'Brimi', level: 1 })).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
	await page.goForward();
	await expect(page.getByText('Brimi is thinking')).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Sections' })).toHaveCount(0);
	await page.goBack();
	await expect(page.getByRole('heading', { name: 'Brimi', level: 1 })).toBeVisible();
	expect(state.calls.some((call) => call.action === 'interrupt')).toBe(false);
	await page.getByRole('button', { name: 'Sessions' }).click();
	await expect(
		page.getByRole('dialog', { name: 'Sessions' }).getByText('Explain grants')
	).toBeVisible();
});

test('permission choices are separate from the thinking state and send the selected decision', async ({
	page
}) => {
	const state = await setup(page);
	state.sessions = [
		{
			id: 'ses_mobile',
			title: 'Review command',
			created: Date.now(),
			updated: Date.now(),
			worksIn: ['devbox'],
			agent: 'build',
			busy: true,
			asks: 1
		}
	];
	state.permissions = [
		{
			id: 'p1',
			sessionID: 'ses_mobile',
			action: 'devharbour_execute',
			resources: [],
			message: 'Run the check',
			metadata: { input: { command: 'npm run check', goal: 'Check types' } }
		}
	];
	state.busy = true;
	await page.goto('/mobile/brimi');
	await page.getByRole('button', { name: 'Sessions' }).click();
	await page.getByRole('dialog', { name: 'Sessions' }).getByText('Review command').click();
	const permission = page.getByRole('region', { name: 'Permission request' });
	await expect(permission).toBeVisible();
	await expect(page.getByText('Brimi is thinking')).toHaveCount(0);
	for (const name of ['Allow once', 'Allow for this session', 'Deny']) {
		const button = permission.getByRole('button', { name });
		await expect(button).toBeVisible();
		const box = await button.boundingBox();
		expect(box?.height).toBeGreaterThanOrEqual(44);
	}
	await permission.getByRole('button', { name: 'Allow once' }).click();
	await expect
		.poll(() => state.calls.find((call) => call.action === 'permission'))
		.toMatchObject({ session: 'ses_mobile', permission: 'p1', decision: 'once' });
});

test('containers, Compose services and standalone containers share one filter and retain details', async ({
	page
}) => {
	await setup(page);
	await page.goto('/mobile/containers');
	await expect(page.getByTestId('container-row').filter({ hasText: 'devharbour' })).toBeVisible();
	await expect(page.getByTestId('stack-row').filter({ hasText: 'ice-stack' })).toBeVisible();
	await expect(page.getByTestId('standalone-row').filter({ hasText: 'registry' })).toBeVisible();
	await page.getByTestId('stack-row').filter({ hasText: 'ice-stack' }).click();
	await expect(page.getByRole('link', { name: /atm/ })).toBeVisible();
	await expect(page.getByRole('link', { name: /database/ })).toHaveCount(0);
	await page.getByRole('radio', { name: /Stopped/ }).click();
	await expect(page.getByRole('link', { name: /database/ })).toBeVisible();
	await expect(page.getByTestId('container-row')).toHaveCount(0);
	await page.getByRole('radio', { name: 'All', exact: true }).click();
	await page.getByPlaceholder('Search containers, stacks, services').fill('registry');
	await expect(page.getByTestId('standalone-row')).toHaveCount(1);
	await expect(page.getByTestId('stack-row')).toHaveCount(0);
	await page.getByPlaceholder('Search containers, stacks, services').fill('atm');
	await expect(page.getByTestId('stack-row').filter({ hasText: 'ice-stack' })).toBeVisible();
	await page.getByRole('link', { name: /Stack details and controls/ }).click();
	await expect(page).toHaveURL(/\/mobile\/services\/ice-stack$/);
	await expect(
		page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Containers' })
	).toHaveAttribute('aria-current', 'page');
});
