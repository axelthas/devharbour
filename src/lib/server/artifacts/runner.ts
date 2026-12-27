import { randomUUID } from 'node:crypto';
import type Docker from 'dockerode';
import { setTimeout as sleep } from 'node:timers/promises';
import { execCapture } from '../editor/exec.js';
import { EDITOR_ROOT, EDITOR_VOLUME, privateFilesTar } from '../editor/runtime.js';
import { APP_SECRET_DIR } from './secrets.js';
import type { planBindings } from './bindings.js';

export const RUNNER_TEMPLATE_VERSION = 1;
export const DEFAULT_RUNNER_IMAGE = 'devharbour/app-runner:template-v1';
const APP_SOCKET = '/tmp/devharbour-app.sock';
const ARTIFACT_LABEL = 'devharbour.artifact.id';
const ROLE_LABEL = 'devharbour.artifact.role';
const BUILD_LABEL = 'devharbour.artifact.build';
const ID = /^[a-f0-9]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BASE_LABELS = { 'devharbour.artifact.template': String(RUNNER_TEMPLATE_VERSION) };
const BUILD_COMMAND = [
	'mkdir /tmp/source',
	'cp -R /source/. /tmp/source/',
	'cd /tmp/source',
	'cp -R /opt/devharbour/template/node_modules ./node_modules',
	'/opt/devharbour/template/node_modules/.bin/vite build',
	'cp -R ./build /output/'
].join(' && ');
const RUN_COMMAND =
	'cp -R /output/build /tmp/build && ln -s /opt/devharbour/template/node_modules /tmp/node_modules && exec node /tmp/build';
const ALIVE = `const s=require('node:net').connect(${JSON.stringify(APP_SOCKET)});s.on('connect',()=>{s.destroy();process.exit(0)});s.on('error',()=>process.exit(1));`;

export interface AppBuild {
	artifact: string;
	image: string;
	output: string;
	secrets?: string;
}

export interface DraftBuild {
	container: string;
	workspace: string;
}

const DRAFT_COMMAND = [
	'test -d /app/node_modules || cp -R /opt/devharbour/template/node_modules /app/node_modules',
	'exec node /opt/devharbour/draft.mjs'
].join(' && ');

/** Common container settings. Nothing from DevHarbour's process environment is inherited. */
function isolatedHost(networkMode: string): Docker.HostConfig {
	return {
		NetworkMode: networkMode,
		ReadonlyRootfs: true,
		CapDrop: ['ALL'],
		SecurityOpt: ['no-new-privileges:true'],
		Tmpfs: { '/tmp': 'rw,exec,nosuid,nodev,mode=1777' },
		Init: true
	};
}

/** Name of the DevHarbour-managed bridge network that gives web apps outbound internet access. */
export const APPS_NETWORK = 'devharbour-apps';
const NETWORK_DRIVERS = new Set(['bridge', 'macvlan', 'ipvlan']);
// The default bridge has no name resolution; devharbour-apps already gives internet access.
const BLOCKED_NETWORKS = new Set(['host', 'none', 'bridge']);

/** Return the managed apps network, creating it when it is missing. */
export async function appsNetwork(docker: Docker) {
	const existing = await docker
		.getNetwork(APPS_NETWORK)
		.inspect()
		.catch((cause: { statusCode?: number }) => {
			if (cause?.statusCode === 404) return undefined;
			throw cause;
		});
	if (existing) return existing;
	await docker
		.createNetwork({
			Name: APPS_NETWORK,
			Driver: 'bridge',
			CheckDuplicate: true,
			Labels: { ...BASE_LABELS, [ROLE_LABEL]: 'network' }
		})
		.catch((cause: { statusCode?: number }) => {
			if (cause?.statusCode !== 409) throw cause;
		});
	return docker.getNetwork(APPS_NETWORK).inspect();
}

