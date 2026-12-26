/**
 * Automatic access regressions: Brain opens, renews and releases its own grants only within
 * an operator authorization, and a changed container blocks or ends the authorization.
 * Run: node --experimental-strip-types --test scripts/tests/brain-auto-access.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { callWithWork, fakeDocker, loadBrain, runningContainer, target } from './brain-harness.mjs';

const ID = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const SOCKET = {
	Type: 'bind',
	Source: '/var/run/docker.sock',
	Destination: '/var/run/docker.sock',
	RW: true
};
const SOCKET_DANGER = {
	level: 'danger',
	message:
		'Container runtime socket mounted (/var/run/docker.sock): commands can control every container on this host'
};
let brain;
let containers;
let directory;

before(async () => {
	brain = await loadBrain();
	directory = await mkdtemp(join(tmpdir(), 'ddash-auto-access-'));
});
after(async () => {
	delete process.env.BRAIN_AUTO_ACCESS_FILE;
	await rm(directory, { recursive: true, force: true });
	await brain.cleanup();
});
beforeEach(() => {
	process.env.BRAIN_AUTO_ACCESS_FILE = '';
	containers = new Map([
		[ID, runningContainer(ID, undefined, { Mounts: [SOCKET] })],
		[OTHER, runningContainer(OTHER)]
	]);
	brain.state.resetBrainStateForTesting(
		fakeDocker(containers, () => {
			throw new Error('No exec expected');
		})
	);
});

/** Authorize the socket container, as the dashboard does after the operator accepts its reach. */
function authorize(hours = 8, now = Date.now()) {
	return brain.autoAccess.authorizeAutoAccess(
		target(ID, { exposure: [SOCKET_DANGER] }),
		hours,
		now
	);
}

/** Call a tool and parse its structured result. */
async function call(name, args) {
	const result = await callWithWork(brain, name, args);
	return { result, data: result.structuredContent };
}

test('Brain sees authorized containers and grants itself access to them, also with host reach', async () => {
	const entry = authorize();
	const listed = await call('list_targets', {});
	assert.deepEqual(listed.data.targets, []);
	assert.deepEqual(
		listed.data.available.map((item) => [item.access_id, item.name]),
		[[entry.id, 'sample']]
	);
	const acquired = await call('acquire_access', { access_id: entry.id, minutes: 60 });
	assert.equal(acquired.result.isError, undefined);
	assert.equal(acquired.data.automatic, true);
	const grant = brain.state.brainState.grants.get(acquired.data.target_id);
	assert.equal(grant.containerId, ID);
	assert.equal(grant.autoAccessId, entry.id);
	assert.match(acquired.data.message, /only inside this container/);
	const again = await call('acquire_access', { access_id: entry.id });
	assert.equal(again.data.target_id, grant.id);
	const targets = (await call('list_targets', {})).data;
	assert.equal(targets.targets[0].automatic, true);
	assert.equal(targets.available, undefined);
	const view = brain.access.brainStatus().autoAccess[0];
	assert.equal(view.grantId, grant.id);
	assert.ok(
		brain.state.brainState.audit.some(
			(item) => item.tool === 'auto_grant' && item.grantId === grant.id
		)
	);
});

test('Brain cannot open access without an authorization or after it ends', async () => {
	const missing = await call('acquire_access', { access_id: 'a_AAAAAAAAAAAAAAAA' });
	assert.equal(missing.result.isError, true);
	assert.equal(brain.state.brainState.grants.size, 0);
	const now = Date.now();
	const entry = authorize(8, now - 9 * 3_600_000);
	const expired = await call('acquire_access', { access_id: entry.id });
	assert.equal(expired.result.isError, true);
	assert.equal(brain.state.brainState.autoAccess.size, 0);
});

test('a self-grant and its renewals never outlive the authorization', async () => {
	const now = Date.now();
	const entry = authorize(8, now - 7.5 * 3_600_000);
	const grant = await brain.autoAccess.acquireAutoAccess(entry.id, 240, now);
	assert.equal(grant.expiresAt, entry.expiresAt);
	const renewed = await call('request_more_time', {
		target_id: grant.id,
		minutes: 60,
		reason: 'The build needs more time.'
	});
	assert.equal(renewed.data.status, 'pending');
	assert.equal(grant.expiresAt, entry.expiresAt);
});

