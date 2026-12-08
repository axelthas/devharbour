/**
 * Create a workspace folder below the workspace root and clone a repository into it.
 *
 * A workspace that DevHarbour creates holds a marker file. Workspace discovery lists a
 * folder without a repository only when it has this marker, so other empty folders of
 * the workspace root stay hidden.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const WORKSPACE_MARKER = '.devharbour-workspace';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CLONE_TIMEOUT_MS = 15 * 60_000;

/** An error with a message for the operator and an HTTP status. */
export class WorkspaceError extends Error {
	constructor(
		message: string,
		public status = 400
	) {
		super(message);
	}
}

/** Report whether a folder name is one safe path segment. */
export function validName(name: unknown): name is string {
	return (
		typeof name === 'string' && NAME.test(name) && !name.endsWith('.') && name !== WORKSPACE_MARKER
	);
}

export type RepositoryUrl = { kind: 'https' | 'ssh'; url: string; name: string };

/**
 * Accept an HTTPS URL without credentials, an ssh:// URL, or the scp form user@host:path.
 * The folder name of the clone comes from the last path segment.
 */
export function parseRepositoryUrl(input: unknown): RepositoryUrl {
	if (typeof input !== 'string') throw new WorkspaceError('Enter the Git URL of the repository.');
	const url = input.trim();
	if (
		!url ||
		url.length > 2048 ||
		/[\s\\]/.test(url) ||
		url.startsWith('-') ||
		[...url].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
	)
		throw new WorkspaceError('Enter the Git URL of the repository.');
	let kind: 'https' | 'ssh';
	let path: string;
	const scp = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:([A-Za-z0-9._~/-]+)$/.exec(url);
	if (scp) {
		kind = 'ssh';
		path = scp[1];
	} else {
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			throw new WorkspaceError(
				'Use an https:// URL, an ssh:// URL, or the form git@host:group/repository.git.'
			);
		}
		if (parsed.protocol === 'https:') {
			if (parsed.username || parsed.password)
				throw new WorkspaceError(
					'Remove the user name and password from the URL. For a private repository, use an SSH URL.'
				);
			kind = 'https';
		} else if (parsed.protocol === 'ssh:') kind = 'ssh';
		else
			throw new WorkspaceError(
				'Use an https:// URL, an ssh:// URL, or the form git@host:group/repository.git.'
			);
		path = parsed.pathname;
	}
	const name = (path.replace(/\/+$/, '').split('/').pop() ?? '').replace(/\.git$/, '');
	if (!validName(name)) throw new WorkspaceError('The URL does not end with a repository name.');
	return { kind, url, name };
}

/** Return the workspace folder when the path is one folder directly below the root. */
export function workspaceFolder(root: string, path: unknown): string {
	if (
		typeof path !== 'string' ||
		!path.startsWith(root + '/') ||
		!validName(path.slice(root.length + 1))
	)
		throw new WorkspaceError('Invalid workspace path.');
	return path;
}

/** Create an empty workspace folder with its marker. An existing folder is refused. */
export async function createWorkspace(root: string, name: unknown): Promise<string> {
	if (!validName(name))
		throw new WorkspaceError(
			'Use 1 to 64 letters, digits, dots, hyphens or underscores. Start with a letter or digit.'
		);
	const path = join(root, name);
	if (existsSync(path)) throw new WorkspaceError(`A folder with the name ${name} exists.`, 409);
	try {
		await mkdir(path, { recursive: false });
		await writeFile(join(path, WORKSPACE_MARKER), '');
	} catch {
		throw new WorkspaceError(
			'The folder could not be created. Check the permissions of the workspace folder.',
			500
		);
	}
	return path;
}

/** Keep the last useful line of Git output, without a URL that could hold a credential. */
function gitMessage(stderr: string): string {
	const lines = stderr
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith('Cloning into'));
	const line = (lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines.pop() ?? '').replace(
		/\S+:\/\/\S+/g,
		'the repository'
	);
	return line.slice(0, 300);
}

/**
 * Clone a repository into a workspace folder. Git never prompts: a private HTTPS
 * repository fails with a message, and SSH uses only the connected agent.
 */
export async function cloneRepository(
	workspace: string,
	input: unknown,
	environment: NodeJS.ProcessEnv = process.env
): Promise<string> {
	const repository = parseRepositoryUrl(input);
	if (!existsSync(workspace)) throw new WorkspaceError('The workspace folder does not exist.', 404);
	if (repository.kind === 'ssh' && !environment.SSH_AUTH_SOCK)
		throw new WorkspaceError(
			'An SSH URL needs an SSH agent, and none is connected. Select an agent in Settings, Workspace and SSH, or use an HTTPS URL.',
			409
		);
	const target = join(workspace, repository.name);
	if (existsSync(target))
		throw new WorkspaceError(`The workspace already has a folder ${repository.name}.`, 409);
	const env: NodeJS.ProcessEnv = {
		PATH: environment.PATH,
		HOME: environment.HOME,
		GIT_TERMINAL_PROMPT: '0',
		GIT_ALLOW_PROTOCOL: 'https:ssh',
		GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
		...(environment.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: environment.SSH_AUTH_SOCK } : {})
	};
	const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
		const child = spawn('git', ['clone', '--', repository.url, target], {
			env,
			stdio: ['ignore', 'ignore', 'pipe']
		});
		let output = '';
		const timer = setTimeout(() => child.kill('SIGTERM'), CLONE_TIMEOUT_MS);
		child.stderr.on(
			'data',
			(data: Buffer) => (output = (output + data.toString('utf8')).slice(-8000))
		);
		child.on('error', () => {
			clearTimeout(timer);
			resolve({ code: null, stderr: 'git is not available' });
		});
		child.on('close', (status) => {
			clearTimeout(timer);
			resolve({ code: status, stderr: output });
		});
	});
	if (code !== 0) {
		// A failed clone can leave a partial folder; remove only the folder of this clone.
		await rm(target, { recursive: true, force: true }).catch(() => {});
		throw new WorkspaceError(`The clone failed. ${gitMessage(stderr)}`.trim(), 502);
	}
	return target;
}
