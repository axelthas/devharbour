/**
 * Published versions of the DevHarbour image, for the published image setting.
 *
 * The list comes from the tag list of the fixed public registry repository. The registry
 * gives an anonymous pull token; no credential of the operator is sent. The result is
 * cached for a short time.
 */
export const IMAGE_REGISTRY = 'ghcr.io';
export const IMAGE_PATH = 'axelthas/devharbour';
export const IMAGE_REPOSITORY = `${IMAGE_REGISTRY}/${IMAGE_PATH}`;
const CACHE_MS = 60_000;
const TIMEOUT_MS = 15_000;
/** A Docker tag: letters, digits, `_`, `.` and `-`, at most 128 characters. */
const SAFE_TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

export interface ImageTags {
	repository: string;
	tags: string[];
	fetchedAt: number;
}

let cached: ImageTags | undefined;

/**
 * Keep the version tags and put them in menu order: `latest` first, then the newest version.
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

/** Read one JSON document from the registry with a time limit. */
async function readJson(url: string, token?: string): Promise<Record<string, unknown>> {
	const response = await fetch(url, {
		headers: token ? { Authorization: `Bearer ${token}` } : {},
		signal: AbortSignal.timeout(TIMEOUT_MS)
	});
	if (!response.ok) throw new Error(`Registry answered ${response.status}`);
	return (await response.json()) as Record<string, unknown>;
}

/** Return the published versions. `refresh` skips the cache. */
export async function listImageTags(refresh = false, now = Date.now()): Promise<ImageTags> {
	if (!refresh && cached && now - cached.fetchedAt < CACHE_MS) return cached;
	const { token } = await readJson(
		`https://${IMAGE_REGISTRY}/token?service=${IMAGE_REGISTRY}&scope=repository:${IMAGE_PATH}:pull`
	);
	if (typeof token !== 'string' || !token) throw new Error('Registry gave no token');
	const list = await readJson(`https://${IMAGE_REGISTRY}/v2/${IMAGE_PATH}/tags/list?n=1000`, token);
	cached = { repository: IMAGE_REPOSITORY, tags: orderTags(list.tags), fetchedAt: now };
	return cached;
}
