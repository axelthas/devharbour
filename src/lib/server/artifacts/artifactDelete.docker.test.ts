import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import docker from '../docker';

const image = process.env.DEVHARBOUR_ARTIFACT_TEST_IMAGE;
let root = '';

/** Count the containers and volumes that still carry one app label. */
async function leftovers(id: string) {
	const filters = { label: [`devharbour.artifact.id=${id}`] };
	const containers = await docker.listContainers({ all: true, filters });
	const { Volumes } = await docker.listVolumes({ filters });
	return containers.length + (Volumes?.length ?? 0);
}

describe.skipIf(!image)('artifact deletion and timestamps', () => {
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'devharbour-artifact-delete-'));
		process.env.DASHBOARD_ARTIFACT_ROOT = root;
		process.env.DEVHARBOUR_APP_RUNNER_IMAGE = image;
		process.env.DEVHARBOUR_APP_TEMPLATE = resolve('integrations/artifact-runner/template');
	});
	afterAll(async () => {
		if (root) await rm(root, { recursive: true, force: true });
	});

	it('dates a Page and deletes it without re-import', async () => {
		const { pageLibrary } = await import('./pages');
		const page = await pageLibrary.create('Delete me', '<p>one</p>');
		await new Promise((done) => setTimeout(done, 1100));
		const { revision } = await pageLibrary.stage(page.id, '<p>two</p>');
		await pageLibrary.commitWorking(page.id, revision);
		const listed = (await pageLibrary.list()).find((item) => item.id === page.id);
		expect(listed?.created).toMatch(/^\d{4}-\d\d-\d\dT/);
		expect(Date.parse(listed!.updated)).toBeGreaterThan(Date.parse(listed!.created));
		await pageLibrary.remove(page.id);
		expect((await pageLibrary.list()).some((item) => item.id === page.id)).toBe(false);
		expect(await readFile(join(root, '.deleted-pages'), 'utf8')).toContain(page.id);
		await expect(pageLibrary.remove(page.id)).rejects.toThrow('Page not found.');
	});

	it('deletes a web app with its draft, volumes and Agent grant', async () => {
		const { handleArtifactMcp } = await import('./agentTools');
		const { deleteWebApp, findWebApp, listWebApps } = await import('./webapps');
		const { brainState } = await import('../brain/state');
		const response = await handleArtifactMcp({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'artifact_create', arguments: { kind: 'webapp', name: 'Delete app' } }
		});
		const result = (response?.result as { structuredContent?: { id: string; target_id?: string } })
			?.structuredContent;
		const id = result?.id ?? '';
		try {
			expect(result?.target_id).toBeTruthy();
			const app = await findWebApp(id);
			expect(app?.createdAt).toMatch(/^\d{4}-/);
			expect(app?.updatedAt).toMatch(/^\d{4}-/);
			const row = (await listWebApps()).find((item) => item.id === id);
			expect(row?.createdAt).toBe(app?.createdAt);
			const draft = app?.draft?.container;
			expect(await leftovers(id)).toBeGreaterThan(0);
			await deleteWebApp(id);
			expect(await findWebApp(id)).toBeUndefined();
			expect(await leftovers(id)).toBe(0);
			expect([...brainState.grants.values()].some((grant) => grant.containerId === draft)).toBe(
				false
			);
		} finally {
			const filters = { label: [`devharbour.artifact.id=${id}`] };
			for (const item of await docker.listContainers({ all: true, filters }))
				await docker
					.getContainer(item.Id)
					.remove({ force: true })
					.catch(() => {});
		}
	}, 120_000);
});
