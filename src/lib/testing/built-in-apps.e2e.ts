/** Exercise the built-in dock destinations and desktop Problems with disposable requests. */
import { expect, test, type Page } from '@playwright/test';
import { loginTerminalTest } from './terminalFixtures';

test('Activity and local Terminal open in the main area with no desktop drawer', async ({
	page
}) => {
	await loginTerminalTest(page);
	await page.getByRole('link', { name: 'Activity' }).click();
	await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
	await expect(page.getByRole('region', { name: 'Activity runs' })).toHaveCount(1);
	await page.getByRole('link', { name: 'DevHarbour Terminal' }).click();
	await expect(page.getByRole('heading', { name: 'DevHarbour Terminal' })).toBeVisible();
	await expect(page.getByText('Docker host access')).toBeVisible();
	await expect(page.getByRole('button', { name: 'New shell' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Toggle terminal drawer' })).toHaveCount(0);
});

test('old AI folder links return to Home without exposing a folder browser', async ({ page }) => {
	await loginTerminalTest(page);
	await page.goto('/ai?path=%2Fworkspaces%2Fold-bookmark');
	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { name: 'Local Workspaces' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'AI folders' })).toHaveCount(0);
	const invalid = await page.request.get('/ai?tool=opencode');
	expect(invalid.status()).toBe(400);
});

test('Home shows apply progress and failures but stays quiet after success', async ({ page }) => {
	await loginTerminalTest(page);
	const operation = { id: 'fixture-apply', phase: 'health', message: 'Checking fixture readiness' };
	await page.route('**/api/settings/apply', (route) => route.fulfill({ json: { operation } }));
	await page.route('**/api/settings', (route) =>
		route.fulfill({ json: { available: true, pending: false } })
	);
	await page.reload();
	const banner = page.getByTestId('settings-status-banner');
	await expect(banner).toContainText('Checking fixture readiness');
	operation.phase = 'failed';
	operation.message = 'Fixture readiness failed';
	await expect(banner).toContainText(operation.message);
	operation.phase = 'succeeded';
	await expect(banner).toHaveCount(0);
	const polled = page.waitForResponse((response) => response.url().endsWith('/api/settings'));
	await page.reload();
	await polled;
	await expect(banner).toHaveCount(0);
});

test('dismissing a request failure leaves its details in Problems', async ({ page }) => {
	await loginTerminalTest(page);
	await page.route('**/api/containers', (route) =>
		route.fulfill({ status: 503, json: { message: 'Fixture: containers unavailable.' } })
	);
	await page.reload();
	const notice = page.getByRole('alert').filter({ hasText: 'Fixture: containers unavailable.' });
	await expect(notice).toBeVisible();
	await notice.getByRole('button', { name: 'Dismiss error' }).click();
	await expect(notice).toHaveCount(0);
	await page.getByRole('button', { name: 'Problems, 1 new' }).click();
	const history = page.getByRole('region', { name: 'Problems' });
	const entry = history.getByText('Fixture: containers unavailable.', { exact: false });
	// Playwright's visibility check alone does not detect clipping by the toolbar.
	await expect
		.poll(() =>
			entry.evaluate((element) => {
				const { x, y, width, height } = element.getBoundingClientRect();
				return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
			})
		)
		.toBe(true);
	await expect(page.getByRole('button', { name: 'Problems', exact: true })).toBeVisible();
	await history.getByRole('button', { name: 'Clear history' }).click();
	await page.getByRole('button', { name: /^Problems/ }).click();
	await expect(history).toContainText('No problems recorded.');
});

/** Serve one Agent session from the chat bridge, so the TUI view has a session to open. */
async function mockAgentSession(page: Page) {
	await page.route('**/api/ai/chat**', (route) => {
		const action = new URL(route.request().url()).searchParams.get('action');
		if (action === 'sessions')
			return route.fulfill({
				json: {
					data: [
						{
							id: 'ses_tui',
							title: 'TUI fixture',
							created: Date.now(),
							updated: Date.now(),
							worksIn: [],
							agent: 'build',
							busy: false,
							asks: 0
						}
					]
				}
			});
		if (action === 'models') return route.fulfill({ json: { data: [], default: null } });
		if (action === 'snapshot')
			return route.fulfill({
				json: {
					messages: [],
					permissions: [],
					inbox: [],
					busy: false,
					info: { id: 'ses_tui', worksIn: [] }
				}
			});
		return route.fulfill({ status: 404, json: { message: 'Not in this fixture.' } });
	});
}

test('OpenCode launch is explicit and a failed launch can be dismissed', async ({ page }) => {
	await loginTerminalTest(page);
	let attempts = 0;
	await page.route('**/api/ai/open', (route) => {
		attempts++;
		return route.fulfill({ status: 503, json: { message: 'Fixture: OpenCode unavailable.' } });
	});
	await mockAgentSession(page);
	await page.getByRole('link', { name: 'Agent' }).click();
	await page.getByRole('button', { name: /^TUI fixture/ }).click();
	await page.getByRole('button', { name: 'TUI', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'OpenCode TUI' })).toBeVisible();
	expect(attempts).toBe(0);
	await page.getByRole('button', { name: 'Open in TUI' }).click();
	const notice = page.getByRole('alert').filter({ hasText: 'Fixture: OpenCode unavailable.' });
	await expect(notice).toBeVisible();
	expect(attempts).toBe(1);
	await notice.getByRole('button', { name: 'Dismiss error' }).click();
	await expect(notice).toHaveCount(0);
});

