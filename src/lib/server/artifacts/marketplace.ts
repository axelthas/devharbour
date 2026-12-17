/**
 * Artifact marketplace on a Git forge. Listings are web app repositories under one configured
 * namespace that carry the discovery topic and a valid manifest at a version tag. DevHarbour
 * publishes to one configured namespace and remixes by forking into it. Only GitLab is supported.
 * The access token stays in a private file; reads report only whether it exists.
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gitLabProjectName, publishProjectPath } from '../../artifactMarketplace.js';
import {
	artifactDescription,
	parseAppManifest,
	parsePageManifest,
	type AppNeed
} from './manifest.js';
import { defaultPreview, PREVIEW_LIMIT, validPreview } from './preview.js';

export const DEFAULT_TOPIC = 'devharbour-artifact';
const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const SEGMENT = '[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,98}[A-Za-z0-9_])?';
const NAMESPACE = new RegExp(`^${SEGMENT}(?:/${SEGMENT}){0,19}$`);
const TOPIC = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/;
const TAG = /^v([1-9][0-9]{0,8})$/;
const MAX_TOKEN = 1024;
const MAX_PAGES = 5;
const defaultRoot = join(
	process.env.DASHBOARD_ARTIFACT_ROOT ?? '/dashboard-ai/artifacts',
	'.marketplace'
);

export interface MarketplaceSource {
	provider: 'gitlab';
	host: string;
	browseRoot: string;
	publishTo: string;
	topic: string;
}

export interface MarketplaceStatus {
	source?: MarketplaceSource;
	hasToken: boolean;
}

/** One installable repository at its newest version tag. */
export interface MarketplaceListing {
	kind?: 'webapp' | 'page';
	projectId: number;
	name: string;
	description?: string;
	path: string;
	owner: string;
	webUrl: string;
	httpUrl: string;
	tag: string;
	commit: string;
	updated: string;
	forkOf?: number;
	needs: AppNeed[];
}

/** The original repository first, then its listed forks at any depth. */
export interface MarketplaceFamily {
	id: number;
	name: string;
	variants: MarketplaceListing[];
}

export interface MarketplaceListResult {
	families: MarketplaceFamily[];
	scanned: number;
	skipped: number;
	checked: string;
}

export interface ForgeProject {
	id: number;
	name: string;
	path: string;
	webUrl: string;
	httpUrl: string;
	empty: boolean;
	forkOf?: number;
}

export interface GitLabProject {
	id: number;
	name: string;
	description?: string | null;
	path_with_namespace: string;
	web_url: string;
	http_url_to_repo: string;
	last_activity_at?: string;
	empty_repo?: boolean;
	topics?: string[];
	import_status?: string;
	forked_from_project?: { id: number } | null;
}

interface GitLabTag {
	name: string;
	commit?: { id?: string; committed_date?: string };
}

/** Error with a message that is safe to show the operator. */
export class MarketplaceError extends Error {}

/** A GitLab display-name conflict can be retried without changing the requested path. */
class ProjectNameConflict extends MarketplaceError {}

/** Classify known GitLab validation fields without exposing response bodies. */
function validationError(status: number, detail: string): MarketplaceError {
	if (status === 400 || status === 409 || status === 422) {
		try {
			const body = JSON.parse(detail) as Record<string, unknown> | null;
			const wrapped = body?.message;
			const fields =
				wrapped && typeof wrapped === 'object' ? (wrapped as Record<string, unknown>) : body;
			const entries = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);
			const isTaken = (entry: unknown) => entry === 'has already been taken';
			const taken = (value: unknown) => entries(value).some(isTaken);
			if (taken(fields?.path) || taken(fields?.['project_namespace.path'])) {
				return new MarketplaceError(
					'GitLab reports that the project path is taken. Choose another path.'
				);
			}
			if (
				fields &&
				Object.keys(fields).length > 0 &&
				Object.entries(fields).every(
					([key, value]) =>
						(key === 'name' || key === 'project_namespace.name') &&
						entries(value).length > 0 &&
						entries(value).every(isTaken)
				)
			) {
				return new ProjectNameConflict(
					'GitLab reports that the project name is taken in this namespace.'
				);
			}
		} catch {
			// GitLab can also return a plain-text or unstructured error.
		}
	}
	return new MarketplaceError(`GitLab rejected the request (HTTP ${status}).`);
}

