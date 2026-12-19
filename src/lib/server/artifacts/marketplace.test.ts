import { pkceChallenge } from './marketplaceOAuth';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitLabProjectName, publishProjectPath } from '../../artifactMarketplace';
import {
	createMarketplace,
	groupFamilies,
	latestVersionTag,
	ownerOf,
	parseMarketplaceSource,
	slugFor,
	type GitLabProject,
	type MarketplaceListing
} from './marketplace';

const source = {
	host: 'gitlab.com',
	browseRoot: 'TernDev/sandbox',
	publishTo: 'TernDev/sandbox/axel',
	topic: 'devharbour-artifact'
};
const manifest = (description?: string) =>
	Buffer.from(
		JSON.stringify({ kind: 'webapp', templateVersion: 1, needs: [], description })
	).toString('base64');

/** Build a GitLab project record. */
function gitlabProject(
	id: number,
	path: string,
	extra: Partial<GitLabProject> = {}
): GitLabProject {
	return {
		id,
		name: path.split('/').at(-1)!,
		path_with_namespace: path,
		web_url: `https://gitlab.com/${path}`,
		http_url_to_repo: `https://gitlab.com/${path}.git`,
		...extra
	};
}

/** Build a listing for grouping tests. */
function listed(projectId: number, forkOf?: number, updated = '2026-12-15'): MarketplaceListing {
	return {
		projectId,
		name: `app-${projectId}`,
		path: `TernDev/sandbox/p${projectId}/app`,
		owner: `p${projectId}`,
		webUrl: '',
		httpUrl: '',
		tag: 'v1',
		commit: 'a'.repeat(40),
		updated,
		forkOf,
		needs: []
	};
}

type Route = (url: URL, init: RequestInit) => unknown;

/** A fake fetch that records calls and answers from a route table. */
function fakeFetch(routes: Record<string, Route>) {
	const calls: { url: string; init: RequestInit }[] = [];
	const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
		const url = new URL(String(input));
		calls.push({ url: url.toString(), init });
		const key = `${init.method ?? 'GET'} ${url.pathname}`;
		const route = routes[key];
		if (!route) return new Response('{}', { status: 404 });
		const body = route(url, init);
		if (body instanceof Response) return body;
		return new Response(JSON.stringify(body), { status: 200 });
	}) as typeof fetch;
	return { fetcher, calls };
}

let root: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'marketplace-'));
});
afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

describe('marketplace source', () => {
	it('accepts a GitLab group path and keeps publishing inside it', () => {
		expect(parseMarketplaceSource({ ...source, topic: '' })).toEqual({
			provider: 'gitlab',
			...source
		});
		expect(() => parseMarketplaceSource({ ...source, publishTo: 'Other/axel' })).toThrow(
			'Publish to must be inside Browse from'
		);
		expect(() => parseMarketplaceSource({ ...source, host: 'https://gitlab.com' })).toThrow(
			'Host must be'
		);
		expect(() => parseMarketplaceSource({ ...source, browseRoot: 'a/../b' })).toThrow(
			'Browse from must be'
		);
	});

	it('stores the token privately and never reports it', async () => {
		const market = createMarketplace(root, fakeFetch({}).fetcher);
		expect(await market.status()).toEqual({ source: undefined, hasToken: false });
		await market.configure(source, 'glpat-secret');
		const status = await market.status();
		expect(status.hasToken).toBe(true);
		expect(JSON.stringify(status)).not.toContain('glpat-secret');
		expect((await stat(join(root, 'token'))).mode & 0o077).toBe(0);
		await market.configure(source, '');
		expect((await market.status()).hasToken).toBe(true);
	});

	it('sends the token to Git only for HTTPS remotes on the configured host', async () => {
		const market = createMarketplace(root, fakeFetch({}).fetcher);
		expect(await market.gitEnv('https://gitlab.com/a/b.git')).toEqual({});
		await market.configure(source, 'glpat-secret');
		const env = await market.gitEnv('https://gitlab.com/TernDev/sandbox/axel/app.git');
		expect(env.GIT_CONFIG_KEY_0).toBe('http.https://gitlab.com/.extraHeader');
		expect(Buffer.from(env.GIT_CONFIG_VALUE_0.split(' ').at(-1)!, 'base64').toString()).toBe(
			'oauth2:glpat-secret'
		);
		expect(await market.gitEnv('https://evil.example/TernDev/app.git')).toEqual({});
		expect(await market.gitEnv('ssh://git@gitlab.com/TernDev/app.git')).toEqual({});
		expect(await market.gitEnv('https://gitlab.com:8443/TernDev/app.git')).toEqual({});
	});
});

