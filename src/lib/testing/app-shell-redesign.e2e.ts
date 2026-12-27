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
		localWorkspacePath: '/workspaces/solution-a/fixture-project',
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
	await expect(page.getByRole('link', { name: 'Open fixture-project in VS Code' })).toHaveAttribute(
		'href',
		/^vscode:\/\//
	);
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
		// Leave the app first: an open Terminal app restarts every shell that the cleanup ends.
		const origin = new URL(page.url()).origin;
		await page.goto('about:blank');
		for (const session of [...sessions])
			await page.request.delete('/api/terminal/sessions', {
				headers: { Origin: origin },
				data: { id: session }
			});
	}
});

/** The panel of one Terminal tab in the main area. */
function terminalPanel(page: Page, label: string) {
	return page.getByRole('tabpanel', { name: label, exact: true });
}

/** Wait until a panel is attached, then type one command line into it. */
async function typeLine(page: Page, label: string, line: string) {
	const panel = terminalPanel(page, label);
	await expect(panel.getByText('SHELL_FIXTURE_READY')).toBeVisible({ timeout: 15000 });
	await expect(panel.getByRole('status')).toHaveCount(0);
	await panel.click();
	await page.keyboard.type(line);
	await page.keyboard.press('Enter');
}

test('restarts an exited terminal, opens more tabs and reattaches after a reload', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const { sessions, postCount } = await setup(page);
	try {
		await page.getByRole('link', { name: 'Terminal: fixture-project' }).click();
		await expect.poll(() => postCount()).toBe(1);
		// Exit the shell: the same tab starts a new session.
		await typeLine(page, 'Terminal 1', 'exit');
		await expect.poll(() => postCount()).toBe(2);
		await expect(page.getByRole('tab')).toHaveCount(1);
		await expect(terminalPanel(page, 'Terminal 1').getByText('SHELL_FIXTURE_READY')).toBeVisible({
			timeout: 15000
		});
		// Open a second tab, switch between the tabs, then close the second tab.
		await page.getByRole('button', { name: 'New terminal tab' }).click();
		await expect.poll(() => postCount()).toBe(3);
		await expect(page.getByRole('tab', { name: 'Terminal 2' })).toHaveAttribute(
			'aria-selected',
			'true'
		);
		await typeLine(page, 'Terminal 2', "printf 'SECOND_TAB_OK\\n'");
		await expect(
			terminalPanel(page, 'Terminal 2').getByText('SECOND_TAB_OK', { exact: true })
		).toBeVisible();
		await page.getByRole('tab', { name: 'Terminal 1' }).click();
		await expect(terminalPanel(page, 'Terminal 1')).toBeVisible();
		await expect(terminalPanel(page, 'Terminal 2')).toBeHidden();
		await page.getByRole('tab', { name: 'Terminal 2' }).click();
		await page.getByRole('button', { name: 'Close Terminal 2' }).click();
		await expect(page.getByRole('tab')).toHaveCount(1);
		await expect(page.getByRole('button', { name: 'Close Terminal 1' })).toHaveCount(0);
		// A reload attaches to the running session and starts no process.
		await page.reload();
		await expect(terminalPanel(page, 'Terminal 1').getByText('SHELL_FIXTURE_READY')).toBeVisible({
			timeout: 15000
		});
		expect(postCount()).toBe(3);
		// Container app sessions stay out of the local Terminal app.
		await page.getByRole('link', { name: 'DevHarbour Terminal' }).click();
		await expect(page.locator('[data-terminal-tab]')).toHaveCount(0);
	} finally {
		// Leave the app first: an open Terminal app restarts every shell that the cleanup ends.
		const origin = new URL(page.url()).origin;
		await page.goto('about:blank');
		for (const session of [...sessions])
			await page.request.delete('/api/terminal/sessions', {
				headers: { Origin: origin },
				data: { id: session }
			});
	}
});

