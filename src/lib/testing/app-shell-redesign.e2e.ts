/** Exercise the desktop app shell on the compiled custom server with disposable fixtures. */
import { expect, test, type Page } from '@playwright/test';
import { dockFrameResponse } from '../server/dockFrame';
import type { ContainerData } from '$lib/types';
import { loginTerminalTest } from './terminalFixtures';

const id = 'aabbccddeeff';
const ref = 'a'.repeat(64);
const isolated = 'https://isolated.devharbour.test:45994';
const endpoint = `/api/services/dock/${ref}/5012`;

/** A devcontainer with an unrecognized web port and a disabled port. */
function fixture(): ContainerData {
	return {
		id,
		name: '/fixture',
		projectName: 'fixture-project',
		state: 'running',
		isDevcontainer: true,
		image: 'fixture',
		localWorkspacePath: '/tmp',
		containerWorkspaceFolder: '/workspace/fixture',
		ports: { '5012': '45994', '9999': '45995' },
		portBindings: [
			{ containerPort: '5012', hostPort: '45994', hostIp: '127.0.0.1', protocol: 'tcp' },
			{ containerPort: '9999', hostPort: '45995', hostIp: '127.0.0.1', protocol: 'tcp' }
		],
		serviceDockRefs: { '5012': ref, '9999': 'b'.repeat(64) },
		serviceAppProtocols: { '5012': 'http', '9999': 'off' }
	};
}

/** Keep dashboard auth and PTYs real; substitute only disposable Docker/service responses. */
async function setup(page: Page) {
	let container = fixture();
	let posts = 0;
	const sessions: string[] = [];
	await loginTerminalTest(page);
	await page.route('**/api/containers', (route) => route.fulfill({ json: [container] }));
	await page.route(`**/api/containers/${id}/apps`, (route) =>
		route.fulfill({ json: { opencode: true } })
	);
	await page.route('**/api/services/identities', async (route) => {
		const body = route.request().postDataJSON();
		container = {
			...container,
			serviceAppProtocols: { ...container.serviceAppProtocols, '5012': body.settings.protocol },
			serviceIdentities: { '5012': { ...body.settings, source: 'yours' } }
		};
		await route.fulfill({ json: container.serviceIdentities!['5012'] });
	});
	await page.route(`${isolated}/**`, (route) =>
		route.fulfill({ contentType: 'text/html', body: '<label>Draft <input></label>' })
	);
	await page.route('**/api/services/dock/**', async (route) => {
		const url = new URL(route.request().url());
		if (url.pathname !== endpoint) return route.fulfill({ json: { reason: 'No fixture' } });
		if (!url.searchParams.has('frame'))
			return route.fulfill({ json: { target: `${url.pathname}?frame=1` } });
		const wrapper = dockFrameResponse(new URL(`${isolated}/`));
		return route.fulfill({
			status: wrapper.status,
			headers: Object.fromEntries(wrapper.headers),
			body: await wrapper.text()
		});
	});
	await page.route('**/api/terminal/sessions', async (route) => {
		if (route.request().method() !== 'POST') return route.continue();
		const body = route.request().postDataJSON();
		posts++;
		sessions.push(body.id);
		// Exercise the real PTY without executing against the operator's containers.
		return route.continue({
			postData: JSON.stringify({
				...body,
				cwd: '/tmp',
				command: "printf 'SHELL_FIXTURE_READY\\n'; exec sh"
			})
		});
	});
	await page.goto('/');
	const group = page.getByRole('button', { name: 'Apps in fixture-project' });
	await expect(group).toBeVisible({ timeout: 12000 });
	await group.click();
	return { sessions, postCount: () => posts };
}

/** Check that the header stays fixed and spans above the Brain pane. */
async function headerGeometry(page: Page) {
	const header = await page.getByRole('banner', { name: 'App header' }).boundingBox();
	const brain = await page.getByRole('complementary', { name: 'Brain' }).boundingBox();
	expect(header).not.toBeNull();
	expect(brain).not.toBeNull();
	expect(header!.height).toBe(56);
	expect(header!.x + header!.width).toBeGreaterThanOrEqual(brain!.x + brain!.width - 1);
	expect(brain!.y).toBeGreaterThanOrEqual(header!.y + header!.height - 1);
}

test('shows every app, keeps a common header above Brain, and exposes VS Code', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await setup(page);
	await expect(page.getByRole('link', { name: 'Terminal: fixture-project' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'OpenCode TUI: fixture-project' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Port 5012: fixture-project' })).toBeVisible();
	await expect(page.getByRole('link', { name: /9999/ })).toHaveCount(0);
	await expect(
		page.getByRole('link', { name: 'Attach VS Code to fixture-project' })
	).toHaveAttribute('href', /^vscode:\/\//);
	await page.getByRole('button', { name: 'Brain', exact: true }).click();
	await headerGeometry(page);
	await page.getByRole('link', { name: 'Port 5012: fixture-project' }).click();
	await headerGeometry(page);
	await expect(
		page.getByRole('banner', { name: 'App header' }).getByRole('button', { name: 'Configure' })
	).toBeVisible();
	await expect(page.getByPlaceholder('SSH host')).toBeVisible();
	await expect(page.getByRole('link', { name: 'Settings', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
	await page.screenshot({ path: 'test-results/app-shell-web.png' });
	await page.getByRole('button', { name: 'Configure' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByLabel('Protocol')).toHaveValue('http');
	await dialog.getByLabel('Protocol').selectOption('https');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toBeHidden();
	await page.getByRole('button', { name: 'Configure' }).click();
	await expect(page.getByRole('dialog').getByLabel('Protocol')).toHaveValue('https');
});

test('keeps a real wterm session across app switches without replaying its command', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const { sessions, postCount } = await setup(page);
	try {
		await page.getByRole('link', { name: 'Terminal: fixture-project' }).click();
		await expect(
			page.getByRole('banner', { name: 'App header' }).getByText('Terminal', { exact: true })
		).toBeVisible();
		await expect.poll(() => postCount()).toBe(1);
		await expect(page.getByText('SHELL_FIXTURE_READY')).toBeVisible({ timeout: 15000 });
		await page.screenshot({ path: 'test-results/app-shell-wterm.png' });
		await page.getByRole('link', { name: 'Port 5012: fixture-project' }).click();
		await expect(
			page
				.frameLocator(`iframe[src="${endpoint}?frame=1"]`)
				.frameLocator('iframe[title="Container service"]')
				.getByRole('textbox', { name: 'Draft' })
		).toBeVisible();
		await page.getByRole('link', { name: 'Terminal: fixture-project' }).click();
		await expect(page.getByText('SHELL_FIXTURE_READY')).toBeVisible();
		expect(postCount()).toBe(1);
	} finally {
		for (const session of sessions)
			await page.request.delete('/api/terminal/sessions', {
				headers: { Origin: new URL(page.url()).origin },
				data: { id: session }
			});
	}
});
