/**
 * Autogrant regressions: with the global setting on, AI agents grant themselves access to any
 * running container that DevHarbour can grant, except DevHarbour itself, and to a browser.
 * With the setting off, nothing changes and turning it off ends every automatic grant.
 * Run: node --experimental-strip-types --test scripts/tests/brain-autogrant.test.mjs
 */
import assert from 'node:assert/strict';
import { hostname } from 'node:os';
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
let brain;
let containers;
let browserOpens;

before(async () => {
	brain = await loadBrain();
});
after(async () => {
	delete process.env.BRAIN_AUTOGRANT;
	await brain.cleanup();
});
beforeEach(() => {
	process.env.BRAIN_AUTOGRANT = '1';
	containers = new Map([
		[ID, runningContainer(ID, undefined, { Name: '/socket_box', Mounts: [SOCKET] })],
		[OTHER, runningContainer(OTHER, undefined, { Name: '/plain_box' })]
	]);
	const docker = fakeDocker(containers, () => {
		throw new Error('No exec expected');
	});
	// The listing that Autogrant offers: running containers with their names and labels.
	docker.listContainers = async () =>
		[...containers.values()]
			.filter((info) => info.State?.Running)
			.map((info) => ({ Id: info.Id, Names: [info.Name], Labels: info.Config?.Labels ?? {} }));
	brain.state.resetBrainStateForTesting(docker);
	browserOpens = 0;
	// The SvelteKit server registers these; the tests reuse the manual-grant target shape.
	brain.autogrant.registerAutograntHandlers({
		inspect: async (id) => {
			const info = containers.get(id);
			return target(id, {
				containerName: info.Name.replace(/^\//, ''),
				startedAt: info.State.StartedAt
			});
		},
		openBrowser: async (minutes) => {
			browserOpens += 1;
			return brain.access.createGrant(
				{
					...target('browser'),
					containerId: 'browser',
					containerName: 'Workspace browser',
					kind: 'browser'
				},
				minutes,
				Date.now(),
				true
			);
		}
	});
});

/** Call a tool and parse its structured result. */
async function call(name, args) {
	const result = await callWithWork(brain, name, args);
	return { result, data: result.structuredContent };
}

test('with Autogrant off, nothing is available and acquire_access is refused', async () => {
	process.env.BRAIN_AUTOGRANT = '';
	const listed = await call('list_targets', {});
	assert.equal(listed.data.autogrant, false);
	assert.equal(listed.data.available, undefined);
	const refused = await call('acquire_access', { target: 'plain_box' });
	assert.equal(refused.result.isError, true);
	assert.match(refused.result.content[0].text, /Autogrant is off/);
	assert.equal(brain.state.brainState.grants.size, 0);
});

test('with Autogrant on, an agent grants itself any container, also one with host reach', async () => {
	const listed = await call('list_targets', {});
	assert.equal(listed.data.autogrant, true);
	assert.deepEqual(listed.data.available.map((item) => item.name).sort(), [
		'plain_box',
		'socket_box'
	]);
	const acquired = await call('acquire_access', { target: 'socket_box', minutes: 60 });
	assert.equal(acquired.result.isError, undefined);
	assert.equal(acquired.data.automatic, true);
	assert.match(acquired.data.message, /Work only inside this target/);
	const grant = brain.state.brainState.grants.get(acquired.data.target_id);
	assert.equal(grant.containerId, ID);
	assert.equal(grant.automatic, true);
	assert.equal(brain.access.brainStatus().grants[0].automatic, true);
	const audit = brain.state.brainState.audit.find((entry) => entry.tool === 'auto_grant');
	assert.equal(audit.target, 'socket_box');
	// A second call returns the same live grant instead of a duplicate.
	const again = await call('acquire_access', { target: ID.slice(0, 12) });
	assert.equal(again.data.target_id, grant.id);
	assert.equal(brain.state.brainState.grants.size, 1);
	const after = await call('list_targets', {});
	// A granted container leaves the available list.
	assert.ok(!after.data.available.some((item) => item.name === 'socket_box'));
});

test('Autogrant never covers the DevHarbour container itself', async () => {
	const self = hostname().padEnd(12, '0').slice(0, 12);
	if (!/^[0-9a-f]{12}$/.test(hostname().slice(0, 12))) return; // Not inside a container.
	const SELF = self + 'c'.repeat(52);
	containers.set(SELF, runningContainer(SELF, undefined, { Name: '/devharbour' }));
	const listed = await call('list_targets', {});
	assert.ok(!listed.data.available.some((item) => item.name === 'devharbour'));
	const refused = await call('acquire_access', { target: 'devharbour' });
	assert.equal(refused.result.isError, true);
	assert.match(refused.result.content[0].text, /DevHarbour container itself/);
});

test('a managed DevHarbour container is never offered or granted', async () => {
	const MANAGED = 'd'.repeat(64);
	const info = runningContainer(MANAGED, undefined, { Name: '/devharbour' });
	info.Config.Labels = { ...(info.Config.Labels ?? {}), 'devharbour.config-owner': 'f'.repeat(64) };
	containers.set(MANAGED, info);
	const listed = await call('list_targets', {});
	assert.ok(!listed.data.available.some((item) => item.name === 'devharbour'));
	const refused = await call('acquire_access', { target: 'devharbour' });
	assert.equal(refused.result.isError, true);
	assert.match(refused.result.content[0].text, /DevHarbour container itself/);
});

test('an inspection refusal from the dashboard bundle reaches the agent with its message', async () => {
	brain.autogrant.registerAutograntHandlers({
		inspect: async () => {
			const error = new Error('Cannot resolve the user: remoteUser is not set');
			error.status = 409;
			throw error;
		},
		openBrowser: async () => {
			throw new Error('unused');
		}
	});
	const refused = await call('acquire_access', { target: 'plain_box' });
	assert.equal(refused.result.isError, true);
	assert.match(refused.result.content[0].text, /Cannot resolve the user/);
});

test('an unknown container is refused', async () => {
	const refused = await call('acquire_access', { target: 'no_such_box' });
	assert.equal(refused.result.isError, true);
	assert.match(refused.result.content[0].text, /No running container/);
});

test('the browser target opens one automatic browser grant', async () => {
	const first = await call('acquire_access', { target: 'browser', minutes: 15 });
	assert.equal(first.result.isError, undefined);
	const second = await call('acquire_access', { target: 'browser', minutes: 15 });
	assert.equal(second.data.target_id, first.data.target_id);
	assert.equal(browserOpens, 1);
});

test('request_more_time extends an automatic grant at once, and a manual grant still asks', async () => {
	const acquired = await call('acquire_access', { target: 'plain_box', minutes: 15 });
	const grant = brain.state.brainState.grants.get(acquired.data.target_id);
	const before = grant.expiresAt;
	const extended = await call('request_more_time', {
		target_id: grant.id,
		minutes: 60,
		reason: 'The build needs more time.'
	});
	assert.equal(extended.data.status, 'extended');
	assert.ok(grant.expiresAt >= before + 60 * 60_000);
	const manual = brain.access.createGrant(target(ID), 15);
	const asked = await call('request_more_time', {
		target_id: manual.id,
		minutes: 60,
		reason: 'The build needs more time.'
	});
	assert.notEqual(asked.data.status, 'extended');
	assert.equal(manual.timeRequest.minutes, 60);
});

test('release_access ends a grant', async () => {
	const acquired = await call('acquire_access', { target: 'plain_box' });
	const released = await call('release_access', { target_id: acquired.data.target_id });
	assert.equal(released.data.released, true);
	assert.equal(brain.state.brainState.grants.size, 0);
});

test('turning Autogrant off ends automatic grants and keeps manual grants', async () => {
	await call('acquire_access', { target: 'plain_box' });
	const manual = brain.access.createGrant(target(ID), 60);
	process.env.BRAIN_AUTOGRANT = '';
	const status = brain.access.brainStatus();
	assert.equal(status.autogrant, false);
	assert.deepEqual(
		status.grants.map((grant) => grant.id),
		[manual.id]
	);
});
