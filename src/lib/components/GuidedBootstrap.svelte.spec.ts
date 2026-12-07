/** Browser regressions for the guided bootstrap dialog. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { mount, unmount } from 'svelte';
import GuidedBootstrap from './GuidedBootstrap.svelte';
import '../../routes/layout.css';
import type { DbCatalog, GuidedDescription } from '$lib/guidedBootstrap';

const tool = { name: 'devbootstrap', version: '26.0.59', source_revision: 'abc', modified: false };
const solution = { id: 'demo-tower', display_name: 'Demo Tower', status: null, message: null };
const catalog: DbCatalog = {
	schema_version: 1,
	kind: 'catalog',
	tool,
	commands: ['catalog', 'describe', 'plan', 'apply'],
	solutions: [solution, { ...solution, id: 'demo-sim', display_name: 'Demo Sim', status: 'issues' }]
};

/** Dev Bootstrap reports the default branch with an empty name and without project pins. */
const described: GuidedDescription = {
	workspaceRoot: '/home/dev/devharbour-workspaces',
	suggestedFolder: 'git.demo-tower.main',
	defaultFolderTaken: true,
	description: {
		schema_version: 1,
		kind: 'description',
		tool,
		solution,
		configuration_repository: { name: 'demo-tower', url: null, read_from: 'temporary_clone' },
		refs: {
			default_branch: 'main',
			release_branches: ['releases/25.1'],
			tags: [{ name: '26.0.65', date: '2026-12-01T10:23:18+00:00' }]
		},
		selected_ref: {
			name: '',
			kind: 'default_branch',
			commit: 'f605d6b287f59e3af382d7f569c00e34d9eb0ae9'
		},
		projects: ['demo-tower', 'demo-simulated-time-interface', 'demo-situation-display-editor'].map(
			(name, i) => ({
				name,
				url: null,
				required: i === 0,
				version: null,
				status: null,
				message: null
			})
		),
		features: [{ name: 'build-dep-audio', description: 'Installs audio packages', depends_on: [] }],
		package_versions: { demo_framework_version: '2.8.37' },
		tern_release_target: null,
		defaults: { destination_name: 'git.demo-tower', mode: 'snapshot' }
	}
};

const plan = {
	schema_version: 1,
	kind: 'plan',
	tool,
	plan_id: 'sha256:' + 'ab'.repeat(32),
	created_at: '2026-12-07T14:02:00+00:00',
	request: {
		solution: 'demo-tower',
		destination: '/w/git.demo-tower.main',
		ref: '',
		projects: null,
		mode: null
	},
	resolved: {
		configuration_repository: {
			name: 'demo-tower',
			url: null,
			ref: described.description.selected_ref
		},
		projects: [
			{ name: 'demo-tower', path: '/w/git.demo-tower.main/demo-tower', url: null, version: null }
		],
		mode: 'snapshot',
		excluded_features: [],
		package_versions: {},
		tern_release_target: null
	},
	phases: ['prepare_configuration', 'clone_projects'],
	effects: {
		creates: ['/w/git.demo-tower.main'],
		clones: ['/w/git.demo-tower.main/demo-tower'],
		writes: [],
		installs_settings: [],
		installs_workspace_files: true,
		network_hosts: ['git.example.com'],
		not_performed: ['build container images']
	},
	warnings: []
};

let component: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;

/** Mount the dialog with canned routes and return the bodies that the dialog posted. */
function fixture() {
	const posted: Record<string, unknown> = {};
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = String(input);
		if (init?.body) posted[url] = JSON.parse(String(init.body));
		if (url.includes('/describe')) return Response.json(described);
		if (url.includes('/folder')) return Response.json({ state: 'absent' });
		if (url.includes('/plan')) return Response.json(plan);
		return Response.json({ message: 'unexpected ' + url }, { status: 500 });
	});
	target = document.createElement('div');
	document.body.append(target);
	component = mount(GuidedBootstrap, {
		target,
		props: { catalog, workspaceRoot: described.workspaceRoot, onClose: () => {} }
	});
	return posted;
}

async function toConfigure() {
	await page.getByRole('option', { name: /Demo Tower/ }).click();
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect.element(page.getByTestId('guided-ref')).toBeVisible();
}

afterEach(async () => {
	if (component) await unmount(component);
	target?.remove();
	vi.restoreAllMocks();
});

describe('Guided bootstrap dialog', () => {
	it('names the default branch and explains the missing project pins', async () => {
		await page.viewport(1440, 900);
		fixture();
		await toConfigure();
		await expect.element(page.getByTestId('guided-ref')).toHaveTextContent(/main\s*default branch/);
		await expect.element(page.getByLabelText('Folder')).toHaveValue('git.demo-tower.main');
		await expect
			.element(page.getByText('Select a tag or a branch to see the pinned project versions.'))
			.toBeVisible();
		await expect.element(page.getByText(/demo-tower at main/)).toBeVisible();
	});

	it('keeps the form column beside the project panel and the inputs small', async () => {
		await page.viewport(1280, 800);
		fixture();
		await toConfigure();
		const folder = document.querySelector<HTMLInputElement>('#guided-folder')!;
		const panel = document.querySelector<HTMLElement>('[role="tablist"]')!.parentElement!;
		const version = page.getByTestId('guided-ref').element();
		// The global form styles must not enlarge the inputs of the dialog.
		expect(parseFloat(getComputedStyle(folder).fontSize)).toBeLessThanOrEqual(13);
		expect(getComputedStyle(folder).borderTopWidth).toBe('0px');
		const panelLeft = panel.getBoundingClientRect().left;
		expect(version.getBoundingClientRect().right).toBeLessThanOrEqual(panelLeft);
		expect(folder.closest('div')!.getBoundingClientRect().right).toBeLessThanOrEqual(panelLeft);
	});

	it('posts the choices to plan and shows the plan for the default branch', async () => {
		await page.viewport(1440, 900);
		const posted = fixture();
		await toConfigure();
		await expect.element(page.getByTestId('guided-folder-state')).toHaveTextContent('new');
		await page.getByRole('button', { name: 'Review', exact: true }).click();
		await expect.element(page.getByText('Review the plan')).toBeVisible();
		expect(posted['/api/bootstrap/guided/plan']).toEqual({
			solution: 'demo-tower',
			ref: '',
			folder: 'git.demo-tower.main',
			projects: null,
			mode: null,
			excluded_features: [],
			gpu: false,
			shell_config: false,
			local_features: true
		});
		await expect.element(page.getByText('default branch', { exact: true })).toBeVisible();
	});
});
