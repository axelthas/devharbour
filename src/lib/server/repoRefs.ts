/**
 * Ref reads and checkouts that the repository routes and the Dev Bootstrap routes share.
 * The callers resolve and validate the repository path first.
 */
import { error, json } from '@sveltejs/kit';
import {
	gitCheckout,
	gitCheckoutRemote,
	gitCheckoutTag,
	gitFailureMessage,
	isWorkingTreeDirty,
	listLocalBranches,
	listRefs,
	listRemoteRefs,
	listTags,
	readCurrentTag,
	readGitHead
} from '$lib/server/git';
import type { GitRefs, RepoRefsResponse } from '$lib/types';

/** Body of a checkout request. Exactly one of `branch`, `remote` and `tag` names the ref. */
export interface CheckoutRequest {
	branch?: unknown;
	remote?: unknown;
	tag?: unknown;
	force?: unknown;
}

/**
 * Read the branch and tag names and the ordered refs of one repository.
 * The ordered refs need the git binary. The name lists do not, so they stay
 * available as a fallback when git refuses the repository (for example safe.directory).
 */
export async function readRepoRefs(repoPath: string): Promise<RepoRefsResponse> {
	const [branches, tags, currentBranch] = await Promise.all([
		listLocalBranches(repoPath),
		listTags(repoPath),
		readGitHead(repoPath)
	]);
	const currentTag = !currentBranch ? await readCurrentTag(repoPath) : undefined;
	let refs: GitRefs | undefined;
	let refsError: string | undefined;
	try {
		refs = await listRefs(repoPath);
	} catch (cause) {
		refsError = gitFailureMessage(cause);
	}
	return { branches, tags, currentBranch, currentTag, refs, refsError };
}

/**
 * Check out a local branch (`branch`), a remote-tracking branch (`remote`, for example
 * `origin/feat/x`) or a tag (`tag`). A remote branch whose name already exists locally
 * checks out the local branch. A dirty working tree needs `force`; without it the
 * response is 409 with `error: 'dirty'`.
 */
export async function checkoutRepoRef(repoPath: string, body: CheckoutRequest): Promise<Response> {
	const { branch, tag, remote, force } = body;
	const ref = branch || tag || remote;
	if (typeof ref !== 'string' || !ref.trim()) {
		throw error(400, 'Branch or tag name is required');
	}

	// Accept only refs that exist in the repository.
	const [availableBranches, availableTags] = await Promise.all([
		listLocalBranches(repoPath),
		listTags(repoPath)
	]);

	let localTarget: string | undefined;
	let remoteTarget: string | undefined;
	let tagTarget: string | undefined;
	if (remote) {
		const remotes = await listRemoteRefs(repoPath).catch((cause) => {
			throw error(500, gitFailureMessage(cause));
		});
		const match = remotes.find((r) => r.name === remote);
		if (!match) throw error(400, `Remote branch "${remote}" not found in repository`);
		if (availableBranches.includes(match.branch)) localTarget = match.branch;
		else remoteTarget = match.name;
	} else if (availableBranches.includes(ref)) {
		localTarget = ref;
	} else if (availableTags.includes(ref)) {
		tagTarget = ref;
	} else {
		throw error(400, `Ref "${ref}" not found in repository`);
	}

	if (force !== true && (await isWorkingTreeDirty(repoPath))) {
		return json(
			{ success: false, error: 'dirty', message: 'Working tree has uncommitted changes' },
			{ status: 409 }
		);
	}

	try {
		if (localTarget) await gitCheckout(repoPath, localTarget, availableBranches);
		else if (remoteTarget) await gitCheckoutRemote(repoPath, remoteTarget);
		else if (tagTarget) await gitCheckoutTag(repoPath, tagTarget);
		const currentBranch = await readGitHead(repoPath);
		const currentTag = !currentBranch ? await readCurrentTag(repoPath) : undefined;
		return json({ success: true, currentBranch, currentTag });
	} catch (err: unknown) {
		throw error(500, gitFailureMessage(err));
	}
}
