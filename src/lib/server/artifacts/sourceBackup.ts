/** Push a saved artifact revision to its dedicated GitLab source project. Never force a push. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { marketplace, MarketplaceError } from './marketplace.js';
import { ownsOrigin, type ArtifactOrigin } from './ownership.js';

const git = promisify(execFile);

import { INITIAL_SCAFFOLD_REF } from './scaffoldRef.js';

export interface SourceLink {
	projectId: number;
	path: string;
	host: string;
	pushed?: string;
	/** Last successfully backed up draft heads, separate from the default branch. */
	pushedBranches?: Record<string, string>;
	forkOf?: number;
	branch?: string;
	versions?: Record<string, { commit: string; workingCommit?: string; published?: boolean }>;
}

export interface BackupOptions {
	slug: string;
	projectName?: string;
	visibility: 'internal' | 'private';
}

/** Use only a checked, non-option branch name returned by GitLab. */
export function artifactBranch(branch = 'main') {
	if (
		!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,199}$/.test(branch) ||
		/(?:\.\.|\/\/|\/$|\.$|(?:^|\/)\.|\.lock(?:\/|$))/.test(branch)
	) {
		throw new MarketplaceError('GitLab returned an unsupported default branch name.');
	}
	return branch;
}

/** Fetch the full fork branch into a private local repository without running repository code. */
export async function fetchArtifactFork(repo: string, remote: string, branch: string) {
	const auth = await marketplace.gitEnv(remote);
	await transfer(repo, auth, [
		'fetch',
		'--no-tags',
		'--',
		remote,
		`refs/heads/${artifactBranch(branch)}`
	]);
}

/** Use the same restricted Git transport for source pushes and fork fetches. */
async function transfer(repo: string, auth: Record<string, string>, args: string[]) {
	return git(
		'git',
		[
			`--git-dir=${repo}`,
			'-c',
			'core.hooksPath=/dev/null',
			'-c',
			'http.followRedirects=false',
			...args
		],
		{
			timeout: 45_000,
			env: {
				PATH: process.env.PATH,
				GIT_CONFIG_NOSYSTEM: '1',
				GIT_CONFIG_GLOBAL: '/dev/null',
				GIT_TERMINAL_PROMPT: '0',
				GIT_ALLOW_PROTOCOL: 'https',
				...auth
			}
		}
	);
}

/**
 * Link an owned install to its origin project and fetch the origin branch.
 * The caller must check that its local history continues from the returned head.
 */
export async function originSource(
	origin: ArtifactOrigin,
	repo: string,
	installed?: { tag: string; commit: string }
) {
	const { source, hasToken } = await marketplace.status();
	if (!source || !hasToken)
		throw new MarketplaceError('Connect GitLab in Artifacts before backing up.');
	if (!(await ownsOrigin(origin)))
		throw new MarketplaceError('You cannot push to the source project. Fork it to edit.');
	const project = await marketplace.sourceProject({
		projectId: origin.projectId,
		path: origin.path,
		host: source.host
	});
	const branch = artifactBranch(project.defaultBranch);
	const remote = await marketplace.checkedRemote(project.httpUrl, project.path);
	const auth = await marketplace.gitEnv(remote);
	const release =
		installed && (await marketplace.isPublishedVersion(project, installed.tag, installed.commit))
			? installed
			: undefined;
	// A web app install is a shallow clone. Fetch its full history for the ancestry check.
	const shallow =
		(await transfer(repo, {}, ['rev-parse', '--is-shallow-repository'])).stdout.trim() === 'true';
	try {
		// A shallow tag install needs the full tag history, even when it is not on main.
		if (shallow && release) {
			await transfer(repo, auth, [
				'fetch',
				'--no-tags',
				'--unshallow',
				'--',
				remote,
				`refs/tags/${release.tag}`
			]);
			const fetched = (
				await transfer(repo, {}, ['rev-parse', 'FETCH_HEAD^{commit}'])
			).stdout.trim();
			if (fetched !== release.commit)
				throw new MarketplaceError('The installed tag changed. Rescan Marketplace.');
		}
		await transfer(repo, auth, [
			'fetch',
			'--no-tags',
			...(shallow && !release ? ['--unshallow'] : []),
			'--',
			remote,
			`refs/heads/${branch}`
		]);
	} catch (cause) {
		if (cause instanceof MarketplaceError) throw cause;
		throw new MarketplaceError(`Could not read ${project.path}. Check your GitLab access.`);
	}
	const head = (await transfer(repo, {}, ['rev-parse', 'FETCH_HEAD^{commit}'])).stdout.trim();
	const link: SourceLink = { projectId: project.id, path: project.path, host: source.host, branch };
	return { link, head, release };
}

