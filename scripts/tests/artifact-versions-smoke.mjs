/** Exercise web app version switching on disposable local state and runners. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

/** Reserve a candidate loopback port without using another dashboard's port. */
async function portForTest() {
	const reservation = createServer().listen(0, '127.0.0.1');
	await once(reservation, 'listening');
	const { port } = reservation.address();
	await new Promise((done) => reservation.close(done));
	return port;
}

/** Send a local request to a synthetic localhost subdomain without relying on OS DNS. */
function localApp(url, headers = {}) {
	return new Promise((done, reject) => {
		const req = request(
			{
				host: '127.0.0.1',
				port: url.port,
				path: url.pathname + url.search,
				headers: { host: url.host, ...headers }
			},
			(response) => {
				let body = '';
				response.setEncoding('utf8');
				response.on('data', (chunk) => (body += chunk));
				response.on('end', () =>
					done({ status: response.statusCode, headers: response.headers, body })
				);
			}
		);
		req.on('error', reject);
		req.setTimeout(5000, () => req.destroy(new Error('Local app response timed out.')));
		req.end();
	});
}

/** Wait for the compiled dashboard's health check. */
async function ready(base, child) {
	for (let attempt = 0; attempt < 80; attempt++) {
		assert.equal(child.exitCode, null, 'compiled server exited before readiness');
		const result = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(750) }).catch(
			() => null
		);
		if (result?.ok) return;
		await sleep(100);
	}
	throw new Error('Dashboard did not become ready.');
}

/** Create prior revisions only in this smoke app's private test repository. */
async function seedVersions(path) {
	const repo = join(path, 'repo.git');
	const draft = join(path, 'draft');
	const git = (...args) =>
		execFileSync(
			'git',
			[
				'--git-dir',
				repo,
				'--work-tree',
				draft,
				'-c',
				'core.hooksPath=/dev/null',
				'-c',
				'user.name=Artifact Smoke',
				'-c',
				'user.email=smoke@localhost',
				...args
			],
			{
				encoding: 'utf8',
				env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
			}
		).trim();
	const route = join(draft, 'src/routes/+page.svelte');
	await writeFile(route, '<h1>Previous smoke revision</h1>');
	git('add', '--', 'src/routes/+page.svelte');
	git('commit', '--no-gpg-sign', '-m', 'Fixture previous valid revision');
	const good = git('rev-parse', 'HEAD');
	await writeFile(route, '<main>{#if invalid}');
	git('add', '--', 'src/routes/+page.svelte');
	git('commit', '--no-gpg-sign', '-m', 'Fixture invalid revision');
	const bad = git('rev-parse', 'HEAD');
	await writeFile(route, '<h1>First-time version</h1>');
	git('add', '--', 'src/routes/+page.svelte');
	git('commit', '--no-gpg-sign', '-m', 'Fixture new version');
	const fresh = git('rev-parse', 'HEAD');
	await writeFile(
		join(draft, 'devharbour.app.json'),
		JSON.stringify({
			kind: 'webapp',
			templateVersion: 1,
			needs: [{ key: 'service', protocol: 'http', access: 'read' }]
		})
	);
	git('add', '--', 'devharbour.app.json');
	git('commit', '--no-gpg-sign', '-m', 'Fixture changed access');
	const changedAccess = git('rev-parse', 'HEAD');
	const metadata = join(path, 'webapp.json');
	const app = JSON.parse(await readFile(metadata, 'utf8'));
	await writeFile(
		metadata,
		JSON.stringify({
			...app,
			versions: [bad, good, changedAccess],
			installedVersions: { v1: good, v2: app.commit, v4: changedAccess, v9: bad },
			sourceLink: {
				projectId: 1,
				path: 'fixture/versions',
				host: 'gitlab.com',
				versions: { v3: { commit: fresh, workingCommit: fresh } }
			}
		})
	);
	return { bad, good };
}

