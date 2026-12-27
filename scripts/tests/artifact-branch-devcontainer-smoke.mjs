/** Smoke-test the branch profile with Docker and Dev Containers CLI on a disposable workspace. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { branchProfile } from '../../integrations/artifact-runner/branch-profile.mjs';

const key = randomUUID();
const workspace = `devharbour-artifact-draft-${key}`;
const label = `devharbour.artifact.smoke=${key}`;
const baseTag = `devharbour-artifact-branch-smoke:base-${key}`;
const devTag = `devharbour-artifact-branch-smoke:dev-${key}`;
const context = fileURLToPath(new URL('../../integrations/artifact-runner/', import.meta.url));
const env = { ...process.env };
delete env.SSH_AUTH_SOCK;

/** Run one checked command without passing an SSH agent socket to the CLI. */
function run(program, args, options = {}) {
	return (
		execFileSync(program, args, { env, encoding: 'utf8', timeout: 300_000, ...options }) ?? ''
	).trim();
}

/** Build a dev image from the matching local fixed runner and retain the exact image ID. */
function images() {
	run('docker', ['build', '--tag', baseTag, context], { stdio: 'inherit' });
	run(
		'docker',
		[
			'build',
			'--build-arg',
			`ARTIFACT_RUNNER_IMAGE=${baseTag}`,
			'--file',
			join(context, 'Dev.Dockerfile'),
			'--tag',
			devTag,
			context
		],
		{ stdio: 'inherit' }
	);
	return run('docker', ['image', 'inspect', '--format', '{{.Id}}', devTag]);
}

/** Start the profile and verify the actual sandbox before running fixture source. */
function start(folder, image) {
	const config = join(folder, 'devcontainer.json');
	const profile = branchProfile({ image, workspace });
	// Use a unique empty volume in place of the real editor share. Never touch the live share.
	profile.mounts = [
		`type=volume,source=${workspace}-editor,target=/opt/devharbour/editor,readonly`
	];
	writeFileSync(config, JSON.stringify(profile));
	const up = JSON.parse(
		run('devcontainer', [
			'up',
			'--workspace-folder',
			folder,
			'--config',
			config,
			'--id-label',
			label,
			'--skip-post-create',
			'--mount-workspace-git-root=false'
		])
	);
	assert.equal(up.outcome, 'success');
	assert.match(up.containerId, /^[a-f0-9]{64}$/);
	const [info] = JSON.parse(run('docker', ['inspect', up.containerId]));
	assert.equal(info.Config.Labels['devharbour.artifact.smoke'], key);
	assert.equal(info.Image, image);
	assert.equal(info.Config.User, 'node');
	assert.equal(info.HostConfig.NetworkMode, 'none');
	assert.equal(info.HostConfig.ReadonlyRootfs, true);
	assert.equal(info.HostConfig.Privileged, false);
	assert.deepEqual(info.HostConfig.CapAdd ?? [], []);
	assert.ok(info.HostConfig.CapDrop.includes('ALL'));
	assert.ok(info.HostConfig.SecurityOpt.includes('no-new-privileges:true'));
	assert.deepEqual(info.HostConfig.PortBindings ?? {}, {});
	assert.ok(!info.Config.Env.some((entry) => entry.startsWith('SSH_AUTH_SOCK=')));
	const mounts = info.Mounts.filter(({ Type }) => Type !== 'tmpfs').map(
		({ Type, Name, Destination, RW }) => [Type, Name, Destination, RW]
	);
	assert.deepEqual(
		mounts.sort(),
		[
			['volume', `${workspace}-editor`, '/opt/devharbour/editor', false],
			['volume', workspace, '/app', true]
		].sort()
	);
	return up.containerId;
}

/** Check the fixed Vite entry point over the existing private socket. */
async function preview(id) {
	run('docker', ['exec', '-d', id, 'node', '/opt/devharbour/draft.mjs']);
	const probe = `const r=require('node:http').get({socketPath:'/tmp/devharbour-app.sock',path:'/'},res=>{res.resume();res.on('end',()=>process.exit(res.statusCode===200?0:1))});r.setTimeout(700,()=>r.destroy());r.on('error',()=>process.exit(1));`;
	for (let attempt = 0; attempt < 30; attempt++) {
		try {
			run('docker', ['exec', id, 'node', '-e', probe], { timeout: 2500, stdio: 'pipe' });
			return;
		} catch {
			await sleep(400);
		}
	}
	throw new Error('Vite did not answer on the private branch socket');
}

/** Allow the operator to attach VS Code before testing workspace persistence. */
async function manualCheck(id) {
	if (!process.argv.includes('--interactive')) return;
	const terminal = createInterface({ input: process.stdin, output: process.stdout });
	try {
		await terminal.question(
			`Attach VS Code to test container ${id.slice(0, 12)}. Open /app and edit smoke-edit.txt if desired. Press Enter to recreate the container: `
		);
	} finally {
		terminal.close();
	}
}

/** Remove only resources created for this run; do not obscure the original test failure. */
function cleanup(folder) {
	try {
		const ids = run('docker', ['ps', '-aq', '--filter', `label=${label}`]);
		if (ids) run('docker', ['rm', '-f', ...ids.split(/\s+/)]);
	} catch {
		console.error(`Could not clean up smoke containers with label ${label}`);
	}
	for (const args of [
		['volume', 'rm', workspace],
		['volume', 'rm', `${workspace}-editor`],
		['image', 'rm', devTag],
		['image', 'rm', baseTag]
	]) {
		try {
			run('docker', args, { stdio: 'ignore' });
		} catch {
			// The resource might not have been created.
		}
	}
	rmSync(folder, { recursive: true, force: true });
}

/** Build the fixture, verify isolation and preview, then prove edits survive replacement. */
async function main() {
	run('devcontainer', ['--version']);
	const folder = mkdtempSync(join(tmpdir(), 'devharbour-artifact-smoke-'));
	try {
		const image = images();
		for (const name of [workspace, `${workspace}-editor`]) {
			run('docker', ['volume', 'create', '--label', label, name]);
		}
		let id = start(folder, image);
		run('docker', [
			'exec',
			id,
			'sh',
			'-ec',
			'cp -R /opt/devharbour/template/. /app/; touch "$HOME/editor-ready"; echo retained >/app/smoke-edit.txt; git --version; curl --version'
		]);
		await preview(id);
		await manualCheck(id);
		const content = run('docker', ['exec', id, 'cat', '/app/smoke-edit.txt']);
		run('docker', ['rm', '-f', id]);
		id = start(folder, image);
		assert.equal(run('docker', ['exec', id, 'cat', '/app/smoke-edit.txt']), content);
		await preview(id);
		console.log('Branch sandbox, writable home, private Vite preview and edit retention passed.');
	} finally {
		cleanup(folder);
	}
}

await main();