describe('marketplace helpers', () => {
	it('picks the highest numeric version tag', () => {
		expect(
			latestVersionTag([{ name: 'v2' }, { name: 'v10' }, { name: 'v9' }, { name: 'x' }])
		).toEqual({
			name: 'v10'
		});
		expect(latestVersionTag([{ name: 'main' }])).toBeUndefined();
	});

	it('derives project paths and owners', () => {
		expect(slugFor("Brimi's Big Catch")).toBe('brimis-big-catch');
		expect(slugFor('Flugvélar á Íslandi')).toBe('flugvelar-a-islandi');
		expect(slugFor('***')).toBe('web-app');
		expect(ownerOf('TernDev/sandbox/olafur/nats', 'TernDev/sandbox')).toBe('olafur');
		expect(ownerOf('TernDev/sandbox/nats', 'TernDev/sandbox')).toBe('sandbox');
	});

	it('groups forks of forks under the original and starts a family for an orphan fork', () => {
		const families = groupFamilies([
			listed(3, 2, '2026-12-14'),
			listed(1, undefined, '2026-12-10'),
			listed(2, 1, '2026-12-12'),
			listed(5, 99)
		]);
		expect(families.map((family) => family.id)).toEqual([5, 1]);
		expect(families[1].variants.map((variant) => variant.projectId)).toEqual([1, 3, 2]);
	});
});

