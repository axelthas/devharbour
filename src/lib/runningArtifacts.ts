/**
 * Running artifacts in the dock: one entry for each web app that has a runner, and one
 * runner for each running version or branch. This module has no server imports.
 */

/** One runner of a web app: a version by its commit, or a branch by its name. */
export interface ArtifactRunner {
	kind: 'version' | 'branch';
	/** The commit of a version, or the name of a branch. */
	ref: string;
	/** The tag of a version, the short commit of a version without a tag, or the branch name. */
	label: string;
	/** The tag of a version, when it has one. */
	tag?: string;
	/** True for the version that the Artifacts app shows. */
	viewed: boolean;
}

/** A web app with one runner or more. */
export interface RunningArtifact {
	id: string;
	name: string;
	runners: ArtifactRunner[];
}

/** The fields of a web app summary that decide its runners. */
export interface RunnerSource {
	id: string;
	name: string;
	commit: string;
	runningCommits: string[];
	installedVersions?: Record<string, string>;
	installedRelease?: { tag: string; commit: string } | null;
	sourceLink?: { versions?: Record<string, { commit: string; workingCommit?: string }> } | null;
	branches?: { name: string; active?: boolean }[];
}

/** The number of a `v<number>` tag, or -1 for another label. */
function tagNumber(tag: string | undefined): number {
	return tag && /^v[0-9]+$/.test(tag) ? Number(tag.slice(1)) : -1;
}

/** Map each commit to its tag. The highest tag wins when two tags name one commit. */
function tagsByCommit(app: RunnerSource): Map<string, string> {
	const rows: Record<string, string> = { ...app.installedVersions };
	if (app.installedRelease) rows[app.installedRelease.tag] = app.installedRelease.commit;
	for (const [tag, value] of Object.entries(app.sourceLink?.versions ?? {}))
		rows[tag] = value.workingCommit ?? value.commit;
	const tags = new Map<string, string>();
	for (const [tag, commit] of Object.entries(rows))
		if (tagNumber(tag) > tagNumber(tags.get(commit))) tags.set(commit, tag);
	return tags;
}

/** The runners of one web app: versions from the newest tag down, then branches by name. */
export function artifactRunners(app: RunnerSource): ArtifactRunner[] {
	const tags = tagsByCommit(app);
	const versions = [...new Set(app.runningCommits)]
		.map((commit): ArtifactRunner => {
			const tag = tags.get(commit);
			return {
				kind: 'version',
				ref: commit,
				label: tag ?? commit.slice(0, 8),
				tag,
				viewed: commit === app.commit
			};
		})
		.sort((a, b) => tagNumber(b.tag) - tagNumber(a.tag) || a.ref.localeCompare(b.ref));
	const branches = (app.branches ?? [])
		.filter((branch) => branch.active)
		.map(
			(branch): ArtifactRunner => ({
				kind: 'branch',
				ref: branch.name,
				label: branch.name,
				viewed: false
			})
		)
		.sort((a, b) => a.ref.localeCompare(b.ref));
	return [...versions, ...branches];
}

/** The web apps with a runner, by name. A web app without a runner is absent. */
export function runningArtifacts(apps: RunnerSource[]): RunningArtifact[] {
	return apps
		.map((app) => ({ id: app.id, name: app.name, runners: artifactRunners(app) }))
		.filter((artifact) => artifact.runners.length > 0)
		.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The query of the frame endpoint that opens one runner. */
export function runnerFrameQuery(runner: Pick<ArtifactRunner, 'kind' | 'ref'>): string {
	return runner.kind === 'version'
		? `commit=${runner.ref}`
		: String(new URLSearchParams({ draft: '1', branch: runner.ref }));
}

/** The query of the Artifacts app that shows one runner with Brimi and the Inspector. */
export function runnerWorkshopQuery(id: string, runner: Pick<ArtifactRunner, 'kind' | 'ref'>) {
	return runner.kind === 'version'
		? `app=${id}`
		: String(new URLSearchParams({ app: id, working: '1', branch: runner.ref }));
}

/** One key for each runner, for frames and open groups. */
export function runnerKey(id: string, runner: Pick<ArtifactRunner, 'kind' | 'ref'>): string {
	return `${id}:${runner.kind}:${runner.ref}`;
}
