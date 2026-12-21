/**
 * Artifact marketplace on a Git forge. Listings are web app repositories under one configured
 * namespace that carry the discovery topic and a valid manifest at a version tag. DevHarbour
 * publishes to one configured namespace and remixes by forking into it. Only GitLab is supported.
 * The owner signs in with GitLab OAuth, or saves a personal access token as a fallback. The OAuth
 * grant and the token stay in private files; reads report only the sign-in method and account.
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
import {
	authorizeUrl,
	createFlows,
	OAuthError,
	parseClientId,
	parseGrant,
	pkcePair,
	tokenRequest,
	type OAuthGrant
} from './marketplaceOAuth.js';

const LEGACY_SOURCE_TOPIC = 'devharbour-artifact-source';
export const DEFAULT_TOPIC = 'devharbour-artifact';
const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const SEGMENT = '[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,98}[A-Za-z0-9_])?';
const NAMESPACE = new RegExp(`^${SEGMENT}(?:/${SEGMENT}){0,19}$`);
const TOPIC = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/;
const MARKER = /^marketplace\/(v[1-9][0-9]{0,8})$/;
const TAG = /^v([1-9][0-9]{0,8})$/;
const MAX_TOKEN = 1024;
const MAX_GRANT = 16_384;
/** Refresh an OAuth access token this long before it expires, so a Git push does not race it. */
const REFRESH_MARGIN = 5 * 60_000;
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
	/** Application ID of the GitLab OAuth application. Not a secret. */
	oauthClientId?: string;
}

/** How DevHarbour signs in to GitLab. OAuth wins when both are present. */
export type MarketplaceAuth = { method: 'oauth'; account: string } | { method: 'token' };

export interface MarketplaceStatus {
	source?: MarketplaceSource;
	/** True when DevHarbour has a credential for the source: an OAuth grant or a token. */
	hasToken: boolean;
	auth?: MarketplaceAuth;
}

/** Result of the OAuth callback, used as the query value of the return page. */
export type OAuthOutcome = 'connected' | 'denied' | 'expired' | 'failed';

/** One installable repository at its newest version tag. */
/** One verified Marketplace version: the version tag and its marker point to one commit. */
export interface MarketplaceVersion {
	tag: string;
	commit: string;
	updated: string;
}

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
	/** Every verified version, newest first. The listing fields describe the first. */
	versions?: MarketplaceVersion[];
}

/** Most versions offered for one project. */
const VERSION_LIMIT = 20;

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
	defaultBranch?: string;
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
	default_branch?: string;
	topics?: string[];
	import_status?: string;
	permissions?: {
		project_access?: { access_level?: number } | null;
		group_access?: { access_level?: number } | null;
	};
	forked_from_project?: { id: number } | null;
}

interface GitLabTag {
	message?: string | null;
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
	if (topic === LEGACY_SOURCE_TOPIC)
		throw new MarketplaceError('The source topic cannot be used to list releases.');
	if (!TOPIC.test(topic)) {
		throw new MarketplaceError('Use a topic of lowercase letters, digits and hyphens.');
	}
	let oauthClientId: string | undefined;
	try {
		oauthClientId = parseClientId(input.oauthClientId);
	} catch (cause) {
		throw new MarketplaceError((cause as Error).message);
	}
	return {
		provider: 'gitlab',
		host,
		browseRoot,
		publishTo,
		topic,
		...(oauthClientId ? { oauthClientId } : {})
	};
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
		defaultBranch: value.default_branch,
		forkOf: value.forked_from_project?.id
	};
}