/** Resolve a network an app may join: a local bridge, macvlan or ipvlan network, never host or none. */
export async function appNetwork(docker: Docker, ref: string) {
	if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(ref)) throw new Error('Invalid network.');
	const network = await docker
		.getNetwork(ref)
		.inspect()
		.catch(() => {
			throw new Error('Network not found.');
		});
	if (
		BLOCKED_NETWORKS.has(network.Name) ||
		!NETWORK_DRIVERS.has(network.Driver) ||
		network.Scope !== 'local'
	)
		throw new Error('Apps can join only local bridge, macvlan or ipvlan networks.');
	return network;
}

/** Choose the Docker startup network without relying on endpoint map order. */
async function primaryAppNetwork(
	docker: Docker,
	extraNetworks: readonly string[],
	internetConnected: boolean
) {
	if (internetConnected) return appsNetwork(docker);
	if (!extraNetworks[0])
		throw new Error('The app needs another network while the internet network is disconnected.');
	return appNetwork(docker, extraNetworks[0]);
}

/** Join the app's extra networks before start, so the app can reach them on its first request. */
async function joinNetworks(
	docker: Docker,
	container: Docker.Container,
	networkIds: readonly string[],
	skip: ReadonlySet<string>
) {
	for (const id of networkIds) {
		if (skip.has(id)) continue;
		const network = await appNetwork(docker, id);
		await docker.getNetwork(network.Id).connect({ Container: container.id });
	}
}

/** Accept only a complete internal identifier. */
function requireId(id: string) {
	if (!ID.test(id)) throw new Error('Invalid artifact ID.');
}

/** Create an app-private named volume with an ownership marker. */
async function appVolume(docker: Docker, name: string, artifact: string, role: string) {
	return docker.createVolume({
		Name: name,
		Labels: { ...BASE_LABELS, [ARTIFACT_LABEL]: artifact, [ROLE_LABEL]: role }
	});
}

/** Mount a single app-private volume without inheriting a dashboard mount. */
function mount(name: string, target: string, readOnly: boolean): Docker.MountSettings {
	return { Type: 'volume', Source: name, Target: target, ReadOnly: readOnly };
}

/** Reuse a local runner. A release may pull only its configured trusted registry digest. */
async function runnerImage(docker: Docker, image: string) {
	const existing = await docker
		.getImage(image)
		.inspect()
		.catch((cause) => {
			if (cause.statusCode !== 404) throw cause;
		});
	if (existing) return existing;
	if (!/^ghcr\.io\/axelthas\/devharbour-app-runner@sha256:[a-f0-9]{64}$/.test(image)) {
		throw new Error('The DevHarbour app runner image is not installed.');
	}
	try {
		const stream = await docker.pull(image);
		await new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(() => {
				(stream as NodeJS.ReadableStream & { destroy: () => void }).destroy();
				reject(new Error('The app runner pull timed out.'));
			}, 120_000);
			docker.modem.followProgress(stream, (error: Error | null) => {
				clearTimeout(timeout);
				if (error) reject(error);
				else resolve();
			});
		});
		return await docker.getImage(image).inspect();
	} catch {
		throw new Error('Could not fetch the release’s matching app runner image.');
	}
}

