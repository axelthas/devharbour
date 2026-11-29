import type { ChoiceOutcome } from '../stackKinds/types.js';
/**
 * Server-only orchestration for Compose instances: create, review a plan, resolve a run target,
 * and run declared kind actions. Every input is revalidated here; routes only map errors.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { composeGlobalArgs, type ComposeInstanceCommand } from '../composeCommands.js';
import { collectInstanceOccupancy } from './composeInstanceOccupancy.js';
import { dashboardDockerId, instanceHostPath } from './composeInstanceHostPath.js';
import { INSTANCE_LABEL, VOLUME_IDENTITY_LABEL } from './composeInstanceOverride.js';
import { SANDBOX_TAG_LABEL } from '../imageReference.js';
import { prepareInstance } from './composeInstancePrepare.js';
import {
	findInstanceRecord,
	listInstanceRecords,
	instanceDigest,
	instanceRoot,
	replanInstance,
	reserveInstance,
	type InstanceRecord
} from './composeInstances.js';
import type { InstancePool } from './composeInstancePlan.js';
import { getActiveComposeRuns, reserveProjectRemoval } from './composeRuns.js';
import {
	classifyStack,
	composeEnvironment,
	composeOverrideDirectory,
	loadComposeInstanceSource,
	resolveComposeTarget,
	type ComposeInstanceSource,
	type ComposeTarget,
	type ContainerListFilter,
	type ListedContainer
} from './composeSandbox.js';
import type { KindAction } from './kindDescriptor.js';
import type { ComposeSelection } from '../composeCommands.js';
import type { KindDescriptor } from '../stackKinds/types.js';
import { runningServices, stackSetup } from './composeSetups.js';
import { setupTargets, type ActiveSetup } from '../stackKinds/setups.js';

const CHECK_TIMEOUT_MS = 30_000;
const ACTION_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 4 * 1024 * 1024;

/** An expected refusal with an HTTP status and an operator message without config values. */
export class InstanceRequestError extends Error {
	readonly status: 400 | 404 | 409 | 422 | 503;
	constructor(status: 400 | 404 | 409 | 422 | 503, message: string) {
		super(message);
		this.name = 'InstanceRequestError';
		this.status = status;
	}
}

/** The Docker client operations this module needs. */
export interface InstanceDocker {
	listNetworks(): Promise<unknown>;
	listContainers(options: object): Promise<unknown>;
	listVolumes(): Promise<unknown>;
	getContainer(id: string): { inspect(): Promise<{ Mounts?: unknown[] }> };
}

/** Client-safe summary of one instance. */
export interface InstanceSummary {
	project: string;
	slot: number;
	state: InstanceRecord['state'];
	subnets: string[];
	createdAt: string;
}

/** Strip digests, identity and paths. */
export function instanceSummary(record: InstanceRecord): InstanceSummary {
	const { project, slot, state, subnets, createdAt } = record;
	return { project, slot, state, subnets, createdAt };
}

/** Operator pool settings from the environment; Settings integration reads the same keys. */
export function instancePool(env: NodeJS.ProcessEnv = process.env): InstancePool {
	const reserved = (env.DEVHARBOUR_INSTANCE_RESERVED ?? '').split(/[\s,]+/).filter(Boolean);
	return {
		...(env.DEVHARBOUR_INSTANCE_POOL ? { defaultSubnet: env.DEVHARBOUR_INSTANCE_POOL } : {}),
		...(reserved.length ? { occupiedSubnets: reserved } : {})
	};
}

/** Run one literal docker command with the filtered environment and a deadline. */
function docker(
	args: string[],
	cwd: string,
	timeout: number,
	extraEnv: Record<string, string> = {}
): Promise<{ stdout: string; code: number }> {
	return new Promise((resolve) => {
		execFile(
			'docker',
			args,
			{
				cwd,
				env: { ...composeEnvironment(), ...extraEnv },
				timeout,
				maxBuffer: MAX_BUFFER,
				encoding: 'utf8'
			},
			(cause, stdout) => {
				const code = cause ? Number((cause as { code?: unknown }).code) || 1 : 0;
				resolve({ stdout: stdout ?? '', code });
			}
		);
	});
}

