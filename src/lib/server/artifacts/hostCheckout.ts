/** Create a self-contained artifact checkout without sharing the library's Git storage. */
import { execFile } from 'node:child_process';
import {
	lstat,
	mkdir,
	mkdtemp,
	open,
	readFile,
	realpath,
	rename,
	rm,
	symlink
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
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

/** Run Git in a fresh or isolated repository, without inherited Git configuration. */
function runGit(cwd: string, args: string[], env: Record<string, string> = {}) {
	return exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
		cwd,
		timeout: 45_000,
		env: {
			PATH: process.env.PATH,
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_TERMINAL_PROMPT: '0',
			GIT_ALLOW_PROTOCOL: 'file',
			GIT_NO_REPLACE_OBJECTS: '1',
			GIT_OPTIONAL_LOCKS: '0',
			...env
		}
	});
}

function git(cwd: string, ...args: string[]) {
	return runGit(cwd, args);
}

/** Seed history at the exact library commit, then populate files or apply a complete legacy snapshot. */
export async function createHostCheckout(options: {
	root: string;
	path: string;
	branch: string;
	repo: string;
	commit: string;
	scaffold?: string;
	populate?: (directory: string) => Promise<void>;
}) {
	const { root, path, branch, repo, commit, scaffold, populate } = options;
	if (
		!SHA.test(commit) ||
		(scaffold && !SHA.test(scaffold)) ||
		!BRANCH.test(branch) ||
		!isAbsolute(repo)
	)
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
		if (scaffold && branch !== 'main')
			await git(path, 'update-ref', 'refs/heads/main', scaffold, '0'.repeat(40));
		if (populate) await populate(path);
		else await git(path, 'checkout-index', '-a');
	} catch (cause) {
		await rm(path, { recursive: true, force: true });
		throw cause;
	}
}

/** Check optional metadata without accepting symlinks or paths owned by another user. */
async function ownedMetadata(path: string, directory = false) {
	const info = await lstat(path).catch((cause: NodeJS.ErrnoException) => {
		if (cause.code !== 'ENOENT') throw cause;
	});
	if (!info) return false;
	if (
		info.uid !== process.getuid?.() ||
		(info.mode & 0o022) !== 0 ||
		!(directory ? info.isDirectory() : info.isFile())
	)
		throw new Error('Unexpected artifact checkout Git metadata.');
	return true;
}

/** Import the exact saved history and advance a compatible checkout without touching its files. */
export async function syncHostCheckout(options: {
	root: string;
	path: string;
	branch: string;
	repo: string;
	commit: string;
	scaffold?: string;
}) {
	const { root, path, branch, repo, commit, scaffold } = options;
	if (
		!SHA.test(commit) ||
		(scaffold && !SHA.test(scaffold)) ||
		!BRANCH.test(branch) ||
		!isAbsolute(repo)
	)
		throw new Error('Invalid artifact checkout revision.');
	await verifyCheckoutPath(root, path);
	const metadata = join(path, '.git');
	const ref = `refs/heads/${branch}`;
	const followsBranch = async () =>
		(await ownedMetadata(join(metadata, 'HEAD'))) &&
		(await readFile(join(metadata, 'HEAD'), 'utf8')).trim() === `ref: ${ref}`;
	if (!(await followsBranch())) return;
	const objects = join(metadata, 'objects');
	if (
		!(await ownedMetadata(objects, true)) ||
		!(await ownedMetadata(join(metadata, 'refs'), true)) ||
		!(await ownedMetadata(join(metadata, 'refs/heads'), true))
	)
		return;
	await ownedMetadata(join(metadata, ref));
	const packed = await ownedMetadata(join(metadata, 'packed-refs'));
	// Do not assume that missing parents in an existing shallow checkout can be fast-forwarded.
	if (await ownedMetadata(join(metadata, 'shallow'))) return;
	const index = join(metadata, 'index');
	const lockPath = `${index}.lock`;
	const lock = await open(lockPath, 'wx', 0o644).catch((cause: NodeJS.ErrnoException) => {
		if (cause.code !== 'EEXIST') throw cause;
	});
	if (!lock) return;
	let scratch: string | undefined;
	let installed = false;
	try {
		if (!(await ownedMetadata(index))) return;
		scratch = await mkdtemp(join(tmpdir(), 'devharbour-checkout-sync-'));
		const isolated = scratch;
		await git(isolated, 'init', '--bare', '--template=', '--object-format=sha1');
		// Borrow only refs and objects. Never load the checkout's config, hooks or attributes.
		await rename(join(isolated, 'refs'), join(isolated, 'initial-refs'));
		await symlink(join(metadata, 'refs'), join(isolated, 'refs'));
		if (packed) await symlink(join(metadata, 'packed-refs'), join(isolated, 'packed-refs'));
		const run = (args: string[], indexFile = index) =>
			runGit(isolated, args, { GIT_OBJECT_DIRECTORY: objects, GIT_INDEX_FILE: indexFile });
		if (scaffold && branch !== 'main') {
			const main = 'refs/heads/main';
			await ownedMetadata(join(metadata, main));
			const exists = await run(['show-ref', '--verify', '--quiet', main])
				.then(() => true)
				.catch((cause) => {
					if (cause.code === 1) return false;
					throw cause;
				});
			if (!exists) await run(['update-ref', '--no-deref', main, scaffold, '0'.repeat(40)]);
		}
		const old = (await run(['rev-parse', '--verify', ref])).stdout.trim();
		if (!SHA.test(old) || old === commit) return;
		const succeeds = (args: string[]) =>
			run(args)
				.then(() => true)
				.catch((cause) => {
					if (cause.code === 1) return false;
					throw cause;
				});
		// Keep the operator's staged changes and independent Git commits intact.
		if (!(await succeeds(['diff-index', '--cached', '--quiet', old, '--']))) return;
		await run([
			'fetch',
			'--no-tags',
			'--no-recurse-submodules',
			'--no-auto-maintenance',
			'--',
			repo,
			commit
		]);
		if (!(await succeeds(['merge-base', '--is-ancestor', old, commit]))) return;
		const nextIndex = join(isolated, 'next-index');
		await run(['read-tree', commit], nextIndex);
		await lock.writeFile(await readFile(nextIndex));
		await lock.close();
		if (!(await followsBranch())) return;
		await run(['update-ref', '--no-deref', ref, commit, old]);
		try {
			await rename(lockPath, index);
			installed = true;
		} catch (cause) {
			await run(['update-ref', '--no-deref', ref, old, commit]);
			throw cause;
		}
	} finally {
		await lock.close().catch(() => {});
		if (!installed) await rm(lockPath, { force: true });
		if (scratch) await rm(scratch, { recursive: true, force: true });
	}
}
