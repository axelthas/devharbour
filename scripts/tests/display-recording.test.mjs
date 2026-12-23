/** Test the background recording lifecycle with a disposable source and encoder. */
import assert from 'node:assert/strict';
import { access, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { callWithWork, fakeDocker, loadBrain, runningContainer, target } from './brain-harness.mjs';

let brain;
before(async () => {
	brain = await loadBrain();
});
after(() => brain.cleanup());

/** Wait briefly for a background state transition, with a hard test deadline. */
async function until(check) {
	for (let i = 0; i < 200; i++) {
		const result = await check();
		if (result) return result;
		await sleep(10);
	}
	assert.fail('Recording did not reach the expected state');
}

/** Create an isolated recording store and track access to fake video bytes. */
function setup(t, { fail = false, allowScreenshot = true } = {}) {
	const info = runningContainer('display-cid');
	brain.state.brainState.docker = fakeDocker(new Map([[info.Id, info]]));
	const grant = brain.access.createGrant(target(info.Id, { allowScreenshot }), 60);
	const seen = { writes: 0, closed: false, killed: false, path: undefined };
	const frame = { width: 8, height: 4, pixels: Buffer.alloc(128) };
	const store = new brain.recordings.DisplayRecordings(
		async () => ({
			read: async () => frame,
			close() {
				seen.closed = true;
			}
		}),
		(_frame, _fps, path, signal) => {
			seen.path = path;
			let settle;
			const done = new Promise((resolve) => {
				settle = resolve;
			});
			const kill = () => {
				seen.killed = true;
				settle(false);
			};
			signal.addEventListener('abort', kill, { once: true });
			return {
				done,
				kill,
				async write() {
					seen.writes++;
					if (fail) throw new Error('encoder error');
				},
				finish() {
					void writeFile(path, 'test MP4').then(
						() => settle(true),
						() => settle(false)
					);
				}
			};
		}
	);
	t.after(() => {
		store.clear();
		brain.access.revokeGrant(grant.id, 'test cleanup');
	});
	const call = (name, args) =>
		brain.recordings.recordingScope.run(store, () => callWithWork(brain, name, args));
	return { call, grant, store, seen, info };
}

/** Poll via tools without looking directly at the worker's state. */
async function waitForStatus(call, recording_id, expected) {
	return until(async () => {
		const reply = await call('get_display_recording', { recording_id });
		assert.notEqual(reply.isError, true);
		const result = reply.structuredContent;
		return result.status === expected && result;
	});
}

test('stop finalizes a background job; no file is available until ready', async (t) => {
	const { call, grant, store, seen } = setup(t);
	const reply = await call('start_display_recording', {
		target_id: grant.id,
		max_seconds: 60,
		fps: 5
	});
	assert.equal(reply.structuredContent.status, 'starting');
	const { recording_id } = reply.structuredContent;
	assert.equal(await store.download(recording_id), undefined);
	await until(() => seen.writes > 0);
	assert.equal(
		(await call('stop_display_recording', { recording_id })).structuredContent.status,
		'finalizing'
	);
	const ready = await waitForStatus(call, recording_id, 'ready');
	assert.match(ready.file.path, brain.recordings.RECORDING_FILE_ROUTE);
	assert.equal(ready.file.mimeType, 'video/mp4');
	assert.equal((await store.download(recording_id)).size, 8);
	assert.equal(
		(await call('stop_display_recording', { recording_id })).structuredContent.status,
		'ready'
	);
	assert.equal(seen.closed, true);
});

test('duration cap automatically finalizes a recording', async (t) => {
	const { call, grant } = setup(t);
	const reply = await call('start_display_recording', {
		target_id: grant.id,
		max_seconds: 1,
		fps: 5
	});
	const ready = await waitForStatus(call, reply.structuredContent.recording_id, 'ready');
	assert.ok(ready.frames >= 1 && ready.frames <= 5);
});

test('grant revocation aborts a running job and hides its file', async (t) => {
	const { call, grant, store, seen } = setup(t);
	const reply = await call('start_display_recording', { target_id: grant.id });
	const { recording_id } = reply.structuredContent;
	await until(() => seen.writes > 0);
	brain.access.revokeGrant(grant.id, 'operator revoked');
	assert.equal(await store.download(recording_id), undefined);
	assert.equal((await call('get_display_recording', { recording_id })).isError, true);
	await until(() => seen.closed);
	assert.equal(seen.killed, true);
});

test('revoking a completed job invalidates its current download and removes the file', async (t) => {
	const { call, grant, store, seen } = setup(t);
	const reply = await call('start_display_recording', { target_id: grant.id });
	const { recording_id } = reply.structuredContent;
	await until(() => seen.writes > 0);
	await call('stop_display_recording', { recording_id });
	await waitForStatus(call, recording_id, 'ready');
	const download = await store.download(recording_id);
	brain.access.revokeGrant(grant.id, 'operator revoked');
	assert.equal(download.signal.aborted, true);
	assert.equal(await store.download(recording_id), undefined);
	await until(() =>
		access(seen.path).then(
			() => false,
			(error) => error.code === 'ENOENT'
		)
	);
});

test('encoder failure never publishes a file', async (t) => {
	const { call, grant, store } = setup(t, { fail: true });
	const reply = await call('start_display_recording', { target_id: grant.id });
	const { recording_id } = reply.structuredContent;
	const failed = await waitForStatus(call, recording_id, 'failed');
	assert.ok(failed.error);
	assert.equal(failed.file, undefined);
	assert.equal(await store.download(recording_id), undefined);
});

test('recording requires screenshot permission and rejects out-of-range settings', async (t) => {
	const { call, grant, seen } = setup(t, { allowScreenshot: false });
	for (const options of [{}, { max_seconds: 301 }, { fps: 0 }]) {
		assert.equal(
			(await call('start_display_recording', { target_id: grant.id, ...options })).isError,
			true
		);
	}
	assert.equal(seen.writes, 0);
});

test('duplicate starts are refused and a container restart ends an active recording', async (t) => {
	const { call, grant, store, seen, info } = setup(t);
	const first = await call('start_display_recording', { target_id: grant.id });
	const { recording_id } = first.structuredContent;
	assert.equal((await call('start_display_recording', { target_id: grant.id })).isError, true);
	await until(() => seen.writes > 0);
	info.State.StartedAt = new Date().toISOString();
	// Do not poll the public status tool: the background grant check must catch the restart.
	await until(() => seen.closed);
	assert.equal(seen.killed, true);
	assert.equal(await store.download(recording_id), undefined);
	assert.equal((await call('get_display_recording', { recording_id })).isError, true);
});

test('public delivery requires a configured origin; a ready link has one successful redemption', async (t) => {
	const { call, grant, store, seen } = setup(t);
	const started = await call('start_display_recording', { target_id: grant.id });
	const { recording_id } = started.structuredContent;
	const args = { recording_id, delivery: 'public' };
	const getPublic = () =>
		brain.recordings.publicRecordingOrigin.run('https://devharbour.example:10000', () =>
			call('get_display_recording', args)
		);
	assert.equal((await call('get_display_recording', args)).isError, true);
	assert.equal((await getPublic()).structuredContent.file, undefined);
	await until(() => seen.writes > 0);
	await call('stop_display_recording', { recording_id });
	const ready = await waitForStatus(call, recording_id, 'ready');
	const { file } = (await getPublic()).structuredContent;
	const token = brain.recordings.PUBLIC_RECORDING_ROUTE.exec(file.path)[1];
	assert.equal(file.url, `https://devharbour.example:10000${file.path}`);
	assert.notEqual(file.path, ready.file.path);
	assert.ok(Date.parse(file.expiresAt) <= Date.parse(ready.file.expiresAt));
	assert.ok(Date.parse(file.expiresAt) <= Date.now() + 60_000);
	assert.equal((await getPublic()).structuredContent.file.url, file.url);
	const downloads = await Promise.all([store.redeemPublic(token), store.redeemPublic(token)]);
	assert.equal(downloads.filter(Boolean).length, 1);
	const nextPath = (await getPublic()).structuredContent.file.path;
	assert.notEqual(nextPath, file.path);
	brain.access.revokeGrant(grant.id, 'operator revoked');
	assert.equal(
		await store.redeemPublic(brain.recordings.PUBLIC_RECORDING_ROUTE.exec(nextPath)[1]),
		undefined
	);
	assert.equal(downloads.find(Boolean).signal.aborted, true);
});