/** Validate a namespace path such as TernDev/sandbox/axel. */
function namespace(value: unknown, label: string): string {
	const text = typeof value === 'string' ? value.trim().replace(/^\/+|\/+$/g, '') : '';
	if (!NAMESPACE.test(text) || text.includes('..')) {
		throw new MarketplaceError(`${label} must be a group path such as TernDev/sandbox.`);
	}
	return text;
}

/** Validate operator input for the marketplace source. Publishing must stay inside the listing. */
export function parseMarketplaceSource(input: Record<string, unknown>): MarketplaceSource {
	if ((input.provider ?? 'gitlab') !== 'gitlab') {
		throw new MarketplaceError('Only GitLab is supported.');
	}
	const host = typeof input.host === 'string' ? input.host.trim().toLowerCase() : '';
	if (!HOST.test(host)) throw new MarketplaceError('Host must be a name such as gitlab.com.');
	const browseRoot = namespace(input.browseRoot, 'Browse from');
	const publishTo = namespace(input.publishTo, 'Publish to');
	if (publishTo !== browseRoot && !publishTo.startsWith(`${browseRoot}/`)) {
		throw new MarketplaceError(
			'Publish to must be inside Browse from, or your own artifacts are not listed.'
		);
	}
	const topic =
		typeof input.topic === 'string' && input.topic.trim() ? input.topic.trim() : DEFAULT_TOPIC;
	if (!TOPIC.test(topic)) {
		throw new MarketplaceError('Use a topic of lowercase letters, digits and hyphens.');
	}
	return { provider: 'gitlab', host, browseRoot, publishTo, topic };
}

/** Validate the last path segment of a new project. */
export function projectSlug(value: unknown): string {
	const slug = typeof value === 'string' ? value.trim() : '';
	if (!SLUG.test(slug)) {
		throw new MarketplaceError('Use a project path of lowercase letters, digits and hyphens.');
	}
	return slug;
}

export { publishProjectPath as slugFor } from '../../artifactMarketplace.js';

/** Return the highest vN tag, or undefined when the repository has none. */
export function latestVersionTag<T extends { name: string }>(tags: T[]): T | undefined {
	let best: T | undefined;
	let value = 0;
	for (const tag of tags) {
		const match = TAG.exec(tag.name);
		if (match && Number(match[1]) > value) {
			value = Number(match[1]);
			best = tag;
		}
	}
	return best;
}

/** Group listings by fork lineage. A fork whose source is not listed starts its own family. */
export function groupFamilies(listings: MarketplaceListing[]): MarketplaceFamily[] {
	const byId = new Map(listings.map((listing) => [listing.projectId, listing]));
	const rootOf = (listing: MarketplaceListing) => {
		const seen = new Set<number>();
		let current = listing;
		while (
			current.forkOf !== undefined &&
			byId.has(current.forkOf) &&
			!seen.has(current.projectId)
		) {
			seen.add(current.projectId);
			current = byId.get(current.forkOf)!;
		}
		return current;
	};
	const families = new Map<number, MarketplaceFamily>();
	for (const listing of listings) {
		const root = rootOf(listing);
		const family = families.get(root.projectId) ?? {
			id: root.projectId,
			name: root.name,
			variants: []
		};
		family.variants.push(listing);
		families.set(root.projectId, family);
	}
	for (const family of families.values()) {
		family.variants.sort(
			(a, b) =>
				Number(a.projectId !== family.id) - Number(b.projectId !== family.id) ||
				b.updated.localeCompare(a.updated)
		);
	}
	return [...families.values()].sort((a, b) =>
		b.variants[0].updated.localeCompare(a.variants[0].updated)
	);
}