/** The instance arguments for Compose. */
function instanceCommand(root: string, record: InstanceRecord): ComposeInstanceCommand {
	return { projectName: record.project, overrideFile: join(root, record.project, 'override.yaml') };
}

/** The instance environment that interpolation may use. */
function instanceEnv(record: InstanceRecord): Record<string, string> {
	return { DEVHARBOUR_INSTANCE: record.project, DEVHARBOUR_SLOT: String(record.slot) };
}

/** Same repository and same selection (files, profiles, env file). The version may change. */
export function matchesTarget(record: InstanceRecord, target: ComposeTarget): boolean {
	const a = record.selection;
	const b = target.selection;
	return (
		record.canonicalRepoPath === target.canonicalRepoPath &&
		JSON.stringify([a.files, a.profiles, a.envFile ?? '']) ===
			JSON.stringify([b.files, b.profiles, b.envFile ?? ''])
	);
}

/** Map a dashboard path to the Docker host path through this container's own bind mounts. */
async function hostPathFor(client: InstanceDocker, path: string, fileId: string): Promise<string> {
	const mountInfo = await readFile('/proc/self/mountinfo', 'utf8').catch(() => '');
	const id = dashboardDockerId(mountInfo);
	if (!id && !existsSync('/.dockerenv')) return path;
	if (!id)
		throw new InstanceRequestError(
			503,
			`Cannot mount instance file "${fileId}": could not identify the DevHarbour container.`
		);
	const info = await client
		.getContainer(id)
		.inspect()
		.catch(() => {
			throw new InstanceRequestError(
				503,
				`Cannot mount instance file "${fileId}": Docker could not inspect the DevHarbour container. Check the dashboard's Docker connection.`
			);
		});
	const result = instanceHostPath(path, (info.Mounts ?? []) as never[]);
	if ('reason' in result)
		throw new InstanceRequestError(
			409,
			`Cannot mount instance file "${fileId}": ${result.reason}.`
		);
	return result.source;
}

/** Shared adapters for reservation and preparation. */
function adapters(
	client: InstanceDocker,
	target: ComposeTarget,
	source: ComposeInstanceSource,
	root: string
) {
	return {
		getOccupancy: () =>
			collectInstanceOccupancy({
				listNetworks: () => client.listNetworks(),
				listContainers: (options) => client.listContainers(options),
				listVolumes: () => client.listVolumes()
			}),
		getComposeVersion: async () =>
			(
				await docker(['compose', 'version', '--short'], target.projectDirectory, CHECK_TIMEOUT_MS)
			).stdout.trim(),
		getSourceConfig: async () => (await loadComposeInstanceSource(target)).raw,
		hostPath: (path: string, fileId: string) => hostPathFor(client, path, fileId),
		checkConfig: async (record: InstanceRecord, overridePath: string) => {
			const args = [
				...composeGlobalArgs(target.repoPath, target.selection, source.overrideFile, {
					projectName: record.project,
					overrideFile: overridePath
				}),
				'config',
				'--format',
				'json'
			];
			const result = await docker(
				args,
				target.projectDirectory,
				CHECK_TIMEOUT_MS,
				instanceEnv(record)
			);
			if (result.code !== 0)
				throw new InstanceRequestError(422, 'Compose rejected the instance configuration');
			try {
				return JSON.parse(result.stdout);
			} catch {
				throw new InstanceRequestError(422, 'Compose returned unreadable instance configuration');
			}
		},
		root
	};
}

/** Reserve a slot, write the override and files, and verify the merged configuration. Starts nothing. */
export async function createInstance(
	client: InstanceDocker,
	workspaceRoot: string,
	target: ComposeTarget
): Promise<{ instance: InstanceSummary; warnings: string[] }> {
	const source = await loadComposeInstanceSource(target);
	const root = await instanceRoot(workspaceRoot);
	const io = adapters(client, target, source, root);
	const { record, plan } = await reserveInstance({
		workspaceRoot,
		canonicalRepoPath: target.canonicalRepoPath,
		selection: target.selection,
		resolvedConfig: source.raw,
		pool: instancePool(),
		policy: source.declaration?.instances,
		kind: source.kind,
		getOccupancy: io.getOccupancy
	});
	const ready = await prepareInstance({
		workspaceRoot,
		project: record.project,
		plan,
		policy: source.declaration?.instances,
		kind: source.kind,
		...io
	});
	return { instance: instanceSummary(ready), warnings: plan.warnings };
}

