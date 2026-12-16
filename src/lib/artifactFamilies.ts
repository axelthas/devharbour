/** Group local installs by recorded forge identities, never by matching app names. */
export interface ArtifactFamilyLink {
	projectId: number;
	webUrl: string;
	forkOf?: number;
}
export interface ArtifactFamilyMember {
	id: string;
	origin?: ArtifactFamilyLink;
	marketplace?: ArtifactFamilyLink;
}

/** Return stable family keys and the distinct local installs in each family. */
export function groupArtifactIds(apps: ArtifactFamilyMember[]): Map<string, string[]> {
	const parents = new Map<string, string>();
	function root(key: string): string {
		if (!parents.has(key)) parents.set(key, key);
		const next = parents.get(key)!;
		if (next === key) return key;
		const result = root(next);
		parents.set(key, result);
		return result;
	}
	function join(left: string, right: string) {
		const a = root(left);
		const b = root(right);
		if (a !== b) parents.set(a, b);
	}
	function key(link: ArtifactFamilyLink): string | undefined {
		try {
			const url = new URL(link.webUrl);
			if (url.protocol !== 'https:') return;
			return `${url.host.toLowerCase()}:${link.projectId}`;
		} catch {
			return;
		}
	}
	for (const app of apps) {
		const links = [app.origin, app.marketplace].filter((link) => link !== undefined);
		for (const link of links) {
			const id = key(link);
			if (!id) continue;
			root(id);
			if (link.forkOf) join(id, `${new URL(link.webUrl).host.toLowerCase()}:${link.forkOf}`);
		}
		if (links.length === 2) {
			const a = key(links[0]);
			const b = key(links[1]);
			if (a && b && new URL(links[0].webUrl).host === new URL(links[1].webUrl).host) join(a, b);
		}
	}
	const result = new Map<string, string[]>();
	for (const app of apps) {
		const link = app.marketplace ?? app.origin;
		const id = link && key(link);
		const family = id ? root(id) : `local:${app.id}`;
		result.set(family, [...(result.get(family) ?? []), app.id]);
	}
	return result;
}