/** Run the fixed build command with no networking. The source archive must be from a reviewed commit. */
export async function buildApp(
	docker: Docker,
	artifact: string,
	source: Buffer,
	image = DEFAULT_RUNNER_IMAGE
): Promise<AppBuild> {
	requireId(artifact);
	const pinned = await runnerImage(docker, image);
	if (!/^sha256:[a-f0-9]{64}$/.test(pinned.Id)) throw new Error('Could not pin the runner image.');
	const build = randomUUID();
	const sourceName = `devharbour-artifact-source-${build}`;
	const output = `devharbour-artifact-output-${build}`;
	let builder: Docker.Container | undefined;
	let ready = false;
	let deadline: ReturnType<typeof setTimeout> | undefined;
	try {
		await appVolume(docker, sourceName, artifact, 'source');
		await appVolume(docker, output, artifact, 'output');
		builder = await docker.createContainer({
			Image: pinned.Id,
			User: 'node',
			Entrypoint: ['/bin/sh', '-ec'],
			Cmd: [BUILD_COMMAND],
			Env: ['HOME=/tmp', 'NPM_CONFIG_OFFLINE=true'],
			Labels: { ...BASE_LABELS, [ARTIFACT_LABEL]: artifact, [ROLE_LABEL]: 'build' },
			HostConfig: {
				...isolatedHost('none'),
				Mounts: [mount(sourceName, '/source', false), mount(output, '/output', false)]
			}
		});
		await builder.putArchive(source, { path: '/source' });
		await builder.start();
		const result = await Promise.race([
			builder.wait(),
			new Promise<never>((_, reject) => {
				deadline = setTimeout(() => reject(new Error('App build timed out.')), 120_000);
			})
		]);
		if (result.StatusCode !== 0) {
			const logs = await builder
				.logs({ stdout: true, stderr: true, tail: 24 })
				.catch(() => Buffer.alloc(0));
			const cause = Buffer.isBuffer(logs) ? logs.toString('utf8') : '';
			throw Object.assign(new Error('App build failed.'), { cause });
		}
		ready = true;
		return { artifact, output, image: pinned.Id };
	} finally {
		clearTimeout(deadline);
		await builder?.remove({ force: true }).catch(() => {});
		await docker
			.getVolume(sourceName)
			.remove()
			.catch(() => {});
		if (!ready)
			await docker
				.getVolume(output)
				.remove()
				.catch(() => {});
	}
}

/** Remove an artifact volume only when Docker still reports the expected owner and purpose. */
async function removeOwnedVolume(docker: Docker, artifact: string, name: string, role: string) {
	const volume = docker.getVolume(name);
	const info = await volume.inspect().catch((cause) => {
		if (cause.statusCode !== 404) throw cause;
	});
	if (!info) return;
	if (info.Labels?.[ARTIFACT_LABEL] !== artifact || info.Labels?.[ROLE_LABEL] !== role) {
		throw new Error('Build volume ownership changed.');
	}
	await volume.remove();
}

/** Remove the build output and any private secret copy after the published runner stops. */
export async function removeAppBuild(docker: Docker, build: AppBuild) {
	await Promise.all([
		removeOwnedVolume(docker, build.artifact, build.output, 'output'),
		...(build.secrets ? [removeOwnedVolume(docker, build.artifact, build.secrets, 'secrets')] : [])
	]);
}

/** Fill a private named volume through a stopped helper. No secret bytes are stored in Docker config. */
async function mountSecrets(docker: Docker, build: AppBuild, secrets: ReadonlyMap<string, Buffer>) {
	if (!secrets.size) return;
	const name = `devharbour-artifact-secrets-${randomUUID()}`;
	await appVolume(docker, name, build.artifact, 'secrets');
	let stage: Docker.Container | undefined;
	try {
		stage = await docker.createContainer({
			Image: build.image,
			User: 'node',
			Cmd: ['false'],
			Labels: { ...BASE_LABELS, [ARTIFACT_LABEL]: build.artifact, [ROLE_LABEL]: 'secrets-stage' },
			HostConfig: { ...isolatedHost('none'), Mounts: [mount(name, APP_SECRET_DIR, false)] }
		});
		await stage.putArchive(privateFilesTar(secrets, 1000, 1000), { path: APP_SECRET_DIR });
		await stage.remove();
		build.secrets = name;
	} catch (cause) {
		await stage?.remove({ force: true }).catch(() => {});
		await removeOwnedVolume(docker, build.artifact, name, 'secrets').catch(() => {});
		throw cause;
	}
}

