import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { parseAppManifest } from './manifest.js';

const run = promisify(execFile);
const COMMIT = /^[0-9a-f]{40}$/;
const MAX_READ = 4 * 1024 * 1024;

/** Validate a Git transport URL without accepting credentials or executable transports. */
export function artifactRemote(input: string): string {
	// Reject spaces, control characters and backslashes. Dashes are valid in hosts and paths.
	const unsafe = [...input].some(
		(char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127 || char === '\\'
	);
	if (input.length > 2048 || unsafe) {
		throw new Error('Use an HTTPS or SSH repository URL.');
	}
	// Accept the common GitLab/GitHub SCP spelling by normalizing it before Git sees it.
	const scp = /^git@([A-Za-z0-9.-]+):([A-Za-z0-9_./-]+)$/.exec(input);
	const value = scp ? `ssh://git@${scp[1]}/${scp[2]}` : input;
	let remote: URL;
	try {
		if (!/^(https|ssh):\/\//.test(value)) throw new Error();
		remote = new URL(value);
	} catch {
		throw new Error('Use an HTTPS or SSH repository URL.');
	}
	if (
		!['https:', 'ssh:'].includes(remote.protocol) ||
		!remote.hostname ||
		remote.pathname === '/' ||
		!/^\/[A-Za-z0-9_./-]+$/.test(remote.pathname) ||
		remote.pathname
			.split('/')
			.some((part, index) => index > 0 && (!part || part === '.' || part === '..')) ||
		remote.password ||
		remote.search ||
		remote.hash ||
		(remote.protocol === 'https:' && remote.username) ||
		(remote.protocol === 'ssh:' && remote.username !== 'git')
	) {
		throw new Error(
			'Use an HTTPS or git SSH repository URL without credentials, query or fragment.'
		);
	}
	return remote.href;
}

/** Compare repository files as bytes, with no package or lockfile scripts evaluated. */
export function matchingTemplate(actual: Buffer, expected: Buffer): boolean {
	const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
	return hash(actual) === hash(expected);
}

/** Read from an initialized bare object store. Never check out a tree while reviewing it. */
async function git(path: string, args: string[]): Promise<Buffer> {
	const result = await run('git', ['--git-dir', path, '-c', 'core.hooksPath=/dev/null', ...args], {
		encoding: 'buffer',
		maxBuffer: MAX_READ,
		timeout: 20_000,
		env: {
			PATH: process.env.PATH,
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_NO_REPLACE_OBJECTS: '1'
		}
	});
	return result.stdout;
}

/** Inspect the exact object and accept only regular files and directories in an app tree. */
async function verifyTree(path: string, commit: string) {
	const output = await git(path, ['ls-tree', '-r', '-z', '--full-tree', commit]);
	for (const record of output.toString('utf8').split('\0')) {
		if (!record) continue;
		const tab = record.indexOf('\t');
		const mode = record.slice(0, tab).split(' ')[0];
		const name = record.slice(tab + 1);
		if (
			!['100644', '100755'].includes(mode) ||
			name
				.split('/')
				.some(
					(segment) =>
						!segment ||
						segment === '.' ||
						segment === '..' ||
						['.git', '.env', 'node_modules', '.svelte-kit', 'build'].includes(
							segment.toLowerCase()
						) ||
						segment.toLowerCase().startsWith('.env.') ||
						segment.includes('\\') ||
						[...segment].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
				)
		)
			throw new Error('App source contains a link, submodule or reserved path.');
	}
}

/** Review a fetched commit against the current runner template without running it. */
export async function reviewAppCommit(
	path: string,
	commit: string,
	template: { packageJson: Buffer; packageLock: Buffer }
) {
	if (!COMMIT.test(commit)) throw new Error('Select an exact Git commit.');
	const kind = await git(path, ['cat-file', '-t', commit]);
	if (kind.toString('utf8').trim() !== 'commit') throw new Error('Select a Git commit.');
	await verifyTree(path, commit);
	const [manifest, packageJson, packageLock] = await Promise.all([
		git(path, ['show', `${commit}:devharbour.app.json`]),
		git(path, ['show', `${commit}:package.json`]),
		git(path, ['show', `${commit}:package-lock.json`])
	]).catch(() => {
		throw new Error('The app needs devharbour.app.json, package.json and package-lock.json.');
	});
	if (
		!matchingTemplate(packageJson, template.packageJson) ||
		!matchingTemplate(packageLock, template.packageLock)
	) {
		throw new Error('This app does not match the runner template dependency files.');
	}
	return { commit, manifest: parseAppManifest(manifest.toString('utf8')) };
}

/** Select a newer DevHarbour release tag from ls-remote output, ignoring unrelated refs. */
export function newestAppTag(output: string, installedRef: string): string | undefined {
	const pattern = /^refs\/tags\/v([1-9][0-9]{0,8})$/;
	const current = pattern.exec(
		installedRef.startsWith('refs/') ? installedRef : `refs/tags/${installedRef}`
	);
	if (!current) return;
	let newest = Number(current[1]);
	let ref: string | undefined;
	for (const line of output.split('\n')) {
		const [commit, name, extra] = line.split('\t');
		if (!COMMIT.test(commit) || !name || extra !== undefined) continue;
		const tag = pattern.exec(name);
		if (!tag || Number(tag[1]) <= newest) continue;
		newest = Number(tag[1]);
		ref = name;
	}
	return ref;
}