/** The message for an origin that changed after the install. */
export const ORIGIN_CHANGED =
	'The source project changed after this install. Install its latest version or fork it.';

/** Check ancestry without treating unrelated Git errors as divergence. */
async function descendsFrom(repo: string, commit: string, parent: string) {
	if (!/^[a-f0-9]{40}$/.test(commit) || !/^[a-f0-9]{40}$/.test(parent))
		throw new MarketplaceError('Could not verify the working commit.');
	try {
		await transfer(repo, {}, ['merge-base', '--is-ancestor', parent, commit]);
		return true;
	} catch (cause) {
		if ((cause as { code?: unknown })?.code === 1) return false;
		throw new MarketplaceError('Could not verify the Git history.');
	}
}

/** Reuse the default branch when possible. Otherwise continue the verified release in its repo. */
export async function webAppOriginLink(input: {
	origin: ArtifactOrigin;
	repo: string;
	id: string;
	commit: string;
	installed?: { tag: string; commit: string };
}): Promise<SourceLink> {
	const { link, head, release } = await originSource(input.origin, input.repo, input.installed);
	if (!(await descendsFrom(input.repo, input.commit, head))) {
		if (!release || !(await descendsFrom(input.repo, input.commit, release.commit)))
			throw new MarketplaceError(ORIGIN_CHANGED);
		if (!/^[a-f0-9]{64}$/.test(input.id)) throw new MarketplaceError('Invalid artifact ID.');
		link.branch = `devharbour/install-${input.id}`;
	}
	if (release) link.versions = { [release.tag]: { commit: release.commit, published: true } };
	return link;
}

/** Push original refs in order: GitLab must see main before any working branches. */
async function backupWebAppHistory(input: {
	repo: string;
	remote: string;
	auth: Record<string, string>;
	link: SourceLink;
	empty: boolean;
	history: { scaffold: string; branches: Record<string, string> };
}) {
	const { repo, remote, auth, link, empty, history } = input;
	const heads = Object.entries(history.branches);
	const push = (refs: string[], atomic = false) =>
		transfer(repo, auth, ['push', ...(atomic ? ['--atomic'] : []), '--', remote, ...refs]);
	// Only an empty project gets seeded. Never reset or advance an existing main in a backup.
	if (empty) await push([`${history.scaffold}:refs/heads/main`]);
	// Send the scaffold tag even for previously backed-up projects; never force-move it.
	await push(
		[
			`${history.scaffold}:${INITIAL_SCAFFOLD_REF}`,
			...heads.map(([branch, head]) => `${head}:refs/heads/${branch}`)
		],
		true
	);
	return {
		...link,
		...(empty ? { pushed: history.scaffold } : {}),
		pushedBranches: { ...link.pushedBranches, ...history.branches }
	};
}

/** Persist the project identity before pushing so a failed push can safely reuse that project. */
export async function backupSource(input: {
	name: string;
	commit: string;
	repo: string;
	link?: SourceLink;
	history?: { scaffold: string; branches: Record<string, string> };
	options: BackupOptions;
	save: (link: SourceLink) => Promise<void>;
}) {
	if (!/^[a-f0-9]{40}$/.test(input.commit))
		throw new Error('Save the artifact before backing it up.');
	const history = input.history;
	if (
		history &&
		(!/^[a-f0-9]{40}$/.test(history.scaffold) ||
			Object.entries(history.branches).some(
				([branch, head]) =>
					branch === 'main' ||
					!/^(?:[a-z0-9][a-z0-9-]{0,39}|devharbour\/main)$/.test(branch) ||
					!/^[a-f0-9]{40}$/.test(head)
			))
	)
		throw new MarketplaceError('Could not verify the web app branches for backup.');
	const { source, hasToken } = await marketplace.status();
	if (!source || !hasToken)
		throw new MarketplaceError('Connect GitLab in Artifacts before backing up.');
	const project = input.link
		? await marketplace.sourceProject(input.link)
		: await marketplace.ensureProject({
				name: input.name,
				slug: input.options.slug,
				projectName: input.options.projectName,
				description: 'DevHarbour artifact.',
				visibility: input.options.visibility,
				source: true
			});
	if (history && !project.empty && project.defaultBranch && project.defaultBranch !== 'main')
		throw new MarketplaceError('This project does not use main as its default branch.');
	const remote = await marketplace.checkedRemote(project.httpUrl, project.path);
	const link = input.link ?? { projectId: project.id, path: project.path, host: source.host };
	if (new URL(remote).hostname !== link.host)
		throw new MarketplaceError('The GitLab host changed. Try again.');
	if (!input.link) await input.save(link);
	const auth = await marketplace.gitEnv(remote);
	let pushed: SourceLink;
	try {
		if (history) {
			pushed = await backupWebAppHistory({
				repo: input.repo,
				remote,
				auth,
				link,
				empty: project.empty,
				history
			});
		} else {
			await transfer(input.repo, auth, [
				'push',
				'--',
				remote,
				`${input.commit}:refs/heads/${artifactBranch(link.branch)}`
			]);
			pushed = { ...link, pushed: input.commit };
		}
	} catch {
		throw new MarketplaceError(
			`Could not push to ${link.path}. Check write access and whether the working branch has diverged. Your saved work is still on this install.`
		);
	}

	await input.save(pushed);
	return pushed;
}