/** Start an app from a completed build with only its reviewed runtime bindings and secret files. */
export async function startPublishedApp(
	docker: Docker,
	build: AppBuild,
	slug: string,
	binding: ReturnType<typeof planBindings>,
	secrets: ReadonlyMap<string, Buffer> = new Map(),
	extraNetworks: readonly string[] = [],
	internetConnected = true
) {
	requireId(build.artifact);
	if (!SLUG.test(slug)) throw new Error('Invalid app name.');
	if (
		binding.secretNames.length !== secrets.size ||
		binding.secretNames.some((name) => !secrets.has(name))
	)
		throw new Error('The approved app secrets do not match its bindings.');
	const volume = await docker.getVolume(build.output).inspect();
	if (
		volume.Labels?.[ARTIFACT_LABEL] !== build.artifact ||
		volume.Labels?.[ROLE_LABEL] !== 'output'
	) {
		throw new Error('Build volume ownership changed.');
	}
	const networks = await Promise.all(
		binding.networkIds.map(async (id) => {
			requireId(id);
			const network = await docker.getNetwork(id).inspect();
			if (network.Id !== id || network.Driver !== 'bridge' || network.Scope !== 'local') {
				throw new Error('App bindings require a local Docker bridge network.');
			}
			return network;
		})
	);
	const primary = await primaryAppNetwork(docker, extraNetworks, internetConnected);
	const initial = [
		...new Map(
			[primary, ...networks.filter(({ Name }) => internetConnected || Name !== APPS_NETWORK)].map(
				(network) => [network.Id, network]
			)
		).values()
	];
	await mountSecrets(docker, build, secrets);
	const container = await docker.createContainer({
		name: `devharbour-app-${slug}`,
		Image: build.image,
		User: 'node',
		Entrypoint: ['/bin/sh', '-ec'],
		Cmd: [RUN_COMMAND],
		Env: [
			'HOME=/tmp',
			`SOCKET_PATH=${APP_SOCKET}`,
			...Object.entries(binding.variables).map(([key, value]) => `${key}=${value}`)
		],
		Labels: {
			...BASE_LABELS,
			[ARTIFACT_LABEL]: build.artifact,
			[ROLE_LABEL]: 'published',
			[BUILD_LABEL]: build.output
		},
		HostConfig: {
			...isolatedHost(primary.Name),
			Mounts: [
				mount(build.output, '/output', true),
				...(build.secrets ? [mount(build.secrets, APP_SECRET_DIR, true)] : [])
			]
		},
		NetworkingConfig: {
			EndpointsConfig: Object.fromEntries(initial.map(({ Id, Name }) => [Name, { NetworkID: Id }]))
		}
	});
	const initialIds = new Set(initial.map(({ Id }) => Id));
	const expected = [...new Set([...initialIds, ...extraNetworks])];
	try {
		await joinNetworks(docker, container, extraNetworks, initialIds);
		await container.start();
		await ready(container, expected);
		return container;
	} catch (cause) {
		await container.remove({ force: true }).catch(() => {});
		throw cause;
	}
}

/** Verify the runner has only the expected network reach and is listening on its private socket. */
async function ready(container: Docker.Container, expectedNetworks: readonly string[]) {
	for (let attempt = 0; attempt < 25; attempt++) {
		const info = await container.inspect();
		if (!info.State.Running) throw new Error('App exited before opening its socket.');
		const networks = info.NetworkSettings.Networks;
		const actual = Object.values(networks)
			.map(({ NetworkID }) => NetworkID)
			.sort();
		if (
			expectedNetworks.length
				? actual.join(',') !== [...expectedNetworks].sort().join(',')
				: Object.keys(networks).some((key) => key !== 'none')
		) {
			throw new Error('Docker did not apply the approved app networks.');
		}
		const probe = await execCapture(container.id, ['node', '-e', ALIVE], { timeoutMs: 1000 }).catch(
			() => null
		);
		if (probe?.code === 0) return;
		await sleep(200);
	}
	throw new Error('App did not open its Unix socket.');
}

/** Verify the workspace volume before using it as this app's sole writable mount. */
async function draftVolume(docker: Docker, artifact: string, workspace: string) {
	const volume = docker.getVolume(workspace);
	const info = await volume.inspect();
	if (
		info.Labels?.[ARTIFACT_LABEL] !== artifact ||
		info.Labels?.[ROLE_LABEL] !== 'draft-workspace'
	) {
		throw new Error('Draft workspace ownership changed.');
	}
	return volume;
}

