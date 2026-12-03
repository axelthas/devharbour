/** Desktop shell regressions against the compiled custom server. */
import { expect, test, type Page } from '@playwright/test';
import { dockFrameResponse } from '../server/dockFrame';
import type { ContainerData } from '$lib/types';
import { loginTerminalTest, selectTerminal, terminalMarker } from './terminalFixtures';

const first = 'a'.repeat(64);
const second = 'b'.repeat(64);
const isolated = 'https://isolated.devharbour.test:45994';
const denied = 'c'.repeat(64);
const selection = (ref: string) => `/apps/${ref}/8080`;
const endpoint = (ref: string) => `/api/services/dock/${ref}/8080`;

/** Return a disposable service record and a deterministic published binding. */
function service(ref: string, name: string, id: string): ContainerData {
	return {
		id,
		name: `/${name}`,
		projectName: name,
		state: 'running',
		isDevcontainer: false,
		// Only Docker containers that the operator added to the dock have dock apps.
		isPromoted: true,
		image: 'fixture',
		ports: { '8080': '45994' },
		serviceDockRefs: { '8080': ref },
		serviceIdentities: {
			'8080': {
				name,
				protocol: 'http',
				app: 'web',
				path: '/',
				launch: 'viewer',
				allowInViewer: true,
				source: 'project'
			}
		}
	};
}

/** Intercept only the disposable service responses. Dashboard auth and terminal remain real. */
async function setup(page: Page) {
	let containers = [
		service(first, 'First app', 'aabbccddeeff'),
		service(second, 'Second app', '112233445566'),
		service(denied, 'Unframed app', '123456789abc')
	];
	let expired = false;
	const hits = new Map<string, number>();
	await loginTerminalTest(page);
	await page.route('**/api/containers', (route) =>
		expired
			? route.fulfill({ status: 401, json: { message: 'Authentication required' } })
			: route.fulfill({ json: containers })
	);
	await page.route(`${isolated}/**`, (route) => {
		const ref = new URL(route.request().url()).pathname.slice(1);
		hits.set(ref, (hits.get(ref) ?? 0) + 1);
		return route.fulfill({
			contentType: 'text/html',
			body: '<!doctype html><label>App draft <input></label>'
		});
	});
	await page.route('**/api/services/dock/**', async (route) => {
		const url = new URL(route.request().url());
		const ref = url.pathname.split('/').at(-2) ?? '';
		if (ref === denied)
			return route.fulfill({ json: { reason: 'This service cannot be framed.' } });
		if (!url.searchParams.has('frame'))
			return route.fulfill({ json: { target: `${url.pathname}?frame=1` } });
		const wrapper = dockFrameResponse(new URL(`${isolated}/${ref}`));
		return route.fulfill({
			status: wrapper.status,
			headers: Object.fromEntries(wrapper.headers),
			body: await wrapper.text()
		});
	});
	return {
		hits,
		stop: () => {
			containers = containers.map((container) =>
				container.serviceDockRefs?.['8080'] === first
					? { ...container, state: 'exited' }
					: container
			);
		},
		expire: () => {
			expired = true;
		}
	};
}

/** Follow an ordinary in-page link to simulate a bookmark selected inside the shell. */
async function navigate(page: Page, href: string) {
	await page.evaluate((url) => {
		const link = document.createElement('a');
		link.href = url;
		document.body.append(link);
		link.click();
		link.remove();
	}, href);
	await expect(page).toHaveURL(new RegExp(`${href}$`));
}

/** Resolve the in-shell frame associated with one service. */
function app(page: Page, ref: string) {
	return page
		.frameLocator(`iframe[src="${endpoint(ref)}?frame=1"]`)
		.frameLocator('iframe[title="Container service"]');
}

