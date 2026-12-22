import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import docker from '../docker';

const image = process.env.DEVHARBOUR_ARTIFACT_TEST_IMAGE;
let root = '';
let call: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** Remove every runner and workspace volume that this test created. */
async function cleanup(id: string) {
	const filters = { label: [`devharbour.artifact.id=${id}`] };
	for (const item of await docker.listContainers({ all: true, filters }))
		await docker
			.getContainer(item.Id)
			.remove({ force: true })
			.catch(() => {});
	const { Volumes } = await docker.listVolumes({ filters });
	for (const volume of Volumes ?? [])
		await docker
			.getVolume(volume.Name)
			.remove()
			.catch(() => {});
}

describe.skipIf(!image)('seamless artifact editing', () => {
	const created: string[] = [];
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'devharbour-agent-tools-'));
		process.env.DASHBOARD_ARTIFACT_ROOT = root;
		process.env.DEVHARBOUR_APP_RUNNER_IMAGE = image;
		process.env.DEVHARBOUR_APP_TEMPLATE = resolve('integrations/artifact-runner/template');
		const { handleArtifactMcp } = await import('./agentTools');
		call = async (name, args) => {
			const response = await handleArtifactMcp({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name, arguments: args }
			});
			const result = response?.result as {
				isError?: boolean;
				structuredContent?: Record<string, unknown>;
				content?: { text: string }[];
			};
			if (result?.isError) throw new Error(result.content?.[0]?.text ?? 'tool error');
			return result.structuredContent ?? {};
		};
	});
	afterAll(async () => {
		const { revokeAllGrants } = await import('../brain/access');
		revokeAllGrants('test finished');
		for (const id of created) await cleanup(id);
		await rm(root, { recursive: true, force: true });
	});

	it('stages a Page edit without changing its committed version', async () => {
		const page = await call('artifact_create', { kind: 'page', name: 'Tide', html: '<p>one</p>' });
		const updated = await call('artifact_update', { id: page.id, html: '<p>two</p>' });
		expect(updated).toMatchObject({ id: page.id, kind: 'page', pending: true });
		const { pageLibrary } = await import('./pages');
		expect(await pageLibrary.preview(String(page.id))).toMatchObject({ html: '<p>one</p>' });
		await expect(call('artifact_update', { id: 'a'.repeat(64), html: '<p>x</p>' })).rejects.toThrow(
			'Page not found.'
		);
	});

	it('creates a web app, edits its draft without a manual grant, and saves it', async () => {
		const app = await call('artifact_create', { kind: 'webapp', name: 'Seamless' });
		created.push(String(app.id));
		expect(app.target_id, String(app.next)).toMatch(/^g_/);
		const run = await call('execute', {
			target_id: app.target_id,
			goal: 'Edit the draft page.',
			command:
				"test \"$(id -u)\" -ne 0 && test ! -e /var/run/docker.sock && sed -i 's/Your app is running/Edited by the Agent/' src/routes/+page.svelte && grep -c 'Edited by the Agent' src/routes/+page.svelte",
			wait_seconds: 20
		});
		expect(run).toMatchObject({ status: 'exited', exit_code: 0 });
		const again = await call('artifact_edit', { id: app.id, goal: 'Improve the test app' });
		const { brainStatus } = await import('../brain/access');
		expect(brainStatus().grants.find((grant) => grant.id === again.target_id)).toMatchObject({
			artifactId: app.id,
			artifactGoal: 'Improve the test app'
		});
		expect(again.target_id).toBe(app.target_id);
		const { webAppWorking, webAppVersion } = await import('./webapps');
		expect((await webAppWorking(String(app.id)))?.files).toContain('src/routes/+page.svelte');
		await expect(webAppVersion(String(app.id))).rejects.toThrow('Commit the working copy');
		const saved = await call('artifact_save', { id: app.id, target_id: app.target_id });
		expect((await webAppWorking(String(app.id)))?.files).toEqual([]);
		expect(saved.commit).toMatch(/^[a-f0-9]{40}$/);
		const review = await call('artifact_publish', { id: app.id, target_id: app.target_id });
		expect(String(review.path)).toContain('review=');
		const { discardWebAppChanges } = await import('./webapps');
		const { revokeGrant } = await import('../brain/access');
		const dirty = await call('execute', {
			target_id: app.target_id,
			goal: 'Add a disposable source file.',
			command: 'printf test > src/discard-fixture.txt',
			wait_seconds: 20
		});
		expect(dirty.exit_code).toBe(0);
		const working = await webAppWorking(String(app.id));
		expect(working?.files).toContain('src/discard-fixture.txt');
		await expect(discardWebAppChanges(String(app.id), working!.tree)).rejects.toThrow(
			'End agent access'
		);
		revokeGrant(String(app.target_id), 'Disposable test finished');
		await discardWebAppChanges(String(app.id), working!.tree);
		expect(await webAppWorking(String(app.id))).toMatchObject({ parent: saved.commit, files: [] });
	}, 120_000);
});
