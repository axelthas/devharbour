import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	composeServiceLabels,
	parseServiceOverride,
	readServiceOverrides,
	resolveServiceIdentity,
	saveServiceOverride,
	serviceOverrideKey
} from './serviceIdentities';

const compose = {
	'com.docker.compose.project': 'swim-a',
	'com.docker.compose.project.working_dir': '/repo',
	'com.docker.compose.service': 'swim-explorer'
};
const settings = {
	name: 'SWIM Explorer',
	protocol: 'http',
	app: 'map',
	path: '/maps',
	launch: 'direct',
	allowInViewer: true
} as const;

describe('service overrides', () => {
	it('survives recreation but does not apply to a sibling Compose project or TCP port', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'devharbour-services-'));
		const file = join(folder, 'overrides.json');
		try {
			const first = serviceOverrideKey(compose, 'swim-old', '5000');
			const second = serviceOverrideKey(
				{ ...compose, 'com.docker.compose.project': 'swim-b' },
				'swim-b',
				'5000'
			);
			await Promise.all([
				saveServiceOverride(first, settings, file),
				saveServiceOverride(second, { ...settings, name: 'Second' }, file)
			]);
			const stored = await readServiceOverrides(file);
			expect(resolveServiceIdentity(stored, compose, 'swim-recreated', '5000')).toEqual({
				...settings,
				source: 'yours'
			});
			expect(
				resolveServiceIdentity(
					stored,
					{ ...compose, 'com.docker.compose.project': 'swim-b' },
					'swim-b',
					'5000'
				)?.name
			).toBe('Second');
			expect(resolveServiceIdentity(stored, compose, 'swim-recreated', '5001')).toBeUndefined();
			await saveServiceOverride(first, undefined, file);
			expect(await readServiceOverrides(file)).toEqual({
				[second]: { ...settings, name: 'Second' }
			});
		} finally {
			await rm(folder, { force: true, recursive: true });
		}
	});

	it('keeps a devcontainer override across rebuilds and separates managed instance generations', () => {
		const labels = {
			'devcontainer.config_file': '/repo/.devcontainer/devcontainer.json',
			'devcontainer.local_folder': '/repo'
		};
		expect(serviceOverrideKey(labels, 'first', '5000')).toBe(
			serviceOverrideKey(labels, 'second', '5000')
		);
		const instance = {
			...compose,
			'devcontainer-dashboard.instance': 'swim-a',
			'devcontainer-dashboard.volume-identity': 'generation-a'
		};
		expect(serviceOverrideKey(instance, 'swim', '5000')).not.toBe(
			serviceOverrideKey(
				{ ...instance, 'devcontainer-dashboard.volume-identity': 'generation-b' },
				'swim',
				'5000'
			)
		);
	});

	it('reads project defaults but does not grant viewer access from project configuration', () => {
		const labels = composeServiceLabels(
			{ 'x-devharbour': { services: { 'swim-explorer': { ports: { '5000': settings } } } } },
			'swim-explorer'
		);
		expect(resolveServiceIdentity({}, labels, 'swim', '5000')).toEqual({
			...settings,
			allowInViewer: false,
			source: 'project'
		});
		const metadata = {
			'devcontainer.metadata': JSON.stringify([
				{
					portsAttributes: { '5000': { label: 'Docs', protocol: 'https' } },
					customizations: {
						'devcontainer-dashboard': { ports: { '5000': { app: 'docs', allowInViewer: true } } }
					}
				}
			])
		};
		expect(resolveServiceIdentity({}, metadata, 'docs', '5000')).toMatchObject({
			name: 'Docs',
			protocol: 'https',
			app: 'docs',
			allowInViewer: false,
			launch: 'viewer'
		});
	});

	it.each(['//foreign.invalid', '/%2fforeign.invalid', '/\\foreign.invalid', '/a/../b'])(
		'rejects an invalid start path: %s',
		(path) => {
			expect(parseServiceOverride({ ...settings, path })).toBeUndefined();
		}
	);

	it('does not replace corrupt storage on save', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'devharbour-services-'));
		const file = join(folder, 'overrides.json');
		try {
			await writeFile(file, 'bad');
			await expect(
				saveServiceOverride(serviceOverrideKey(compose, 'swim', '5000'), settings, file)
			).rejects.toThrow();
			expect(await readFile(file, 'utf8')).toBe('bad');
		} finally {
			await rm(folder, { force: true, recursive: true });
		}
	});
});
