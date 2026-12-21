/**
 * Merge the head of a working branch into the tip of the default branch of a bare repository.
 * Nothing is checked out and no repository hook or configuration runs.
 */
import { execFile } from 'node:child_process';

const SHA = /^[a-f0-9]{40}$/;

export type BranchMerge =
	| { commit: string; kind: 'fast-forward' | 'merged' | 'overwrite' | 'already-merged' }
	| { conflict: string[] };

/** Run Git on the bare repository. Resolve with the exit code when it is in `allowed`. */
function run(repo: string, args: string[], allowed = [0]) {
	return new Promise<{ code: number; stdout: string }>((resolve, reject) => {
		execFile(
			'git',
			['-c', 'core.hooksPath=/dev/null', `--git-dir=${repo}`, ...args],
			{
				encoding: 'utf8',
				maxBuffer: 4 * 1024 * 1024,
				timeout: 45_000,
				env: {
					PATH: process.env.PATH,
					GIT_CONFIG_GLOBAL: '/dev/null',
					GIT_CONFIG_NOSYSTEM: '1',
					GIT_TERMINAL_PROMPT: '0',
					GIT_AUTHOR_NAME: 'DevHarbour',
					GIT_AUTHOR_EMAIL: 'devharbour@localhost',
					GIT_COMMITTER_NAME: 'DevHarbour',
					GIT_COMMITTER_EMAIL: 'devharbour@localhost'
				}
			},
			(cause, stdout) => {
				const code = cause ? (typeof cause.code === 'number' ? cause.code : -1) : 0;
				if (allowed.includes(code)) resolve({ code, stdout });
				else reject(new Error('Could not merge the branch.'));
			}
		);
	});
}

/** Report whether `parent` is in the history of `commit`. */
async function contains(repo: string, commit: string, parent: string) {
	return (await run(repo, ['merge-base', '--is-ancestor', parent, commit], [0, 1])).code === 0;
}

/** Create a commit with two parents: the default branch tip first, then the branch head. */
async function mergeCommit(repo: string, tree: string, tip: string, head: string, message: string) {
	const { stdout } = await run(repo, ['commit-tree', tree, '-p', tip, '-p', head, '-m', message]);
	const commit = stdout.trim();
	if (!SHA.test(commit)) throw new Error('Could not merge the branch.');
	return commit;
}

/**
 * Return the commit that the default branch must move to, or the files that conflict.
 * `overwrite` keeps the files of the branch and the history of both sides. It never rewrites history.
 */
export async function mergeBranch(
	repo: string,
	input: { tip?: string; head: string; branch: string; target: string; overwrite?: boolean }
): Promise<BranchMerge> {
	const { tip, head } = input;
	if (!SHA.test(head) || (tip !== undefined && !SHA.test(tip)))
		throw new Error('Could not verify the commits to merge.');
	if (!tip || (await contains(repo, head, tip))) return { commit: head, kind: 'fast-forward' };
	if (await contains(repo, tip, head)) return { commit: tip, kind: 'already-merged' };
	const message = `Merge branch '${input.branch}' into ${input.target}`;
	if (input.overwrite) {
		const tree = (await run(repo, ['rev-parse', '--verify', `${head}^{tree}`])).stdout.trim();
		return {
			commit: await mergeCommit(
				repo,
				tree,
				tip,
				head,
				`${message}\n\nKeep the files of the branch where both sides changed them.`
			),
			kind: 'overwrite'
		};
	}
	// With -z the output is the tree, then the conflicted paths, each ended by NUL.
	const merged = await run(
		repo,
		['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', tip, head],
		[0, 1]
	);
	const [tree, ...files] = merged.stdout.split('\0').filter(Boolean);
	if (merged.code === 1) return { conflict: [...new Set(files)].sort() };
	if (!SHA.test(tree ?? '')) throw new Error('Could not merge the branch.');
	return { commit: await mergeCommit(repo, tree, tip, head, message), kind: 'merged' };
}