/** Fetch and return the tip of the default branch of the source project. An empty project has none. */
export async function defaultBranchTip(repo: string, link: SourceLink) {
	const project = await marketplace.sourceProject(link);
	const remote = await marketplace.checkedRemote(project.httpUrl, link.path);
	const auth = await marketplace.gitEnv(remote);
	const ref = `refs/heads/${artifactBranch(link.branch)}`;
	try {
		const listed = (await transfer(repo, auth, ['ls-remote', '--', remote, ref])).stdout;
		const tip = listed.split(/\s/)[0];
		if (!tip) return;
		if (!/^[a-f0-9]{40}$/.test(tip)) throw new Error('Invalid tip.');
		await transfer(repo, auth, ['fetch', '--no-tags', '--', remote, ref]);
		return tip;
	} catch {
		throw new MarketplaceError(`Could not read ${link.path}. Check your GitLab access.`);
	}
}

/** Push a conflicting branch to its own GitLab branch and return its merge request. Never force. */
export async function branchMergeRequest(
	repo: string,
	link: SourceLink,
	branch: string,
	head: string
) {
	if (!/^[a-f0-9]{40}$/.test(head) || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(branch))
		throw new MarketplaceError('Could not verify the branch.');
	const project = await marketplace.sourceProject(link);
	const remote = await marketplace.checkedRemote(project.httpUrl, link.path);
	const auth = await marketplace.gitEnv(remote);
	const source = `devharbour/${branch}`;
	const target = artifactBranch(link.branch);
	try {
		await transfer(repo, auth, ['push', '--', remote, `${head}:refs/heads/${source}`]);
	} catch {
		throw new MarketplaceError(
			`Could not push ${source} to ${link.path}. Check write access and whether that branch changed on GitLab.`
		);
	}
	return marketplace.mergeRequest(project.id, source, target, `Merge ${branch} into ${target}`);
}

/** Work on the recorded project only. Saving uploads a version; publishing only adds a marker. */
export async function artifactVersion(
	input: Parameters<typeof backupSource>[0],
	tag?: string,
	description = '',
	versionCommit = input.commit
) {
	let link = input.link;
	if (!link) throw new MarketplaceError('Back up this artifact to GitLab before saving a version.');
	if (tag) {
		const version = link.versions?.[tag];
		if (!version || !/^v[1-9][0-9]{0,8}$/.test(tag))
			throw new MarketplaceError('Choose a saved version.');
		const project = await marketplace.sourceProject(link);
		await marketplace.publishVersion(project.id, tag, version.commit, description);
		await input.save({
			...link,
			versions: { ...link.versions, [tag]: { ...version, published: true } }
		});
		return { tag, projectName: project.name };
	}
	// Do not rewind main just to version a previously pushed revision.
	if (link.pushed !== input.commit) link = await backupSource(input);
	const project = await marketplace.sourceProject(link);
	const previous = Object.entries(link.versions ?? {}).find(
		([, value]) => value.commit === versionCommit
	);
	let name: string;
	if (versionCommit === input.commit) {
		name =
			previous?.[0] ??
			(await marketplace.saveVersion(project.id, versionCommit, Boolean(link.forkOf)));
	} else {
		// A metadata-only child belongs to the version tag, not the working branch.
		if (!/^[a-f0-9]{40}$/.test(versionCommit))
			throw new MarketplaceError('Invalid version commit.');
		name = previous?.[0] ?? (await marketplace.versionFor(project.id, versionCommit)).tag;
		if (!/^v[1-9][0-9]{0,8}$/.test(name))
			throw new MarketplaceError('No more version numbers are available.');
		const remote = await marketplace.checkedRemote(project.httpUrl, link.path);
		const auth = await marketplace.gitEnv(remote);
		try {
			await transfer(input.repo, auth, [
				'push',
				'--',
				remote,
				`${versionCommit}:refs/tags/${name}`
			]);
		} catch {
			throw new MarketplaceError(
				`Could not save ${name}. Check tag permissions or rescan GitLab. No tag was moved.`
			);
		}
	}
	await input.save({
		...link,
		versions: {
			...link.versions,
			[name]: { ...link.versions?.[name], commit: versionCommit, workingCommit: input.commit }
		}
	});
	return { tag: name, projectName: project.name };
}