/** Use the current app frame's one-time ticket below the actual dashboard origin. */
async function openRunningPage(base, app, cookie, branch) {
	const frame = await fetch(
		`${base}/api/artifacts/${app}/frame${branch ? `?draft=1&branch=${branch}` : ''}`,
		{
			headers: { cookie }
		}
	);
	assert.equal(frame.status, 200);
	const handoff = new URL(/<iframe src="([^"]+)"/.exec(await frame.text())[1]);
	assert.notEqual(handoff.origin, base);
	assert.match(handoff.hostname, /\.localhost$/);
	assert.equal((await localApp(new URL('/', handoff))).status, 403);
	const bootstrap = await localApp(handoff, { 'sec-fetch-dest': 'iframe' });
	assert.equal(bootstrap.status, 200);
	const appCookie = bootstrap.headers['set-cookie'][0].split(';')[0];
	const running = await localApp(new URL('/', handoff), {
		cookie: appCookie,
		'sec-fetch-site': 'same-origin'
	});
	assert.equal(running.status, 200);
	return { page: running.body, origin: handoff.origin };
}

/** Switch both ways in the same browser document and inspect the actual runner preview. */
async function checkBrowserSwitch(base, path, app, cookie) {
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
		const separator = cookie.indexOf('=');
		await page
			.context()
			.addCookies([
				{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: base }
			]);
		await page.goto(`${base}${path}?app=${app}&inspector=versions`);
		const header = page.getByRole('region', { name: 'Published version' });
		const panel = page.getByRole('complementary', { name: 'Artifact Inspector' });
		const preview = page
			.frameLocator('iframe[title="Smoke app"]')
			.frameLocator('iframe[title="Container service"]');
		await expect(preview.getByText('Your app is running', { exact: false }).first()).toBeVisible();
		await expect(header.getByRole('button', { name: 'v2', exact: true })).toBeVisible();
		const documentTime = await page.evaluate(() => performance.timeOrigin);
		const original = runnerIds(app);
		assert.equal(original.length, 1, 'one runner before the first switch');
		// v1 starts beside v2. View then returns to the v2 runner that kept running.
		for (const [tag, verb, action, text] of [
			['v1', 'Run', 'runVersion', 'Previous smoke revision'],
			['v2', 'View', 'selectVersion', 'Your app is running']
		]) {
			const button = panel.getByRole('button', { name: `${verb} ${tag}` });
			const row = panel.locator('li').filter({ has: page.getByText(tag, { exact: true }) });
			await expect(button).toBeVisible();
			const [tagBox, buttonBox] = await Promise.all([
				row.getByText(tag, { exact: true }).boundingBox(),
				button.boundingBox()
			]);
			assert.ok(
				tagBox && buttonBox && buttonBox.y < tagBox.y + tagBox.height,
				`${verb} shares the version row`
			);
			const response = page.waitForResponse(
				(item) => item.request().method() === 'POST' && item.url().includes(`?/${action}`),
				{ timeout: 45000 }
			);
			await button.click();
			await response;
			await expect(preview.getByText(text, { exact: false }).first()).toBeVisible({
				timeout: 30000
			});
			await expect(header.getByRole('button', { name: tag, exact: true })).toBeVisible();
			await expect(row.getByText('Viewing', { exact: true })).toBeVisible();
			await expect(panel.getByText('Running', { exact: true })).toHaveCount(2);
			assert.equal(
				await page.evaluate(() => performance.timeOrigin),
				documentTime,
				'no dashboard reload'
			);
		}
		const both = runnerIds(app);
		assert.equal(both.length, 2, 'both versions run at the same time');
		assert.ok(both.includes(original[0]), 'the first runner kept running, with its state');
		// Both previews stay loaded. The switcher shows the other one and reloads neither page.
		const frames = page.locator('iframe[data-version-frame]');
		await expect(frames).toHaveCount(2);
		const loaded = page.frameLocator('iframe[title="Smoke app"]').locator('body');
		await loaded.evaluate(() => {
			globalThis.keptByTest = true;
		});
		const switcher = page.getByRole('navigation', { name: 'Versions and branches' });
		for (const [tag, text] of [
			['v1', 'Previous smoke revision'],
			['v2', 'Your app is running']
		]) {
			const response = page.waitForResponse(
				(item) => item.request().method() === 'POST' && item.url().includes('?/selectVersion'),
				{ timeout: 45000 }
			);
			await switcher.getByRole('button', { name: tag, exact: true }).click();
			await expect(preview.getByText(text, { exact: false }).first()).toBeVisible();
			await response;
			await expect(header.getByRole('button', { name: tag, exact: true })).toBeVisible();
		}
		assert.equal(
			await loaded.evaluate(() => globalThis.keptByTest),
			true,
			'the v2 preview kept its page state across the switch'
		);
		await expect(frames).toHaveCount(2);
		assert.equal(runnerIds(app).length, 2, 'the switcher starts and stops no runner');
		if (process.env.ARTIFACT_VERSIONS_SCREENSHOT)
			await page.screenshot({
				path: process.env.ARTIFACT_VERSIONS_SCREENSHOT.replace(/\.png$/, '-header.png')
			});
		if (process.env.ARTIFACT_VERSIONS_SCREENSHOT)
			await panel.screenshot({ path: process.env.ARTIFACT_VERSIONS_SCREENSHOT });
		const stopped = page.waitForResponse(
			(item) => item.request().method() === 'POST' && item.url().includes('?/stopVersion'),
			{ timeout: 45000 }
		);
		await panel.getByRole('button', { name: 'Stop v1' }).click();
		await stopped;
		await expect(panel.getByText('Running', { exact: true })).toHaveCount(1);
		await expect(preview.getByText('Your app is running', { exact: false }).first()).toBeVisible();
		assert.deepEqual(runnerIds(app), original, 'Stop removes only the runner of that version');
	} finally {
		await browser.close();
	}
}

