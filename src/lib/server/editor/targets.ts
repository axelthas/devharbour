/** Resolve an editor target from live Docker state. A browser supplies only a container ID. */
import { basename } from 'node:path';
import docker from '../docker.js';
import { isDevcontainer } from '../../devcontainerIdentity.js';
import { resolveRemoteUser } from '../devcontainerMetadata.js';
import { resolveContainerWorkspaceFolder } from '../workspaces.js';
import { artifactEditable } from '../artifacts/ownership.js';
import { inspectDraftApp } from '../artifacts/runner.js';
import { findWebApp, webAppBranchOf } from '../artifacts/webapps.js';
import { EDITOR_ROOT } from './runtime.js';
import type { EditorSpec } from './sessions.js';
import { EDITOR_LABEL } from './workspace.js';

const ARTIFACT_ID_LABEL = 'devharbour.artifact.id';
const ARTIFACT_ROLE_LABEL = 'devharbour.artifact.role';
/** The working tree of a web app branch in its draft runner. */
export const DRAFT_FOLDER = '/app';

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

/**
 * Return why a web app container cannot have an editor, or undefined when it can. Only the
 * draft runner of a branch is editable. Published runners and helpers stay read-only.
 */
export function artifactEditorRefusal(labels: Record<string, string>): string | undefined {
	const role = labels[ARTIFACT_ROLE_LABEL];
	if (!role) return;
	if (role !== 'draft')
		return 'A published web app runner is read-only. Open a branch of the app instead.';
	if (!/^[a-f0-9]{64}$/.test(labels[ARTIFACT_ID_LABEL] ?? ''))
		return 'This web app runner has no valid app ID.';
}

/**
 * Build the editor specification of a web app branch. The app record must name this exact
 * runner, Docker must confirm its ownership labels, and the operator must be able to edit
 * the app. The editor opens the branch working tree as the runner user.
 */
async function draftEditorSpec(
	info: Awaited<ReturnType<ReturnType<typeof docker.getContainer>['inspect']>>,
	name: string
): Promise<EditorSpec> {
	const labels = info.Config.Labels ?? {};
	const refusal = artifactEditorRefusal(labels);
	if (refusal) throw new EditorTargetError(409, refusal);
	const id = labels[ARTIFACT_ID_LABEL];
	const branch = await webAppBranchOf(id, info.Id);
	const app = await findWebApp(id, branch);
	if (!app?.draft || app.draft.container !== info.Id)
		throw new EditorTargetError(404, 'This runner is not a branch of the web app.');
	if (!app.draft.active) throw new EditorTargetError(409, 'Resume the branch first.');
	const owned = await inspectDraftApp(docker, id, app.draft).catch(() => null);
	if (owned === null)
		throw new EditorTargetError(409, 'This runner does not belong to the branch.');
	if (!owned?.running) throw new EditorTargetError(409, 'Resume the branch first.');
	if (!(await artifactEditable(app, 'webapp')))
		throw new EditorTargetError(403, 'This web app is installed read-only. Fork it to edit.');
	// The root file system of a runner is read-only. A runner from before the runtime mount
	// cannot receive a copy, so it must start again.
	if (!(info.Mounts ?? []).some((mount) => mount.Destination === EDITOR_ROOT))
		throw new EditorTargetError(
			409,
			'Pause and resume this branch once. Its runner started before editors were available.'
		);
	return {
		kind: 'container',
		containerId: info.Id,
		containerName: name,
		title: branch ? `${app.name} · ${branch}` : app.name,
		user: 'node',
		folder: DRAFT_FOLDER,
		extensions: []
	};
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
	if (labels[ARTIFACT_ROLE_LABEL]) return draftEditorSpec(info, name);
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