/** Create a non-root Vite runner with no published port. */
export async function startDraftApp(
	docker: Docker,
	artifact: string,
	slug: string,
	source: Buffer | undefined,
	image: string,
	workspace?: string,
	draftHost?: string,
	networkIds: readonly string[] = [],
	internetConnected = true
): Promise<DraftBuild> {
	requireId(artifact);
	if (!SLUG.test(slug) || Boolean(source) === Boolean(workspace))
		throw new Error('Invalid draft workspace.');
	const pinned = await runnerImage(docker, image);
	if (!/^sha256:[a-f0-9]{64}$/.test(pinned.Id)) throw new Error('Could not pin the runner image.');
	const primary = await primaryAppNetwork(docker, networkIds, internetConnected);
	const name = workspace ?? `devharbour-artifact-draft-${randomUUID()}`;
	if (workspace) await draftVolume(docker, artifact, workspace);
	else await appVolume(docker, name, artifact, 'draft-workspace');
	let container: Docker.Container | undefined;
	try {
		container = await docker.createContainer({
			name: `devharbour-app-${slug}-draft`,
			Image: pinned.Id,
			User: 'node',
			WorkingDir: '/app',
			Entrypoint: ['/bin/sh', '-ec'],
			Cmd: [DRAFT_COMMAND],
			Env: [
				'HOME=/tmp',
				`SOCKET_PATH=${APP_SOCKET}`,
				...(draftHost ? [`DEVHARBOUR_DRAFT_HOST=${draftHost}`] : [])
			],
			Labels: {
				...BASE_LABELS,
				[ARTIFACT_LABEL]: artifact,
				[ROLE_LABEL]: 'draft',
				[BUILD_LABEL]: name
			},
			// The workspace stays the only writable mount. The read-only editor runtime lets the
			// operator open the branch in the Editor or vscode.dev without a copy into the root file system.
			HostConfig: {
				...isolatedHost(primary.Name),
				Mounts: [mount(name, '/app', false), mount(EDITOR_VOLUME, EDITOR_ROOT, true)]
			}
		});
		await joinNetworks(docker, container, networkIds, new Set([primary.Id]));
		if (source) await container.putArchive(source, { path: '/app', copyUIDGID: '1' });
		await container.start();
		await ready(container, [...new Set([primary.Id, ...networkIds])]);
		return { container: container.id, workspace: name };
	} catch (cause) {
		await container?.remove({ force: true }).catch(() => {});
		if (!workspace)
			await docker
				.getVolume(name)
				.remove()
				.catch(() => {});
		throw cause;
	}
}

/** Return only the temporary container that owns this app's draft workspace. */
export async function inspectDraftApp(docker: Docker, artifact: string, draft: DraftBuild) {
	requireId(artifact);
	requireId(draft.container);
	const container = docker.getContainer(draft.container);
	const info = await container.inspect().catch((cause) => {
		if (cause.statusCode !== 404) throw cause;
	});
	if (!info) return;
	if (
		info.Config.Labels?.[ARTIFACT_LABEL] !== artifact ||
		info.Config.Labels[ROLE_LABEL] !== 'draft' ||
		info.Config.Labels[BUILD_LABEL] !== draft.workspace
	) {
		throw new Error('The draft runner does not belong to this app.');
	}
	return {
		container,
		running: info.State.Running,
		startedAt: info.State.StartedAt,
		commands: info.ExecIDs?.length ?? 0
	};
}

/** Stop only a verified draft container and retain its mutable workspace for the next edit. */
export async function stopDraftApp(docker: Docker, artifact: string, draft: DraftBuild) {
	const info = await inspectDraftApp(docker, artifact, draft);
	await info?.container.remove({ force: true });
}

/** Remove a discarded draft workspace only after verifying its ownership. */
export async function removeDraftWorkspace(docker: Docker, artifact: string, workspace: string) {
	const volume = await draftVolume(docker, artifact, workspace);
	await volume.remove();
}
