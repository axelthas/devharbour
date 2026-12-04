/** Exercise the built-in dock destinations and desktop Problems with disposable requests. */
import { expect, test } from '@playwright/test';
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
	await page.getByRole('button', { name: /^Problems/ }).click();
	const history = page.getByRole('region', { name: 'Problems' });
	await expect(history).toContainText('Fixture: containers unavailable.');
	await history.getByRole('button', { name: 'Clear history' }).click();
	await page.getByRole('button', { name: /^Problems/ }).click();
	await expect(history).toContainText('No problems recorded.');
});

test('OpenCode launch is explicit and a failed launch can be dismissed', async ({ page }) => {
	await loginTerminalTest(page);
	let attempts = 0;
	await page.route('**/api/ai/open', (route) => {
		attempts++;
		return route.fulfill({ status: 503, json: { message: 'Fixture: OpenCode unavailable.' } });
	});
	await page.getByRole('link', { name: 'Agent' }).click();
	await expect(page.getByRole('heading', { name: 'OpenCode TUI' })).toBeVisible();
	expect(attempts).toBe(0);
	await page.getByRole('button', { name: 'Open OpenCode' }).click();
	const notice = page.getByRole('alert').filter({ hasText: 'Fixture: OpenCode unavailable.' });
	await expect(notice).toBeVisible();
	expect(attempts).toBe(1);
	await notice.getByRole('button', { name: 'Dismiss error' }).click();
	await expect(notice).toHaveCount(0);
});