test('request_more_time renews a self-grant at once within the authorization', async () => {
	const entry = authorize();
	const grant = await brain.autoAccess.acquireAutoAccess(entry.id, 15);
	const before = grant.expiresAt;
	const renewed = await call('request_more_time', {
		target_id: grant.id,
		minutes: 60,
		reason: 'The build needs more time.'
	});
	assert.equal(renewed.data.status, 'extended');
	assert.equal(grant.expiresAt, before + 60 * 60_000);
	assert.equal(grant.timeRequest, undefined);
});

test('new dangerous reach blocks the authorization until a new review', async () => {
	const entry = brain.autoAccess.authorizeAutoAccess(target(OTHER), 8);
	containers.set(OTHER, runningContainer(OTHER, undefined, { HostConfig: { Privileged: true } }));
	const refused = await call('acquire_access', { access_id: entry.id });
	assert.equal(refused.result.isError, true);
	assert.match(refused.result.content[0].text, /reaches more than the operator accepted/);
	assert.equal(brain.state.brainState.grants.size, 0);
	assert.match(brain.access.brainStatus().autoAccess[0].blocked, /Privileged/);
	const reviewed = brain.autoAccess.authorizeAutoAccess(
		target(OTHER, {
			exposure: [
				{
					level: 'danger',
					message: 'Privileged container: commands can reach host devices and kernel interfaces'
				}
			]
		}),
		8
	);
	assert.equal(reviewed.id, entry.id);
	assert.equal(reviewed.blocked, undefined);
	assert.equal((await call('acquire_access', { access_id: entry.id })).result.isError, undefined);
});

test('a restart ends the grant but keeps the authorization; a rebuild ends both', async () => {
	const entry = authorize();
	const first = await brain.autoAccess.acquireAutoAccess(entry.id, 60);
	containers.set(ID, runningContainer(ID, '2026-11-18T22:00:00.000000000Z', { Mounts: [SOCKET] }));
	const second = await brain.autoAccess.acquireAutoAccess(entry.id, 60);
	assert.notEqual(second.id, first.id);
	assert.equal(brain.state.brainState.grants.has(first.id), false);
	assert.equal(second.startedAt, '2026-11-18T22:00:00.000000000Z');
	containers.set(ID, runningContainer(ID, undefined, { State: { Running: false } }));
	const stopped = await call('acquire_access', { access_id: entry.id });
	assert.match(stopped.result.content[0].text, /does not start containers/);
	containers.delete(ID);
	const removed = await call('acquire_access', { access_id: entry.id });
	assert.match(removed.result.content[0].text, /removed or rebuilt/);
	assert.equal(brain.state.brainState.autoAccess.size, 0);
});

test('release ends the grant and keeps the authorization; the operator stop ends both', async () => {
	const entry = authorize();
	const grant = await brain.autoAccess.acquireAutoAccess(entry.id, 60);
	const released = await call('release_access', { target_id: grant.id });
	assert.equal(released.data.released, true);
	assert.equal(brain.state.brainState.grants.size, 0);
	assert.equal(brain.state.brainState.autoAccess.size, 1);
	const again = await brain.autoAccess.acquireAutoAccess(entry.id, 60);
	assert.equal(brain.autoAccess.revokeAutoAccess(entry.id, 'Stopped by the operator'), true);
	assert.equal(brain.state.brainState.grants.has(again.id), false);
	assert.equal(brain.state.brainState.autoAccess.size, 0);
});

test('authorizations persist privately and are read again after a restart', async () => {
	const file = join(directory, 'nested', 'brain-auto-access.json');
	process.env.BRAIN_AUTO_ACCESS_FILE = file;
	const entry = authorize(24);
	assert.equal((await stat(file)).mode & 0o777, 0o600);
	const saved = JSON.parse(await readFile(file, 'utf8'));
	assert.deepEqual(
		saved.entries.map((item) => item.id),
		[entry.id]
	);
	brain.state.resetBrainStateForTesting(fakeDocker(containers, () => ({})));
	assert.deepEqual(
		brain.access.brainStatus().autoAccess.map((item) => item.id),
		[entry.id]
	);
	brain.autoAccess.revokeAllAutoAccess('Stopped by the operator');
	assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).entries, []);
});

test('the operator chooses only the offered durations', () => {
	assert.throws(() => authorize(48), /Choose 8, 24, 168 hours/);
	assert.throws(
		() => brain.autoAccess.authorizeAutoAccess(target(ID, { kind: 'browser' }), 8),
		/containers only/
	);
});
