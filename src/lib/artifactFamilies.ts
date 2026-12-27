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

/** One install of a project, as the card version menu sees it. */
export interface VersionMenuInstall<T extends { id: string }> {
	entry: T;
	/** Project name, for example Original or the fork name. */
	name: string;
	owner?: string;
	/** Row label for an install without versions. */
	fallback: string;
	versions: { tag: string; running: boolean; viewed: boolean }[];
}

/**
 * Build the card version menu: one row per project and version. Installs of the same project
 * share their rows, so a version appears once. The row acts on the selected install when that
 * install views or runs the version, and otherwise on an install that runs it.
 */
export function versionMenuRows<T extends { id: string }>(
	installs: VersionMenuInstall<T>[],
	selectedId: string
) {
	const project = (install: VersionMenuInstall<T>) => `${install.name}\n${install.owner ?? ''}`;
	const projects = [...new Set(installs.map(project))];
	const many = projects.length > 1;
	const rows = new Map<
		string,
		{ install: VersionMenuInstall<T>; tag: string; viewed: boolean; running: boolean; rank: number }
	>();
	const single: {
		key: string;
		entry: T;
		tag: string;
		label: string;
		current: boolean;
		post: boolean;
	}[] = [];
	for (const install of installs) {
		const selected = install.entry.id === selectedId;
		if (!install.versions.length) {
			single.push({
				key: install.entry.id,
				entry: install.entry,
				tag: '',
				label: install.fallback,
				current: selected,
				post: false
			});
			continue;
		}
		for (const version of install.versions) {
			const key = `${project(install)}\n${version.tag}`;
			const rank =
				(selected && version.viewed ? 8 : 0) +
				(selected && version.running ? 4 : 0) +
				(version.running ? 2 : 0) +
				(selected ? 1 : 0);
			const known = rows.get(key);
			const running = version.running || Boolean(known?.running);
			if (!known || rank > known.rank)
				rows.set(key, { install, tag: version.tag, viewed: version.viewed, running, rank });
			else known.running = running;
		}
	}
	const merged = [...rows.entries()]
		.sort(
			([, a], [, b]) =>
				projects.indexOf(project(a.install)) - projects.indexOf(project(b.install)) ||
				Number(b.tag.slice(1)) - Number(a.tag.slice(1))
		)
		.map(([key, row]) => ({
			key,
			entry: row.install.entry,
			tag: row.tag,
			label: `${many ? `${row.install.name} ` : ''}${row.tag}${many && row.install.owner ? ` · ${row.install.owner}` : ''} · ${row.running ? 'Running' : 'Stopped'}`,
			current: row.install.entry.id === selectedId && row.viewed,
			post: !row.viewed
		}));
	return [...merged, ...single];
}