describe('marketplace listing and publishing', () => {
	it('lists projects with a valid manifest at the newest tag and skips the others', async () => {
		const { fetcher, calls } = fakeFetch({
			'GET /api/v4/groups/TernDev%2Fsandbox/projects': () => [
				gitlabProject(1, 'TernDev/sandbox/axel/board', { description: 'Project text' }),
				gitlabProject(2, 'TernDev/sandbox/olafur/board', { forked_from_project: { id: 1 } }),
				gitlabProject(3, 'TernDev/sandbox/ute/broken')
			],
			'GET /api/v4/projects/1/repository/tags': () => [
				{ name: 'marketplace/v3', commit: { id: '1'.repeat(40) } },
				{ name: 'marketplace/v2', commit: { id: '2'.repeat(40) } },
				{ name: 'v4', commit: { id: '4'.repeat(40) } }
			],
			'GET /api/v4/projects/1/repository/tags/v3': () => ({
				name: 'v3',
				commit: { id: '3'.repeat(40) }
			}),
			'GET /api/v4/projects/1/repository/tags/v2': () => ({
				name: 'v2',
				commit: { id: '2'.repeat(40), committed_date: '2026-12-02' }
			}),
			'GET /api/v4/projects/2/repository/tags': () => [
				{ name: 'marketplace/v9', message: 'DevHarbour project 1', commit: { id: '3'.repeat(40) } },
				{ name: 'marketplace/v1', message: 'DevHarbour project 2', commit: { id: '3'.repeat(40) } }
			],
			'GET /api/v4/projects/2/repository/tags/v1': () => ({
				name: 'v1',
				commit: { id: '3'.repeat(40), committed_date: '2026-12-03' }
			}),
			'GET /api/v4/projects/3/repository/tags': () => [
				{ name: 'v1', commit: { id: '4'.repeat(40) } }
			],
			'GET /api/v4/projects/1/repository/files/devharbour.app.json': (url) => {
				expect(url.searchParams.get('ref')).toBe('2'.repeat(40));
				return { content: manifest() };
			},
			'GET /api/v4/projects/2/repository/files/devharbour.app.json': () => ({
				content: manifest('Compact strips.')
			}),
			'GET /api/v4/projects/3/repository/files/devharbour.app.json': () => ({
				content: Buffer.from('{').toString('base64')
			})
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		const result = await market.list();
		expect(result.scanned).toBe(3);
		expect(result.skipped).toBe(1);
		expect(result.families).toHaveLength(1);
		const [original, variant] = result.families[0].variants;
		expect(original).toMatchObject({
			projectId: 1,
			tag: 'v2',
			description: 'Project text',
			owner: 'axel'
		});
		expect(variant).toMatchObject({ projectId: 2, forkOf: 1, description: 'Compact strips.' });
		const list = new URL(calls[0].url);
		expect(list.searchParams.get('topic')).toBe('devharbour-artifact');
		expect(list.searchParams.get('include_subgroups')).toBe('true');
		expect(calls[0].init.redirect).toBe('manual');
		expect((calls[0].init.headers as Record<string, string>)['PRIVATE-TOKEN']).toBe('glpat-secret');
	});

	it('lists every verified version newest first and finds a selected one', async () => {
		const { fetcher } = fakeFetch({
			'GET /api/v4/groups/TernDev%2Fsandbox/projects': () => [
				gitlabProject(1, 'TernDev/sandbox/axel/board')
			],
			'GET /api/v4/projects/1/repository/tags': () => [
				{ name: 'marketplace/v1', commit: { id: '1'.repeat(40) } },
				{ name: 'marketplace/v3', commit: { id: '9'.repeat(40) } },
				{ name: 'marketplace/v2', commit: { id: '2'.repeat(40) } }
			],
			'GET /api/v4/projects/1/repository/tags/v3': () => ({
				name: 'v3',
				commit: { id: '3'.repeat(40) }
			}),
			'GET /api/v4/projects/1/repository/tags/v2': () => ({
				name: 'v2',
				commit: { id: '2'.repeat(40), committed_date: '2026-12-02' }
			}),
			'GET /api/v4/projects/1/repository/tags/v1': () => ({
				name: 'v1',
				commit: { id: '1'.repeat(40), committed_date: '2026-12-01' }
			}),
			'GET /api/v4/projects/1/repository/files/devharbour.app.json': () => ({ content: manifest() })
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		const [listed] = (await market.list()).families[0].variants;
		expect(listed.tag).toBe('v2');
		// v3 is skipped: its marker and its version tag point to different commits.
		expect(listed.versions?.map((version) => version.tag)).toEqual(['v2', 'v1']);
		await expect(market.find(1)).resolves.toMatchObject({ tag: 'v2', commit: '2'.repeat(40) });
		await expect(market.find(1, 'v1')).resolves.toMatchObject({
			tag: 'v1',
			commit: '1'.repeat(40),
			updated: '2026-12-01'
		});
		await expect(market.find(1, 'v3')).rejects.toThrow('That version is not listed');
	});

	it('discovers Page manifests and reads only the pinned Page revision', async () => {
		const html = '<h1>Sandboxed Page</h1>';
		const { fetcher, calls } = fakeFetch({
			'GET /api/v4/groups/TernDev%2Fsandbox/projects': () => [
				gitlabProject(44, 'TernDev/sandbox/axel/page')
			],
			'GET /api/v4/projects/44/repository/tags': () => [
				{ name: 'marketplace/v1', commit: { id: 'f'.repeat(40) } }
			],
			'GET /api/v4/projects/44/repository/tags/v1': () => ({
				name: 'v1',
				commit: { id: 'f'.repeat(40) }
			}),
			'GET /api/v4/projects/44/repository/files/devharbour.page.json': () => ({
				content: Buffer.from(
					JSON.stringify({ kind: 'page', templateVersion: 1, description: 'A useful page.' })
				).toString('base64')
			}),
			'GET /api/v4/projects/44/repository/files/index.html': () => ({
				content: Buffer.from(html).toString('base64'),
				size: Buffer.byteLength(html)
			})
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		const result = await market.list();
		expect(result.families[0].variants[0]).toMatchObject({
			kind: 'page',
			description: 'A useful page.'
		});
		expect((await market.pageContent(44)).html).toBe(html);
		const request = calls.find((call) => call.url.includes('/index.html'))!;
		expect(new URL(request.url).searchParams.get('ref')).toBe('f'.repeat(40));
	});

	it('accepts only project Git URLs on the configured GitLab host', async () => {
		const market = createMarketplace(root, fakeFetch({}).fetcher);
		await market.configure(source, 'glpat-secret');
		await expect(
			market.checkedRemote(
				'https://gitlab.com/TernDev/sandbox/axel/board.git',
				'TernDev/sandbox/axel/board'
			)
		).resolves.toContain('gitlab.com');
		await expect(
			market.checkedRemote('https://evil.example/board.git', 'TernDev/sandbox/axel/board')
		).rejects.toThrow('unexpected project URL');
		await expect(
			market.checkedRemote('https://gitlab.com/other.git', 'TernDev/sandbox/axel/board')
		).rejects.toThrow('unexpected project URL');
	});

	it('follows same-host API redirects and names the project behind an old path', async () => {
		const { fetcher, calls } = fakeFetch({
			'GET /api/v4/projects/TernDev%2Fsandbox%2Faxel%2Fpolaris-flight-board': () =>
				new Response(null, {
					status: 301,
					headers: { location: 'https://gitlab.com/api/v4/projects/90363776' }
				}),
			'GET /api/v4/projects/90363776': () =>
				gitlabProject(90363776, 'TernDev/sandbox/axel/polaris_flight_board')
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		await expect(
			market.ensureProject({
				name: 'Polaris Flight Board',
				slug: 'polaris-flight-board',
				description: 'x'.repeat(20),
				visibility: 'internal'
			})
		).rejects.toThrow('old path of TernDev/sandbox/axel/polaris_flight_board');
		expect(calls.every((call) => call.init.redirect === 'manual')).toBe(true);
	});

	it('refuses redirects that leave the configured host', async () => {
		const { fetcher } = fakeFetch({
			'GET /api/v4/projects/TernDev%2Fsandbox%2Faxel%2Fboard': () =>
				new Response(null, {
					status: 302,
					headers: { location: 'https://evil.example/api/v4/projects/1' }
				})
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		await expect(
			market.ensureProject({
				name: 'Board',
				slug: 'board',
				description: 'x'.repeat(20),
				visibility: 'internal'
			})
		).rejects.toThrow('outside its API');
	});

	it('keeps the listing until a manual rescan, also across restarts', async () => {
		let scans = 0;
		const routes = {
			'GET /api/v4/groups/TernDev%2Fsandbox/projects': () => {
				scans++;
				return [];
			}
		};
		const first = createMarketplace(root, fakeFetch(routes).fetcher);
		await first.configure(source, 'glpat-secret');
		await first.list();
		await first.list();
		await createMarketplace(root, fakeFetch(routes).fetcher).list();
		expect(scans).toBe(1);
		await first.list(true);
		expect(scans).toBe(2);
	});

	it('reuses an empty project from a failed attempt and refuses a used path', async () => {
		let empty = true;
		const { fetcher, calls } = fakeFetch({
			'GET /api/v4/projects/TernDev%2Fsandbox%2Faxel%2Fboard': () =>
				gitlabProject(7, 'TernDev/sandbox/axel/board', { empty_repo: empty })
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		const input = {
			name: 'Board',
			slug: 'board',
			description: 'x'.repeat(20),
			visibility: 'internal' as const
		};
		await expect(market.ensureProject(input)).resolves.toMatchObject({
			id: 7,
			created: false,
			empty: true
		});
		empty = false;
		await expect(market.ensureProject(input)).rejects.toThrow('already exists');
		expect(calls.some(({ init }) => init.method === 'POST')).toBe(false);
	});

	const flightBoard = {
		name: 'Polaris Flight Board',
		slug: 'polaris-flight-board-app',
		description: 'A tool for visualising and debugging tracks and flight records.',
		visibility: 'internal' as const
	};

	it.each(["Brimi's Big Catch", 'Brimi’s Big Catch'])(
		'publishes %s with a GitLab-safe name and path',
		async (name) => {
			const path = `${source.publishTo}/brimis-big-catch-v2`;
			const { fetcher, calls } = fakeFetch({
				'GET /api/v4/namespaces/TernDev%2Fsandbox%2Faxel': () => ({ id: 42 }),
				'POST /api/v4/projects': (_url, init) => {
					expect(JSON.parse(String(init.body))).toMatchObject({
						name: 'Brimis Big Catch',
						path: 'brimis-big-catch-v2'
					});
					return gitlabProject(82, path, { name: 'Brimis Big Catch' });
				}
			});
			const market = createMarketplace(root, fetcher);
			await market.configure(source, 'glpat-secret');
			await expect(
				market.ensureProject({ ...flightBoard, name, slug: ' Brimi’s Big Catch --- V2 ' })
			).resolves.toMatchObject({ path, created: true });
			expect(calls[0].url).toContain('%2Fbrimis-big-catch-v2');
			expect(calls.filter(({ init }) => init.method === 'POST')).toHaveLength(1);
		}
	);

	it('keeps valid names, normalizes pasted path segments, and falls back from punctuation', () => {
		expect(gitLabProjectName('Flugvélar á Íslandi + 2', 'flugvelar-a-islandi-2')).toBe(
			'Flugvélar á Íslandi + 2'
		);
		expect(gitLabProjectName('***', 'web-app')).toBe('web-app');
		expect(gitLabProjectName('🚀'.repeat(256), 'board')).toBe('🚀'.repeat(255));
		expect(publishProjectPath('Brimi’s Big Catch')).toBe('brimis-big-catch');
		expect(publishProjectPath('Flugvélar á Íslandi', '---')).toBe('flugvelar-a-islandi');
		expect(publishProjectPath('Board', ' Team / My___Board--v2 ')).toBe('team-my-board-v2');
	});

	it.each([
		{ name: ['has already been taken'] },
		{
			message: {
				name: ['has already been taken'],
				'project_namespace.name': ['has already been taken']
			}
		},
		{ message: { 'project_namespace.name': ['has already been taken'] } }
	])('retries a display-name conflict at the requested path: %j', async (body) => {
		const { fetcher, calls } = fakeFetch({
			'GET /api/v4/namespaces/TernDev%2Fsandbox%2Faxel': () => ({ id: 42 }),
			'POST /api/v4/projects': (_url, init) => {
				const { name } = JSON.parse(String(init.body));
				return name === flightBoard.name
					? Response.json(body, { status: 400 })
					: gitlabProject(8, `${source.publishTo}/${flightBoard.slug}`, { name });
			}
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		const alternate = 'Polaris Flight Board - polaris-flight-board-app';
		await expect(market.ensureProject(flightBoard)).resolves.toMatchObject({
			name: alternate,
			path: `${source.publishTo}/${flightBoard.slug}`,
			created: true
		});
		const submissions = calls
			.filter(({ init }) => init.method === 'POST')
			.map(({ init }) => JSON.parse(String(init.body)));
		expect(submissions).toEqual(
			[flightBoard.name, alternate].map((name) => ({
				name,
				path: flightBoard.slug,
				namespace_id: 42,
				visibility: flightBoard.visibility,
				description: flightBoard.description
			}))
		);
	});

	it.each([
		[
			{ name: ['has already been taken'], path: ['has already been taken'] },
			'project path is taken'
		],
		[{ path: ['has already been taken'] }, 'project path is taken'],
		[{ visibility: ['is not allowed'] }, 'HTTP 400'],
		[{ name: ['has already been taken'], visibility: ['is not allowed'] }, 'HTTP 400'],
		[{ name: ['has already been taken', 'is invalid'] }, 'HTTP 400'],
		[{ 'project_namespace.path': ['has already been taken'] }, 'project path is taken'],
		['Something else has already been taken', 'HTTP 400']
	])('does not retry or misreport other validation errors: %j', async (message, expected) => {
		const { fetcher, calls } = fakeFetch({
			'GET /api/v4/namespaces/TernDev%2Fsandbox%2Faxel': () => ({ id: 42 }),
			'POST /api/v4/projects': () => Response.json({ message }, { status: 400 })
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		await expect(market.ensureProject(flightBoard)).rejects.toThrow(expected);
		expect(calls.filter(({ init }) => init.method === 'POST')).toHaveLength(1);
	});

	it('stops after one display-name retry', async () => {
		const { fetcher, calls } = fakeFetch({
			'GET /api/v4/namespaces/TernDev%2Fsandbox%2Faxel': () => ({ id: 42 }),
			'POST /api/v4/projects': () =>
				Response.json({ message: { name: ['has already been taken'] } }, { status: 400 })
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		await expect(market.ensureProject(flightBoard)).rejects.toThrow(
			'Both GitLab project names are taken. Choose a different GitLab project name.'
		);
		expect(calls.filter(({ init }) => init.method === 'POST')).toHaveLength(2);
	});

	it('uses an explicit GitLab name without changing the artifact-derived path or silently renaming it', async () => {
		const explicit = 'Flight Board App';
		const { fetcher, calls } = fakeFetch({
			'GET /api/v4/namespaces/TernDev%2Fsandbox%2Faxel': () => ({ id: 42 }),
			'POST /api/v4/projects': () =>
				Response.json(
					{ message: { 'project_namespace.name': ['has already been taken'] } },
					{ status: 400 }
				)
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		await expect(
			market.ensureProject({ ...flightBoard, projectName: explicit, slug: '' })
		).rejects.toThrow(
			'This GitLab project name is already taken. Choose a different GitLab project name.'
		);
		const requests = calls.filter(({ init }) => init.method === 'POST');
		expect(requests).toHaveLength(1);
		expect(JSON.parse(String(requests[0].init.body))).toMatchObject({
			name: explicit,
			path: 'polaris-flight-board'
		});
	});

	it('creates a missing project in the publish namespace', async () => {
		const { fetcher, calls } = fakeFetch({
			'GET /api/v4/namespaces/TernDev%2Fsandbox%2Faxel': () => ({ id: 42 }),
			'POST /api/v4/projects': (_url, init) => {
				expect(JSON.parse(String(init.body))).toMatchObject({
					path: 'board',
					namespace_id: 42,
					visibility: 'internal'
				});
				return gitlabProject(8, 'TernDev/sandbox/axel/board');
			}
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		const created = await market.ensureProject({
			name: 'Board',
			slug: 'board',
			description: 'x'.repeat(20),
			visibility: 'internal'
		});
		expect(created).toMatchObject({ id: 8, created: true, empty: true });
		expect(calls.filter(({ init }) => init.method === 'POST')).toHaveLength(1);
	});

	it('reuses the tag that already names the commit and otherwise takes the next one', async () => {
		const { fetcher } = fakeFetch({
			'GET /api/v4/projects/9/repository/tags': () => [
				{ name: 'v1', commit: { id: 'a'.repeat(40) } },
				{ name: 'v3', commit: { id: 'b'.repeat(40) } }
			]
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		expect(await market.versionFor(9, 'b'.repeat(40))).toEqual({ tag: 'v3', pushed: true });
		expect(await market.versionFor(9, 'c'.repeat(40))).toEqual({ tag: 'v4', pushed: false });
	});
});

/** Read a form-encoded request body from a recorded fake fetch call. */
const formBody = (init: RequestInit) => new URLSearchParams(String(init.body));

/** A fake GitLab that issues OAuth tokens and answers the user endpoint. */
function oauthGitLab(extra: Record<string, Route> = {}) {
	let issued = 0;
	return fakeFetch({
		'POST /oauth/token': () => {
			issued++;
			return {
				access_token: `access-${issued}`,
				refresh_token: `refresh-${issued}`,
				expires_in: 7200,
				scope: 'api',
				token_type: 'Bearer'
			};
		},
		'GET /api/v4/user': () => ({ username: 'axel' }),
		'POST /oauth/revoke': () => ({}),
		...extra
	});
}

const oauthSource = { ...source, oauthClientId: 'app-id-123' };
const callback = 'https://devharbour.example.ts.net/api/artifacts/marketplace/oauth/callback';

/** Start a sign-in and return its state and challenge from the authorization URL. */
async function begin(market: ReturnType<typeof createMarketplace>) {
	const url = new URL(await market.beginOAuth(callback));
	return {
		url,
		state: url.searchParams.get('state')!,
		challenge: url.searchParams.get('code_challenge')!
	};
}

describe('GitLab OAuth sign-in', () => {
	it('matches the RFC 7636 Appendix B S256 example', () => {
		expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
			'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
		);
	});

	it('asks for the application ID before it starts a sign-in', async () => {
		const market = createMarketplace(root, oauthGitLab().fetcher);
		await market.configure(source, '');
		await expect(market.beginOAuth(callback)).rejects.toThrow('application ID');
		expect(() => parseMarketplaceSource({ ...source, oauthClientId: 'has space' })).toThrow(
			'application ID'
		);
	});

	it('builds a PKCE authorization request for the configured host', async () => {
		const market = createMarketplace(root, oauthGitLab().fetcher);
		await market.configure(oauthSource, '');
		const { url, state, challenge } = await begin(market);
		expect(url.origin + url.pathname).toBe('https://gitlab.com/oauth/authorize');
		expect(Object.fromEntries(url.searchParams)).toMatchObject({
			client_id: 'app-id-123',
			redirect_uri: callback,
			response_type: 'code',
			scope: 'api',
			code_challenge_method: 'S256'
		});
		expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});

	it('exchanges the code with the verifier, stores the grant privately and uses it', async () => {
		const { fetcher, calls } = oauthGitLab({
			'GET /api/v4/groups/TernDev%2Fsandbox/projects': () => []
		});
		const market = createMarketplace(root, fetcher);
		await market.configure(oauthSource, '');
		const { state } = await begin(market);
		expect(await market.completeOAuth({ state, code: 'the-code', error: '' })).toBe('connected');

		const exchange = formBody(calls.find((call) => call.url.endsWith('/oauth/token'))!.init);
		expect(exchange.get('grant_type')).toBe('authorization_code');
		expect(exchange.get('code')).toBe('the-code');
		expect(exchange.get('redirect_uri')).toBe(callback);
		expect(exchange.has('client_secret')).toBe(false);
		expect(exchange.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{64}$/);

		const status = await market.status();
		expect(status).toMatchObject({ hasToken: true, auth: { method: 'oauth', account: 'axel' } });
		expect(JSON.stringify(status)).not.toContain('access-1');
		expect((await stat(join(root, 'oauth.json'))).mode & 0o077).toBe(0);

		await market.list(true);
		const headers = calls.at(-1)!.init.headers as Record<string, string>;
		expect(headers.authorization).toBe('Bearer access-1');
		expect(headers['PRIVATE-TOKEN']).toBeUndefined();
		const env = await market.gitEnv('https://gitlab.com/TernDev/sandbox/axel/app.git');
		expect(Buffer.from(env.GIT_CONFIG_VALUE_0.split(' ').at(-1)!, 'base64').toString()).toBe(
			'oauth2:access-1'
		);
	});

	it('accepts a state once and reports cancelled sign-ins', async () => {
		const market = createMarketplace(root, oauthGitLab().fetcher);
		await market.configure(oauthSource, '');
		expect(await market.completeOAuth({ state: 'forged', code: 'x', error: '' })).toBe('expired');
		const first = await begin(market);
		expect(
			await market.completeOAuth({ state: first.state, code: '', error: 'access_denied' })
		).toBe('denied');
		const second = await begin(market);
		expect(await market.completeOAuth({ state: second.state, code: 'c', error: '' })).toBe(
			'connected'
		);
		expect(await market.completeOAuth({ state: second.state, code: 'c', error: '' })).toBe(
			'expired'
		);
	});

	it('expires a pending sign-in after ten minutes', async () => {
		let clock = 1_000_000;
		const market = createMarketplace(root, oauthGitLab().fetcher, () => clock);
		await market.configure(oauthSource, '');
		const { state } = await begin(market);
		clock += 10 * 60_000 + 1;
		expect(await market.completeOAuth({ state, code: 'c', error: '' })).toBe('expired');
	});

	it('refreshes an expiring token once and keeps the rotated refresh token', async () => {
		let clock = 1_000_000;
		const { fetcher, calls } = oauthGitLab();
		const market = createMarketplace(root, fetcher, () => clock);
		await market.configure(oauthSource, '');
		const { state } = await begin(market);
		await market.completeOAuth({ state, code: 'c', error: '' });
		clock += 2 * 60 * 60_000;
		const remote = 'https://gitlab.com/TernDev/sandbox/axel/app.git';
		const [a, b] = await Promise.all([market.gitEnv(remote), market.gitEnv(remote)]);
		expect(a).toEqual(b);
		expect(Buffer.from(a.GIT_CONFIG_VALUE_0.split(' ').at(-1)!, 'base64').toString()).toBe(
			'oauth2:access-2'
		);
		const refreshes = calls.filter(
			(call) =>
				call.url.endsWith('/oauth/token') &&
				formBody(call.init).get('grant_type') === 'refresh_token'
		);
		expect(refreshes).toHaveLength(1);
		expect(formBody(refreshes[0].init).get('refresh_token')).toBe('refresh-1');
		const saved = JSON.parse(await readFile(join(root, 'oauth.json'), 'utf8'));
		expect(saved.refreshToken).toBe('refresh-2');
	});

	it('removes the grant when GitLab refuses the refresh token', async () => {
		let clock = 1_000_000;
		let refuse = false;
		const base = oauthGitLab();
		const fetcher = (async (input: string | URL, init: RequestInit = {}) =>
			refuse && String(input).endsWith('/oauth/token')
				? new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
				: base.fetcher(input, init)) as typeof fetch;
		const market = createMarketplace(root, fetcher, () => clock);
		await market.configure(oauthSource, '');
		const { state } = await begin(market);
		await market.completeOAuth({ state, code: 'c', error: '' });
		refuse = true;
		clock += 3 * 60 * 60_000;
		await expect(market.list(true)).rejects.toThrow('Connect to GitLab again');
		expect((await market.status()).auth).toBeUndefined();
	});

	it('prefers the OAuth grant over a saved token and ends it on a host change', async () => {
		const market = createMarketplace(root, oauthGitLab().fetcher);
		await market.configure(oauthSource, 'glpat-secret');
		const { state } = await begin(market);
		await market.completeOAuth({ state, code: 'c', error: '' });
		expect((await market.status()).auth).toEqual({ method: 'oauth', account: 'axel' });
		await market.configure({ ...oauthSource, host: 'gitlab.example.com' }, '');
		expect((await market.status()).auth).toEqual({ method: 'token' });
		await expect(stat(join(root, 'oauth.json'))).rejects.toThrow();
	});

	it('disconnects and asks GitLab to revoke the token', async () => {
		const { fetcher, calls } = oauthGitLab();
		const market = createMarketplace(root, fetcher);
		await market.configure(oauthSource, '');
		const { state } = await begin(market);
		await market.completeOAuth({ state, code: 'c', error: '' });
		await market.disconnect();
		expect((await market.status()).hasToken).toBe(false);
		const revoke = calls.find((call) => call.url.endsWith('/oauth/revoke'))!;
		expect(formBody(revoke.init).get('token')).toBe('access-1');
	});
});

it('creates an artifact project with only the discovery topic', async () => {
	const path = `${source.publishTo}/flight-board-source`;
	const { fetcher, calls } = fakeFetch({
		[`GET /api/v4/namespaces/${encodeURIComponent(source.publishTo)}`]: () => ({ id: 5 }),
		'POST /api/v4/projects': () => gitlabProject(17, path)
	});
	const market = createMarketplace(root, fetcher);
	await market.configure(source, 'test-token');
	await expect(
		market.ensureProject({
			name: 'Flight Board Source',
			slug: '',
			description: 'Source',
			visibility: 'private',
			source: true
		})
	).resolves.toMatchObject({ id: 17, path });
	const post = calls.find(({ init }) => init.method === 'POST');
	expect(JSON.parse(String(post?.init.body))).toMatchObject({
		path: 'flight-board-source',
		namespace_id: 5,
		visibility: 'private',
		topics: ['devharbour-artifact']
	});
});

it('does not reuse an unrelated empty project for backup or a source project for release', async () => {
	const slug = 'flight-board-source';
	const path = `${source.publishTo}/${slug}`;
	const { fetcher } = fakeFetch({
		[`GET /api/v4/projects/${encodeURIComponent(path)}`]: () =>
			gitlabProject(17, path, { empty_repo: true, topics: ['devharbour-artifact-source'] })
	});
	const market = createMarketplace(root, fetcher);
	await market.configure(source, 'test-token');
	const input = {
		name: 'Flight Board Source',
		slug,
		description: 'Source',
		visibility: 'private' as const
	};
	await expect(market.ensureProject({ ...input, source: true })).rejects.toThrow('already exists');
	await expect(market.ensureProject(input)).rejects.toThrow('is a source repo');
});

it('checks the saved host and project path before reusing a source project', async () => {
	const path = `${source.publishTo}/flight-board-source`;
	const { fetcher, calls } = fakeFetch({
		'GET /api/v4/projects/17': () =>
			gitlabProject(17, path, { topics: ['devharbour-artifact-source'] })
	});
	const market = createMarketplace(root, fetcher);
	await market.configure(source, 'test-token');
	const link = { projectId: 17, path, host: source.host };
	await expect(market.sourceProject({ ...link, host: 'other.example' })).rejects.toThrow(
		'original GitLab host'
	);
	expect(calls).toHaveLength(0);
	await expect(market.sourceProject({ ...link, path: `${path}-old` })).rejects.toThrow(
		'path or topic changed'
	);
	await expect(market.sourceProject(link)).resolves.toMatchObject({ id: 17, path });
});

it('saves a version and publishes it through a separate, immutable marker tag', async () => {
	const commit = 'a'.repeat(40);
	const base = '/api/v4/projects/11/repository/tags';
	const tags = new Map<string, { name: string; commit: { id: string }; message?: string }>();
	const { fetcher, calls } = fakeFetch({
		[`GET ${base}`]: () => [...tags.values()],
		[`GET ${base}/v1`]: () => tags.get('v1') ?? new Response(null, { status: 404 }),
		[`GET ${base}/marketplace%2Fv1`]: () =>
			tags.get('marketplace/v1') ?? new Response(null, { status: 404 }),
		[`POST ${base}`]: (_url, init) => {
			const { tag_name, ref, message } = JSON.parse(String(init.body));
			const tag = { name: tag_name, commit: { id: ref }, message };
			tags.set(tag_name, tag);
			return tag;
		},
		'GET /api/v4/projects/11': () => gitlabProject(11, `${source.publishTo}/board`),
		'PUT /api/v4/projects/11': () => ({})
	});
	const market = createMarketplace(root, fetcher);
	await market.configure(source, 'test-token');
	await expect(market.publishVersion(11, 'v1', commit, 'Board')).rejects.toThrow('missing');
	await expect(market.saveVersion(11, commit)).resolves.toBe('v1');
	expect([...tags.keys()]).toEqual(['v1']);
	await market.publishVersion(11, 'v1', commit, 'Board');
	await market.publishVersion(11, 'v1', commit, 'Board');
	expect(tags.get('marketplace/v1')).toMatchObject({
		commit: { id: commit },
		message: 'DevHarbour project 11'
	});
	expect(calls.filter(({ init }) => init.method === 'POST')).toHaveLength(2);
});

/** A published artifact in the operator's namespace and a native GitLab fork response. */
function forkFixture(existing = false) {
	const commit = 'a'.repeat(40);
	const original = gitlabProject(1, `${source.publishTo}/board`);
	const fork = gitlabProject(2, `${source.publishTo}/board-experiment`, {
		forked_from_project: { id: 1 },
		default_branch: 'main'
	});
	const input = {
		slug: 'board-experiment',
		name: 'Board experiment',
		namespace: source.publishTo,
		commit
	};
	return {
		input,
		...fakeFetch({
			'GET /api/v4/groups/TernDev%2Fsandbox/projects': () => [original],
			'GET /api/v4/projects/1/repository/tags': () => [
				{ name: 'marketplace/v3', commit: { id: commit } }
			],
			'GET /api/v4/projects/1/repository/tags/v3': () => ({ name: 'v3', commit: { id: commit } }),
			'GET /api/v4/projects/1/repository/files/devharbour.app.json': () => ({
				content: manifest()
			}),
			...(existing
				? { [`GET /api/v4/projects/${encodeURIComponent(fork.path_with_namespace)}`]: () => fork }
				: {}),
			'POST /api/v4/projects/1/fork': () => fork,
			'POST /api/v4/projects/2/repository/branches': () => ({ commit: { id: commit } })
		})
	};
}

describe('Marketplace forks', () => {
	it('creates a native fork of an owned project and starts a branch at its published commit', async () => {
		const { input, fetcher, calls } = forkFixture();
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		const branch = `devharbour/v3-${input.commit.slice(0, 12)}`;
		await expect(market.fork(1, input)).resolves.toMatchObject({
			branch,
			fork: { id: 2, forkOf: 1 }
		});
		const writes = calls.filter(({ init }) => init.method === 'POST' || init.method === 'PUT');
		expect(writes.map(({ url }) => new URL(url).pathname)).toEqual([
			'/api/v4/projects/1/fork',
			'/api/v4/projects/2/repository/branches'
		]);
		expect(JSON.parse(String(writes[0].init.body))).toEqual({
			namespace_path: input.namespace,
			path: input.slug,
			name: input.name,
			mr_default_target_self: false
		});
		expect(JSON.parse(String(writes[1].init.body))).toEqual({ branch, ref: input.commit });
	});

	it('does not silently reuse or modify an existing fork', async () => {
		const { input, fetcher, calls } = forkFixture(true);
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		await expect(market.fork(1, input)).rejects.toThrow('already exists');
		expect(calls.every(({ init }) => init.method === 'GET')).toBe(true);
	});

	it('refuses a stale version or a destination outside Marketplace discovery', async () => {
		const { input, fetcher, calls } = forkFixture();
		const market = createMarketplace(root, fetcher);
		await market.configure(source, 'glpat-secret');
		await expect(market.fork(1, { ...input, commit: 'b'.repeat(40) })).rejects.toThrow(
			'listed version changed'
		);
		await expect(market.fork(1, { ...input, namespace: 'other/group' })).rejects.toThrow(
			'inside Browse from'
		);
		expect(calls.every(({ init }) => init.method === 'GET')).toBe(true);
	});
});

it('verifies the exact published version and rejects a moved tag or an inherited fork marker', async () => {
	const commit = 'a'.repeat(40);
	const remote = gitlabProject(17, `${source.publishTo}/flight-board`);
	const { fetcher } = fakeFetch({
		'GET /api/v4/projects/17/repository/tags/v2': () => ({ commit: { id: commit } }),
		'GET /api/v4/projects/17/repository/tags/marketplace%2Fv2': () => ({
			commit: { id: commit },
			message: 'DevHarbour project 17'
		}),
		'GET /api/v4/projects/18/repository/tags/v2': () => ({ commit: { id: commit } }),
		'GET /api/v4/projects/18/repository/tags/marketplace%2Fv2': () => ({
			commit: { id: commit },
			message: 'DevHarbour project 17'
		})
	});
	const market = createMarketplace(root, fetcher);
	await market.configure(source, 'glpat-secret');
	const project = {
		id: remote.id,
		name: remote.name,
		path: remote.path_with_namespace,
		webUrl: remote.web_url,
		httpUrl: remote.http_url_to_repo,
		empty: false
	};
	await expect(market.isPublishedVersion(project, 'v2', commit)).resolves.toBe(true);
	await expect(market.isPublishedVersion(project, 'v2', 'b'.repeat(40))).resolves.toBe(false);
	await expect(
		market.isPublishedVersion({ ...project, id: 18, forkOf: 17 }, 'v2', commit)
	).resolves.toBe(false);
});
