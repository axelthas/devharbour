/** Start or cancel one allowlisted Compose lifecycle action for a validated selection. */
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { randomUUID } from 'node:crypto';
import docker from '$lib/server/docker';
import { isComposeAction } from '$lib/composeCommands';
import {
	ComposeConfigError,
	ComposeTargetError,
	ComposeUnavailableError,
	inspectComposeTarget,
	resolveComposeServices,
	resolveComposeTarget
} from '$lib/server/composeSandbox';
import { localImageInfo } from '$lib/server/composeImages';
import { ComposeRunConflict, removeComposeRun, startComposeRun } from '$lib/server/composeRuns';
import { instanceHttpStatus, resolveInstanceRun } from '$lib/server/composeInstanceService';
import { rememberSetup, runningServices } from '$lib/server/composeSetups';
import type { ListedContainer } from '$lib/server/composeSandbox';
import { setupServices } from '$lib/stackKinds/setups';

const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT ?? '/workspaces';

export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json().catch(() => null);
	if (!body || typeof body !== 'object') throw error(400, 'Invalid JSON body');
	const fields = body as Record<string, unknown>;
	const { repoPath, repoName, files, envFile, profiles, tag, action, services, instance, setup } =
		fields;
	if (typeof repoName !== 'string' || !repoName.trim() || repoName.length > 200) {
		throw error(400, 'repoName is required');
	}
	if (!isComposeAction(action)) throw error(400, 'Unsupported Compose action');

	let target;
	let inspection;
	try {
		target = await resolveComposeTarget(WORKSPACE_ROOT, {
			repoPath,
			files,
			envFile,
			profiles,
			tag
		});
		// Resolve again at start time: the files or the live stack can change after a check.
		// This also writes the version override file that the run uses.
		inspection = await inspectComposeTarget(
			target,
			(options) => docker.listContainers(options),
			undefined,
			{ imageInfo: (reference) => localImageInfo(docker, reference) }
		);
	} catch (cause) {
		if (cause instanceof ComposeTargetError) throw error(400, cause.message);
		if (cause instanceof ComposeConfigError) throw error(422, cause.message);
		if (cause instanceof ComposeUnavailableError) throw error(503, cause.message);
		throw error(503, 'Could not inspect the Compose configuration. Check Docker availability.');
	}
	let selectedServices: string[];
	try {
		const available = inspection.services.map((service) => service.name);
		selectedServices = resolveComposeServices(services, available);
	} catch (cause) {
		if (cause instanceof ComposeTargetError) throw error(400, cause.message);
		throw cause;
	}
	// An instance runs under its own project; the original project's ownership does not apply.
	let instanceRun: Awaited<ReturnType<typeof resolveInstanceRun>> | undefined;
	if (instance !== undefined) {
		try {
			instanceRun = await resolveInstanceRun(docker as never, WORKSPACE_ROOT, target, instance);
		} catch (cause) {
			const mapped = instanceHttpStatus(cause);
			throw error(mapped.status, mapped.message);
		}
	}
	if (!instanceRun && inspection.ownership === 'other') {
		throw error(
			409,
			`Project "${inspection.projectName}" already has containers from ${inspection.otherWorkingDirs.join(', ')}. ` +
				'Stop that stack from its own repository, or give this sandbox another project name.'
		);
	}
	const project = instanceRun?.record.project ?? inspection.projectName;
	const starts = action === 'up' || action === 'up-build' || action === 'up-pull';
	// A declared setup replaces the service list. Start then stops what runs outside it.
	let stopAfter: string[] = [];
	let setupId: string | null = null;
	if (setup !== undefined && action !== 'stop') {
		const declared = (inspection.kind.setups ?? []).find((item) => item.id === setup);
		if (!declared) throw error(400, 'Unknown setup');
		const names = inspection.services.map((service) => service.name);
		const dependencies = Object.fromEntries(
			inspection.services.map((service) => [service.name, service.dependsOn])
		);
		const chosen = setupServices(declared, names, dependencies);
		if (!chosen.length) throw error(422, 'The setup contains no service of this selection');
		selectedServices = chosen.length === names.length ? [] : chosen;
		setupId = declared.id;
		if (starts) {
			const containers = (await docker.listContainers({
				all: true,
				filters: { label: [`com.docker.compose.project=${project}`] }
			})) as ListedContainer[];
			stopAfter = runningServices(containers).filter((name) => !chosen.includes(name));
		}
	}
	// Start never pulls. Refuse before Compose fails on a missing registry image.
	if (action === 'up') {
		const missing = inspection.services.filter(
			(service) =>
				service.imagePresent === false &&
				(selectedServices.length === 0 || selectedServices.includes(service.name))
		);
		if (missing.length > 0) {
			const names = missing.map((service) => service.effectiveImage ?? service.image).join(', ');
			throw error(409, `Not on this host: ${names}. Use Pull or Pull and start.`);
		}
	}
	try {
		const run = startComposeRun(
			randomUUID(),
			target,
			repoName.trim(),
			instanceRun?.record.project ?? inspection.projectName,
			action,
			selectedServices,
			{
				overrideFile: inspection.overrideFile,
				...(instanceRun ? { instance: instanceRun.instance } : {}),
				...(stopAfter.length ? { stopAfter } : {})
			}
		);
		// Start with a setup selects it; Start with a custom service list clears the selection.
		if (starts) await rememberSetup(project, setupId).catch(() => {});
		return json({
			id: run.id,
			repoPath: run.repoPath,
			projectName: instanceRun?.record.project ?? inspection.projectName,
			...(run.tag ? { tag: run.tag } : {})
		});
	} catch (cause) {
		if (cause instanceof ComposeRunConflict) throw error(409, cause.message);
		throw error(503, 'Could not start Compose. Check terminal capacity.');
	}
};

export const DELETE: RequestHandler = async ({ request }) => {
	const body = await request.json().catch(() => null);
	if (!body || typeof body !== 'object') throw error(400, 'Invalid JSON body');
	const { id } = body as Record<string, unknown>;
	if (typeof id !== 'string' || !id.trim()) throw error(400, 'id is required');
	await removeComposeRun(id.trim());
	return json({ success: true });
};
