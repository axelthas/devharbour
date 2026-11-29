/** Observe a declared choice from the running containers of one verified Compose target. */
import { execFile } from 'node:child_process';
import type { ChoiceHost, ChoiceObservation } from '../stackKinds/types.js';
import { INSTANCE_LABEL, VOLUME_IDENTITY_LABEL } from './composeInstanceOverride.js';
import { InstanceRequestError, actionServices, matchesTarget } from './composeInstanceService.js';
import { findInstanceRecord } from './composeInstances.js';
import {
	classifyStack,
	composeEnvironment,
	loadComposeInstanceSource,
	type ComposeTarget,
	type ContainerListFilter,
	type ListedContainer
} from './composeSandbox.js';
import type { KindObservation } from './kindDescriptor.js';
import { runningServices, stackSetup } from './composeSetups.js';
import { setupTargets } from '../stackKinds/setups.js';

const MAX_BYTES = 16 * 1024;
const READ_TIMEOUT_MS = 5_000;
const OBSERVATION_TIMEOUT_MS = 15_000;
const CONCURRENCY = 8;

type FileRead = { status: 'read'; text: string } | { status: 'unreadable' | 'invalid' };

/** Read only a regular file. The path is a positional argument to a fixed script. */
function readPropertyFile(id: string, path: string, signal: AbortSignal): Promise<FileRead> {
	if (!/^[a-f0-9]{64}$/.test(id) || signal.aborted)
		return Promise.resolve({ status: 'unreadable' });
	return new Promise((resolve) => {
		execFile(
			'docker',
			[
				'exec',
				id,
				'/bin/sh',
				'-c',
				'[ -f "$1" ] || exit 1; exec head -c "$2" "$1"',
				'devharbour-observe',
				path,
				String(MAX_BYTES + 1)
			],
			{
				env: composeEnvironment(),
				timeout: READ_TIMEOUT_MS,
				signal,
				maxBuffer: MAX_BYTES + 1,
				encoding: 'buffer'
			},
			(error, stdout) => {
				if (error) resolve({ status: 'unreadable' });
				else if (stdout.length > MAX_BYTES) resolve({ status: 'invalid' });
				else {
					try {
						resolve({
							status: 'read',
							text: new TextDecoder('utf-8', { fatal: true }).decode(stdout)
						});
					} catch {
						resolve({ status: 'invalid' });
					}
				}
			}
		);
	});
}

/** Match exactly one literal property and return only its declared option ID. */
export function observedOption(text: string, spec: KindObservation): string | undefined {
	let option: string | undefined;
	let found = false;
	for (const line of text.split('\n')) {
		const equals = line.indexOf('=');
		if (equals < 0 || line.slice(0, equals).trim() !== spec.key) continue;
		if (found) return undefined;
		found = true;
		const value = line.slice(equals + 1).trim();
		if (Object.hasOwn(spec.values, value)) option = spec.values[value];
	}
	return option;
}

/** Verify all containers in the project before any file is read. */
export function verifyObservationOwnership(
	containers: ListedContainer[],
	project: string,
	target: ComposeTarget,
	volumeIdentity?: string
): void {
	const foreign = containers.some(
		({ Labels }) =>
			Labels?.['com.docker.compose.project'] !== project ||
			(volumeIdentity !== undefined &&
				(Labels[INSTANCE_LABEL] !== project || Labels[VOLUME_IDENTITY_LABEL] !== volumeIdentity))
	);
	if (
		foreign ||
		(volumeIdentity === undefined &&
			classifyStack(containers, [target.projectDirectory, target.canonicalProjectDirectory])
				.ownership === 'other')
	)
		throw new InstanceRequestError(409, 'Could not verify ownership of the Compose project');
}

