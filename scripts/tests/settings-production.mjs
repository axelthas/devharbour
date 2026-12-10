import { createHash } from 'node:crypto';
/** Disposable Settings acceptance against the built custom HTTP server.
 * No real Docker actions, existing configurations or operator credentials are used.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

/** Reserve a free port without assuming the operator has stopped another service. */
async function freePort() {
	const probe = createServer();
	probe.listen(0, '127.0.0.1');
	await once(probe, 'listening');
	const port = probe.address().port;
	await new Promise((resolve) => probe.close(resolve));
	return port;
}
/** Open the Access section, which holds the web port and the login password. */
async function openAccess(page) {
	const button = page
		.getByRole('navigation', { name: 'Settings sections' })
		.getByRole('button', { name: 'Access', exact: true });
	// A click before the page is interactive has no effect, so repeat it until the section opens.
	for (let attempt = 0; attempt < 40; attempt++) {
		await button.click();
		if ((await button.getAttribute('aria-current')) === 'page') return;
		await page.waitForTimeout(250);
	}
	throw new Error('The Access section did not open');
}
/** Report whether the open picker menu is visible at each of its four corners. */
async function menuIsComplete(page) {
	await page.locator('[data-ref-menu]').waitFor();
	return page.evaluate(() => {
		const menu = document.querySelector('[data-ref-menu]');
		const box = menu.getBoundingClientRect();
		const corners = [
			[box.left + 3, box.top + 3],
			[box.right - 3, box.top + 3],
			[box.left + 3, box.bottom - 3],
			[box.right - 3, box.bottom - 3]
		];
		return (
			box.height > 60 && corners.every(([x, y]) => menu.contains(document.elementFromPoint(x, y)))
		);
	});
}
/** Run one self-contained acceptance sequence and clean up only its fixtures. */
async function main() {
	const dir = await mkdtemp(join(tmpdir(), 'devharbour-settings-browser-'));
	const configPath = join(dir, 'config.json');
	const password = 'settings-fixture-password-123';
	const config = {
		schemaVersion: 1,
		instanceName: 'devharbour',
		restartPolicy: 'always',
		settings: {
			'host-user': 'operator',
			'host-uid': process.getuid(),
			'host-gid': process.getgid(),
			'host-home': '/home/operator',
			'ssh-agent-socket': '/run/user/1000/gcr/ssh',
			'password-file': 'password',
			port: 3000,
			'env-file': ['devcontainer.env']
		}
	};
	await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
	await writeFile(join(dir, 'password'), password, { mode: 0o600 });
	await writeFile(
		join(dir, 'devcontainer.env'),
		'# fixture\nTERN_USE_CCACHE=1\nOPENCODE_PASSWORD=redaction-fixture-12345\n',
		{ mode: 0o600 }
	);
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const server = spawn('node', ['build/server.js'], {
		env: {
			PATH: process.env.PATH,
			HOME: process.env.HOME,
			PORT: String(port),
			ORIGIN: origin,
			DASHBOARD_PASSWORD: password,
			DEVHARBOUR_CONFIG: configPath,
			WORKSPACE_ROOT: dir,
			AI_ENABLED: '0',
			BRAIN_MCP_ENABLED: '0'
		},
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let log = '';
	server.stdout.on('data', (b) => (log += b));
	server.stderr.on('data', (b) => (log += b));
	let browser;
	try {
		let ready = false;
		for (let i = 0; i < 100; i++) {
			try {
				if ((await fetch(origin + '/healthz')).ok) {
					ready = true;
					break;
				}
			} catch {
				/* Wait for the child listener. */
			}
			if (server.exitCode !== null) throw new Error('Fixture server exited: ' + log);
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		assert.ok(ready, 'production server did not become ready');
		assert.equal((await fetch(origin + '/api/settings')).status, 401);
		assert.equal(
			(
				await fetch(origin + '/api/settings', {
					method: 'POST',
					headers: { Origin: 'https://untrusted.invalid', 'Content-Type': 'application/json' },
					body: '{}'
				})
			).status,
			403
		);
		browser = await chromium.launch({ headless: true });
		const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
		const page = await context.newPage();
		// First visit: the one-time link sets the login password and signs in.
		const setupCode = 'fixture-setup-code-0123456789abcdefghijklmnop';
		await writeFile(
			configPath + '.setup.json',
			JSON.stringify({
				schemaVersion: 1,
				digest: createHash('sha256').update(setupCode).digest('hex'),
				expiresAt: Math.floor(Date.now() / 1000) + 3600
			}),
			{ mode: 0o600 }
		);
		const visitor = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
		const first = await visitor.newPage();
		await first.goto(origin + '/setup#' + setupCode);
		await first
			.getByRole('heading', { name: 'DevHarbour is running. Set a login password.' })
			.waitFor();
		await first.getByRole('heading', { name: 'Already decided for you' }).waitFor();
		await first.getByLabel('Login password', { exact: true }).fill(password);
		assert.ok(await first.getByRole('button', { name: 'Start using DevHarbour' }).isDisabled());
		await first.getByLabel('Repeat the password', { exact: true }).fill(password);
		await first.getByRole('button', { name: 'Start using DevHarbour' }).click();
		await first.waitForURL((url) => url.pathname === '/' && !url.hash.includes(setupCode));
		await assert.rejects(stat(configPath + '.setup.json'));
		await first.goto(origin + '/setup#' + setupCode);
		await first.getByRole('heading', { name: 'This setup link is used.' }).waitFor();
		await visitor.close();
		const problems = [];
		page.on('pageerror', (error) => problems.push(error.message));
		await page.goto(origin + '/settings');
		await page.getByLabel('Password', { exact: true }).fill(password);
		await page.getByRole('button', { name: 'Sign in', exact: true }).click();
		// A desktop browser gets Settings in the main area of the desktop layout.
		await page.waitForURL(origin + '/apps/devharbour/settings');
		await page.getByRole('link', { name: 'Settings', exact: true }).waitFor();
		assert.equal(
			await page.getByRole('link', { name: 'Settings', exact: true }).getAttribute('aria-current'),
			'page'
		);
		await openAccess(page);
		await page.getByLabel('DevHarbour web port', { exact: true }).waitFor();
		// Every setting shows exactly one apply-policy pill.
		const pills = await page.evaluate(() =>
			[...document.querySelectorAll('.field')].map(
				(field) => field.querySelectorAll('.pill').length
			)
		);
		assert.ok(
			pills.length > 0 && pills.every((count) => count === 1),
			'a setting lacks its one pill'
		);
		assert.ok(!(await page.content()).includes('redaction-fixture-12345'));
		// Local access: local app viewing is on by default, and the field says so.
		const sectionsNav = page.getByRole('navigation', { name: 'Settings sections' });
		const dock = page.locator('.field', { has: page.locator('#setting-local-service-dock') });
		assert.ok(await page.locator('#setting-local-service-dock').isChecked());
		assert.match(await dock.innerText(), /Local app viewing[\s\S]*Default:\s*true/);
		const localWide = page.locator('#setting-local-allow-wildcard-bindings');
		assert.ok(await localWide.isChecked());
		assert.match(
			await page.locator('.field', { has: localWide }).innerText(),
			/Allow services on all interfaces[\s\S]*Default:\s*true/
		);
		// With local app viewing off, the all-interfaces setting does not apply.
		await page
			.locator('label.switch', { has: page.locator('#setting-local-service-dock') })
			.click();
		await localWide.waitFor({ state: 'detached' });
		await page.getByRole('button', { name: 'Discard', exact: true }).click();
		// Tailscale access: services on all interfaces is on by default.
		await page.locator('#access-mode').selectOption('tailscale');
		await sectionsNav.getByRole('button', { name: 'Tailscale', exact: true }).click();
		const wildcard = page.locator('#setting-tailscale-allow-wildcard-bindings');
		await wildcard.waitFor({ state: 'attached' });
		assert.ok(await wildcard.isChecked());
		assert.match(
			await page.locator('.field', { has: wildcard }).innerText(),
			/Allow services on all interfaces[\s\S]*Default:\s*true/
		);
		await page.getByRole('button', { name: 'Discard', exact: true }).click();
		// vscode.dev is a setting of the Devcontainers section, off by default.
		await sectionsNav.getByRole('button', { name: 'Devcontainers', exact: true }).click();
		const vscodeDev = page.locator('#setting-vscode-dev');
		await vscodeDev.waitFor({ state: 'attached' });
		assert.equal(await vscodeDev.isChecked(), false);
		await page.locator('label.switch', { has: vscodeDev }).click();
		assert.ok(await vscodeDev.isChecked());
		await sectionsNav.getByRole('button', { name: 'Config file', exact: true }).click();
		assert.ok(
			(await page.getByLabel('Configuration preview').innerText()).includes('"vscode-dev": true')
		);
		if (process.env.SETTINGS_SCREENSHOT)
			await page.screenshot({ path: process.env.SETTINGS_SCREENSHOT });
		await page.getByRole('button', { name: 'Discard', exact: true }).click();
		await openAccess(page);
		await page.setViewportSize({ width: 1920, height: 1080 });
		const geometry = await page.evaluate(() => ({
			layout: document.querySelector('.layout').getBoundingClientRect().width,
			preview: document.querySelector('#settings-json-preview')
		}));
		assert.ok(geometry.layout > 1300, 'Settings does not fill the main area');
		assert.equal(geometry.preview, null, 'the config file shows outside its section');
		const sections = page.getByRole('navigation', { name: 'Settings sections' });
		// The config file has a section of its own.
		await sections.getByRole('button', { name: 'Config file', exact: true }).click();
		await page.getByLabel('Configuration preview').waitFor();
		assert.ok((await page.getByLabel('Configuration preview').innerText()).includes('"port"'));
		// The version menus open completely: no panel cuts them off.
		await sections.getByRole('button', { name: 'Version', exact: true }).click();
		await page.setViewportSize({ width: 1440, height: 700 });
		await page.locator('#image-version').click();
		assert.ok(await menuIsComplete(page), 'the published version menu is cut off');
		await page.keyboard.press('Escape');
		await page.locator('#source-mode').selectOption('build');
		await page.locator('#source-ref').click();
		assert.ok(await menuIsComplete(page), 'the branch menu is cut off');
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: 'Discard', exact: true }).click();
		await page.setViewportSize({ width: 1920, height: 1080 });
		await openAccess(page);
		const stale = await context.newPage();
		await stale.goto(origin + '/settings');
		await openAccess(stale);
		await stale.getByLabel('DevHarbour web port', { exact: true }).waitFor();
		await page.getByLabel('DevHarbour web port', { exact: true }).fill('3010');
		await page.getByRole('button', { name: 'Save only', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Save only' }).click();
		await page.getByText('Saved. Recreate DevHarbour', { exact: false }).waitFor();
		assert.equal(JSON.parse(await readFile(configPath, 'utf8')).settings.port, 3010);
		await page.locator('#access-mode').selectOption('custom');
		await page.getByRole('button', { name: 'Save only', exact: true }).click();
		assert.equal(
			await page.getByRole('dialog').getByRole('button', { name: 'Save only' }).isDisabled(),
			true
		);
		await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
		await page.getByRole('button', { name: 'Discard', exact: true }).click();
		assert.equal(
			JSON.parse(await readFile(configPath, 'utf8')).settings['bind-address'],
			undefined
		);
		await stale.getByLabel('DevHarbour web port', { exact: true }).fill('3011');
		await stale.getByRole('button', { name: 'Save only', exact: true }).click();
		await stale.getByRole('dialog').getByRole('button', { name: 'Save only' }).click();
		await stale
			.getByRole('dialog')
			.getByText('Settings changed on the host.', { exact: false })
			.waitFor();
		assert.equal(JSON.parse(await readFile(configPath, 'utf8')).settings.port, 3010);
		await stale.close();
		await page
			.getByRole('navigation', { name: 'Settings sections' })
			.getByRole('button', { name: 'Devcontainers' })
			.click();
		await page.locator('#env-TERN_USE_CCACHE').fill('0');
		await Promise.all([
			page.waitForResponse(
				(response) =>
					response.url().endsWith('/api/settings') &&
					response.request().method() === 'POST' &&
					response.status() === 200
			),
			page.getByRole('button', { name: 'Save environment' }).click()
		]);
		await page.locator('#env-TERN_USE_CCACHE').waitFor();
		await page.waitForFunction(() => document.querySelector('#env-TERN_USE_CCACHE')?.value === '0');
		let saved = JSON.parse(await readFile(configPath, 'utf8'));
		assert.match(await readFile(saved.settings['env-file'][0], 'utf8'), /TERN_USE_CCACHE=0/);
		await page
			.getByRole('navigation', { name: 'Settings sections' })
			.getByRole('button', { name: 'Access', exact: true })
			.click();
		await page.getByLabel('New password', { exact: true }).fill('new-fixture-password-12345');
		await page.getByLabel('Repeat password', { exact: true }).fill('new-fixture-password-12345');
		await page.getByRole('button', { name: 'Save new password' }).click();
		await page.waitForFunction(() => document.querySelector('#password')?.value === '');
		saved = JSON.parse(await readFile(configPath, 'utf8'));
		assert.equal(
			(await readFile(saved.settings['password-file'], 'utf8')).trim(),
			'new-fixture-password-12345'
		);
		assert.equal((await readFile(join(dir, 'password'), 'utf8')).trim(), password);
		// The new password is active at once, and this session stays signed in.
		await page.getByText('The new password is active.', { exact: false }).waitFor();
		const anonymous = await browser.newContext();
		const login = await anonymous.newPage();
		await login.goto(origin + '/login');
		await login.getByLabel('Password', { exact: true }).fill(password);
		await login.getByRole('button', { name: 'Sign in', exact: true }).click();
		await login.getByText('Invalid password', { exact: true }).waitFor();
		await login.getByLabel('Password', { exact: true }).fill('new-fixture-password-12345');
		await login.getByRole('button', { name: 'Sign in', exact: true }).click();
		await login.waitForURL(origin + '/');
		await anonymous.close();
		await page.getByRole('button', { name: 'Reload Settings from the host', exact: true }).click();
		await page.getByLabel('DevHarbour web port', { exact: true }).waitFor();
		assert.equal(
			await page.getByLabel('DevHarbour web port', { exact: true }).inputValue(),
			'3010'
		);

		const now = Math.floor(Date.now() / 1000);
		const operation = {
			id: 'a'.repeat(32),
			helperName: 'fixture-helper',
			phase: 'health',
			message: 'Checking fixture readiness',
			startedAt: now,
			updatedAt: now,
			targetUrl: origin,
			previousUrl: origin
		};
		await writeFile(configPath + '.apply.json', JSON.stringify(operation), { mode: 0o600 });
		await page.getByText('Checking fixture readiness', { exact: true }).waitFor();
		assert.equal(await page.getByRole('list', { name: 'Apply progress' }).count(), 1);
		const updateState = spawnSync(
			'python3',
			[
				'-c',
				`import sys;from pathlib import Path;sys.path.insert(0,'scripts');import devharbour as c;p=Path(sys.argv[1]);v=c.read_json(p);r=c.normalized(v,p.parent);c.atomic_json(p.with_name(p.name+'.state.json'),{'schemaVersion':1,'fingerprint':c.desired_fingerprint(v,r),'appliedAt':int(__import__('time').time()),'deployment':{'instanceName':v['instanceName'],'restartPolicy':v['restartPolicy'],**r},'inputDigests':{}})`,
				configPath
			],
			{ encoding: 'utf8' }
		);
		assert.equal(updateState.status, 0, updateState.stderr);
		operation.phase = 'succeeded';
		operation.message = 'DevHarbour is ready';
		await writeFile(configPath + '.apply.json', JSON.stringify(operation), { mode: 0o600 });
		await page.getByText('DevHarbour is ready', { exact: true }).waitFor();
		assert.equal(
			await page.getByText('Saved changes are waiting to apply', { exact: true }).count(),
			0
		);

		// A live setting applies at once and leaves nothing pending.
		await page.getByRole('button', { name: 'Reload Settings from the host', exact: true }).click();
		await page
			.getByRole('navigation', { name: 'Settings sections' })
			.getByRole('button', { name: 'General', exact: true })
			.click();
		await page.getByLabel('Host label', { exact: true }).fill('fixture-harbour');
		await page.getByRole('button', { name: 'Apply now', exact: true }).click();
		await page.getByText('Applied. Nothing restarted.', { exact: true }).waitFor();
		assert.equal(
			await page.getByText('Saved changes are waiting to apply', { exact: true }).count(),
			0
		);
		assert.equal(
			JSON.parse(await readFile(configPath, 'utf8')).settings['host-name'],
			'fixture-harbour'
		);

		await page.goto(origin + '/');
		await page.getByRole('link', { name: 'Settings', exact: true }).waitFor();
		// Home without a workspace: one New workspace button with a menu.
		await page.getByTestId('no-workspace').waitFor();
		assert.equal(await page.getByRole('button', { name: 'New workspace' }).count(), 1);
		await page.getByRole('button', { name: 'New workspace' }).click();
		await page.getByRole('menuitem', { name: 'Empty workspace' }).click();
		await page.getByLabel('Folder name', { exact: true }).fill('../escape');
		assert.ok(await page.getByRole('button', { name: 'Create', exact: true }).isDisabled());
		await page.getByLabel('Folder name', { exact: true }).fill('first-project');
		await page.getByRole('button', { name: 'Create', exact: true }).click();
		await page.getByLabel('Clone a repository into this workspace').waitFor();
		assert.ok((await stat(join(dir, 'first-project', '.devharbour-workspace'))).isFile());
		// A local path is not a repository URL; nothing is cloned.
		await page.getByLabel('Clone a repository into this workspace').fill('/etc');
		await page.getByRole('button', { name: 'Clone', exact: true }).click();
		await page.getByText('Use an https:// URL', { exact: false }).waitFor();

		// Tailscale: the guide shows the checks and the list of served routes.
		await page.getByRole('link', { name: 'Settings', exact: true }).click();
		await page
			.getByRole('navigation', { name: 'Settings sections' })
			.getByRole('button', { name: 'Tailscale', exact: true })
			.click();
		await page.getByText('Tailscale runs on this host', { exact: true }).waitFor();
		await page
			.getByRole('heading', { name: 'Everything that this host serves through Tailscale' })
			.waitFor();
		await page.goto(origin + '/');
		assert.equal(await page.locator('a[aria-label="Settings"] svg').count(), 1);
		await page.setViewportSize({ width: 800, height: 1000 });
		assert.ok(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
			'narrow desktop header overflows'
		);
		// The phone layout keeps Settings as a page of its own.
		await page.goto(origin + '/interface?use=mobile');
		// The phone layout shows the host label, which was applied without a restart.
		await page.getByText('fixture-harbour', { exact: false }).first().waitFor();
		await page.goto(origin + '/settings');
		await page.waitForURL(origin + '/settings');
		await openAccess(page);
		await page.getByLabel('DevHarbour web port', { exact: true }).waitFor();
		await page.setViewportSize({ width: 390, height: 844 });
		assert.ok(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
			'mobile page overflows horizontally'
		);
		await page.getByRole('button', { name: 'Toggle theme' }).click();
		assert.ok(
			await page.locator('.settings-app').evaluate((element) => element.classList.contains('light'))
		);
		assert.deepEqual(problems, []);
		console.log(
			'PASS: production auth/origin checks, the first visit, Settings in the main area, one pill per setting, the config file section, complete version menus, save/stale editors, live password and host label, redaction, persistent progress and narrow layouts.'
		);
	} finally {
		await browser?.close();
		server.kill('SIGTERM');
		if (server.exitCode === null)
			await Promise.race([
				once(server, 'exit'),
				new Promise((resolve) =>
					setTimeout(() => {
						server.kill('SIGKILL');
						resolve();
					}, 3000)
				)
			]);
		await rm(dir, { recursive: true, force: true });
	}
}
main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