/** Create a marketplace bound to one state directory and one fetch implementation. */
export function createMarketplace(
	root = defaultRoot,
	fetcher: typeof fetch = fetch,
	now: () => number = Date.now
) {
	let cache: { key: string; at: number; result: MarketplaceListResult } | undefined;
	const flows = createFlows(now);
	// One refresh at a time: GitLab rotates the refresh token, so a second refresh would fail.
	let refreshing: Promise<OAuthGrant> | undefined;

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

	/** Read a private state file without following links. Refuse files that others can read. */
	async function privateFile(name: string, limit: number): Promise<string | undefined> {
		const file = await open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(
			() => undefined
		);
		if (!file) return undefined;
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.mode & 0o077 || stat.size > limit) return undefined;
			return (await file.readFile('utf8')).trim() || undefined;
		} finally {
			await file.close();
		}
	}

	/** Read the personal access token. */
	const token = () => privateFile('token', MAX_TOKEN);

	/** Read the OAuth grant when it belongs to the configured host and application. */
	async function grant(configured?: MarketplaceSource): Promise<OAuthGrant | undefined> {
		const text = await privateFile('oauth.json', MAX_GRANT);
		const value = text ? parseGrant(text) : undefined;
		if (!value || !configured) return undefined;
		if (value.host !== configured.host || value.clientId !== configured.oauthClientId) {
			return undefined;
		}
		return value;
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

	/** Report the source and the sign-in method. Never return a token. Makes no network call. */
	async function status(): Promise<MarketplaceStatus> {
		const configured = await source();
		const [oauth, secret] = await Promise.all([grant(configured), token()]);
		const auth: MarketplaceAuth | undefined = oauth
			? { method: 'oauth', account: oauth.account }
			: secret
				? { method: 'token' }
				: undefined;
		return { source: configured, hasToken: Boolean(auth), ...(auth ? { auth } : {}) };
	}

	/**
	 * Save the source. An empty token keeps the saved one. A new host or application ID ends the
	 * OAuth grant, because the grant belongs to one application on one host.
	 */
	async function configure(input: Record<string, unknown>, newToken?: string) {
		const parsed = parseMarketplaceSource(input);
		const value = newToken?.trim();
		if (value && (value.length > MAX_TOKEN || /\s/.test(value))) {
			throw new MarketplaceError('The token must be one line of up to 1024 characters.');
		}
		const previous = await source();
		const kept = await grant(previous);
		await write('source.json', JSON.stringify(parsed));
		if (value) await write('token', value);
		if (kept && (kept.host !== parsed.host || kept.clientId !== parsed.oauthClientId)) {
			await rm(join(root, 'oauth.json'), { force: true });
		}
		await forget();
		return parsed;
	}

	/** Return a valid access token, refreshing the grant when it expires soon. */
	async function fresh(value: OAuthGrant): Promise<OAuthGrant> {
		if (value.expiresAt - REFRESH_MARGIN > now()) return value;
		refreshing ??= (async () => {
			try {
				const next = await tokenRequest(
					fetcher,
					value.host,
					{
						client_id: value.clientId,
						refresh_token: value.refreshToken,
						grant_type: 'refresh_token',
						redirect_uri: value.redirectUri,
						code_verifier: value.codeVerifier
					},
					now
				);
				const updated = { ...value, ...next };
				await write('oauth.json', JSON.stringify(updated));
				return updated;
			} catch (cause) {
				if (cause instanceof OAuthError && cause.grant) {
					// The grant is gone at GitLab. Remove it so the UI asks the owner to connect again.
					await rm(join(root, 'oauth.json'), { force: true });
				}
				throw new MarketplaceError(
					cause instanceof OAuthError ? cause.message : 'Could not refresh the GitLab sign-in.'
				);
			} finally {
				refreshing = undefined;
			}
		})();
		return refreshing;
	}

	/** Return the credential to send: a fresh OAuth access token, else the saved token. */
	async function credential(configured: MarketplaceSource) {
		const oauth = await grant(configured);
		if (oauth) return { method: 'oauth' as const, secret: (await fresh(oauth)).accessToken };
		const secret = await token();
		return secret ? { method: 'token' as const, secret } : undefined;
	}

	/** Return the configured source and credential, or explain what is missing. */
	async function requireSource() {
		const configured = await source();
		if (!configured) throw new MarketplaceError('Set up the marketplace source first.');
		const auth = await credential(configured);
		if (!auth) {
			throw new MarketplaceError('Connect to GitLab in the marketplace source first.');
		}
		return { configured, auth };
	}

	/** Call the GitLab REST API. Redirects are refused so the token never leaves the host. */
	async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
		const { configured, auth } = await requireSource();
		const method = init.method ?? 'GET';
		// GitLab takes OAuth tokens as Bearer and personal access tokens in PRIVATE-TOKEN.
		const credentialHeader: Record<string, string> =
			auth.method === 'oauth'
				? { authorization: `Bearer ${auth.secret}` }
				: { 'PRIVATE-TOKEN': auth.secret };
		let url = `https://${configured.host}/api/v4${path}`;
		let response: Response | undefined;
		// Follow only redirects that stay on the configured host and API, so the token never leaves it.
		for (let hop = 0; hop < 4; hop++) {
			response = await fetcher(url, {
				method,
				redirect: 'manual',
				signal: AbortSignal.timeout(20_000),
				headers: {
					...credentialHeader,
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
		const oauth = auth.method === 'oauth';
		if (response.status === 401) {
			throw new MarketplaceError(
				oauth
					? 'GitLab rejected the sign-in. Connect to GitLab again.'
					: 'GitLab rejected the access token.'
			);
		}
		if (response.status === 403) {
			throw new MarketplaceError(
				oauth
					? 'Your GitLab account lacks permission for this action.'
					: 'The access token lacks permission for this action.'
			);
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
		return (
			response.status === 204 || init.method === 'HEAD' ? undefined : await response.json()
		) as T;
	}

	/** Return true for the not-found error of the API helper. */
	const missing = (cause: unknown) =>
		cause instanceof MarketplaceError && cause.message.startsWith('GitLab did not find');

	/** Read a tag by exact name. The caller decides whether absence is expected. */
	async function tagAt(id: number, name: string) {
		return api<GitLabTag>(`/projects/${id}/repository/tags/${encodeURIComponent(name)}`).catch(
			(cause) => {
				if (missing(cause)) return undefined;
				throw cause;
			}
		);
	}

	/** Verify the exact installed release against GitLab, not the Marketplace cache. */
	async function isPublishedVersion(project: ForgeProject, tag: string, commit: string) {
		if (!/^v[1-9][0-9]{0,8}$/.test(tag) || !/^[a-f0-9]{40}$/.test(commit)) return false;
		const [version, marker] = await Promise.all([
			tagAt(project.id, tag),
			tagAt(project.id, `marketplace/${tag}`)
		]);
		const message = marker?.message?.trim();
		const expected = `DevHarbour project ${project.id}`;
		return (
			version?.commit?.id === commit &&
			marker?.commit?.id === commit &&
			(!(project.forkOf || message?.startsWith('DevHarbour project ')) || message === expected)
		);
	}

	/** Create an immutable tag, or recover if a retry already created it at the same commit. */
	async function writeTag(id: number, name: string, commit: string, message?: string) {
		const matches = (tag?: GitLabTag) =>
			tag?.commit?.id === commit && (!message || tag.message?.trim() === message);
		const existing = await tagAt(id, name);
		if (matches(existing)) return;
		if (existing)
			throw new MarketplaceError(
				`${name} already exists and is not this release. No tag was moved.`
			);
		try {
			await api(`/projects/${id}/repository/tags`, {
				method: 'POST',
				body: { tag_name: name, ref: commit, ...(message ? { message } : {}) }
			});
		} catch (cause) {
			if (!matches(await tagAt(id, name))) throw cause;
		}
	}

	/** Tag a backed-up commit without listing it. */
	/** Return the open merge request of a branch into the default branch. Open one if none exists. */
	async function mergeRequest(id: number, source: string, target: string, title: string) {
		const query = new URLSearchParams({
			state: 'opened',
			source_branch: source,
			target_branch: target
		});
		const open = await api<{ web_url?: string }[]>(`/projects/${id}/merge_requests?${query}`);
		const found =
			(Array.isArray(open) ? open[0] : undefined) ??
			(await api<{ web_url?: string }>(`/projects/${id}/merge_requests`, {
				method: 'POST',
				body: { source_branch: source, target_branch: target, title }
			}));
		const { configured } = await requireSource();
		const link = URL.parse(found?.web_url ?? '');
		if (link?.protocol !== 'https:' || link.hostname !== configured.host)
			throw new MarketplaceError('GitLab returned an invalid merge request link.');
		return link.href;
	}

	async function saveVersion(id: number, commit: string, fork = false) {
		const { tag } = await versionFor(id, commit, fork);
		if (!TAG.test(tag)) throw new MarketplaceError('No more version numbers are available.');
		await writeTag(id, tag, commit);
		return tag;
	}

	/** Mark one existing version as published. A fork cannot inherit another project's publication. */
	async function publishVersion(id: number, name: string, commit: string, description: string) {
		if (!TAG.test(name) || (await tagAt(id, name))?.commit?.id !== commit) {
			throw new MarketplaceError(
				'The saved version tag is missing or no longer matches its commit.'
			);
		}
		await writeTag(id, `marketplace/${name}`, commit, `DevHarbour project ${id}`);
		await listProject(id, description);
	}

	/** Read the newest version tag and manifest of one project. Invalid projects are skipped. */
	async function listing(value: GitLabProject, configured: MarketplaceSource) {
		const id = value.id;
		const markers = await api<GitLabTag[]>(
			`/projects/${id}/repository/tags?per_page=100&order_by=version&sort=desc&search=%5Emarketplace%2F`
		).catch(() => []);
		const candidates = markers
			.flatMap((marker) => {
				const name = MARKER.exec(marker.name)?.[1];
				const markerMessage = marker.message?.trim();
				if (
					!name ||
					!marker.commit?.id ||
					((value.forked_from_project || markerMessage?.startsWith('DevHarbour project ')) &&
						markerMessage !== `DevHarbour project ${id}`)
				)
					return [];
				return [{ ...marker, name }];
			})
			.sort((a, b) => Number(b.name.slice(1)) - Number(a.name.slice(1)));
		// A version is offered only when its version tag and its marker point to the same commit.
		const verified: GitLabTag[] = [];
		for (const marker of candidates.slice(0, VERSION_LIMIT)) {
			const version = await tagAt(id, marker.name).catch(() => undefined);
			if (
				version?.commit?.id &&
				version.commit.id === marker.commit?.id &&
				/^[a-f0-9]{40}$/.test(version.commit.id)
			)
				verified.push(version);
		}
		const tag = verified[0];
		if (!tag?.commit?.id) return undefined;
		const file = await api<{ content?: string }>(
			`/projects/${id}/repository/files/devharbour.app.json?ref=${encodeURIComponent(tag.commit.id)}`
		).catch(() => undefined);
		let manifest: { kind: 'webapp' | 'page'; description?: string; needs?: AppNeed[] };
		try {
			if (file?.content)
				manifest = parseAppManifest(Buffer.from(file.content, 'base64').toString('utf8'));
			else {
				const page = await api<{ content?: string }>(
					`/projects/${id}/repository/files/devharbour.page.json?ref=${encodeURIComponent(tag.commit.id)}`
				).catch(() => undefined);
				if (page?.content)
					manifest = parsePageManifest(Buffer.from(page.content, 'base64').toString('utf8'));
				else {
					await api(`/projects/${id}/repository/files/index.html?ref=${tag.commit.id}`, {
						method: 'HEAD'
					});
					manifest = { kind: 'page' };
				}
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
			needs: manifest.needs ?? [],
			versions: verified.flatMap((version) =>
				version.commit?.id
					? [
							{
								tag: version.name,
								commit: version.commit.id,
								updated: version.commit.committed_date ?? ''
							}
						]
					: []
			)
		};
		return result;
	}

	/** List every readable project with the topic below the browse root, grouped as families. */
	async function list(refresh = false): Promise<MarketplaceListResult> {
		const { configured } = await requireSource();
		// Version 2 adds the list of verified versions; an older cache is scanned again.
		const key = JSON.stringify({ configured, tagProtocol: 2 });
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
		const listings = (
			await limited(projects, 6, (value) =>
				value.topics?.includes(LEGACY_SOURCE_TOPIC)
					? Promise.resolve(undefined)
					: listing(value, configured)
			)
		).filter((value): value is MarketplaceListing => Boolean(value));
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
	async function find(projectId: number, tag?: string) {
		const { families } = await list();
		for (const family of families) {
			const match = family.variants.find((variant) => variant.projectId === projectId);
			if (!match) continue;
			if (!tag || tag === match.tag) return match;
			// Install only a version the last scan verified. The listing fields then describe it.
			const version = match.versions?.find((entry) => entry.tag === tag);
			if (!version)
				throw new MarketplaceError('That version is not listed. Rescan the marketplace.');
			return { ...match, ...version };
		}
		throw new MarketplaceError('That artifact is no longer listed. Rescan the marketplace.');
	}

	/** Reuse the publish project or create it in the publish namespace. Retries never duplicate it. */
	async function ensureProject(input: {
		existing?: number;
		source?: boolean;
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
			if (!input.source && found.topics?.includes(LEGACY_SOURCE_TOPIC))
				throw new MarketplaceError(
					`${path} is a source repo. Choose another release project path.`
				);
			// GitLab keeps old paths of renamed projects as redirects to the new project.
			if (value.path.toLowerCase() !== path.toLowerCase()) {
				throw new MarketplaceError(
					`${path} is an old path of ${value.path}. Choose another project path, for example ${slug}-app.`
				);
			}
			// An empty project is the result of an earlier attempt whose push failed: reuse it.
			if (!value.empty || input.source) {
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
					description: input.description,
					...(input.source ? { topics: [configured.topic] } : {})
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

	/** Report only positive evidence of contributor access on the configured GitLab host. */
	async function canContribute(projectId: number, host: string) {
		try {
			const { configured } = await requireSource();
			if (configured.host !== host || !Number.isSafeInteger(projectId) || projectId < 1)
				return false;
			const { id, permissions } = await api<GitLabProject>(`/projects/${projectId}`);
			return (
				id === projectId &&
				Math.max(
					permissions?.project_access?.access_level ?? 0,
					permissions?.group_access?.access_level ?? 0
				) >= 30
			);
		} catch {
			return false;
		}
	}

	/** Resolve a previously allocated source project without silently switching host or path. */
	async function sourceProject(link: {
		projectId: number;
		path: string;
		host: string;
		forkOf?: number;
	}) {
		const { configured } = await requireSource();
		if (configured.host !== link.host)
			throw new MarketplaceError('Reconnect to the original GitLab host before pushing.');
		const value = await api<GitLabProject>(`/projects/${link.projectId}`);
		if (
			value.path_with_namespace !== link.path ||
			!(link.forkOf
				? value.forked_from_project?.id === link.forkOf
				: (value.topics ?? []).some(
						(topic) => topic === LEGACY_SOURCE_TOPIC || topic === configured.topic
					))
		) {
			throw new MarketplaceError(
				'The source project path or topic changed in GitLab. Restore it before pushing.'
			);
		}
		return project(value);
	}

	/** Read a Page from the exact listed revision, without rendering or executing it. */
	async function pageContent(projectId: number, tag?: string) {
		const listed = await find(projectId, tag);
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
	async function preview(projectId: number, tag?: string) {
		const listed = await find(projectId, tag);
		if (!/^[a-f0-9]{40}$/.test(listed.commit)) return defaultPreview();
		const cached = join(root, 'previews', `verified-${projectId}-${listed.commit}.png`);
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
			if (decoded.length === file.size && validPreview(decoded)) image = decoded;
		}
		// Do not cache a fallback after a temporary GitLab or connection failure.
		if (!image) return defaultPreview();
		await mkdir(join(root, 'previews'), { recursive: true, mode: 0o700 });
		await writeFile(cached, image, { mode: 0o600 }).catch(() => {});
		return image;
	}

	/** Return the tag that already names this commit, or the next free version tag. */
	async function versionFor(projectId: number, commit: string, nextOnly = false) {
		const tags = await api<GitLabTag[]>(
			`/projects/${projectId}/repository/tags?per_page=100&order_by=version&sort=desc&search=%5Ev`
		);
		const same = tags.find((tag) => TAG.test(tag.name) && tag.commit?.id === commit);
		if (same && !nextOnly) return { tag: same.name, pushed: true };
		const latest = latestVersionTag(tags);
		const next = latest ? Number(TAG.exec(latest.name)?.[1]) + 1 : 1;
		return { tag: `v${next}`, pushed: false };
	}

	/** Set the description and add the discovery topic, keeping the other topics. */
	async function listProject(projectId: number, description: string) {
		const { configured } = await requireSource();
		const current = await api<GitLabProject>(`/projects/${projectId}`);
		const topics = [
			...new Set([
				...(current.topics ?? []).filter((topic) => topic !== LEGACY_SOURCE_TOPIC),
				configured.topic
			])
		];
		if (
			description !== current.description ||
			JSON.stringify(topics) !== JSON.stringify(current.topics ?? [])
		) {
			await api(`/projects/${projectId}`, { method: 'PUT', body: { description, topics } });
		}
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

	/** Fork a listed project and start a working branch at the displayed release. */
	async function fork(
		projectId: number,
		input: { slug: string; name: string; namespace: string; commit: string }
	) {
		const { configured } = await requireSource();
		const listed = await find(projectId);
		if (
			input.commit !== listed.commit ||
			!/^[a-f0-9]{40}$/.test(listed.commit) ||
			!TAG.test(listed.tag)
		)
			throw new MarketplaceError('The listed version changed. Reopen the artifact before forking.');
		const destination = namespace(input.namespace || configured.publishTo, 'Fork namespace');
		if (
			destination !== configured.browseRoot &&
			!destination.startsWith(`${configured.browseRoot}/`)
		)
			throw new MarketplaceError(
				'Choose a fork namespace inside Browse from so it can be listed later.'
			);
		const slug = projectSlug(input.slug);
		const name = input.name.trim();
		if (!name || name.length > 80)
			throw new MarketplaceError('Use a fork name of 1 to 80 characters.');
		const path = `${destination}/${slug}`;
		const existing = await api<GitLabProject>(`/projects/${encodeURIComponent(path)}`).catch(
			(cause) => {
				if (missing(cause)) return undefined;
				throw cause;
			}
		);
		if (existing)
			throw new MarketplaceError(
				`${path} already exists. Open it in GitLab or choose another destination.`
			);
		let value = await api<GitLabProject>(`/projects/${projectId}/fork`, {
			method: 'POST',
			body: { namespace_path: destination, path: slug, name, mr_default_target_self: false }
		}).catch((cause) => {
			if (cause instanceof MarketplaceError && cause.message.includes('HTTP 409')) {
				throw new MarketplaceError(
					'GitLab reported a fork conflict. Check for an existing fork or choose another namespace.'
				);
			}
			throw cause;
		});
		for (let attempt = 0; value.import_status && value.import_status !== 'finished'; attempt++) {
			if (value.import_status === 'none') break;
			if (value.import_status === 'failed' || attempt >= 30) {
				throw new MarketplaceError(`GitLab did not finish ${path}. Check the fork in GitLab.`);
			}
			await new Promise((resolve) => setTimeout(resolve, 1000));
			value = await api<GitLabProject>(`/projects/${value.id}`);
		}
		// Fork creation responses can omit relationship details; verify the project before writing a branch.
		if (!value.forked_from_project) value = await api<GitLabProject>(`/projects/${value.id}`);
		if (
			value.id === projectId ||
			value.path_with_namespace !== path ||
			value.forked_from_project?.id !== projectId
		)
			throw new MarketplaceError(`GitLab did not confirm ${path} as a fork of this artifact.`);
		// Leave GitLab's copied default branch and tags untouched. The fork can publish its own markers later.
		const branch = `devharbour/${listed.tag}-${listed.commit.slice(0, 12)}`;
		const created = await api<{ commit?: { id?: string } }>(
			`/projects/${value.id}/repository/branches`,
			{ method: 'POST', body: { branch, ref: listed.commit } }
		).catch((cause: unknown) => {
			throw new MarketplaceError(
				`GitLab created ${path} but could not create its working branch. ${cause instanceof MarketplaceError ? cause.message : ''}`.trim()
			);
		});
		if (created.commit?.id !== listed.commit)
			throw new MarketplaceError(
				`The working branch in ${path} does not match the published version.`
			);
		return { fork: project(value), listed, branch, name };
	}

	/**
	 * Return Git configuration environment that sends the credential only to the configured host
	 * over HTTPS. Environment variables keep it out of the process argument list. GitLab accepts
	 * OAuth access tokens and personal access tokens with the oauth2 user name.
	 */
	async function gitEnv(remote: string): Promise<Record<string, string>> {
		const configured = await source();
		if (!configured) return {};
		let url: URL;
		try {
			url = new URL(remote);
		} catch {
			return {};
		}
		if (url.protocol !== 'https:' || url.hostname !== configured.host || url.port) return {};
		const auth = await credential(configured);
		if (!auth) return {};
		const basic = Buffer.from(`oauth2:${auth.secret}`).toString('base64');
		return {
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: `http.https://${configured.host}/.extraHeader`,
			GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`
		};
	}

	/**
	 * Start a GitLab sign-in. Return the authorization URL for the browser. The PKCE verifier and
	 * the state stay on the server.
	 */
	async function beginOAuth(redirectUri: string): Promise<string> {
		const configured = await source();
		if (!configured) throw new MarketplaceError('Set up the marketplace source first.');
		if (!configured.oauthClientId) {
			throw new MarketplaceError('Add the application ID of your GitLab OAuth application.');
		}
		const { verifier, challenge } = pkcePair();
		const state = flows.start({
			host: configured.host,
			clientId: configured.oauthClientId,
			redirectUri,
			verifier
		});
		return authorizeUrl({
			host: configured.host,
			clientId: configured.oauthClientId,
			redirectUri,
			state,
			challenge
		});
	}

	/**
	 * Finish a GitLab sign-in from the callback query. Only a state that this process issued, for
	 * the source that is still configured, is accepted. Errors are logged without secrets.
	 */
	async function completeOAuth(input: {
		state: string;
		code: string;
		error: string;
	}): Promise<OAuthOutcome> {
		const flow = input.state ? flows.take(input.state) : undefined;
		if (!flow) return 'expired';
		if (input.error) return input.error === 'access_denied' ? 'denied' : 'failed';
		const configured = await source();
		if (
			!input.code ||
			!configured ||
			configured.host !== flow.host ||
			configured.oauthClientId !== flow.clientId
		) {
			return 'expired';
		}
		try {
			const issued = await tokenRequest(
				fetcher,
				flow.host,
				{
					client_id: flow.clientId,
					code: input.code,
					grant_type: 'authorization_code',
					redirect_uri: flow.redirectUri,
					code_verifier: flow.verifier
				},
				now
			);
			// Read the account name with the new token. It is the only identity DevHarbour shows.
			const response = await fetcher(`https://${flow.host}/api/v4/user`, {
				redirect: 'manual',
				signal: AbortSignal.timeout(20_000),
				headers: { authorization: `Bearer ${issued.accessToken}`, accept: 'application/json' }
			});
			if (!response.ok)
				throw new OAuthError(`GitLab did not return the account (${response.status}).`);
			const user = (await response.json()) as { username?: unknown };
			if (typeof user.username !== 'string' || !user.username) {
				throw new OAuthError('GitLab did not return the account name.');
			}
			const value: OAuthGrant = {
				host: flow.host,
				clientId: flow.clientId,
				redirectUri: flow.redirectUri,
				codeVerifier: flow.verifier,
				account: user.username,
				...issued
			};
			await write('oauth.json', JSON.stringify(value));
			await forget();
			return 'connected';
		} catch (cause) {
			const reason = cause instanceof OAuthError ? cause.message : 'unexpected error';
			console.error(`[marketplace] GitLab sign-in failed: ${reason}`);
			return 'failed';
		}
	}

	/** End the GitLab sign-in: remove the grant and ask GitLab to revoke the token. */
	async function disconnect() {
		const text = await privateFile('oauth.json', MAX_GRANT);
		const value = text ? parseGrant(text) : undefined;
		await rm(join(root, 'oauth.json'), { force: true });
		await forget();
		if (!value) return;
		// Best effort: the grant is already gone here even when GitLab cannot be reached.
		await fetcher(`https://${value.host}/oauth/revoke`, {
			method: 'POST',
			redirect: 'manual',
			signal: AbortSignal.timeout(10_000),
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ client_id: value.clientId, token: value.accessToken }).toString()
		}).catch(() => undefined);
	}

	return {
		status,
		configure,
		beginOAuth,
		completeOAuth,
		disconnect,
		list,
		find,
		pageContent,
		checkedRemote,
		preview,
		ensureProject,
		sourceProject,
		isPublishedVersion,
		canContribute,
		versionFor,
		saveVersion,
		mergeRequest,
		publishVersion,
		listProject,
		fork,
		gitEnv
	};
}

export const marketplace = createMarketplace();