/** Recompute a drifted plan on the same slot and identity, then prepare it again. */
export async function reviewInstancePlan(
	client: InstanceDocker,
	workspaceRoot: string,
	target: ComposeTarget,
	project: string
): Promise<{ instance: InstanceSummary; warnings: string[] }> {
	const before = await findInstanceRecord(workspaceRoot, project);
	if (!matchesTarget(before, target))
		throw new InstanceRequestError(409, 'The instance belongs to another selection');
	const source = await loadComposeInstanceSource(target);
	const root = await instanceRoot(workspaceRoot);
	const io = adapters(client, target, source, root);
	const { plan } = await replanInstance({
		workspaceRoot,
		project,
		resolvedConfig: source.raw,
		pool: instancePool(),
		policy: source.declaration?.instances,
		kind: source.kind,
		getOccupancy: io.getOccupancy
	});
	const ready = await prepareInstance({
		workspaceRoot,
		project,
		plan,
		policy: source.declaration?.instances,
		kind: source.kind,
		owned: { subnets: before.subnets },
		...io
	});
	return { instance: instanceSummary(ready), warnings: plan.warnings };
}

/** A run target for one ready instance with no drift and no foreign containers. */
export async function resolveInstanceRun(
	client: InstanceDocker,
	workspaceRoot: string,
	target: ComposeTarget,
	project: unknown
): Promise<{ record: InstanceRecord; instance: ComposeInstanceCommand & { slot: number } }> {
	if (typeof project !== 'string') throw new InstanceRequestError(400, 'Invalid instance');
	let record: InstanceRecord;
	try {
		record = await findInstanceRecord(workspaceRoot, project);
	} catch {
		throw new InstanceRequestError(404, 'No such instance');
	}
	if (!matchesTarget(record, target))
		throw new InstanceRequestError(409, 'The instance belongs to another selection');
	if (record.state !== 'ready')
		throw new InstanceRequestError(409, `The instance is ${record.state}. Review the plan first.`);
	const source = await loadComposeInstanceSource(target);
	if (
		instanceDigest(source.raw) !== record.sourceDigest ||
		instanceDigest(source.kind) !== record.kindDigest ||
		instanceDigest(source.declaration?.instances ?? null) !== record.policyDigest
	)
		throw new InstanceRequestError(
			409,
			'The Compose source changed since the plan. Review the plan first.'
		);
	const containers = await client.listContainers({
		all: true,
		filters: { label: [`com.docker.compose.project=${record.project}`] }
	});
	if (!Array.isArray(containers))
		throw new InstanceRequestError(503, 'Could not read Docker containers');
	for (const item of containers as { Labels?: Record<string, string> }[]) {
		if (
			item.Labels?.[INSTANCE_LABEL] !== record.project ||
			item.Labels?.[VOLUME_IDENTITY_LABEL] !== record.volumeIdentity
		)
			throw new InstanceRequestError(
				409,
				'The project has containers that do not belong to this instance'
			);
	}
	const root = await instanceRoot(workspaceRoot);
	return { record, instance: { ...instanceCommand(root, record), slot: record.slot } };
}

/** Services that an action targets: an explicit list or every service outside a role. */
export function actionServices(action: KindAction, source: ComposeInstanceSource): string[] {
	if (Array.isArray(action.services))
		return action.services.filter((name) => source.services.includes(name));
	const role = action.services.exceptRole;
	return source.services.filter((name) => source.kind.services?.[name]?.role !== role);
}

export type ActionResult = 'ok' | 'partial' | 'failed';
const g = globalThis as typeof globalThis & {
	__kindActionState?: Map<string, Record<string, ChoiceOutcome>>;
};
const actionState = (g.__kindActionState ??= new Map());

/** Last successful or partial value per project and action. Process memory only. */
export function kindActionState(project: string) {
	return actionState.get(project) ?? {};
}

/**
 * Run one declared choice action. The browser sends only the action id and an option; argv comes
 * from the validated declaration. Holds the project exclusively, so no Compose run overlaps.
 */
