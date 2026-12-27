import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validPreview } from './preview';

// Publication cases exercise real Git operations; allow for a busy CI runner.
vi.setConfig({ testTimeout: 20_000 });

const customImage = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGZkAAAAASUVORK5CYII=',
	'base64'
);

let directory = '';
afterEach(async () => {
	if (directory) await rm(directory, { recursive: true, force: true });
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('artifact PNG preview', () => {
	it('accepts the bundled PNG but rejects non-PNG, huge and invalid image headers', async () => {
		const png = await readFile(resolve('integrations/artifact-runner/template/preview.png'));
		expect(validPreview(png)).toBe(true);
		expect(validPreview(Buffer.from('<svg onload="alert(1)">'))).toBe(false);
		expect(validPreview(Buffer.alloc(2 * 1024 * 1024 + 1))).toBe(false);
		const bad = Buffer.from(png);
		bad.writeUInt32BE(10000, 16);
		expect(validPreview(bad)).toBe(false);
	});
	it('creates a reusable metadata commit with a preview and does not change the installed commit', async () => {
		directory = await mkdtemp(join(tmpdir(), 'devharbour-preview-'));
		vi.stubEnv('DASHBOARD_ARTIFACT_ROOT', directory);
		vi.stubEnv('DEVHARBOUR_APP_TEMPLATE', resolve('integrations/artifact-runner/template'));
		vi.resetModules();
		const { createWebApp, findWebApp, publicationCommit, replaceWebAppPreview, webAppPreview } =
			await import('./webapps');
		const app = await createWebApp('Preview test');
		const image = await webAppPreview(app.id);
		expect(validPreview(image)).toBe(true);
		await expect(replaceWebAppPreview(app.id, Buffer.from('not a png'))).rejects.toThrow(
			'PNG preview'
		);
		const description = 'A test app to inspect portable marketplace descriptions.';
		const commit = await publicationCommit(app, description);
		expect(await publicationCommit(app, description)).toBe(commit);
		const repo = join(directory, app.id, 'repo.git');
		const manifest = JSON.parse(
			execFileSync('git', ['--git-dir', repo, 'show', `${commit}:devharbour.app.json`], {
				encoding: 'utf8'
			})
		);
		expect(manifest.description).toBe(description);
		expect(
			execFileSync('git', ['--git-dir', repo, 'show', `${commit}:preview.png`]).equals(image)
		).toBe(true);
		expect((await findWebApp(app.id))?.commit).toBe(app.commit);
	});
	it('saves a legacy Library override in a version without changing the installed revision', async () => {
		directory = await mkdtemp(join(tmpdir(), 'devharbour-version-image-'));
		vi.stubEnv('DASHBOARD_ARTIFACT_ROOT', directory);
		vi.stubEnv('DEVHARBOUR_APP_TEMPLATE', resolve('integrations/artifact-runner/template'));
		vi.resetModules();
		const transport = await import('./sourceBackup');
		const version = vi
			.spyOn(transport, 'artifactVersion')
			.mockResolvedValue({ tag: 'v2', projectName: 'Board' });
		try {
			const { createWebApp, findWebApp, webAppVersion } = await import('./webapps');
			const app = await createWebApp('Board');
			await writeFile(join(directory, app.id, 'preview.png'), customImage);
			await writeFile(
				join(directory, app.id, 'webapp.json'),
				JSON.stringify({
					...app,
					sourceLink: { projectId: 42, host: 'gitlab.com', path: 'group/board', pushed: app.commit }
				})
			);
			await webAppVersion(app.id);
			const [input, tag, , commit] = version.mock.calls[0];
			expect(input.commit).toBe(app.commit);
			expect(tag).toBeUndefined();
			if (!commit) throw new Error('Expected a version commit with the custom image.');
			expect(commit).not.toBe(app.commit);
			const git = (...args: string[]) => execFileSync('git', ['--git-dir', input.repo, ...args]);
			expect(git('show', `${commit}:preview.png`).equals(customImage)).toBe(true);
			expect(git('rev-parse', `${commit}^`).toString().trim()).toBe(app.commit);
			expect(
				git('diff-tree', '--no-commit-id', '--name-only', '-r', app.commit, commit).toString()
			).not.toContain('src/');
			expect((await findWebApp(app.id))?.commit).toBe(app.commit);
		} finally {
			version.mockRestore();
		}
	});
	it('recognizes legacy publication metadata without changing its commit', async () => {
		directory = await mkdtemp(join(tmpdir(), 'devharbour-published-'));
		vi.stubEnv('DASHBOARD_ARTIFACT_ROOT', directory);
		vi.stubEnv('DEVHARBOUR_APP_TEMPLATE', resolve('integrations/artifact-runner/template'));
		vi.resetModules();
		const { createWebApp, publicationCommit, webAppPreview, webAppPublishedTag } =
			await import('./webapps');
		const app = await createWebApp('Published board');
		const description = 'An example board for testing marketplace publication.';
		const marketplace = {
			projectId: 42,
			path: 'sandbox/board',
			webUrl: 'https://gitlab.com/sandbox/board'
		};
		const linked = { ...app, description, marketplace };
		const share = { remote: `${marketplace.webUrl}.git`, tag: 'v1' };
		const published = { ...linked, share };
		const commit = await publicationCommit(app, description);
		const repo = join(directory, app.id, 'repo.git');
		execFileSync('git', ['--git-dir', repo, 'update-ref', 'refs/tags/v1', commit]);
		expect(await webAppPublishedTag(linked)).toBeUndefined();
		expect(await webAppPublishedTag(published)).toBe('v1');
		expect(
			await webAppPublishedTag({
				...published,
				description: 'A different description for the same app.'
			})
		).toBeUndefined();
		expect(await webAppPublishedTag({ ...published, commit })).toBeUndefined();
		expect(
			await webAppPublishedTag({
				...published,
				share: { ...share, remote: 'https://gitlab.com/other/board.git' }
			})
		).toBeUndefined();
		await writeFile(join(directory, app.id, 'webapp.json'), JSON.stringify(published));
		const image = await webAppPreview(app.id);
		await writeFile(join(directory, app.id, 'preview.png'), image);
		expect(await webAppPublishedTag(published)).toBe('v1');
		await writeFile(join(directory, app.id, 'preview.png'), customImage);
		expect(await webAppPublishedTag(published)).toBeUndefined();
	});
	it('writes a replacement PNG to the working copy without changing the installed image', async () => {
		directory = await mkdtemp(join(tmpdir(), 'devharbour-draft-preview-'));
		vi.stubEnv('WORKSPACE_ROOT', undefined);
		vi.stubEnv('DASHBOARD_ARTIFACT_ROOT', directory);
		vi.stubEnv('DEVHARBOUR_APP_TEMPLATE', resolve('integrations/artifact-runner/template'));
		vi.resetModules();
		const { default: docker } = await import('../docker');
		const runner = await import('./runner');
		const containerId = 'a'.repeat(64);
		const container = docker.getContainer(containerId);
		const putArchive = vi.spyOn(container, 'putArchive').mockResolvedValue(new PassThrough());
		const start = vi.spyOn(runner, 'startDraftApp').mockResolvedValue({
			container: containerId,
			workspace: 'preview-test'
		});
		vi.spyOn(runner, 'inspectDraftApp').mockResolvedValue({
			container,
			running: true,
			startedAt: new Date().toISOString(),
			commands: 0
		});
		const { createWebApp, findWebApp, replaceWebAppPreview, webAppPreview } =
			await import('./webapps');
		const app = await createWebApp('Draft preview');
		const installedImage = await webAppPreview(app.id);
		const legacyOverride = join(directory, app.id, 'preview.png');
		await writeFile(legacyOverride, installedImage);
		await replaceWebAppPreview(app.id, customImage);
		expect(start).toHaveBeenCalledOnce();
		expect(putArchive).toHaveBeenCalledExactlyOnceWith(expect.any(Buffer), {
			path: '/app',
			copyUIDGID: '1'
		});
		const [archive] = putArchive.mock.calls[0];
		const preview = execFileSync('tar', ['-xOf', '-', 'preview.png'], { input: archive as Buffer });
		expect(preview).toEqual(customImage);
		await expect(readFile(legacyOverride)).rejects.toMatchObject({ code: 'ENOENT' });
		expect(await webAppPreview(app.id)).toEqual(installedImage);
		expect(await findWebApp(app.id)).toMatchObject({
			commit: app.commit,
			draft: { reviewNeeded: true }
		});
	});
	it('creates a Page publication commit without changing its visible history', async () => {
		directory = await mkdtemp(join(tmpdir(), 'devharbour-page-preview-'));
		vi.stubEnv('DEVHARBOUR_APP_TEMPLATE', resolve('integrations/artifact-runner/template'));
		vi.resetModules();
		const { createPageLibrary } = await import('./pages');
		const library = createPageLibrary(directory, join(directory, 'sessions'));
		const page = await library.create('Example Page', '<h1>Example</h1>');
		const description = 'A small Page that shows a sample result.';
		await library.describe(page.id, description);
		const image = await library.previewImage(page.id);
		expect(validPreview(image)).toBe(true);
		const before = await library.preview(page.id);
		const commit = await library.publication(page.id, description);
		expect(await library.publication(page.id, description)).toBe(commit);
		const repo = join(directory, page.id, '.git');
		const read = (file: string) =>
			execFileSync('git', ['--git-dir', repo, 'show', `${commit}:${file}`]);
		expect(JSON.parse(read('devharbour.page.json').toString()).description).toBe(description);
		expect(read('preview.png').equals(image)).toBe(true);
		expect(read('index.html').toString()).toBe('<h1>Example</h1>');
		expect((await library.preview(page.id))?.selected).toBe(before?.selected);
	});
});
