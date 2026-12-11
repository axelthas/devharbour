/** Exercise the compiled dashboard and runner on disposable local state, not a live install. */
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
	const metadata = join(path, 'webapp.json');
	const app = JSON.parse(await readFile(metadata, 'utf8'));
	await writeFile(metadata, JSON.stringify({ ...app, versions: [bad, good] }));
	return { bad, good };
}

/** Use the current app frame's one-time ticket below the actual dashboard origin. */
async function openRunningPage(base, app, cookie, draft = false) {
	const frame = await fetch(`${base}/api/artifacts/${app}/frame${draft ? '?draft=1' : ''}`, {
		headers: { cookie }
	});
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
		assert.match(html, /New web app/);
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
		const revisions = await seedVersions(join(temp, 'artifacts', app));
		for (const [ref, valid] of [
			[revisions.bad, false],
			[revisions.good, true]
		]) {
			const check = await fetch(`${base}${path}?/update&app=${app}`, {
				method: 'POST',
				headers: { accept: 'text/html', origin: base, cookie },
				body: new URLSearchParams({ id: app, ref, rollback: '1' }),
				redirect: 'manual'
			});
			assert.equal(check.status, 303);
			const reviewUrl = new URL(check.headers.get('location'), base);
			const review = reviewUrl.searchParams.get('review');
			assert.ok(review);
			assert.match(
				await (await fetch(reviewUrl, { headers: { cookie } })).text(),
				/Apply rollback/
			);
			const applied = await fetch(`${base}${path}?/install&review=${review}`, {
				method: 'POST',
				headers: { accept: 'text/html', origin: base, cookie },
				body: new URLSearchParams({ id: review }),
				redirect: 'manual'
			});
			assert.equal(applied.status, valid ? 303 : 400);
			const playback = await openRunningPage(base, app, cookie);
			assert.match(playback.page, valid ? /Previous smoke revision/ : /Your app is running/);
			if (valid) assert.notEqual(playback.origin, initial.origin);
			else assert.equal(playback.origin, initial.origin);
		}
		const post = (url, fields) =>
			fetch(`${base}${path}?/${url}`, {
				method: 'POST',
				headers: { accept: 'text/html', origin: base, cookie },
				body: new URLSearchParams(fields),
				redirect: 'manual'
			});
		const edited = await post(`edit&app=${app}&draft=1`, { id: app });
		assert.equal(edited.status, 303);
		const draft = await openRunningPage(base, app, cookie, true);
		assert.match(draft.page, /Previous smoke revision/);
		const published = await openRunningPage(base, app, cookie);
		assert.notEqual(draft.origin, published.origin);
		const info = JSON.parse(await readFile(join(temp, 'artifacts', app, 'webapp.json'), 'utf8'));
		assert.match(info.draft.container, /^[a-f0-9]{64}$/);
		execFileSync('docker', [
			'exec',
			'--user',
			'node',
			info.draft.container,
			'node',
			'-e',
			`require('node:fs').writeFileSync('/app/src/routes/+page.svelte', '<h1>Published from the draft</h1>');`
		]);
		const saved = await post(`save&app=${app}&draft=1`, { id: app });
		assert.equal(saved.status, 303, (await saved.text()).slice(0, 500));
		assert.match((await openRunningPage(base, app, cookie)).page, /Previous smoke revision/);
		const propose = await post(`publish&app=${app}&draft=1`, { id: app });
		assert.equal(propose.status, 303);
		const publishReview = new URL(propose.headers.get('location'), base).searchParams.get('review');
		const applied = await post(`install&review=${publishReview}`, { id: publishReview });
		assert.equal(applied.status, 303);
		assert.match((await openRunningPage(base, app, cookie)).page, /Published from the draft/);
		assert.equal(
			(await fetch(`${base}/api/artifacts/${app}/frame?draft=1`, { headers: { cookie } })).status,
			409
		);
		console.log(
			'Artifacts smoke: imported a Page, served a template app, kept a running app after a bad build, rolled back, and saved and published a separate draft.'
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
				if (metadata?.draft) {
					await fetch(`${base}${path}?/pause&app=${app}&draft=1`, {
						method: 'POST',
						headers: { accept: 'text/html', origin: base, cookie },
						body: new URLSearchParams({ id: app }),
						redirect: 'manual'
					});
					assert.match(metadata.draft.workspace, /^devharbour-artifact-draft-[a-f0-9-]+$/);
					execFileSync('docker', ['volume', 'rm', metadata.draft.workspace]);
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