test('resizes the dock and shows the solution and the design selection', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	// Start from the default width once; later reloads must keep the saved width.
	await page.addInitScript(() => {
		if (sessionStorage.getItem('dock-width-test')) return;
		sessionStorage.setItem('dock-width-test', '1');
		localStorage.removeItem('devharbour-dock-width');
	});
	await setup(page);
	const dock = page.getByRole('navigation', { name: 'DevHarbour app dock' });
	const group = page.getByRole('button', { name: 'Apps in fixture-project' });
	await expect(group).toHaveAttribute(
		'title',
		'fixture-project\nSolution: solution-a\nContainer: fixture'
	);
	await expect(group.locator('[data-devcontainer-icon] svg')).toBeVisible();
	expect((await dock.boundingBox())!.width).toBe(256);
	const handle = page.getByRole('separator', { name: 'Resize the dock' });
	await handle.focus();
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	await expect.poll(async () => (await dock.boundingBox())!.width).toBe(288);
	// Drag the edge with the pointer.
	const box = (await handle.boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + 200);
	await page.mouse.down();
	await page.mouse.move(box.x + 120, box.y + 200, { steps: 5 });
	await page.mouse.up();
	await expect.poll(async () => Math.round((await dock.boundingBox())!.width)).toBeGreaterThan(390);
	const dragged = Math.round((await dock.boundingBox())!.width);
	await page.reload();
	await expect.poll(async () => Math.round((await dock.boundingBox())!.width)).toBe(dragged);
	// The selected app has the tinted pill with a fine outline, not a bar on the left.
	await page.getByRole('button', { name: 'Apps in fixture-project' }).click();
	const terminal = page.getByRole('link', { name: 'Terminal: fixture-project' });
	await terminal.click();
	await expect(terminal).toHaveAttribute('aria-current', 'page');
	// The outline fades in, so read it after the transition.
	await expect
		.poll(() => terminal.evaluate((element) => getComputedStyle(element).boxShadow))
		.toMatch(/0px 0px 0px 1px inset/);
	await page.screenshot({ path: 'test-results/app-shell-dock.png' });
});

test('keeps the built-in apps above the scrolling devcontainer and container groups', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await setup(page);
	/** A standalone Docker container that the operator added to the dock. */
	const grafana: ContainerData = {
		id: 'ccddeeff0011',
		name: '/grafana',
		projectName: 'grafana',
		state: 'running',
		isDevcontainer: false,
		isPromoted: true,
		image: 'grafana/grafana:11.3.0',
		ports: { '3333': '43000' },
		portBindings: [
			{ containerPort: '3333', hostPort: '43000', hostIp: '127.0.0.1', protocol: 'tcp' }
		],
		serviceDockRefs: { '3333': 'c'.repeat(64) },
		serviceAppProtocols: { '3333': 'http' }
	};
	await page.route('**/api/containers', (route) => route.fulfill({ json: [fixture(), grafana] }));
	const dock = page.locator('#devharbour-app-dock');
	const groups = dock.locator('[data-dock-groups]');
	await expect(groups.getByText('Docker containers', { exact: true })).toBeVisible({
		timeout: 12000
	});
	await expect(groups.getByText('Devcontainers', { exact: true })).toBeVisible();
	await expect(dock.getByText('DevHarbour apps', { exact: true })).toHaveCount(0);

	// The built-in apps follow Brimi outside the scrolling area, in this order.
	const builtIn = [
		'Home',
		'Brimi',
		'DevHarbour Terminal',
		'Workspace Editor',
		'Artifacts',
		'Activity'
	];
	const labels = await dock
		.locator(':scope > a')
		.evaluateAll((links) => links.map((link) => link.getAttribute('aria-label')));
	expect(labels).toEqual(builtIn);
	for (const name of builtIn) await expect(groups.getByRole('link', { name })).toHaveCount(0);

	// Apps in an open group are more compact than the group header.
	const header = await page.getByRole('button', { name: 'Apps in fixture-project' }).boundingBox();
	const app = await page.getByRole('link', { name: 'Terminal: fixture-project' }).boundingBox();
	expect(header).not.toBeNull();
	expect(app).not.toBeNull();
	expect(app!.height).toBeLessThan(header!.height);
	expect(app!.height).toBeLessThanOrEqual(32);
	await dock.screenshot({ path: 'test-results/dock-built-in-apps.png' });
});

