/**
 * Branches and tags of the DevHarbour repository, for the local build setting.
 *
 * A small bare mirror holds only the tip commit of every branch and tag (depth 1, no
 * trees, no files). That is enough for the names and their dates, so the Settings menu
 * can show the newest branch first, as the Git ref menu of a workspace repository does.
 * The repository is fixed and public; no credential is sent.
 */
import { execFile } from 'node:child_process';
import { mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { listRefs } from '$lib/server/git';
import type { RepoRefsResponse } from '$lib/types';

const execFileAsync = promisify(execFile);

export const SOURCE_REPOSITORY = 'https://github.com/axelthas/devharbour.git';
/** A read fetches again when the last fetch is older than this. */
const STALE_MS = 10 * 60_000;
const TIMEOUT_MS = 30_000;
/** The same ref rule as the host command: no option, no ref expression. */
const SAFE_REF = /^[a-zA-Z0-9_./-]+$/;
const GIT_ENV = {
	PATH: process.env.PATH ?? '/usr/bin:/bin',
	GIT_TERMINAL_PROMPT: '0',
	GIT_CONFIG_NOSYSTEM: '1'
};

let fetching: Promise<string> | undefined;

/** Report whether a ref name is acceptable as a build ref. */
export function isSafeRef(name: string): boolean {
	return SAFE_REF.test(name) && !name.startsWith('-') && !name.includes('..');
}

/** The directory of the bare mirror. It holds no secret and can be deleted at any time. */
export function mirrorPath(): string {
	return join(process.env.DEVHARBOUR_SOURCE_REFS_DIR ?? tmpdir(), 'devharbour-source-refs.git');
}

/** Time of the last fetch into the mirror, or undefined before the first fetch. */
async function lastFetch(mirror: string): Promise<Date | undefined> {
	try {
		return (await stat(join(mirror, 'FETCH_HEAD'))).mtime;
	} catch {
		return undefined;
	}
}

/** Create the mirror when it is absent, then fetch the tip of every branch and tag. */
async function runFetch(mirror: string, repository: string): Promise<string> {
	await mkdir(mirror, { recursive: true });
	const options = { env: GIT_ENV, timeout: TIMEOUT_MS, maxBuffer: 4_000_000 };
	await execFileAsync('git', ['init', '--quiet', '--bare', mirror], options);
	const { stdout, stderr } = await execFileAsync(
		'git',
		[
			'-C',
			mirror,
			'fetch',
			'--depth=1',
			'--filter=tree:0',
			'--prune',
			'--force',
			repository,
			'+refs/heads/*:refs/heads/*',
			'+refs/tags/*:refs/tags/*'
		],
		options
	);
	return (stdout + stderr).trim();
}

/** Fetch the mirror. Concurrent callers share one fetch. Returns the output of Git. */
export function fetchSourceRefs(
	mirror = mirrorPath(),
	repository = SOURCE_REPOSITORY
): Promise<string> {
	fetching ??= runFetch(mirror, repository).finally(() => {
		fetching = undefined;
	});
	return fetching;
}

/**
 * Return the branches and tags, each newest first, in the response shape of the Git ref menu.
 * A first read, and a read after `STALE_MS`, fetches first. When that fetch fails and the
 * mirror already has refs, the older refs are returned.
 */
export async function readSourceRefs(
	mirror = mirrorPath(),
	now = Date.now(),
	repository = SOURCE_REPOSITORY
): Promise<RepoRefsResponse> {
	const fetched = await lastFetch(mirror);
	if (!fetched || now - fetched.getTime() > STALE_MS) {
		try {
			await fetchSourceRefs(mirror, repository);
		} catch (cause) {
			if (!fetched) throw cause;
		}
	}
	const refs = await listRefs(mirror);
	const local = refs.local.filter((ref) => isSafeRef(ref.name));
	const tags = refs.tags.filter((ref) => isSafeRef(ref.name));
	return {
		branches: local.map((ref) => ref.name),
		tags: tags.map((ref) => ref.name),
		refs: { local, remote: [], tags, lastFetchedAt: (await lastFetch(mirror))?.toISOString() }
	};
}
