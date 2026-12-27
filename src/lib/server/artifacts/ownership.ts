/**
 * Decide whether the operator can edit an artifact.
 *
 * Local artifacts and artifacts linked to a source project are editable. An install from the
 * Marketplace is editable only when GitLab confirms contributor access to its origin project on
 * the configured host. Every other install stays read-only until the operator forks it.
 */
import { marketplace } from './marketplace.js';

/** The listed GitLab project that an artifact was installed from. */
export interface ArtifactOrigin {
	projectId: number;
	path: string;
	webUrl: string;
}

/** The fields of a Page or web app that decide editability. */
export interface EditableArtifact {
	origin?: ArtifactOrigin;
	sourceLink?: unknown;
	source?: unknown;
}

const ACCESS_TTL_MS = 60_000;
const access = new Map<string, { at: number; value: boolean }>();

/** Report positive contributor access to an origin project. Cache the answer for one minute. */
export async function ownsOrigin(origin?: ArtifactOrigin, now = Date.now()) {
	if (!origin || !Number.isSafeInteger(origin.projectId)) return false;
	const status = await marketplace.status().catch(() => undefined);
	const host = URL.parse(origin.webUrl)?.hostname;
	if (!status?.source || !status.hasToken || host !== status.source.host) return false;
	const key = `${host}/${origin.projectId}`;
	const cached = access.get(key);
	if (cached && now - cached.at < ACCESS_TTL_MS) return cached.value;
	const value = await marketplace.canContribute(origin.projectId, host);
	access.set(key, { at: now, value });
	return value;
}

/** Return true when the operator can change this artifact without a fork. */
export async function artifactEditable(item: EditableArtifact, kind: 'page' | 'webapp') {
	if (item.sourceLink) return true;
	// A Page source is a local capture ID. A web app source is a Git import.
	const installed = Boolean(item.origin) || (kind === 'webapp' && Boolean(item.source));
	if (!installed) return true;
	return ownsOrigin(item.origin);
}

/** Throw the read-only message when the operator cannot change this artifact. */
export async function requireEditable(item: EditableArtifact, kind: 'page' | 'webapp') {
	if (await artifactEditable(item, kind)) return;
	const label = kind === 'page' ? 'Page' : 'web app';
	throw new Error(`This ${label} is installed read-only. Fork it to edit.`);
}

/** Clear cached access answers. Tests use this between cases. */
export function forgetOriginAccess() {
	access.clear();
}
