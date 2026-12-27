/** Launch a DevHarbour-owned branch profile, never the artifact's own configuration. */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { branchProfile } from '../integrations/artifact-runner/branch-profile.mjs';

const exec = promisify(execFile);
const recipe = fileURLToPath(
	new URL('../integrations/artifact-runner/Dev.Dockerfile', import.meta.url)
);

/** Run the CLI against the same local daemon used by the dashboard, without forwarded credentials. */
async function run(file, args, directory, timeout = 60_000) {
	const env = {
		PATH: process.env.PATH,
		HOME: directory,
		DOCKER_CONFIG: directory,
		DOCKER_HOST: 'unix:///var/run/docker.sock'
	};
	const { stdout } = await exec(file, args, {
		cwd: directory,
		env,
		timeout,
		maxBuffer: 1024 * 1024
	});
	return stdout.trim();
}

/** Derive a cached development image from the dashboard's already inspected base image. */
async function devImage(base, directory) {
	const source = await readFile(recipe);
	const key = createHash('sha256').update(source).update(base).digest('hex');
	const tag = `devharbour/artifact-branch-dev:${key}`;
	const label = 'devharbour.artifact.dev-image';
	const inspect = () => run('docker', ['image', 'inspect', tag], directory).then(JSON.parse);
	const cached = await inspect().catch(() => null);
	if (cached?.[0]?.Config?.Labels?.[label] === key) return cached[0].Id;
	const baseTag = `devharbour/artifact-branch-base:${base.slice(7)}`;
	await run('docker', ['image', 'tag', base, baseTag], directory);
	await writeFile(join(directory, 'Dockerfile'), source);
	await run(
		'docker',
		[
			'build',
			'--quiet',
			'--file',
			'Dockerfile',
			'--build-arg',
			`ARTIFACT_RUNNER_IMAGE=${baseTag}`,
			'--label',
			`${label}=${key}`,
			'--tag',
			tag,
			'.'
		],
		directory,
		300_000
	);
	const [built] = await inspect();
	if (built?.Config?.Labels?.[label] !== key)
		throw new Error('Could not verify the development image.');
	return built.Id;
}

/** Start the trusted idle command. The caller inspects Docker before running the artifact. */
async function main() {
	const [base, workspace, name, network, artifact, launch, draftHost, checkout] =
		process.argv.slice(2);
	if (
		!/^sha256:[a-f0-9]{64}$/.test(base) ||
		!/^[a-f0-9]{64}$/.test(artifact) ||
		(network !== 'none' && !/^[a-f0-9]{64}$/.test(network)) ||
		!/^[a-f0-9-]{36}$/.test(launch) ||
		!/^devharbour-app-[a-z0-9-]{1,40}-draft$/.test(name)
	) {
		throw new Error('Invalid managed branch identity.');
	}
	const directory = await mkdtemp(join(tmpdir(), 'devharbour-branch-'));
	try {
		const image = await devImage(base, directory);
		const profile = branchProfile({ image, workspace });
		if (checkout) {
			if (!checkout.startsWith('/') || /[,\r\n]/.test(checkout))
				throw new Error('Invalid checkout bind path.');
			profile.workspaceMount = `type=bind,source=${checkout},target=/app`;
			// Artifact processes can edit source, but cannot plant Git hooks or change host Git config.
			profile.mounts.push(`type=bind,source=${checkout}/.git,target=/app/.git,readonly`);
			profile.containerEnv.GIT_OPTIONAL_LOCKS = '0';
		}
		profile.runArgs = profile.runArgs.filter((arg) => !arg.startsWith('--network='));
		profile.runArgs.push(`--network=${network}`, `--name=${name}`);
		if (draftHost) profile.containerEnv.DEVHARBOUR_DRAFT_HOST = draftHost;
		const config = join(directory, 'devcontainer.json');
		await writeFile(config, JSON.stringify(profile), { mode: 0o600 });
		const result = JSON.parse(
			await run(
				'devcontainer',
				[
					'up',
					'--workspace-folder',
					directory,
					'--config',
					config,
					'--skip-post-create',
					'--mount-workspace-git-root=false',
					'--id-label',
					`devharbour.artifact.launch=${launch}`,
					'--id-label',
					`devharbour.artifact.id=${artifact}`,
					'--id-label',
					'devharbour.artifact.role=draft',
					'--id-label',
					`devharbour.artifact.build=${workspace}`,
					'--id-label',
					'devharbour.artifact.template=1',
					'--id-label',
					'devharbour.artifact.devcontainer=1'
				],
				directory
			)
		);
		if (result.outcome !== 'success' || !/^[a-f0-9]{64}$/.test(result.containerId)) {
			throw new Error('The branch devcontainer did not start.');
		}
		console.log(JSON.stringify({ id: result.containerId, image }));
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

await main();
