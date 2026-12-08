/**
 * Branches and tags of the DevHarbour repository, for the local build setting.
 *
 * The list comes from `git ls-remote` against the fixed public repository. No checkout
 * is needed, and no credential is sent. The result is cached for a short time.
 */
import { execFile } from 'node:child_process';

export const SOURCE_REPOSITORY = 'https://github.com/axelthas/devharbour.git';
const CACHE_MS = 60_000;
const TIMEOUT_MS = 15_000;
/** The same ref rule as the host command: no option, no ref expression. */
const SAFE_REF = /^[a-zA-Z0-9_./-]+$/;

export interface SourceRefs {
	branches: string[];
	tags: string[];
	fetchedAt: number;
}

let cached: SourceRefs | undefined;

/** Report whether a ref name is acceptable as a build ref. */
export function isSafeRef(name: string): boolean {
	return SAFE_REF.test(name) && !name.startsWith('-') && !name.includes('..');
}

/** Parse `git ls-remote --heads --tags --refs` output. `main` is first; newer tags are first. */
export function parseLsRemote(output: string): Pick<SourceRefs, 'branches' | 'tags'> {
	const branches: string[] = [];
	const tags: string[] = [];
	for (const line of output.split('\n')) {
		const ref = line.split('\t')[1]?.trim();
		if (!ref) continue;
		if (ref.startsWith('refs/heads/')) {
			const name = ref.slice('refs/heads/'.length);
			if (isSafeRef(name)) branches.push(name);
		} else if (ref.startsWith('refs/tags/')) {
			const name = ref.slice('refs/tags/'.length);
			if (isSafeRef(name)) tags.push(name);
		}
	}
	branches.sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b)));
	tags.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
	return { branches, tags };
}

/** Run `git ls-remote` without a terminal prompt and with a time limit. */
function lsRemote(): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(
			'git',
			['ls-remote', '--heads', '--tags', '--refs', SOURCE_REPOSITORY],
			{
				timeout: TIMEOUT_MS,
				maxBuffer: 4_000_000,
				encoding: 'utf8',
				env: { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_TERMINAL_PROMPT: '0' }
			},
			(error, stdout) => (error ? reject(error) : resolve(stdout))
		);
	});
}

/** Return the branches and tags. `refresh` skips the cache. */
export async function listSourceRefs(refresh = false, now = Date.now()): Promise<SourceRefs> {
	if (!refresh && cached && now - cached.fetchedAt < CACHE_MS) return cached;
	cached = { ...parseLsRemote(await lsRemote()), fetchedAt: now };
	return cached;
}