export async function runKindAction(input: {
	client: InstanceDocker;
	workspaceRoot: string;
	target: ComposeTarget;
	instance?: string;
	action: unknown;
	option: unknown;
	confirmed: unknown;
}): Promise<ChoiceOutcome & { project: string }> {
	const source = await loadComposeInstanceSource(input.target);
	if (
		typeof input.action !== 'string' ||
		!source.declaration?.actions ||
		!Object.hasOwn(source.declaration.actions, input.action)
	)
		throw new InstanceRequestError(400, 'Unknown action');
	const action = source.declaration.actions[input.action];
	if (typeof input.option !== 'string' || !action.options.includes(input.option))
		throw new InstanceRequestError(400, 'Unknown option');
	if (action.confirm.includes(input.option) && input.confirmed !== true)
		throw new InstanceRequestError(409, 'This option needs confirmation');
	let project = source.projectName;
	let instance: ComposeInstanceCommand | undefined;
	let env: Record<string, string> = {};
	if (input.instance !== undefined) {
		const resolved = await resolveInstanceRun(
			input.client,
			input.workspaceRoot,
			input.target,
			input.instance
		);
		project = resolved.record.project;
		instance = resolved.instance;
		env = instanceEnv(resolved.record);
	}
	// Live containers matter only when the kind declares setups.
	const containers = source.kind.setups?.length
		? ((await input.client.listContainers({
				all: true,
				filters: { label: [`${PROJECT_LABEL}=${project}`] }
			})) as ListedContainer[])
		: [];
	const running = runningServices(containers);
	const setup = stackSetup(project, source, containers);
	// Count only what the active setup expects, plus anything that runs anyway.
	const { counted: services, skipped } = setupTargets(
		actionServices(action, source),
		setup,
		running
	);
	if (!services.length) throw new InstanceRequestError(422, 'The action targets no service');
	const release = reserveProjectRemoval(project);
	try {
		const base = composeGlobalArgs(
			input.target.repoPath,
			input.target.selection,
			source.overrideFile,
			instance
		);
		const substitute = (argv: string[]) =>
			argv.map((arg) => arg.replaceAll('{option}', input.option as string));
		const results: { service: string; result: 'ok' | 'failed' }[] = [];
		for (const service of services) {
			// A setup service that does not run fails without a Compose call.
			if (setup && !running.includes(service)) {
				results.push({ service, result: 'failed' });
				continue;
			}
			const run = await docker(
				[...base, 'exec', '-T', service, ...substitute(action.argv)],
				input.target.projectDirectory,
				ACTION_TIMEOUT_MS,
				env
			);
			let ok = run.code === 0;
			if (ok && action.readBack) {
				const check = await docker(
					[...base, 'exec', '-T', service, ...substitute(action.readBack)],
					input.target.projectDirectory,
					ACTION_TIMEOUT_MS,
					env
				);
				ok = check.code === 0;
			}
			results.push({ service, result: ok ? 'ok' : 'failed' });
		}
		const passed = results.filter((item) => item.result === 'ok').length;
		const result: ActionResult =
			passed === results.length ? 'ok' : passed > 0 ? 'partial' : 'failed';
		const outcome: ChoiceOutcome = {
			value: input.option,
			at: new Date().toISOString(),
			result,
			services: results,
			readBackPassed: !!action.readBack && result === 'ok',
			...(skipped.length ? { skipped } : {}),
			...(setup ? { setup: setup.label } : {})
		};
		// A failed action never replaces the stored value.
		if (result !== 'failed') {
			actionState.set(project, {
				...kindActionState(project),
				[input.action]: outcome
			});
		}
		return { project, ...outcome };
	} finally {
		release();
	}
}

/** Map expected failures to a status and a value-free message; anything else is 503. */
export function instanceHttpStatus(cause: unknown): {
	status: 400 | 404 | 409 | 422 | 503;
	message: string;
} {
	if (cause instanceof InstanceRequestError)
		return { status: cause.status, message: cause.message };
	const name = cause instanceof Error ? cause.name : '';
	if (name === 'ComposeTargetError') return { status: 400, message: (cause as Error).message };
	if (
		name === 'ComposeConfigError' ||
		name === 'ComposeInstancePlanError' ||
		name === 'KindDescriptorError'
	)
		return { status: 422, message: (cause as Error).message };
	if (name === 'ComposeRunConflict') return { status: 409, message: (cause as Error).message };
	if (name === 'InstanceStoreError') return { status: 409, message: (cause as Error).message };
	if (name === 'ComposeUnavailableError') return { status: 503, message: (cause as Error).message };
	// Preparation and removal raise plain errors with fixed, value-free messages.
	if (name === 'Error' && cause instanceof Error && cause.message.length < 160)
		return { status: 409, message: cause.message };
	return {
		status: 503,
		message: 'Could not complete the instance operation. Check Docker availability.'
	};
}

