/** Shared browser helpers for terminal tests against the compiled custom server. */
import { expect, type Page } from '@playwright/test';

/** Sign in without bypassing the application's form or session cookie. */
export async function loginTerminalTest(page: Page): Promise<void> {
	await page.goto('/login');
	await page.locator('input[name="password"]').fill('playwright-test-password');
	await page.locator('button[type="submit"]').click();
	await expect(page).not.toHaveURL(/\/login/);
}

/** Use a real pointer click; forced clicks would conceal overlapping pane regressions. */
export async function selectTerminal(page: Page, id: string): Promise<void> {
	if (!new URL(page.url()).pathname.endsWith('/apps/devharbour/terminal'))
		await page.getByRole('link', { name: 'DevHarbour Terminal' }).click();
	await page.locator(`[data-terminal-tab="${id}"]`).click();
	await expect(page.locator(`[data-terminal-pane="${id}"] .xterm-helper-textarea`)).toBeFocused();
}

/**
 * Wait until the pane shows no connection status. The viewer drops input, and buffers nothing,
 * until the server confirms the attachment, so keys typed sooner are lost.
 */
export async function terminalConnected(page: Page, id: string): Promise<void> {
	await expect(page.locator(`[data-terminal-pane="${id}"] [role="status"]`)).toHaveCount(0);
}

/** Send a harmless session-specific marker through the currently focused xterm input. */
export async function terminalMarker(page: Page, id: string, marker: string): Promise<void> {
	await terminalConnected(page, id);
	await page.keyboard.type(`printf '${marker}\\n'`);
	await page.keyboard.press('Enter');
	await expect(page.locator(`[data-terminal-pane="${id}"] .xterm-rows`)).toContainText(marker);
}
