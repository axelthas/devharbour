import assert from 'node:assert/strict';
import { test } from 'node:test';
import { branchProfile } from './branch-profile.mjs';

const image = `sha256:${'a'.repeat(64)}`;
const workspace = 'devharbour-artifact-draft-01234567-89ab-4def-8123-456789abcdef';

test('keeps branch source on its existing volume and supplies a writable, disposable home', () => {
	const profile = branchProfile({ image, workspace });
	assert.equal(profile.workspaceMount, `type=volume,source=${workspace},target=/app`);
	assert.equal(profile.workspaceFolder, '/app');
	assert.equal(profile.containerUser, 'node');
	assert.equal(profile.remoteUser, 'node');
	assert.equal(profile.containerEnv.HOME, '/home/node');
	assert.ok(profile.runArgs.some((arg) => arg.startsWith('--tmpfs=/home/node:')));
});

test('does not consume artifact hooks, credentials, mounts or network settings', () => {
	const profile = branchProfile({
		image,
		workspace,
		initializeCommand: 'false',
		mounts: ['/'],
		runArgs: ['--network=host']
	});
	for (const key of [
		'initializeCommand',
		'postCreateCommand',
		'features',
		'dockerComposeFile',
		'remoteEnv'
	]) {
		assert.ok(!Object.hasOwn(profile, key));
	}
	assert.deepEqual(profile.mounts, [
		'type=volume,source=devharbour-editor,target=/opt/devharbour/editor,readonly'
	]);
	assert.deepEqual(
		profile.runArgs.filter((arg) => arg.startsWith('--network')),
		['--network=none']
	);
	assert.ok(profile.runArgs.includes('--read-only'));
	assert.ok(profile.runArgs.includes('--cap-drop=ALL'));
	assert.ok(profile.runArgs.includes('--security-opt=no-new-privileges:true'));
	assert.ok(!Object.hasOwn(profile.containerEnv, 'SSH_AUTH_SOCK'));
});

test('rejects loose image references and injected mount syntax', () => {
	assert.throws(() => branchProfile({ image: 'app:latest', workspace }), /pinned/);
	assert.throws(() => branchProfile({ image, workspace: `${workspace},readonly` }), /draft volume/);
});
