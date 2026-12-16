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
}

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