/** Sample all observed services and represent absent services without inventing containers. */
export async function sampleChoice(
	services: string[],
	containers: ListedContainer[],
	spec: KindObservation,
	signal: AbortSignal,
	read = readPropertyFile
): Promise<Pick<ChoiceObservation, 'status' | 'option' | 'verified' | 'hosts'>> {
	const selected = new Set(services);
	const byService = new Map<string, ListedContainer[]>();
	for (const container of containers) {
		const service = container.Labels?.['com.docker.compose.service'];
		if (
			!service ||
			!selected.has(service) ||
			container.Labels?.['com.docker.compose.oneoff']?.toLowerCase() === 'true'
		)
			continue;
		const members = byService.get(service) ?? [];
		members.push(container);
		byService.set(service, members);
	}
	const inputs = services.flatMap((service): { service: string; node?: ListedContainer }[] => {
		const members = byService.get(service);
		return members ? members.map((node) => ({ service, node })) : [{ service }];
	});
	const hosts: ChoiceHost[] = [];
	let index = 0;
	/** Process one queue slot at a time to cap concurrent Docker reads. */
	async function worker() {
		while (index < inputs.length) {
			const slot = index++;
			const { service, node } = inputs[slot];
			if (!node) {
				hosts[slot] = { service, status: 'missing' };
				continue;
			}
			const host = {
				service,
				container: node.Names?.[0]?.replace(/^\//, '') || node.Id.slice(0, 12)
			};
			if (node.State !== 'running') {
				hosts[slot] = { ...host, status: 'stopped' };
				continue;
			}
			const result = signal.aborted
				? { status: 'unreadable' as const }
				: await read(node.Id, spec.path, signal).catch(() => ({ status: 'unreadable' as const }));
			if (result.status !== 'read') {
				hosts[slot] = { ...host, status: result.status };
				continue;
			}
			const option = observedOption(result.text, spec);
			hosts[slot] = option
				? { ...host, status: 'observed', option }
				: { ...host, status: 'invalid' };
		}
	}
	await Promise.all(Array.from({ length: Math.min(CONCURRENCY, inputs.length) }, worker));
	const observations = hosts.filter((host) => host.status === 'observed');
	const unique = new Set(observations.map((host) => host.option));
	const verified = observations.length;
	if (unique.size > 1) return { status: 'mixed', verified, hosts };
	if (!verified) return { status: 'unknown', verified, hosts };
	return {
		status: verified === hosts.length ? 'verified' : 'incomplete',
		option: observations[0].option,
		verified,
		hosts
	};
}

/** Resolve an explicit selection without creating version overrides or running a choice action. */
export async function observeChoice(input: {
	workspaceRoot: string;
	target: ComposeTarget;
	project: string | null;
	instance: string | null;
	action: string | null;
	listContainers: (options: ContainerListFilter) => Promise<ListedContainer[]>;
	signal: AbortSignal;
}): Promise<ChoiceObservation> {
	if (
		!input.project ||
		!/^[a-z0-9][a-z0-9_-]{0,127}$/.test(input.project) ||
		!input.action ||
		!/^[a-z0-9][a-z0-9-]{0,63}$/.test(input.action)
	)
		throw new InstanceRequestError(400, 'Invalid observation target');
	const { target, action: id } = input;
	const source = await loadComposeInstanceSource(target, undefined, { readOnly: true });
	const actions = source.declaration?.actions;
	const action = actions && Object.hasOwn(actions, id) ? actions[id] : undefined;
	if (!action?.observe) throw new InstanceRequestError(404, 'This choice has no observation');
	const record =
		input.instance === null
			? undefined
			: await findInstanceRecord(input.workspaceRoot, input.instance);
	const project = record?.project ?? source.projectName;
	if (project !== input.project || (record && !matchesTarget(record, target)))
		throw new InstanceRequestError(409, 'The observation target does not match the selection');
	const containers = await input.listContainers({
		all: true,
		filters: { label: [`com.docker.compose.project=${project}`] }
	});
	verifyObservationOwnership(containers, project, target, record?.volumeIdentity);
	const signal = AbortSignal.any([input.signal, AbortSignal.timeout(OBSERVATION_TIMEOUT_MS)]);
	// Hosts outside the active setup that do not run are not expected to report.
	const { counted } = setupTargets(
		actionServices(action, source),
		stackSetup(project, source, containers),
		runningServices(containers)
	);
	const sample = await sampleChoice(counted, containers, action.observe, signal);
	return { project, action: id, at: new Date().toISOString(), ...sample };
}
