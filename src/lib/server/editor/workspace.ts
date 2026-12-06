/**
 * The workspace editor companion. It is one container from the image of this DevHarbour,
 * with the workspace root, the read-only editor runtime and a home volume. It has no Docker
 * socket, no DevHarbour credentials and no published port. The editor runs in it as the
 * operator's numeric user, so files keep their owner.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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

/** A refusal with a message that is safe to show to the operator. */
export class WorkspaceEditorError extends Error {}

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
	// The home volume starts as root-owned. Give it to the editor user once per start.
	const prepared = await execCapture(
		current.Id,
		['sh', '-c', 'mkdir -p "$0" && chown "$1" "$0"', HOME, `${uid}:${gid}`],
		{ user: '0:0' }
	);
	if (prepared.code !== 0)
		throw new WorkspaceEditorError('The workspace editor cannot prepare its home directory.');
	return {
		kind: 'workspace',
		containerId: current.Id,
		containerName: name,
		title: 'Workspace',
		user: `${uid}:${gid}`,
		env: [`HOME=${HOME}`],
		folder: workspaceRoot,
		extensions: []
	};
}
