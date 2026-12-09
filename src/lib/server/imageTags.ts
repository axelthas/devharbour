/**
 * Published versions of the DevHarbour image, for the published image setting.
 *
 * The names come from the tag list of the fixed public registry repository, and the date
 * of each version from its image configuration. The registry gives an anonymous pull
 * token; no credential of the operator is sent. The result is cached for a short time.
 */
import type { GitRefEntry, RepoRefsResponse } from '$lib/types';

export const IMAGE_REGISTRY = 'ghcr.io';
export const IMAGE_PATH = 'axelthas/devharbour';
export const IMAGE_REPOSITORY = `${IMAGE_REGISTRY}/${IMAGE_PATH}`;
const CACHE_MS = 60_000;
const TIMEOUT_MS = 15_000;
/** Dates are read for at most this number of versions; the rest show without a date. */
const DATED_VERSIONS = 40;
/** A Docker tag: letters, digits, `_`, `.` and `-`, at most 128 characters. */
const SAFE_TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const MANIFEST_TYPES = [
	'application/vnd.oci.image.index.v1+json',
	'application/vnd.docker.distribution.manifest.list.v2+json',
	'application/vnd.oci.image.manifest.v1+json',
	'application/vnd.docker.distribution.manifest.v2+json'
].join(', ');

export interface ImageTags {
	repository: string;
	/** The versions, newest first. `sha` is the short digest of the image. */
	versions: GitRefEntry[];
	fetchedAt: number;
}

type Json = Record<string, unknown>;

let cached: ImageTags | undefined;
/** Creation date by manifest digest. A digest never changes, so this cache never expires. */
const createdByDigest = new Map<string, string>();

/**
 * Keep the version tags and put them in name order: `latest` first, then the highest version.
 * Signature and attestation tags (`sha256-...`) are not versions.
 */
export function orderTags(tags: unknown): string[] {
	if (!Array.isArray(tags)) return [];
	const names = tags.filter(
		(tag): tag is string =>
			typeof tag === 'string' && SAFE_TAG.test(tag) && !tag.startsWith('sha256-')
	);
	return [...new Set(names)].sort((a, b) =>
		a === 'latest' ? -1 : b === 'latest' ? 1 : b.localeCompare(a, undefined, { numeric: true })
	);
}

/**
 * Put versions in menu order: newest date first, versions without a date last.
 * `versions` arrives in name order, and the sort is stable, so `latest` stays before the
 * version that it points to.
 */
export function orderByDate(versions: GitRefEntry[]): GitRefEntry[] {
	return [...versions].sort((a, b) => {
		if (!a.date || !b.date) return a.date ? -1 : b.date ? 1 : 0;
		return Date.parse(b.date) - Date.parse(a.date);
	});
}

/** Read one JSON document from the registry with a time limit. */
async function read(
	url: string,
	token?: string,
	accept?: string
): Promise<{ body: Json; digest?: string }> {
	const response = await fetch(url, {
		headers: {
			...(token ? { Authorization: `Bearer ${token}` } : {}),
			...(accept ? { Accept: accept } : {})
		},
		signal: AbortSignal.timeout(TIMEOUT_MS)
	});
	if (!response.ok) throw new Error(`Registry answered ${response.status}`);
	return {
		body: (await response.json()) as Json,
		digest: response.headers.get('docker-content-digest') ?? undefined
	};
}

/** The digest of a descriptor object, when it has one. */
function digestOf(value: unknown): string | undefined {
	const digest = (value as Json | undefined)?.digest;
	return typeof digest === 'string' ? digest : undefined;
}

/**
 * Read the digest and the creation date of one version.
 * A multi-platform version is an index: its first real platform image holds the
 * configuration, and the configuration holds `created`.
 */
async function describeVersion(name: string, token: string): Promise<GitRefEntry> {
	const base = `https://${IMAGE_REGISTRY}/v2/${IMAGE_PATH}`;
	try {
		const top = await read(`${base}/manifests/${name}`, token, MANIFEST_TYPES);
		const sha = (top.digest ?? '').replace('sha256:', '').slice(0, 12);
		const known = top.digest ? createdByDigest.get(top.digest) : undefined;
		if (known) return { name, sha, date: known };
		let manifest = top.body;
		if (Array.isArray(manifest.manifests)) {
			const platform = (manifest.manifests as Json[]).find(
				(entry) => (entry.platform as Json | undefined)?.os !== 'unknown'
			);
			const digest = digestOf(platform);
			if (!digest) return { name, sha };
			manifest = (await read(`${base}/manifests/${digest}`, token, MANIFEST_TYPES)).body;
		}
		const config = digestOf(manifest.config);
		if (!config) return { name, sha };
		const created = (await read(`${base}/blobs/${config}`, token)).body.created;
		if (typeof created !== 'string' || Number.isNaN(Date.parse(created))) return { name, sha };
		const date = new Date(created).toISOString();
		if (top.digest) createdByDigest.set(top.digest, date);
		return { name, sha, date };
	} catch {
		// The version stays selectable without a date.
		return { name, sha: '' };
	}
}

/** Return the published versions, newest first. `refresh` skips the cache. */
export async function listImageTags(refresh = false, now = Date.now()): Promise<ImageTags> {
	if (!refresh && cached && now - cached.fetchedAt < CACHE_MS) return cached;
	const { token } = (
		await read(
			`https://${IMAGE_REGISTRY}/token?service=${IMAGE_REGISTRY}&scope=repository:${IMAGE_PATH}:pull`
		)
	).body;
	if (typeof token !== 'string' || !token) throw new Error('Registry gave no token');
	const list = await read(`https://${IMAGE_REGISTRY}/v2/${IMAGE_PATH}/tags/list?n=1000`, token);
	const names = orderTags(list.body.tags);
	const versions = await Promise.all(
		names.map((name, index) =>
			index < DATED_VERSIONS ? describeVersion(name, token) : { name, sha: '' }
		)
	);
	cached = { repository: IMAGE_REPOSITORY, versions: orderByDate(versions), fetchedAt: now };
	return cached;
}

/** The published versions in the response shape of the Git ref menu: one section of tags. */
export function imageTagsResponse(tags: ImageTags): RepoRefsResponse {
	return {
		branches: [],
		tags: tags.versions.map((version) => version.name),
		refs: {
			local: [],
			remote: [],
			tags: tags.versions,
			lastFetchedAt: new Date(tags.fetchedAt).toISOString()
		}
	};
}
