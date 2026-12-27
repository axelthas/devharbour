import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { get, type IncomingMessage } from 'node:http';
import { startTailscaleServices } from '../tailscaleServiceRuntime';
import type { ServeConfig } from '../tailscaleServe';
import { join } from 'node:path';
import type Docker from 'dockerode';
import { afterEach, describe, expect, it } from 'vitest';
import docker from '../docker';
import { execCapture } from '../editor/exec';
import { planBindings } from './bindings';
import {
	ARTIFACT_SERVICE_PORT,
	artifactUpstreamHeaders,
	closeArtifactBridge,
	inspectArtifactBridge,
	openArtifactBridge
} from './bridge';
import { saveDraftTree } from './draftSnapshot';
import { parseAppManifest } from './manifest';
import {
	buildApp,
	removeAppBuild,
	startPublishedApp,
	startDraftApp,
	stopDraftApp,
	removeDraftWorkspace,
	type AppBuild
} from './runner';

const image = process.env.DEVHARBOUR_ARTIFACT_TEST_IMAGE;
let project: string | undefined;
let network: Docker.Network | undefined;
let sibling: Docker.Container | undefined;
let runner: Docker.Container | undefined;
let build: AppBuild | undefined;

/** Clean up only the isolated resources created by this test. */
afterEach(async () => {
	if (runner) await closeArtifactBridge(runner.id);
	await runner?.remove({ force: true });
	if (build) await removeAppBuild(docker, build);
	await sibling?.remove({ force: true });
	await network?.remove();
	if (project) await rm(project, { recursive: true, force: true });
});

