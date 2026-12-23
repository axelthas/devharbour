/** Exact route GitLab navigates to after marketplace OAuth consent. */
export const MARKETPLACE_OAUTH_CALLBACK_PATH = '/api/artifacts/marketplace/oauth/callback';

/** Client-safe marketplace shapes and helpers. The server module returns these shapes. */

export interface MarketplaceNeedView {
	key: string;
	protocol: string;
	access: 'read' | 'read-write';
	optional?: boolean;
}

export interface MarketplaceListingView {
	kind?: 'webapp' | 'page';
	projectId: number;
	name: string;
	description?: string;
	path: string;
	owner: string;
	webUrl: string;
	tag: string;
	commit: string;
	updated: string;
	forkOf?: number;
	needs: MarketplaceNeedView[];
	/** Every verified version, newest first. Older caches do not have it. */
	versions?: { tag: string; commit: string; updated: string }[];
}

/** The Library fields that tell which Marketplace variant a copy installs. */
export interface LibraryCopyView {
	id: string;
	kind?: 'page';
	origin?: { projectId: number };
	marketplace?: { projectId: number };
	sourceLink?: { projectId: number };
}

/**
 * Return true when one Library copy is the install of a Marketplace variant.
 * A variant is one GitLab project: the original or a listed fork. The install holds the
 * repository of that project and runs any of its versions, so a version does not identify an
 * install. A fork of the variant is another project and therefore another variant.
 */
export function installsVariant(copy: LibraryCopyView, projectId: number): boolean {
	return (
		(copy.marketplace?.projectId ?? copy.origin?.projectId) === projectId ||
		copy.sourceLink?.projectId === projectId
	);
}

export interface MarketplaceFamilyView {
	id: number;
	name: string;
	variants: MarketplaceListingView[];
}

export interface MarketplaceSourceView {
	provider: 'gitlab';
	host: string;
	browseRoot: string;
	publishTo: string;
	topic: string;
	oauthClientId?: string;
}

/** Source, sign-in method and OAuth redirect URI, as the artifacts page loads them. */
export interface MarketplaceStatusView {
	source?: MarketplaceSourceView;
	hasToken: boolean;
	auth?: { method: 'oauth'; account: string } | { method: 'token' };
	callback: string;
}

/** Operator text for the result of a GitLab sign-in, keyed by the gitlab query value. */
export const OAUTH_NOTICE: Record<string, { ok: boolean; text: string }> = {
	connected: { ok: true, text: 'Connected to GitLab.' },
	denied: { ok: false, text: 'GitLab sign-in was cancelled.' },
	expired: {
		ok: false,
		text: 'The GitLab sign-in expired or the source changed. Connect to GitLab again.'
	},
	failed: {
		ok: false,
		text: 'GitLab sign-in failed. Check the application ID, the redirect URI, the api scope and that Confidential is cleared.'
	}
};

export interface MarketplaceLink {
	projectId: number;
	path: string;
	webUrl: string;
	forkOf?: number;
}

/** Return how many fork steps separate a variant from the family original. */
export function variantDepth(family: MarketplaceFamilyView, variant: MarketplaceListingView) {
	const byId = new Map(family.variants.map((item) => [item.projectId, item]));
	let depth = 0;
	let current: MarketplaceListingView | undefined = variant;
	while (
		current?.forkOf !== undefined &&
		byId.has(current.forkOf) &&
		depth < family.variants.length
	) {
		depth++;
		current = byId.get(current.forkOf);
	}
	return depth;
}

/** Order variants so that each fork follows the variant it was forked from. */
export function lineage(family: MarketplaceFamilyView): MarketplaceListingView[] {
	const children = new Map<number | undefined, MarketplaceListingView[]>();
	const ids = new Set(family.variants.map((item) => item.projectId));
	for (const item of family.variants) {
		const parent =
			item.projectId === family.id || !ids.has(item.forkOf ?? -1) ? undefined : item.forkOf;
		children.set(parent, [...(children.get(parent) ?? []), item]);
	}
	const ordered: MarketplaceListingView[] = [];
	const visit = (parent: number | undefined) => {
		for (const item of children.get(parent) ?? []) {
			if (ordered.includes(item)) continue;
			ordered.push(item);
			visit(item.projectId);
		}
	};
	visit(undefined);
	return ordered;
}

/** Suggest a free project path in the operator's namespace for a remix. */
export function remixSlug(path: string, taken: string[]) {
	const base = path.split('/').at(-1) ?? 'web-app';
	if (!taken.includes(base)) return base;
	for (let index = 2; index < 100; index++) {
		if (!taken.includes(`${base}-${index}`)) return `${base}-${index}`;
	}
	return `${base}-remix`;
}

/** Convert one label to a lowercase GitLab path segment, without consecutive separators. */
function asciiProjectPath(value: string) {
	return value
		.replace(/['\u2018\u2019\u02BC]/gu, '')
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 100)
		.replace(/-+$/, '');
}

/** Derive the exact path shown in the publish form and sent to GitLab. */
export function publishProjectPath(title: string, requested = '') {
	return asciiProjectPath(requested) || asciiProjectPath(title) || 'web-app';
}

/** Normalize the GitLab project display name but keep the local artifact title unchanged. */
export function gitLabProjectName(title: string, path: string, maxLength = 255) {
	const name = title
		.normalize('NFC')
		.replace(/['\u2018\u2019\u02BC]/gu, '')
		.replace(/[^\p{L}\p{Nd}\p{Pd}\u{00A9}-\u{1F9FF}_.+ ]+/gu, ' ')
		.replace(/^[^\p{L}\p{Nd}\u{00A9}-\u{1F9FF}_]+/u, '')
		.replace(/ +/g, ' ')
		.trim();
	return [...(name || path)].slice(0, maxLength).join('').trimEnd();
}
