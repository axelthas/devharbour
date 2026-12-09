/**
 * The workspace editor companion. It is one container from the image of this DevHarbour,
 * with the workspace root, the read-only editor runtime and a home volume. It has no Docker
 * socket, no DevHarbour credentials and no published port. The editor runs in it as the
 * operator's numeric user, so files keep their owner. The companion does not run the
 * DevHarbour entrypoint, so this module gives that user an account.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import docker from '../docker.js';
import { dashboardDockerId, instanceHostPath } from '../composeInstanceHostPath.js';
import { execCapture } from './exec.js';
import { EDITOR_ROOT, EDITOR_VOLUME } from './runtime.js';
import type { EditorSpec } from './sessions.js';

const HOME = '/home/editor';
const HOME_VOLUME = 'devharbour-editor-home';
/** Marks the companion and the runtime helper. Container discovery hides both. */
export const EDITOR_LABEL = 'devharbour.editor';
const SIGNATURE_LABEL = 'devharbour.editor.signature';

/**
 * Root script of the companion. `$0` is the home directory, `$1` the UID, `$2` the GID and
 * `$3` the account name. It does what the DevHarbour entrypoint does for the operator: a
 * group and an account for the numeric user, the home directory, and the history directory
 * that the zsh configuration of the image names. Git refuses a UID that has no account.
 * The script never changes an account of the image. It uses `editor-<uid>` when the name
 * belongs to another account or when `useradd` refuses the name.
 */
const PREPARE = [
	'set -eu',
	'add() { useradd --no-create-home --uid "$1" --gid "$2" --home-dir "$0" --shell /bin/zsh "$3"; }',
	'getent group "$2" >/dev/null 2>&1 || groupadd --gid "$2" "editor-$2"',
	'if ! getent passwd "$1" >/dev/null 2>&1; then',
	'name="$3"',
	'if getent passwd "$name" >/dev/null 2>&1; then name="editor-$1"; fi',
	'add "$1" "$2" "$name" || add "$1" "$2" "editor-$1"',
	'fi',
	'mkdir -p "$0" /dashboard-history',
	'chown "$1:$2" "$0" /dashboard-history'
].join('\n');

/** Editor-user script: copy the shell configuration of the image into a home without one. */
const SHELL_FILES =
	'for name in .zshrc .bashrc; do ' +
	'[ -e "$HOME/$name" ] || [ -L "$HOME/$name" ] || cp "/opt/dashboard-shell/$name" "$HOME/$name"; ' +
	'done';

/** A refusal with a message that is safe to show to the operator. */
export class WorkspaceEditorError extends Error {}

/** Account name for the editor user: the operator's name in this DevHarbour, or `editor`. */
function accountName(): string {
	try {
		const name = userInfo().username;
		if (/^[a-zA-Z_][a-zA-Z0-9_-]{0,31}$/.test(name)) return name;
	} catch {
		// This process has no account, for example in a development container.
	}
	return 'editor';
}

/** Find this DevHarbour container and the Docker-host path of the workspace root. */
async function selfContainer(workspaceRoot: string) {
	const id = dashboardDockerId(await readFile('/proc/self/mountinfo', 'utf8').catch(() => ''));
	if (!id)
		throw new WorkspaceEditorError('The workspace editor needs DevHarbour to run in a container.');
	const info = await docker.getContainer(id).inspect();
	const host = instanceHostPath(workspaceRoot, info.Mounts ?? []);
	if ('reason' in host)
		throw new WorkspaceEditorError(
			`The workspace editor cannot mount the workspace: ${host.reason}.`
		);
	return { info, source: host.source };
}

/**
 * Give the numeric user an account, a home directory and a shell configuration in the
 * companion. The scripts change nothing when all three are in place, so the caller runs
 * this step before every start. Return the exec user and environment of the editor.
 */
export async function prepareWorkspaceUser(
	containerId: string,
	uid: number,
	gid: number,
	name: string
): Promise<{ user: string; env: string[] }> {
	// The home volume starts as root-owned, and the image has no account for the editor user.
	const prepared = await execCapture(
		containerId,
		['sh', '-c', PREPARE, HOME, String(uid), String(gid), name],
		{ user: '0:0' }
	);
	if (prepared.code !== 0) {
		console.error('[editor] Workspace account failed:', prepared.stderr.trim().slice(0, 500));
		throw new WorkspaceEditorError('The workspace editor cannot prepare its user account.');
	}
	const user = `${uid}:${gid}`;
	const env = [`HOME=${HOME}`];
	// Without a configuration, zsh starts its first-run questions in the editor terminal.
	await execCapture(containerId, ['sh', '-c', SHELL_FILES], { user, env }).catch(() => undefined);
	return { user, env };
}

/**
 * Create or reuse the companion, start it, and return the editor specification for it.
 * A companion from another image, workspace or user is replaced.
 */
export async function workspaceEditorSpec(workspaceRoot: string): Promise<EditorSpec> {
	const { info, source } = await selfContainer(workspaceRoot);
	const name = `${info.Name.replace(/^\//, '')}-editor`;
	const uid = process.getuid?.() ?? 0;
	const gid = process.getgid?.() ?? 0;
	const signature = createHash('sha256')
		.update(JSON.stringify([info.Image, source, workspaceRoot, uid, gid]))
		.digest('hex');
	let current = await docker
		.getContainer(name)
		.inspect()
		.catch(() => undefined);
	if (current && current.Config.Labels?.[EDITOR_LABEL] !== 'workspace')
		throw new WorkspaceEditorError(`Another container already uses the name ${name}.`);
	if (current && current.Config.Labels?.[SIGNATURE_LABEL] !== signature) {
		await docker.getContainer(current.Id).remove({ force: true });
		current = undefined;
	}
	if (!current) {
		const created = await docker.createContainer({
			name,
			Image: info.Image,
			Entrypoint: ['sleep', 'infinity'],
			Cmd: [],
			User: '0:0',
			WorkingDir: workspaceRoot,
			Labels: { [EDITOR_LABEL]: 'workspace', [SIGNATURE_LABEL]: signature },
			HostConfig: {
				Init: true,
				Binds: [
					`${source}:${workspaceRoot}`,
					`${EDITOR_VOLUME}:${EDITOR_ROOT}:ro`,
					`${HOME_VOLUME}:${HOME}`
				]
			}
		});
		current = await created.inspect();
	}
	if (!current.State.Running) await docker.getContainer(current.Id).start();
	const { user, env } = await prepareWorkspaceUser(current.Id, uid, gid, accountName());
	return {
		kind: 'workspace',
		containerId: current.Id,
		containerName: name,
		title: 'Workspace',
		user,
		env,
		folder: workspaceRoot,
		extensions: []
	};
}