test('the engine menu opens below the Terminal header and stays in the viewport', async ({
	page
}) => {
	await loginTerminalTest(page);
	await page.getByRole('link', { name: 'DevHarbour Terminal' }).click();
	// The switcher shows only for an active shell tab.
	await page.getByRole('button', { name: 'New shell' }).click();
	const trigger = page.locator('[data-terminal-engine-switcher]');
	await trigger.click();
	const menu = page.getByRole('menu', { name: 'Terminal engine' });
	await expect(menu).toBeVisible();
	await expect(menu).toHaveAttribute('data-placement', 'below');
	const button = (await trigger.boundingBox())!;
	const box = (await menu.boundingBox())!;
	const viewport = page.viewportSize()!;
	expect(box.y).toBeGreaterThanOrEqual(button.y + button.height);
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
	expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
	await expect(menu.getByRole('menuitemradio', { name: 'wterm', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	// End the shell that this test started; other tests share the server.
	const id = await page
		.locator('[data-terminal-pane]:not([hidden])')
		.getAttribute('data-terminal-pane');
	await page.request.delete('/api/terminal/sessions', {
		headers: { Origin: new URL(page.url()).origin },
		data: { id }
	});
});

test('the Agent app shows the OpenCode TUI in wterm', async ({ page }) => {
	await loginTerminalTest(page);
	// A test-owned shell stands in for the OpenCode TUI session that /api/ai/open returns.
	const id = `agent-wterm-${crypto.randomUUID()}`;
	const origin = { Origin: new URL(page.url()).origin };
	const created = await page.request.post('/api/terminal/sessions', {
		headers: origin,
		data: { id, name: 'Agent wterm fixture', kind: 'shell', cwd: '/tmp' }
	});
	expect(created.ok()).toBe(true);
	try {
		await page.route('**/api/ai/open', (route) => route.fulfill({ json: { terminalId: id } }));
		await mockAgentSession(page);
		await page.getByRole('link', { name: 'Agent' }).click();
		await page.getByRole('button', { name: /^TUI fixture/ }).click();
		await page.getByRole('button', { name: 'TUI', exact: true }).click();
		await page.getByRole('button', { name: 'Open in TUI' }).click();
		await expect(page.locator('[data-agent-terminal] [data-terminal-engine]')).toHaveAttribute(
			'data-terminal-engine',
			'wterm'
		);
	} finally {
		await page.request.delete('/api/terminal/sessions', { headers: origin, data: { id } });
	}
});