/** What Docker Services needs to present one project. Client-safe. */
export interface StackDescription {
	project: string;
	kind: KindDescriptor;
	instance?: InstanceSummary;
	actionState: ReturnType<typeof kindActionState>;
	/** Fields that a declared action request must repeat; absent when the source is unknown */
	request?: { repoPath: string; instance?: string } & ComposeSelection;
	/** The run setup that counts results; absent when the kind declares no setups */
	setup?: ActiveSetup;
}

const GENERIC: KindDescriptor = { kind: 'generic', presenter: 'generic', source: 'default' };

const PROJECT_LABEL = 'com.docker.compose.project';
const WORKING_DIR_LABEL = 'com.docker.compose.project.working_dir';
const CONFIG_FILES_LABEL = 'com.docker.compose.project.config_files';
const ENV_FILE_LABEL = 'com.docker.compose.project.environment_file';

/** One label value shared by every container, or undefined when absent everywhere. */
function sharedLabel(containers: ListedContainer[], key: string): string | undefined | null {
	const values = new Set(containers.map((item) => item.Labels?.[key] ?? ''));
	if (values.size !== 1) return null;
	return [...values][0] || undefined;
}

/** A repository-relative path, or null when the absolute path is outside the repository. */
function inside(repoPath: string, path: string): string | null {
	const child = relative(repoPath, resolve(path));
	return child && !child.startsWith(`..${sep}`) && child !== '..' && !child.startsWith(sep)
		? child.split(sep).join('/')
		: null;
}

/**
 * Candidate original-sandbox selections from Compose labels. The candidates are untrusted until
 * the caller resolves the files, matches the project name and verifies container ownership.
 */
export function selectionCandidates(
	containers: ListedContainer[],
	overrideDirectory = composeOverrideDirectory()
): { repoPath: string; files: string[]; envFile?: string; profiles: string[]; tag?: string }[] {
	const nodes = containers.filter(
		(item) => item.Labels?.['com.docker.compose.oneoff']?.toLowerCase() !== 'true'
	);
	if (!nodes.length || nodes.some((item) => item.Labels?.[INSTANCE_LABEL])) return [];
	const workingDir = sharedLabel(nodes, WORKING_DIR_LABEL);
	const configFiles = sharedLabel(nodes, CONFIG_FILES_LABEL);
	const envFiles = sharedLabel(nodes, ENV_FILE_LABEL);
	if (!workingDir || !configFiles || envFiles === null) return [];
	const tags = new Set(nodes.flatMap((item) => item.Labels?.[SANDBOX_TAG_LABEL] || []));
	if (tags.size > 1) return [];
	const managed = resolve(overrideDirectory);
	const project = nodes[0].Labels?.[PROJECT_LABEL] ?? '';
	// A version override written by this or another DevHarbour data directory is not a source file.
	const versionOverride = (file: string) =>
		dirname(file) === managed ||
		(basename(dirname(file)) === 'compose-overrides' &&
			basename(file).startsWith(`${project}-`) &&
			/^[0-9a-f]{12}\.yaml$/.test(basename(file).slice(project.length + 1)));
	const files = configFiles
		.split(',')
		.map((file) => resolve(workingDir, file))
		.filter((file) => !versionOverride(file));
	const envFile = envFiles?.split(',');
	if (!files.length || (envFile && envFile.length !== 1)) return [];
	const candidates = [];
	for (const repoPath of [resolve(workingDir), dirname(resolve(workingDir))]) {
		const relativeFiles = files.map((file) => inside(repoPath, file));
		const relativeEnv = envFile ? inside(repoPath, resolve(workingDir, envFile[0])) : undefined;
		if (relativeFiles.some((file) => file === null) || relativeEnv === null) continue;
		candidates.push({
			repoPath,
			files: relativeFiles as string[],
			...(relativeEnv ? { envFile: relativeEnv } : {}),
			profiles: [],
			...(tags.size ? { tag: [...tags][0] } : {})
		});
	}
	return candidates;
}

