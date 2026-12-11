import { randomUUID } from 'node:crypto';
import type Docker from 'dockerode';
import { setTimeout as sleep } from 'node:timers/promises';
import { execCapture } from '../editor/exec.js';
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
}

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

/** Run the fixed build command with no networking. The source archive must be from a reviewed commit. */
export async function buildApp(
	docker: Docker,
	artifact: string,
	source: Buffer,
	image = DEFAULT_RUNNER_IMAGE
): Promise<AppBuild> {
	requireId(artifact);
	const pinned = await docker
		.getImage(image)
		.inspect()
		.catch(() => {
			throw new Error('The DevHarbour app runner image is not installed.');
		});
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
			throw new Error('App build failed.', { cause });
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

/** Remove only a build volume whose ownership still matches the artifact. */
export async function removeAppBuild(docker: Docker, build: AppBuild) {
	const volume = docker.getVolume(build.output);
	const info = await volume.inspect();
	if (info.Labels?.[ARTIFACT_LABEL] !== build.artifact || info.Labels?.[ROLE_LABEL] !== 'output') {
		throw new Error('Build volume ownership changed.');
	}
	await volume.remove();
}

/** Start an app from a completed build. Start without secrets until secret-file support is wired. */
export async function startPublishedApp(
	docker: Docker,
	build: AppBuild,
	slug: string,
	binding: ReturnType<typeof planBindings>
) {
	requireId(build.artifact);
	if (!SLUG.test(slug)) throw new Error('Invalid app name.');
	if (binding.secretNames.length) throw new Error('App runner secret files are not yet available.');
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
			...isolatedHost(networks[0]?.Name ?? 'none'),
			Mounts: [mount(build.output, '/output', true)]
		},
		NetworkingConfig: networks.length
			? {
					EndpointsConfig: Object.fromEntries(
						networks.map(({ Id, Name }) => [Name, { NetworkID: Id }])
					)
				}
			: undefined
	});
	try {
		await container.start();
		for (let attempt = 0; attempt < 25; attempt++) {
			const inspected = await container.inspect();
			if (!inspected.State.Running) throw new Error('App exited before opening its socket.');
			const actual = Object.values(inspected.NetworkSettings.Networks)
				.map(({ NetworkID }) => NetworkID)
				.sort();
			if (networks.length && actual.join(',') !== [...binding.networkIds].sort().join(',')) {
				throw new Error('Docker did not apply the approved app networks.');
			}
			const probe = await execCapture(container.id, ['node', '-e', ALIVE], {
				timeoutMs: 1000
			}).catch(() => null);
			if (probe?.code === 0) return container;
			await sleep(200);
		}
		throw new Error('App did not open its Unix socket.');
	} catch (cause) {
		await container.remove({ force: true }).catch(() => {});
		throw cause;
	}
}