test('adds a Docker container to the dock with a Terminal app and removes it again', async ({
	page
}) => {
	const { sessions } = await setup(page);
	const grafanaId = 'ccddeeff0011';
	let promoted = false;
	const commands: string[] = [];
	/** A standalone Docker container; the dock setting decides how it is shown. */
	const grafana = (): ContainerData => ({
		id: grafanaId,
		name: '/grafana',
		projectName: 'grafana',
		state: 'running',
		isDevcontainer: false,
		...(promoted ? { isPromoted: true, serviceAppProtocols: { '3333': 'http' as const } } : {}),
		image: 'grafana/grafana:11.3.0',
		ports: { '3333': '43000' },
		portBindings: [
			{ containerPort: '3333', hostPort: '43000', hostIp: '127.0.0.1', protocol: 'tcp' }
		],
		serviceDockRefs: { '3333': 'c'.repeat(64) }
	});
	// Later routes run first: serve both containers and record the Docker shell command.
	await page.route('**/api/containers', (route) => route.fulfill({ json: [fixture(), grafana()] }));
	await page.route(`**/api/containers/${grafanaId}/dock`, async (route) => {
		promoted = route.request().postDataJSON().promoted;
		await route.fulfill({ json: { promoted } });
	});
	await page.route('**/api/terminal/sessions', async (route) => {
		if (route.request().method() === 'POST') commands.push(route.request().postDataJSON().command);
		await route.fallback();
	});
	try {
		await page.getByRole('link', { name: 'Home' }).click();
		await page.getByRole('button', { name: 'Add to dock' }).click();
		await expect(page.getByText('Docker containers', { exact: true })).toBeVisible();
		const group = page.getByRole('button', { name: 'Apps in grafana' });
		await expect(group.locator('[data-container-icon]')).toBeVisible();
		await expect(group).toHaveAttribute(
			'title',
			/Standalone container\nImage: grafana\/grafana:11\.3\.0/
		);
		await expect(page.getByRole('button', { name: 'In dock' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);

		// Same rules as a devcontainer: a Terminal app and an app per published port, no OpenCode TUI.
		await group.click();
		await expect(page.getByRole('link', { name: 'Port 3333: grafana' })).toBeVisible();
		await expect(page.getByRole('link', { name: 'OpenCode TUI: grafana' })).toHaveCount(0);
		await page.getByRole('link', { name: 'Terminal: grafana' }).click();
		await expect(
			page.getByRole('tabpanel', { name: 'Terminal 1' }).getByText('SHELL_FIXTURE_READY')
		).toBeVisible({
			timeout: 15000
		});
		expect(commands).toEqual(['docker exec -it grafana bash || docker exec -it grafana sh']);
		const session = sessions.at(-1)!;

		// Removing it closes the app and ends its shell; the container keeps running.
		await page.getByRole('region', { name: 'grafana' }).hover();
		await page.getByRole('button', { name: 'Remove grafana from the dock' }).click();
		await expect(page).toHaveURL(/\/$/);
		await expect(group).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Add to dock' })).toBeVisible();
		await expect
			.poll(async () => {
				const response = await page.request.get(`/api/terminal/sessions?id=${session}`);
				return response.ok() ? (await response.json()).status : 'gone';
			})
			.not.toBe('running');
	} finally {
		const origin = new URL(page.url()).origin;
		await page.goto('about:blank');
		for (const id of [...sessions])
			await page.request.delete('/api/terminal/sessions', {
				headers: { Origin: origin },
				data: { id }
			});
	}
});

test('lists running artifacts in the dock and opens a runner on the Stage', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const board = 'd'.repeat(64);
	const list = 'e'.repeat(64);
	const v1 = '1'.repeat(40);
	const v2 = '2'.repeat(40);
	let artifacts = [
		{
			id: board,
			name: 'Flight Board',
			runners: [
				{ kind: 'version', ref: v2, label: 'v2', tag: 'v2', viewed: true },
				{ kind: 'version', ref: v1, label: 'v1', tag: 'v1', viewed: false },
				{ kind: 'branch', ref: 'map', label: 'map', viewed: false }
			]
		},
		{
			id: list,
			name: 'Flight List',
			runners: [{ kind: 'version', ref: v2, label: 'v3', tag: 'v3', viewed: true }]
		}
	];
	await page.route('**/api/artifacts/running', (route) => route.fulfill({ json: artifacts }));
	await page.route(/\/api\/artifacts\/[a-f0-9]{64}\/frame/, (route) =>
		route.fulfill({ contentType: 'text/html', body: '<h1>Runner fixture</h1>' })
	);
	await setup(page);
	const dock = page.locator('#devharbour-app-dock');
	const groups = dock.locator('[data-dock-groups]');
	const banner = page.getByRole('banner', { name: 'App header' });

	// The section is above the devcontainers. An artifact with one runner is one row.
	const title = groups.getByText('Running artifacts', { exact: true });
	await expect(title).toBeVisible({ timeout: 12000 });
	const titleBox = await title.boundingBox();
	const devcontainers = await groups.getByText('Devcontainers', { exact: true }).boundingBox();
	expect(titleBox!.y).toBeLessThan(devcontainers!.y);
	await expect(dock.getByRole('link', { name: 'Flight List: v3' })).toBeVisible();

	// An artifact with more runners is a group. A runner opens on the Stage.
	const group = dock.getByRole('button', { name: 'Runners of Flight Board' });
	await expect(group).toHaveAttribute('aria-expanded', 'false');
	await group.click();
	await dock.getByRole('link', { name: 'Flight Board: v1' }).click();
	await expect(page).toHaveURL(
		new RegExp(`/apps/devharbour/artifacts/run/${board}/version/${v1}$`)
	);
	await expect(banner.getByRole('heading', { name: 'Flight Board' })).toBeVisible();
	const frames = page.locator('iframe[data-stage-frame]');
	await expect(frames).toHaveCount(1);
	await expect(frames.first()).toBeVisible();
	await expect(frames.first()).toHaveAttribute('src', new RegExp(`/frame\\?commit=${v1}$`));
	// Another running version is selected in Artifacts with a form, not with a link.
	await expect(
		banner.getByRole('button', { name: 'Open Flight Board v1 in Artifacts' })
	).toBeVisible();

	// The header switches between the runners of the artifact. The first frame stays loaded.
	await banner
		.getByRole('navigation', { name: 'Running versions and branches' })
		.getByRole('link', { name: 'map' })
		.click();
	await expect(frames).toHaveCount(2);
	await expect(frames.first()).toBeHidden();
	await expect(frames.nth(1)).toHaveAttribute('src', /\/frame\?draft=1&branch=map$/);
	await expect(dock.getByRole('link', { name: 'Flight Board: map' })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await expect(
		banner.getByRole('link', { name: 'Open Flight Board map in Artifacts' })
	).toHaveAttribute('href', `/apps/devharbour/artifacts?app=${board}&working=1&branch=map`);
	const newTab = banner.getByRole('link', { name: 'Open in new tab' });
	await expect(newTab).toHaveAttribute('target', '_blank');
	await expect(newTab).toHaveAttribute('href', /\/frame\?draft=1&branch=map$/);
	await expect(
		dock.getByRole('link', { name: 'Open Flight Board map in new tab' })
	).toHaveAttribute('href', /\/frame\?draft=1&branch=map$/);
	await dock.screenshot({ path: 'test-results/dock-running-artifacts.png' });

	// Without a runner, the section is absent and the Stage reports the state.
	artifacts = [];
	await expect(title).toHaveCount(0, { timeout: 12000 });
	await expect(frames).toHaveCount(0);
	await expect(page.getByText('This version or branch is not running.')).toBeVisible();
});
