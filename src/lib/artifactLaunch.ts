/** A launch identity is independent of the runner that currently serves it. */
export type ArtifactLaunch = { kind: 'release' } | { kind: 'branch' | 'version'; ref: string };

/** Never interpret an invalid branch or version as the selected release. */
export function parseArtifactLaunch(
	kind: string | null,
	ref: string | null
): ArtifactLaunch | null {
	if (kind === null || kind === 'release') return ref === null ? { kind: 'release' } : null;
	if (kind === 'branch' && ref && /^[a-z0-9][a-z0-9-]{0,39}$/.test(ref)) return { kind, ref };
	if (kind === 'version' && ref && /^[a-f0-9]{40}$/.test(ref)) return { kind, ref };
	return null;
}

/** The dashboard route handles authorization and recovery; the app has its own origin. */
export function artifactLaunchPath(
	id: string,
	launch: ArtifactLaunch = { kind: 'release' }
): `/artifact-app/${string}/` | `/artifact-app/${string}/?${string}` {
	const query = artifactLaunchQuery(launch);
	return query ? `/artifact-app/${id}/?${query}` : `/artifact-app/${id}/`;
}

/** Serialize the selected runner for both server redirects and client links. */
export function artifactLaunchQuery(launch: ArtifactLaunch): string {
	return launch.kind === 'release'
		? ''
		: new URLSearchParams({ kind: launch.kind, ref: launch.ref }).toString();
}
