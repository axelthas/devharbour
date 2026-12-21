/** Derive the current artifact workflow stage without confusing old releases with current work. */
export type WorkingState = 'editing' | 'changed' | 'clean' | 'unknown';
export type ReleaseStage = 'changes' | 'commits' | 'versions' | 'marketplace';

export interface ReleaseVersion {
	commit: string;
	workingCommit?: string;
	published?: boolean;
}

/** Marketplace install provenance; commit is the local snapshot, not the Page's remote SHA. */
export interface InstalledRelease {
	tag: string;
	commit: string;
	sourceCommit?: string;
}

export interface WorkflowInput {
	working: WorkingState;
	commit: string;
	versions?: Record<string, ReleaseVersion>;
	editable: boolean;
	connected: boolean;
	installed?: InstalledRelease;
}

export interface WorkflowStatus {
	stage: ReleaseStage;
	title: string;
	next: string;
}

/** Find the stage of the current work, not merely the furthest stage ever reached. */
export function artifactWorkflow(input: WorkflowInput): WorkflowStatus {
	if (input.working === 'editing')
		return {
			stage: 'changes',
			title: 'Agent working',
			next: 'Review changes when the agent finishes.'
		};
	if (input.working === 'changed')
		return {
			stage: 'changes',
			title: 'Changes to review',
			next: 'Review and commit your changes.'
		};
	if (input.working === 'unknown')
		return {
			stage: 'changes',
			title: 'Working copy needs a check',
			next: 'Open the working copy and refresh changes.'
		};
	const current = Object.entries(input.versions ?? {})
		.filter(([, version]) => (version.workingCommit ?? version.commit) === input.commit)
		.sort(([a], [b]) => Number(b.slice(1)) - Number(a.slice(1)))[0];
	if (!current && input.installed?.commit === input.commit)
		return {
			stage: 'marketplace',
			title: `Installed from ${input.installed.tag}`,
			next: input.editable
				? input.connected
					? 'This commit matches the installed Marketplace release.'
					: 'Connect to GitLab before pushing changes.'
				: 'Fork this artifact to make and release changes.'
		};
	if (!current)
		return {
			stage: 'commits',
			title: 'No tracked version for this commit',
			next: !input.editable
				? 'Fork this artifact to make and release changes.'
				: input.connected
					? 'Save a version to prepare it for Marketplace.'
					: 'Back up or connect to GitLab before saving a version.'
		};
	const [tag, version] = current;
	if (!version.published)
		return {
			stage: 'versions',
			title: `Saved as ${tag}`,
			next: `Publish ${tag} to list it in Marketplace.`
		};
	return {
		stage: 'marketplace',
		title: `Published as ${tag}`,
		next: 'This committed version is listed in Marketplace.'
	};
}

/** Where the published revision came from, for the Published view. */
export interface PublishedRelease {
	tag?: string;
	marketplace: 'listed' | 'saved' | 'installed' | 'none';
}

/** Describe the published revision only. Work in progress belongs to the working-copy lane. */
export function publishedRelease(input: {
	commit: string;
	versions?: Record<string, ReleaseVersion>;
	installed?: InstalledRelease;
	/** Every version this install received from the Marketplace, as tag to commit. */
	installedVersions?: Record<string, string>;
	listedTag?: string;
}): PublishedRelease {
	const saved = Object.entries(input.versions ?? {})
		.filter(([, version]) => (version.workingCommit ?? version.commit) === input.commit)
		.sort(([a], [b]) => Number(b.slice(1)) - Number(a.slice(1)))[0];
	if (saved) return { tag: saved[0], marketplace: saved[1].published ? 'listed' : 'saved' };
	if (input.installed?.commit === input.commit)
		return { tag: input.installed.tag, marketplace: 'installed' };
	const received = Object.entries(input.installedVersions ?? {})
		.filter(([, commit]) => commit === input.commit)
		.sort(([a], [b]) => Number(b.slice(1)) - Number(a.slice(1)))[0];
	if (received) return { tag: received[0], marketplace: 'installed' };
	if (input.listedTag) return { tag: input.listedTag, marketplace: 'listed' };
	return { marketplace: 'none' };
}