test('keeps documents, Brain pane and a real terminal alive across app history', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const { hits, stop, expire } = await setup(page);
	await page.reload();
	const session = `dock-${crypto.randomUUID()}`;
	const origin = new URL(page.url()).origin;
	let terminalConnections = 0;
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).searchParams.get('sessionId') === session) terminalConnections++;
	});
	const create = await page.request.post('/api/terminal/sessions', {
		headers: { Origin: origin },
		data: { id: session, name: 'Dock fixture shell', kind: 'shell', cwd: '/tmp' }
	});
	expect(create.ok()).toBe(true);
	try {
		await selectTerminal(page, session);
		await terminalMarker(page, session, 'before_dock_switch');
		await page.getByRole('button', { name: 'Brain', exact: true }).click();
		const brain = page.getByRole('complementary', { name: 'Brain' });
		await expect(brain).toBeVisible();
		await navigate(page, selection(first));
		await app(page, first).getByRole('textbox', { name: 'App draft' }).fill('retain me');
		await navigate(page, selection(second));
		await expect(app(page, second).getByRole('textbox', { name: 'App draft' })).toBeVisible();
		await page.goBack();
		await expect(app(page, first).getByRole('textbox', { name: 'App draft' })).toHaveValue(
			'retain me'
		);
		await page.goForward();
		await expect(app(page, second).getByRole('textbox', { name: 'App draft' })).toBeVisible();
		await page.getByRole('link', { name: 'First app: First app', exact: true }).click();
		await expect(app(page, first).getByRole('textbox', { name: 'App draft' })).toHaveValue(
			'retain me'
		);
		expect(hits.get(first)).toBe(1);
		await expect(brain).toBeVisible();
		await brain.getByRole('button', { name: 'Close the Brain pane' }).click();
		await expect(brain).toBeHidden();
		const pane = page.locator(`[data-terminal-pane="${session}"]`);
		// The same selected tab was already open. Put focus back in its terminal input.
		await pane.locator('.xterm-screen').click({ position: { x: 25, y: 20 } });
		await terminalMarker(page, session, 'after_dock_switch');
		expect(terminalConnections).toBe(1);
		await expect(page.locator(`[data-terminal-pane="${session}"] .xterm-rows`)).toContainText(
			'before_dock_switch'
		);
		await page.getByRole('button', { name: 'Reload service' }).click();
		await expect(app(page, first).getByRole('textbox', { name: 'App draft' })).toHaveValue('');
		expect(hits.get(first)).toBe(2);
		stop();
		await expect(
			page.getByText('This service is not running or is no longer available.')
		).toBeVisible({ timeout: 12000 });
		await expect(page.locator(`iframe[src^="${endpoint(first)}"]`)).toHaveCount(0);
		await navigate(page, selection(second));
		await expect(app(page, second).getByRole('textbox', { name: 'App draft' })).toBeVisible();
		expire();
		await expect(page.getByText('Your dashboard session expired.')).toBeVisible({ timeout: 12000 });
		await expect(page.locator('iframe')).toHaveCount(0);
	} finally {
		await page.request.delete('/api/terminal/sessions', {
			headers: { Origin: origin },
			data: { id: session }
		});
	}
});

test('direct bookmarks, fallback and real route authentication', async ({ page, request }) => {
	expect((await request.get(endpoint(first))).status()).toBe(401);
	await setup(page);
	const real = await page.request.get(endpoint('not-a-reference'));
	expect(await real.json()).toEqual({ reason: 'Invalid service link.' });
	const home = await page.request.get('/');
	expect(home.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
	await page.goto(selection(denied));
	await expect(page.getByText('This service cannot be framed.')).toBeVisible();
	await expect(page.locator('iframe')).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Open in new tab' }).first()).toHaveAttribute(
		'rel',
		'noopener noreferrer'
	);
	await page
		.context()
		.route('http://127.0.0.1:45994/**', (route) =>
			route.fulfill({ contentType: 'text/html', body: '<h1>Standalone app</h1>' })
		);
	const popup = page.context().waitForEvent('page');
	await page.getByRole('link', { name: 'Open in new tab' }).click();
	const opened = await popup;
	await expect(opened.getByRole('heading', { name: 'Standalone app' })).toBeVisible();
	expect(await opened.evaluate(() => window.opener)).toBeNull();
	await opened.close();
	await expect(page).toHaveURL(new RegExp(`${selection(denied)}$`));
	await page.getByRole('link', { name: 'Home', exact: true }).click();
	await expect(page.getByRole('main', { name: 'Home dashboard' })).toBeVisible();
});
