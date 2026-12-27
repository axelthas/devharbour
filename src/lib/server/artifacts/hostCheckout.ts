/** Create a self-contained artifact checkout without sharing the library's Git storage. */
import { execFile } from 'node:child_process';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const ID = /^[0-9a-f]{64}$/;
const BRANCH = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SHA = /^[0-9a-f]{40}$/;

/** Keep names readable while reserving a stable identifier to disambiguate collisions. */
export function checkoutLocation(root: string, artifact: string, name: string, branch: string) {
	if (!ID.test(artifact) || !BRANCH.test(branch) || !isAbsolute(root) || /[,\n\r]/.test(root))
		throw new Error('Invalid artifact checkout location.');
	const repo =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-|-$/g, '')
			.slice(0, 50) || 'web-app';
	return join(root, 'artifacts', `${repo}-${artifact.slice(0, 12)}`, branch, repo);
}

/** Walk the managed path without allowing symbolic links or another owner's directories. */
export async function verifyCheckoutPath(root: string, checkout: string, createParents = false) {
	const base = resolve(root);
	const path = resolve(checkout);
	const parts = relative(join(base, 'artifacts'), path).split(sep);
	if (parts.length !== 3 || parts.some((part) => !/^[a-z0-9-]+$/.test(part)) || path !== checkout)
		throw new Error('Checkout is outside the managed artifact workspace.');
	if ((await realpath(base)) !== base) throw new Error('Workspace root cannot be a symbolic link.');
	let current = base;
	const segments = ['artifacts', ...parts];
	for (const [index, part] of segments.entries()) {
		current = join(current, part);
		if (createParents && index < segments.length - 1) {
			await mkdir(current, { mode: 0o700 }).catch((cause: NodeJS.ErrnoException) => {
				if (cause.code !== 'EEXIST') throw cause;
			});
		}
		if (createParents && index === segments.length - 1) break;
		const info = await lstat(current);
		if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0)
			throw new Error('The artifact workspace path is not an owned directory.');
	}
	if (!createParents) {
		const metadata = await lstat(join(path, '.git'));
		if (!metadata.isDirectory() || metadata.uid !== process.getuid?.())
			throw new Error('The checkout does not have an owned Git directory.');
	}
}

/** Run Git only during initial setup in the fresh directory. Never read mutable checkout config later. */
async function git(cwd: string, ...args: string[]) {
	await exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
		cwd,
		timeout: 45_000,
		env: {
			PATH: process.env.PATH,
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_TERMINAL_PROMPT: '0',
			GIT_ALLOW_PROTOCOL: 'file'
		}
	});
}

/** Seed history at the exact library commit, then populate files or apply a complete legacy snapshot. */
export async function createHostCheckout(options: {
	root: string;
	path: string;
	branch: string;
	repo: string;
	commit: string;
	populate?: (directory: string) => Promise<void>;
}) {
	const { root, path, branch, repo, commit, populate } = options;
	if (!SHA.test(commit) || !BRANCH.test(branch) || !isAbsolute(repo))
		throw new Error('Invalid artifact checkout revision.');
	await verifyCheckoutPath(root, path, true);
	await mkdir(path, { mode: 0o700 });
	try {
		await git(path, 'init', '--template=', `--initial-branch=${branch}`, '--object-format=sha1');
		await git(
			path,
			'fetch',
			'--no-recurse-submodules',
			'--no-tags',
			'--update-shallow',
			'--',
			repo,
			commit
		);
		await git(path, 'reset', '--mixed', commit);
		if (populate) await populate(path);
		else await git(path, 'checkout-index', '-a');
	} catch (cause) {
		await rm(path, { recursive: true, force: true });
		throw cause;
	}
}