/** Return the IDs of the published runners that Docker reports for this app. */
function runnerIds(app) {
	return execFileSync(
		'docker',
		[
			'ps',
			'-q',
			'--no-trunc',
			'--filter',
			`label=devharbour.artifact.id=${app}`,
			'--filter',
			'label=devharbour.artifact.role=published'
		],
		{ encoding: 'utf8' }
	)
		.split('\n')
		.filter(Boolean)
		.sort();
}

/** Exercise real form actions, the one-use handoff, and Page rendering. */
async function main() {
	const temp = await mkdtemp(join(tmpdir(), 'devharbour-artifact-webapp-'));
	const agentPath = join(temp, 'agent');
	const pagePath = join(agentPath, randomUUID(), 'artifacts', 'smoke');
	await mkdir(pagePath, { recursive: true });
	await writeFile(join(pagePath, 'index.html'), '<p>Smoke Page</p>');
	const port = await portForTest();
	const base = `http://127.0.0.1:${port}`;
	const path = '/apps/devharbour/artifacts';
	const password = randomUUID();
	const child = spawn(process.execPath, ['build/server.js'], {
		env: {
			PATH: process.env.PATH,
			HOME: temp,
			TMPDIR: temp,
			PORT: String(port),
			DASHBOARD_PASSWORD: password,
			WORKSPACE_ROOT: temp,
			LOCAL_SERVICE_DOCK: '1',
			DASHBOARD_AGENT_ROOT: agentPath,
			DASHBOARD_ARTIFACT_ROOT: join(temp, 'artifacts'),
			DEVHARBOUR_APP_TEMPLATE: resolve('integrations/artifact-runner/template'),
			DEVHARBOUR_APP_RUNNER_IMAGE:
				process.env.DEVHARBOUR_ARTIFACT_TEST_IMAGE ?? 'devharbour/app-runner:template-v1'
		},
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let logs = '';
	child.stdout.on('data', (chunk) => (logs += chunk));
	child.stderr.on('data', (chunk) => (logs += chunk));
	let app;
	let cookie;
	try {
		await ready(base, child);
		const unauthenticated = await fetch(`${base}/api/artifacts/${'a'.repeat(64)}/frame`);
		assert.equal(unauthenticated.status, 401);
		const session = await fetch(`${base}/login`, {
			method: 'POST',
			headers: { accept: 'text/html', origin: base },
			body: new URLSearchParams({ password, next: path }),
			redirect: 'manual'
		});
		assert.equal(session.status, 303);
		cookie = session.headers.getSetCookie()[0].split(';')[0];
		const library = await fetch(`${base}${path}`, { headers: { cookie } });
		const html = await library.text();
		assert.equal(library.status, 200, html.slice(0, 400));
		assert.match(html, /Artifacts/);
		const id = /\?page=([a-f0-9]{64})/.exec(html)?.[1];
		assert.ok(id, 'legacy Page was imported');
		const page = await fetch(`${base}${path}?page=${id}`, { headers: { cookie } });
		assert.match(await page.text(), /sandbox="allow-scripts"/);
		const created = await fetch(`${base}${path}?/create`, {
			method: 'POST',
			headers: { accept: 'text/html', origin: base, cookie },
			body: new URLSearchParams({ name: 'Smoke app' }),
			redirect: 'manual'
		});
		assert.equal(created.status, 303, (await created.text()).slice(0, 400));
		app = new URL(created.headers.get('location'), base).searchParams.get('app');
		const started = await fetch(`${base}${path}?/start&app=${app}`, {
			method: 'POST',
			headers: { accept: 'text/html', origin: base, cookie },
			body: new URLSearchParams({ id: app }),
			redirect: 'manual'
		});
		assert.equal(started.status, 303, (await started.text()).slice(0, 400));
		const initial = await openRunningPage(base, app, cookie);
		assert.match(initial.page, /Your app is running/);
		await seedVersions(join(temp, 'artifacts', app));
		await checkBrowserSwitch(base, path, app, cookie);
		// Switching to an installed version builds first and does not open a review.
		const run = (tag) =>
			fetch(`${base}${path}?/runVersion&app=${app}`, {
				method: 'POST',
				headers: { accept: 'text/html', origin: base, cookie },
				body: new URLSearchParams({ id: app, tag }),
				redirect: 'manual'
			});
		const broken = await run('v9');
		assert.equal(broken.status, 400);
		assert.match((await openRunningPage(base, app, cookie)).page, /Your app is running/);
		const switched = await run('v1');
		assert.equal(switched.status, 303, (await switched.text()).slice(0, 500));
		assert.match(switched.headers.get('location'), /inspector=versions/);
		assert.match((await openRunningPage(base, app, cookie)).page, /Previous smoke revision/);
		const restored = await run('v2');
		assert.equal(restored.status, 303, (await restored.text()).slice(0, 500));
		assert.match((await openRunningPage(base, app, cookie)).page, /Your app is running/);
		assert.equal((await run('v888')).status, 400);
		const changed = await run('v4');
		assert.equal(changed.status, 409);
		assert.equal(changed.headers.get('location'), null);
		const changedHtml = await changed.text();
		assert.match(changedHtml, /v4 needs different service connections/);
		const reviewHref = /href="[^"]*(\?review=[a-f0-9]{64})"[^>]*>Review service connections/.exec(
			changedHtml
		)?.[1];
		assert.ok(reviewHref, 'connections setup is a separate action');
		assert.match(
			await (await fetch(`${base}${path}${reviewHref}`, { headers: { cookie } })).text(),
			/service.*http.*read/s
		);
		assert.match((await openRunningPage(base, app, cookie)).page, /Your app is running/);
		const recordPath = join(temp, 'artifacts', app, 'webapp.json');
		/** Open a branch, or create it from a version. */
		const openBranch = (branch, from) =>
			fetch(`${base}${path}?/edit&app=${app}`, {
				method: 'POST',
				headers: { accept: 'text/html', origin: base, cookie },
				body: new URLSearchParams({ id: app, branch, ...(from ? { from } : {}) }),
				redirect: 'manual'
			});
		const branchesOf = async () => JSON.parse(await readFile(recordPath, 'utf8')).branches;
		const baseless = await openBranch('no-base');
		assert.notEqual(baseless.status, 303, 'a new branch needs a version to start from');
		const edit = await openBranch('smoke-edit', 'v2');
		assert.equal(edit.status, 303, (await edit.text()).slice(0, 500));
		assert.match(edit.headers.get('location'), /working=1&branch=smoke-edit/);
		const draft = (await branchesOf())['smoke-edit'];
		assert.match(draft.container, /^[a-f0-9]{64}$/);
		execFileSync('docker', [
			'exec',
			'--user',
			'node',
			draft.container,
			'node',
			'-e',
			`require('node:fs').mkdirSync('/app/static', { recursive: true }); require('node:fs').writeFileSync('/app/static/draft-note.txt', 'Uncommitted draft edit')`
		]);
		const switchedWithDraft = await run('v1');
		assert.equal(switchedWithDraft.status, 303);
		assert.match(switchedWithDraft.headers.get('location'), /inspector=versions/);
		assert.match((await openRunningPage(base, app, cookie)).page, /Previous smoke revision/);
		assert.deepEqual((await branchesOf())['smoke-edit'], draft);
		assert.match(
			(await openRunningPage(base, app, cookie, 'smoke-edit')).page,
			/Your app is running/
		);
		// A second branch starts from another version and runs at the same time in its own container.
		const second = await openBranch('smoke-two', 'v1');
		assert.equal(second.status, 303, (await second.text()).slice(0, 500));
		const pair = await branchesOf();
		assert.deepEqual(Object.keys(pair).sort(), ['smoke-edit', 'smoke-two']);
		assert.notEqual(pair['smoke-two'].container, draft.container);
		assert.equal(pair['smoke-two'].baseTag, 'v1');
		assert.match(
			(await openRunningPage(base, app, cookie, 'smoke-two')).page,
			/Previous smoke revision/
		);
		assert.match(
			(await openRunningPage(base, app, cookie, 'smoke-edit')).page,
			/Your app is running/
		);
		const stripHtml = await (
			await fetch(`${base}${path}?app=${app}&working=1&branch=smoke-two`, { headers: { cookie } })
		).text();
		assert.match(stripHtml, /data-branch-tab="smoke-edit"/);
		assert.match(stripHtml, /data-branch-tab="smoke-two"/);
		assert.equal(
			(stripHtml.match(/data-branch-frame=/g) ?? []).length,
			2,
			'both previews are loaded'
		);
		if (process.env.ARTIFACT_VERSIONS_SCREENSHOT) {
			const shots = await chromium.launch();
			try {
				const context = await shots.newContext({ viewport: { width: 1440, height: 900 } });
				const [name, ...value] = cookie.split('=');
				await context.addCookies([{ name, value: value.join('='), url: base }]);
				const shot = await context.newPage();
				await shot.goto(`${base}${path}?app=${app}&working=1&branch=smoke-two&inspector=versions`);
				await shot.waitForTimeout(2500);
				await shot.screenshot({
					path: process.env.ARTIFACT_VERSIONS_SCREENSHOT.replace(/\.png$/, '-branches.png')
				});
			} finally {
				await shots.close();
			}
		}
		const removed = await fetch(`${base}${path}?/deleteBranch&app=${app}`, {
			method: 'POST',
			headers: { accept: 'text/html', origin: base, cookie },
			body: new URLSearchParams({ id: app, branch: 'smoke-two' }),
			redirect: 'manual'
		});
		assert.equal(removed.status, 303, (await removed.text()).slice(0, 500));
		assert.deepEqual(Object.keys(await branchesOf()), ['smoke-edit']);
		assert.throws(
			() => execFileSync('docker', ['inspect', pair['smoke-two'].container], { stdio: 'ignore' }),
			'the container of the deleted branch is removed'
		);
		// A saved, never-installed version with the same access starts with one click.
		const firstRun = await run('v3');
		assert.equal(firstRun.status, 303, (await firstRun.text()).slice(0, 500));
		assert.match(firstRun.headers.get('location'), /inspector=versions/);
		assert.match((await openRunningPage(base, app, cookie)).page, /First-time version/);
		const directAgain = await run('v2');
		assert.equal(directAgain.status, 303, (await directAgain.text()).slice(0, 500));
		assert.match((await openRunningPage(base, app, cookie)).page, /Your app is running/);
		const again = await run('v3');
		assert.equal(again.status, 303, (await again.text()).slice(0, 500));
		assert.match(again.headers.get('location'), /inspector=versions/);
		assert.match((await openRunningPage(base, app, cookie)).page, /First-time version/);
		const stopped = await fetch(`${base}${path}?/stop&app=${app}`, {
			method: 'POST',
			headers: { accept: 'text/html', origin: base, cookie },
			body: new URLSearchParams({ id: app }),
			redirect: 'manual'
		});
		assert.equal(stopped.status, 303);
		const startedOther = await run('v1');
		assert.equal(startedOther.status, 303, (await startedOther.text()).slice(0, 500));
		assert.match((await openRunningPage(base, app, cookie)).page, /Previous smoke revision/);
		const reopened = await openBranch('smoke-edit');
		assert.equal(reopened.status, 303);
		assert.match(
			(await openRunningPage(base, app, cookie, 'smoke-edit')).page,
			/Your app is running/
		);
		const work = await fetch(`${base}${path}?app=${app}&working=1&branch=smoke-edit`, {
			headers: { cookie }
		});
		const workingHtml = await work.text();
		assert.ok(workingHtml.includes('1 changed files'), 'working copy diff uses its original base');
		assert.ok(workingHtml.includes('static/draft-note.txt'), 'uncommitted file is still present');
		console.log(
			'Version switch smoke: side-by-side runners, loaded previews, runner reuse, per-version stop, direct switch, first-time start, access change, stopped start, branch preservation, two branches, branch deletion and failure recovery passed.'
		);
	} catch (cause) {
		console.error(logs.slice(-6000));
		throw cause;
	} finally {
		try {
			if (app && cookie) {
				const metadata = await readFile(join(temp, 'artifacts', app, 'webapp.json'), 'utf8')
					.then(JSON.parse)
					.catch(() => undefined);
				for (const [branch, value] of Object.entries(metadata?.branches ?? {})) {
					await fetch(`${base}${path}?/pause&app=${app}&draft=1`, {
						method: 'POST',
						headers: { accept: 'text/html', origin: base, cookie },
						body: new URLSearchParams({ id: app, branch }),
						redirect: 'manual'
					});
					assert.match(value.workspace, /^devharbour-artifact-draft-[a-f0-9-]+$/);
					execFileSync('docker', ['volume', 'rm', value.workspace]);
				}
				const stopped = await fetch(`${base}${path}?/stop&app=${app}`, {
					method: 'POST',
					headers: { accept: 'text/html', origin: base, cookie },
					body: new URLSearchParams({ id: app }),
					redirect: 'manual'
				});
				assert.equal(stopped.status, 303);
			}
		} finally {
			// Stop affects one version. Remove every remaining runner and volume of this fixture app.
			if (app) {
				for (const id of runnerIds(app)) execFileSync('docker', ['rm', '-f', id]);
				const volumes = execFileSync(
					'docker',
					['volume', 'ls', '-q', '--filter', `label=devharbour.artifact.id=${app}`],
					{ encoding: 'utf8' }
				)
					.split('\n')
					.filter(Boolean);
				if (volumes.length) execFileSync('docker', ['volume', 'rm', ...volumes]);
			}
			if (child.exitCode === null && !child.signalCode) {
				const exited = once(child, 'exit');
				child.kill();
				await exited;
			}
			await rm(temp, { recursive: true, force: true });
		}
	}
}

await main();