describe.skipIf(!image)('isolated artifact runner (Docker)', () => {
	it('runs a writable draft on the managed apps network and keeps its private edits when paused', async () => {
		const app = randomBytes(32).toString('hex');
		const slug = `test-${app.slice(0, 12)}`;
		project = await mkdtemp(join(tmpdir(), 'devharbour-artifact-draft-'));
		const source = execFileSync('git', [
			'archive',
			'--format=tar',
			'HEAD:integrations/artifact-runner/template'
		]);
		let draft = await startDraftApp(docker, app, slug, source, image!);
		try {
			const info = await docker.getContainer(draft.container).inspect();
			expect(Object.keys(info.NetworkSettings.Networks)).toEqual(['devharbour-apps']);
			expect(info.Config.User).toBe('node');
			expect(info.Mounts.map(({ Destination }) => Destination).sort()).toEqual([
				'/app',
				'/opt/devharbour/editor'
			]);
			expect(info.Config.Labels['devharbour.artifact.devcontainer']).toBe('1');
			expect(info.HostConfig.ReadonlyRootfs).toBe(true);
			const before = await execCapture(draft.container, [
				'node',
				'-e',
				`require('node:http').get({ socketPath: '/tmp/devharbour-app.sock', path: '/', headers: { host: 'localhost' } }, response => response.pipe(process.stdout));`
			]);
			expect(before.stdout).toContain('Your app is running');
			const update = await execCapture(draft.container, [
				'node',
				'-e',
				`require('node:fs').writeFileSync('/app/src/routes/+page.svelte','<h1>Changed draft</h1>');`
			]);
			expect(update).toMatchObject({ code: 0 });
			await saveDraftTree(draft.container, project);
			expect(await readFile(join(project, 'src/routes/+page.svelte'), 'utf8')).toBe(
				'<h1>Changed draft</h1>'
			);
			await stopDraftApp(docker, app, draft);
			draft = await startDraftApp(docker, app, slug, undefined, image!, draft.workspace);
			const after = await execCapture(draft.container, [
				'node',
				'-e',
				`process.stdout.write(require('node:fs').readFileSync('/app/src/routes/+page.svelte'));`
			]);
			expect(after.stdout).toBe('<h1>Changed draft</h1>');
		} finally {
			await stopDraftApp(docker, app, draft).catch(() => {});
			await removeDraftWorkspace(docker, app, draft.workspace);
		}
	}, 450_000);

	it('builds offline and serves real sibling data over a private Unix socket', async () => {
		const name = `artifact-smoke-${randomUUID()}`;
		const artifact = randomBytes(32).toString('hex');
		project = await mkdtemp(join(tmpdir(), 'devharbour-runner-'));
		await cp('integrations/artifact-runner/template', project, { recursive: true });
		const route = join(project, 'src/routes/data');
		await mkdir(route);
		await writeFile(
			join(route, '+server.ts'),
			`export async function GET({ request }: { request: Request }) {
			const response = await fetch(process.env.DEVHARBOUR_NEED_STATUS_URL!);
			const value = await (await import('node:fs/promises')).readFile('/run/devharbour-secrets/verification_key', 'utf8');
			return new Response(await response.text(), { headers: { 'x-received-key': request.headers.has('x-devharbour-artifact-key') ? 'yes' : 'no', 'x-secret-loaded': value === 'disposable-smoke-value' ? 'yes' : 'no' } });
		}`
		);
		const source = execFileSync('tar', ['-cf', '-', '-C', project, '.']);
		build = await buildApp(docker, artifact, source, image).catch((cause) => {
			if (cause instanceof Error && cause.cause) console.error(cause.cause);
			throw cause;
		});
		network = await docker.createNetwork({ Name: name, Driver: 'bridge', Internal: true });
		sibling = await docker.createContainer({
			Image: image,
			Cmd: [
				'node',
				'-e',
				`require('node:http').createServer((_, r) => r.end('sibling service')).listen(8080, '0.0.0.0')`
			],
			HostConfig: { NetworkMode: name }
		});
		await sibling.start();
		const { Id: networkId } = await network.inspect();
		const inspection = await sibling.inspect();
		const { Id: containerId } = inspection;
		const manifest = parseAppManifest(
			'{"kind":"webapp","templateVersion":1,"needs":[{"key":"status","protocol":"http","access":"read","secret":"verification_key"}]}'
		);
		const plan = planBindings(
			manifest,
			[{ need: 'status', networkId, containerId, port: 8080 }],
			[
				{
					networkId,
					containerId,
					port: 8080,
					protocol: 'http',
					address: inspection.NetworkSettings.Networks[name].IPAddress
				}
			]
		);
		runner = await startPublishedApp(
			docker,
			build,
			name.slice(0, 39),
			plan,
			new Map([['verification_key', Buffer.from('disposable-smoke-value')]])
		);
		const info = await runner.inspect();
		expect(info.Config.User).toBe('node');
		expect(info.HostConfig.ReadonlyRootfs).toBe(true);
		expect(Object.values(info.NetworkSettings.Ports ?? {}).filter(Boolean)).toEqual([]);
		expect(Object.keys(info.NetworkSettings.Networks).sort()).toEqual(
			[name, 'devharbour-apps'].sort()
		);
		expect(info.Mounts.map(({ Destination }) => Destination).sort()).toEqual([
			'/output',
			'/run/devharbour-secrets'
		]);
		expect(
			info.Mounts.find(({ Destination }) => Destination === '/run/devharbour-secrets')?.RW
		).toBe(false);
		expect(info.Config.Env.join(' ')).not.toContain('disposable-smoke-value');
		const result = await execCapture(runner.id, [
			'node',
			'-e',
			`require('node:http').get({ socketPath: '/tmp/devharbour-app.sock', path: '/data' }, response => response.pipe(process.stdout));`
		]);
		expect(result).toMatchObject({ code: 0, stdout: 'sibling service' });
		await openArtifactBridge(runner.id);
		const hostPort = inspectArtifactBridge(runner.id)?.NetworkSettings.Ports[
			`${ARTIFACT_SERVICE_PORT}/tcp`
		][0].HostPort;
		const address = `http://127.0.0.1:${hostPort}/data`;
		const denied = await fetch(address);
		expect(denied.status).toBe(403);
		const served = await fetch(address, { headers: artifactUpstreamHeaders(runner.id) });
		expect(served.status).toBe(200);
		expect(served.headers.get('x-received-key')).toBe('no');
		expect(served.headers.get('x-secret-loaded')).toBe('yes');
		expect(await served.text()).toBe('sibling service');

		// Use the real gateway with only the tailscaled Serve control plane mocked.
		const reservation = createServer().listen(0, '127.0.0.1');
		await once(reservation, 'listening');
		const addressInfo = reservation.address();
		if (!addressInfo || typeof addressInfo === 'string') throw new Error('No test port.');
		const listenPort = addressInfo.port;
		await new Promise<void>((done) => reservation.close(() => done()));
		let config: ServeConfig = {};
		const runningId = runner.id;
		const tailscale = await startTailscaleServices({
			settings: {
				socket: '/unused',
				origin: 'https://fixture.test.ts.net',
				hostname: 'fixture.test.ts.net',
				first: 8400,
				last: 8499,
				listenPort,
				stateFile: join(project!, 'serve-test.json')
			},
			client: {
				get: async () => ({ config: structuredClone(config), etag: 'test' }),
				update: async (merge) => (config = (await merge(structuredClone(config))) ?? config)
			},
			allocate: (_config, first) => first,
			inspect: async (id) => {
				const bridge = inspectArtifactBridge(id);
				if (!bridge) throw new Error('Unknown runner.');
				return bridge;
			},
			authenticated: (cookie) => cookie === 'devcontainer-dashboard-session=smoke',
			ports: {},
			resolveProtocol: async (candidate, port) =>
				candidate.Id === runningId && port === ARTIFACT_SERVICE_PORT ? 'http' : undefined,
			upstreamHeaders: artifactUpstreamHeaders
		});
		try {
			const origin = await tailscale.ensure(runningId, ARTIFACT_SERVICE_PORT);
			expect(origin).toBe('https://fixture.test.ts.net:8400');
			const target = `http://127.0.0.1:${listenPort}/data`;
			const host = new URL(origin).host;
			const send = (cookie?: string) =>
				new Promise<IncomingMessage>((resolve, reject) => {
					const req = get(
						target,
						{ headers: { host, 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}) } },
						resolve
					);
					req.on('error', reject);
				});
			const unauthorized = await send();
			unauthorized.resume();
			expect(unauthorized.statusCode).toBe(403);
			const allowed = await send('devcontainer-dashboard-session=smoke');
			let text = '';
			for await (const chunk of allowed) text += chunk;
			expect(allowed.statusCode, text).toBe(200);
			expect(allowed.headers['x-received-key']).toBe('no');
			expect(text).toBe('sibling service');
		} finally {
			await tailscale.close();
		}
	}, 180_000);
});