/**
 * Describe a project by its instance record, the newest DevHarbour run of that project, or the
 * Compose labels of its containers. Labels identify an original sandbox only after the files
 * resolve to the same project, every service is in that selection and ownership is verified.
 */
export async function describeStack(
	workspaceRoot: string,
	project: unknown,
	listContainers?: (options: ContainerListFilter) => Promise<ListedContainer[]>
): Promise<StackDescription> {
	if (typeof project !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(project))
		throw new InstanceRequestError(400, 'Invalid project');
	const record = (await listInstanceRecords(workspaceRoot)).find(
		(item) => item.project === project
	);
	const run = record
		? undefined
		: getActiveComposeRuns()
				.filter((item) => item.projectName === project && item.selection && !item.instanceProject)
				.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
	const repoPath = record?.canonicalRepoPath ?? run?.repoPath;
	const selection = record?.selection ?? run?.selection;
	if ((!repoPath || !selection) && listContainers)
		return (
			(await describeFromLabels(workspaceRoot, project, listContainers).catch(() => null)) ?? {
				project,
				kind: GENERIC,
				actionState: kindActionState(project)
			}
		);
	if (!repoPath || !selection)
		return { project, kind: GENERIC, actionState: kindActionState(project) };
	try {
		const target = await resolveComposeTarget(workspaceRoot, { repoPath, ...selection });
		const source = await loadComposeInstanceSource(target, undefined, { readOnly: true });
		// An original sandbox must still resolve to this project name.
		if (!record && source.projectName !== project)
			return { project, kind: GENERIC, actionState: kindActionState(project) };
		const containers =
			listContainers && source.kind.setups?.length
				? await listContainers({ all: true, filters: { label: [`${PROJECT_LABEL}=${project}`] } })
				: [];
		const setup = stackSetup(project, source, containers);
		return {
			project,
			kind: source.kind,
			...(setup ? { setup } : {}),
			...(record ? { instance: instanceSummary(record) } : {}),
			actionState: kindActionState(project),
			request: {
				repoPath: target.repoPath,
				...target.selection,
				...(record ? { instance: project } : {})
			}
		};
	} catch {
		// A moved repository or a broken file: present the stack, but offer no declared actions.
		return {
			project,
			kind: GENERIC,
			...(record ? { instance: instanceSummary(record) } : {}),
			actionState: kindActionState(project)
		};
	}
}

/** Describe an original sandbox from verified Compose labels; null when any check fails. */
async function describeFromLabels(
	workspaceRoot: string,
	project: string,
	listContainers: (options: ContainerListFilter) => Promise<ListedContainer[]>
): Promise<StackDescription | null> {
	const containers = await listContainers({
		all: true,
		filters: { label: [`${PROJECT_LABEL}=${project}`] }
	});
	if (containers.some((item) => item.Labels?.[PROJECT_LABEL] !== project)) return null;
	for (const candidate of selectionCandidates(containers)) {
		let target: ComposeTarget;
		try {
			target = await resolveComposeTarget(workspaceRoot, candidate);
		} catch {
			continue;
		}
		const source = await loadComposeInstanceSource(target, undefined, { readOnly: true }).catch(
			() => null
		);
		if (!source || source.projectName !== project) continue;
		const known = new Set(source.services);
		const services = containers
			.filter((item) => item.Labels?.['com.docker.compose.oneoff']?.toLowerCase() !== 'true')
			.map((item) => item.Labels?.['com.docker.compose.service'] ?? '');
		if (services.some((service) => !known.has(service))) continue;
		const ownership = classifyStack(containers, [
			target.projectDirectory,
			target.canonicalProjectDirectory
		]).ownership;
		if (ownership !== 'this') continue;
		const setup = stackSetup(project, source, containers);
		return {
			project,
			kind: source.kind,
			...(setup ? { setup } : {}),
			actionState: kindActionState(project),
			request: { repoPath: target.repoPath, ...target.selection }
		};
	}
	return null;
}