/** Name the person or group that owns a listing: the first path segment below the browse root. */
export function ownerOf(path: string, browseRoot: string): string {
	const rest = path.startsWith(`${browseRoot}/`) ? path.slice(browseRoot.length + 1) : path;
	const parts = rest.split('/');
	return parts.length > 1 ? parts[0] : (browseRoot.split('/').at(-1) ?? browseRoot);
}

/** Run tasks with a small concurrency limit so one scan does not flood the forge. */
async function limited<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>) {
	const results: R[] = new Array(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const index = next++;
				results[index] = await task(items[index]);
			}
		})
	);
	return results;
}

/** Convert a GitLab project to the forge shape that callers use. */
function project(value: GitLabProject): ForgeProject {
	return {
		id: value.id,
		name: value.name,
		path: value.path_with_namespace,
		webUrl: value.web_url,
		httpUrl: value.http_url_to_repo,
		empty: Boolean(value.empty_repo),
		forkOf: value.forked_from_project?.id
	};
}

/** Create a marketplace bound to one state directory and one fetch implementation. */
export function createMarketplace(root = defaultRoot, fetcher: typeof fetch = fetch) {
	let cache: { key: string; at: number; result: MarketplaceListResult } | undefined;

	/** Read the saved source, or undefined when the operator has not configured one. */
	async function source(): Promise<MarketplaceSource | undefined> {
		const text = await readFile(join(root, 'source.json'), 'utf8').catch(() => undefined);
		if (!text) return undefined;
		try {
			return parseMarketplaceSource(JSON.parse(text));
		} catch {
			return undefined;
		}
	}

	/** Read the token without following links and refuse files that others can read. */
	async function token(): Promise<string | undefined> {
		const file = await open(join(root, 'token'), constants.O_RDONLY | constants.O_NOFOLLOW).catch(
			() => undefined
		);
		if (!file) return undefined;
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.mode & 0o077 || stat.size > MAX_TOKEN) return undefined;
			return (await file.readFile('utf8')).trim() || undefined;
		} finally {
			await file.close();
		}
	}

	/** Write one private state file atomically. */
	async function write(name: string, value: string) {
		await mkdir(root, { recursive: true, mode: 0o700 });
		const tmp = join(root, `.write-${randomUUID()}`);
		try {
			await writeFile(tmp, value, { flag: 'wx', mode: 0o600 });
			await rename(tmp, join(root, name));
		} finally {
			await rm(tmp, { force: true });
		}
	}

	/** Drop the saved scan after this install changes the forge, so the next view rescans once. */
	async function forget() {
		cache = undefined;
		await rm(join(root, 'listing.json'), { force: true });
	}

	/** Report the source and whether a token exists. Never return the token. */
	async function status(): Promise<MarketplaceStatus> {
		return { source: await source(), hasToken: Boolean(await token()) };
	}

	/** Save the source. An empty token keeps the saved one. */
	async function configure(input: Record<string, unknown>, newToken?: string) {
		const parsed = parseMarketplaceSource(input);
		const value = newToken?.trim();
		if (value && (value.length > MAX_TOKEN || /\s/.test(value))) {
			throw new MarketplaceError('The token must be one line of up to 1024 characters.');
		}
		await write('source.json', JSON.stringify(parsed));
		if (value) await write('token', value);
		await forget();
		return parsed;
	}

	/** Return the configured source and token, or explain what is missing. */
	async function requireSource() {
		const [configured, secret] = await Promise.all([source(), token()]);
		if (!configured) throw new MarketplaceError('Set up the marketplace source first.');
		if (!secret) throw new MarketplaceError('Add a GitLab access token to the marketplace source.');
		return { configured, secret };
	}

	/** Call the GitLab REST API. Redirects are refused so the token never leaves the host. */
	async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
		const { configured, secret } = await requireSource();
		const method = init.method ?? 'GET';
		let url = `https://${configured.host}/api/v4${path}`;
		let response: Response | undefined;
		// Follow only redirects that stay on the configured host and API, so the token never leaves it.
		for (let hop = 0; hop < 4; hop++) {
			response = await fetcher(url, {
				method,
				redirect: 'manual',
				signal: AbortSignal.timeout(20_000),
				headers: {
					'PRIVATE-TOKEN': secret,
					accept: 'application/json',
					...(init.body ? { 'content-type': 'application/json' } : {})
				},
				body: init.body ? JSON.stringify(init.body) : undefined
			}).catch((cause: unknown) => {
				const name = cause instanceof Error ? cause.name : '';
				const code = (cause as { cause?: { code?: string } })?.cause?.code ?? name;
				console.error(`[marketplace] ${method} ${path} failed: ${code || 'network error'}`);
				throw new MarketplaceError(
					name === 'TimeoutError' || name === 'AbortError'
						? `${configured.host} did not answer within 20 seconds.`
						: `Could not connect to ${configured.host}${code ? ` (${code})` : ''}.`
				);
			});
			if (response.status < 300 || response.status >= 400) break;
			const location = response.headers.get('location');
			let next: URL | undefined;
			try {
				next = location ? new URL(location, url) : undefined;
			} catch {
				next = undefined;
			}
			if (
				!next ||
				next.protocol !== 'https:' ||
				next.hostname !== configured.host ||
				next.port ||
				!next.pathname.startsWith('/api/v4/') ||
				(method !== 'GET' && response.status !== 307 && response.status !== 308)
			) {
				throw new MarketplaceError(
					`GitLab redirected ${method} ${path} outside its API. Check the host and the project path.`
				);
			}
			url = next.href;
			if (hop === 3) throw new MarketplaceError('GitLab redirected too many times.');
		}
		response = response!;
		if (response.status === 401) throw new MarketplaceError('GitLab rejected the access token.');
		if (response.status === 403) {
			throw new MarketplaceError('The access token lacks permission for this action.');
		}
		if (response.status === 404) {
			throw new MarketplaceError('GitLab did not find that project or group.');
		}
		if (!response.ok) {
			const detail = await response.text().catch(() => '');
			const failure = validationError(response.status, detail);
			console.error(
				`[marketplace] ${method} ${path} answered ${response.status}: ${failure.message}`
			);
			throw failure;
		}
		return (response.status === 204 ? undefined : await response.json()) as T;
	}

	/** Return true for the not-found error of the API helper. */
	const missing = (cause: unknown) =>
		cause instanceof MarketplaceError && cause.message.startsWith('GitLab did not find');

	/** Read the newest version tag and manifest of one project. Invalid projects are skipped. */
	async function listing(value: GitLabProject, configured: MarketplaceSource) {
		const id = value.id;
		const tags = await api<GitLabTag[]>(
			`/projects/${id}/repository/tags?per_page=100&search=%5Ev`
		).catch(() => []);
		const tag = latestVersionTag(tags);
		if (!tag?.commit?.id) return undefined;
		const file = await api<{ content?: string }>(
			`/projects/${id}/repository/files/devharbour.app.json?ref=${encodeURIComponent(tag.name)}`
		).catch(() => undefined);
		let manifest: { kind: 'webapp' | 'page'; description?: string; needs?: AppNeed[] };
		try {
			if (file?.content)
				manifest = parseAppManifest(Buffer.from(file.content, 'base64').toString('utf8'));
			else {
				const page = await api<{ content?: string }>(
					`/projects/${id}/repository/files/devharbour.page.json?ref=${encodeURIComponent(tag.name)}`
				);
				if (!page.content) return undefined;
				manifest = parsePageManifest(Buffer.from(page.content, 'base64').toString('utf8'));
			}
		} catch {
			return undefined;
		}

		let fallback: string | undefined;
		try {
			fallback = artifactDescription(value.description ?? undefined);
		} catch {
			fallback = undefined;
		}
		const result: MarketplaceListing = {
			kind: manifest.kind,
			projectId: id,
			name: value.name,
			description: manifest.description ?? fallback,
			path: value.path_with_namespace,
			owner: ownerOf(value.path_with_namespace, configured.browseRoot),
			webUrl: value.web_url,
			httpUrl: value.http_url_to_repo,
			tag: tag.name,
			commit: tag.commit.id,
			updated: tag.commit.committed_date ?? value.last_activity_at ?? '',
			forkOf: value.forked_from_project?.id,
			needs: manifest.needs ?? []
		};
		return result;
	}

	/** List every readable project with the topic below the browse root, grouped as families. */
	async function list(refresh = false): Promise<MarketplaceListResult> {
		const { configured } = await requireSource();
		const key = JSON.stringify(configured);
		if (!refresh && !cache) {
			const saved = await readFile(join(root, 'listing.json'), 'utf8')
				.then((text) => JSON.parse(text) as typeof cache)
				.catch(() => undefined);
			if (saved?.key === key) cache = saved;
		}
		// Reuse the last scan until the operator rescans or this install changes the forge.
		if (!refresh && cache?.key === key) return cache.result;
		const group = encodeURIComponent(configured.browseRoot);
		const topic = encodeURIComponent(configured.topic);
		const projects: GitLabProject[] = [];
		for (let page = 1; page <= MAX_PAGES; page++) {
			const batch = await api<GitLabProject[]>(
				`/groups/${group}/projects?include_subgroups=true&archived=false&per_page=100&page=${page}&topic=${topic}`
			);
			projects.push(...batch);
			if (batch.length < 100) break;
		}
		const listings = (await limited(projects, 6, (value) => listing(value, configured))).filter(
			(value): value is MarketplaceListing => Boolean(value)
		);
		const result = {
			families: groupFamilies(listings),
			scanned: projects.length,
			skipped: projects.length - listings.length,
			checked: new Date().toISOString()
		};
		cache = { key, at: Date.now(), result };
		await write('listing.json', JSON.stringify(cache)).catch(() => {});
		return result;
	}

	/** Find one listing in the current scan. Install and remix accept only listed projects. */
	async function find(projectId: number) {
		const { families } = await list();
		for (const family of families) {
			const match = family.variants.find((variant) => variant.projectId === projectId);
			if (match) return match;
		}
		throw new MarketplaceError('That artifact is no longer listed. Rescan the marketplace.');
	}

	/** Reuse the publish project or create it in the publish namespace. Retries never duplicate it. */
	async function ensureProject(input: {
		existing?: number;
		name: string;
		projectName?: string;
		slug: string;
		description: string;
		visibility: 'internal' | 'private';
	}): Promise<ForgeProject & { created: boolean }> {
		const { configured } = await requireSource();
		if (input.existing) {
			const value = project(await api<GitLabProject>(`/projects/${input.existing}`));
			if (!value.path.startsWith(`${configured.publishTo}/`)) {
				throw new MarketplaceError(
					'This app was published outside the current Publish to namespace.'
				);
			}
			return { ...value, created: false };
		}
		const slug = publishProjectPath(input.name, input.slug);
		const path = `${configured.publishTo}/${slug}`;
		const found = await api<GitLabProject>(`/projects/${encodeURIComponent(path)}`).catch(
			(cause) => {
				if (missing(cause)) return undefined;
				throw cause;
			}
		);
		if (found) {
			const value = project(found);
			// GitLab keeps old paths of renamed projects as redirects to the new project.
			if (value.path.toLowerCase() !== path.toLowerCase()) {
				throw new MarketplaceError(
					`${path} is an old path of ${value.path}. Choose another project path, for example ${slug}-app.`
				);
			}
			// An empty project is the result of an earlier attempt whose push failed: reuse it.
			if (!value.empty) {
				throw new MarketplaceError(`${path} already exists. Choose another project path.`);
			}
			return { ...value, created: false };
		}
		const owner = await api<{ id: number }>(
			`/namespaces/${encodeURIComponent(configured.publishTo)}`
		);
		const requestedName = input.projectName?.trim();
		const name = gitLabProjectName(requestedName || input.name, slug);
		const create = (projectName: string) =>
			api<GitLabProject>('/projects', {
				method: 'POST',
				body: {
					name: projectName,
					path: slug,
					namespace_id: owner.id,
					visibility: input.visibility,
					description: input.description
				}
			});
		const created = await create(name).catch(async (cause) => {
			if (!(cause instanceof ProjectNameConflict)) throw cause;
			const guidance =
				'Choose a different GitLab project name. The artifact title and project path can stay the same.';
			if (requestedName)
				throw new MarketplaceError(`This GitLab project name is already taken. ${guidance}`);
			// GitLab requires unique display names as well as paths. Disambiguate the name only.
			const suffix = ` - ${slug}`;
			const alternate = `${gitLabProjectName(name, slug, 255 - suffix.length)}${suffix}`;
			try {
				return await create(alternate);
			} catch (retryCause) {
				if (!(retryCause instanceof ProjectNameConflict)) throw retryCause;
				throw new MarketplaceError(`Both GitLab project names are taken. ${guidance}`);
			}
		});
		return { ...project(created), empty: true, created: true };
	}

	/** Read a Page from the exact listed revision, without rendering or executing it. */
	async function pageContent(projectId: number) {
		const listed = await find(projectId);
		if (listed.kind !== 'page' || !/^[a-f0-9]{40}$/.test(listed.commit))
			throw new MarketplaceError('Choose a listed Page.');
		const file = await api<{ content?: string; size?: number }>(
			`/projects/${projectId}/repository/files/index.html?ref=${encodeURIComponent(listed.commit)}`
		);
		const limit = 2 * 1024 * 1024;
		if (
			!file.content ||
			!Number.isSafeInteger(file.size) ||
			file.size! > limit ||
			file.content.length > Math.ceil((limit * 4) / 3) + 8
		)
			throw new MarketplaceError('The Page is missing or too large.');
		const content = Buffer.from(file.content, 'base64');
		if (content.length > limit || content.length !== file.size)
			throw new MarketplaceError('The Page is missing or too large.');
		return { listed, html: content.toString('utf8') };
	}

	/** Read the PNG at a listed commit; never fetch a repository-supplied URL. */
	async function preview(projectId: number) {
		const listed = await find(projectId);
		if (!/^[a-f0-9]{40}$/.test(listed.commit)) return defaultPreview();
		const cached = join(root, 'previews', `${projectId}-${listed.commit}.png`);
		const saved = await readFile(cached).catch(() => undefined);
		if (saved && validPreview(saved)) return saved;
		const file = await api<{ content?: string; size?: number }>(
			`/projects/${projectId}/repository/files/preview.png?ref=${encodeURIComponent(listed.commit)}`
		).catch(() => undefined);
		let image: Buffer | undefined;
		if (
			file?.content &&
			Number.isSafeInteger(file.size) &&
			file.size! <= PREVIEW_LIMIT &&
			file.content.length <= Math.ceil((PREVIEW_LIMIT * 4) / 3) + 8
		) {
			const decoded = Buffer.from(file.content, 'base64');
			if (validPreview(decoded)) image = decoded;
		}
		image ??= await defaultPreview();
		// A commit never changes, so its image is cached for good, including the fallback.
		await mkdir(join(root, 'previews'), { recursive: true, mode: 0o700 });
		await writeFile(cached, image, { mode: 0o600 }).catch(() => {});
		return image;
	}

	/** Return the tag that already names this commit, or the next free version tag. */
	async function versionFor(projectId: number, commit: string) {
		const tags = await api<GitLabTag[]>(
			`/projects/${projectId}/repository/tags?per_page=100&search=%5Ev`
		);
		const same = tags.find((tag) => TAG.test(tag.name) && tag.commit?.id === commit);
		if (same) return { tag: same.name, pushed: true };
		const latest = latestVersionTag(tags);
		const next = latest ? Number(TAG.exec(latest.name)?.[1]) + 1 : 1;
		return { tag: `v${next}`, pushed: false };
	}

	/** Set the description and add the discovery topic, keeping the other topics. */
	async function listProject(projectId: number, description: string) {
		const { configured } = await requireSource();
		const current = await api<GitLabProject>(`/projects/${projectId}`);
		const topics = [...new Set([...(current.topics ?? []), configured.topic])];
		await api(`/projects/${projectId}`, { method: 'PUT', body: { description, topics } });
		await forget();
	}

	/** Verify that a forge-provided HTTPS Git URL belongs to the configured project and host. */
	async function checkedRemote(remote: string, path: string) {
		const { configured } = await requireSource();
		let value: URL;
		try {
			value = new URL(remote);
		} catch {
			throw new MarketplaceError('GitLab returned an invalid project URL.');
		}
		if (
			value.protocol !== 'https:' ||
			value.hostname !== configured.host ||
			value.port ||
			value.username ||
			value.password ||
			value.search ||
			value.hash ||
			value.pathname !== `/${path}.git`
		)
			throw new MarketplaceError('GitLab returned an unexpected project URL.');
		return value.href;
	}

	/** Fork a listed project into the publish namespace and keep the fork unlisted until published. */
	async function fork(projectId: number, slugValue: string) {
		const { configured } = await requireSource();
		const listed = await find(projectId);
		const slug = projectSlug(slugValue);
		const path = `${configured.publishTo}/${slug}`;
		let value = await api<GitLabProject>(`/projects/${encodeURIComponent(path)}`).catch((cause) => {
			if (missing(cause)) return undefined;
			throw cause;
		});
		if (value && value.forked_from_project?.id !== projectId)
			throw new MarketplaceError(`${path} already exists and is not this artifact's fork.`);
		value ??= await api<GitLabProject>(`/projects/${projectId}/fork`, {
			method: 'POST',
			body: { namespace_path: configured.publishTo, path: slug, name: listed.name }
		});
		for (let attempt = 0; value.import_status && value.import_status !== 'finished'; attempt++) {
			if (value.import_status === 'none') break;
			if (value.import_status === 'failed' || attempt >= 30) {
				throw new MarketplaceError('GitLab did not finish the fork. Try again later.');
			}
			await new Promise((resolve) => setTimeout(resolve, 1000));
			value = await api<GitLabProject>(`/projects/${value.id}`);
		}
		// A fork copies topics. Remove the discovery topic so the fork is listed only once published.
		const topics = (value.topics ?? []).filter((topic) => topic !== configured.topic);
		if (topics.length !== (value.topics ?? []).length) {
			await api(`/projects/${value.id}`, { method: 'PUT', body: { topics } });
		}
		await forget();
		return { fork: { ...project(value), forkOf: projectId }, listed };
	}

	/**
	 * Return Git configuration environment that sends the token only to the configured host over
	 * HTTPS. Environment variables keep the token out of the process argument list.
	 */
	async function gitEnv(remote: string): Promise<Record<string, string>> {
		const [configured, secret] = await Promise.all([source(), token()]);
		if (!configured || !secret) return {};
		let url: URL;
		try {
			url = new URL(remote);
		} catch {
			return {};
		}
		if (url.protocol !== 'https:' || url.hostname !== configured.host || url.port) return {};
		const basic = Buffer.from(`oauth2:${secret}`).toString('base64');
		return {
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: `http.https://${configured.host}/.extraHeader`,
			GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`
		};
	}

	return {
		status,
		configure,
		list,
		find,
		pageContent,
		checkedRemote,
		preview,
		ensureProject,
		versionFor,
		listProject,
		fork,
		gitEnv
	};
}

export const marketplace = createMarketplace();
