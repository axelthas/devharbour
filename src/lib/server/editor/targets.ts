/** Resolve an editor target from live Docker state. A browser supplies only a container ID. */
import { basename } from 'node:path';
import docker from '../docker.js';
import { isDevcontainer } from '../../devcontainerIdentity.js';
import { resolveRemoteUser } from '../devcontainerMetadata.js';
import { resolveContainerWorkspaceFolder } from '../workspaces.js';
import type { EditorSpec } from './sessions.js';
import { EDITOR_LABEL } from './workspace.js';

/** A refusal with an HTTP status and a message that is safe to show to the operator. */
export class EditorTargetError extends Error {
	constructor(
		readonly status: number,
		message: string
	) {
		super(message);
	}
}

/** Collect `customizations.vscode.extensions` from the merged devcontainer metadata label. */
export function devcontainerExtensions(labels: Record<string, string> | undefined): string[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(labels?.['devcontainer.metadata'] ?? '[]');
	} catch {
		return [];
	}
	const found = new Set<string>();
	for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
		const list = (entry as { customizations?: { vscode?: { extensions?: unknown } } } | null)
			?.customizations?.vscode?.extensions;
		if (!Array.isArray(list)) continue;
		for (const item of list) {
			if (typeof item !== 'string') continue;
			// A leading minus removes an extension that an earlier entry requested.
			if (item.startsWith('-')) found.delete(item.slice(1));
			else found.add(item);
		}
	}
	return [...found];
}

/** Build the editor specification of one running container. */
export async function containerEditorSpec(id: string): Promise<EditorSpec> {
	if (!/^[a-f0-9]{12,64}$/.test(id)) throw new EditorTargetError(400, 'Invalid container ID.');
	const info = await docker
		.getContainer(id)
		.inspect()
		.catch(() => undefined);
	const labels = info?.Config?.Labels ?? {};
	if (!info || !info.Id.startsWith(id) || labels[EDITOR_LABEL])
		throw new EditorTargetError(404, 'Container not found.');
	if (!info.State?.Running) throw new EditorTargetError(409, 'Start the container first.');
	const name = info.Name.replace(/^\//, '');
	const workdir = info.Config.WorkingDir || '/';
	if (!isDevcontainer(labels, info.Config.Image)) {
		return {
			kind: 'container',
			containerId: info.Id,
			containerName: name,
			title: labels['com.docker.compose.service'] ?? name,
			folder: workdir,
			extensions: []
		};
	}
	const remote = resolveRemoteUser(labels);
	if (remote.remoteUserError) throw new EditorTargetError(409, remote.remoteUserError);
	const local = labels['devcontainer.local_folder'];
	return {
		kind: 'devcontainer',
		containerId: info.Id,
		containerName: name,
		title: local ? basename(local) : name,
		user: remote.remoteUser,
		folder: (local && resolveContainerWorkspaceFolder(info.Mounts, local)) || workdir,
		extensions: devcontainerExtensions(labels)
	};
}
