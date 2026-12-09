/**
 * Server side of guided bootstrap: run `devbootstrap api catalog | describe | plan`.
 *
 * Every call starts the installed `devbootstrap` program with an argument list, never
 * through a shell. stdout carries one JSON document; stderr is human output and is kept
 * only as a short tail for error messages. DevHarbour writes the plan request itself from
 * a small validated input: the browser never sends a path or a raw request.
 *
 * Plans are kept in memory. `apply` accepts only a plan ID that this server planned, and
 * runs the plan document byte for byte as `plan` wrote it.
 */
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { buildFilteredEnv } from './terminal.js';
import { WORKSPACE_ROOT } from './workspaces.js';
import {
	GUIDED_SCHEMA_VERSION,
	suggestFolder,
	validFolderName,
	validIdentifier,
	validRefName,
	type DbCatalog,
	type DbDescription,
	type DbPlan,
	type DbPlanRequest,
	type FolderState,
	type GuidedDescription,
	type GuidedPlanInput
} from '$lib/guidedBootstrap';

/** `catalog` reads only the installed tool. */
const CATALOG_TIMEOUT_MS = 20_000;
/** `describe` and `plan` clone the configuration repository into a temporary folder. */
const DISCOVERY_TIMEOUT_MS = 180_000;
const MAX_STDOUT_CHARS = 20_000_000;
const STDERR_TAIL_CHARS = 16_000;
const PLAN_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_PLANS = 32;

/** HTTP status for each Dev Bootstrap error code. */
const STATUS_BY_CODE: Record<string, number> = {
	invalid_request: 400,
	unknown_project: 400,
	unknown_feature: 400,
	invalid_destination: 400,
	unknown_solution: 404,
	unknown_ref: 404,
	not_installed: 404,
	plan_unknown: 404,
	destination_not_empty: 409,
	unsupported_schema_version: 409,
	no_api: 409,
	plan_stale: 409,
	repository_unavailable: 502,
	bad_output: 502,
	timeout: 504
};

/** A failure with a Dev Bootstrap error code, or a DevHarbour code in the same style. */
export class DevbootstrapError extends Error {
	readonly code: string;
	readonly status: number;
	readonly details?: unknown;

	constructor(code: string, message: string, details?: unknown) {
		super(message);
		this.code = code;
		this.status = STATUS_BY_CODE[code] ?? 500;
		this.details = details;
	}
}

/** The JSON body of a failed guided-bootstrap route. */
export function errorBody(cause: DevbootstrapError) {
	return { message: cause.message, code: cause.code, details: cause.details };
}

/** True when the file exists and is executable by this process. */
async function isExecutable(file: string): Promise<boolean> {
	try {
		await access(file, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * Find the `devbootstrap` program: `DEVBOOTSTRAP_BIN`, then PATH, then
 * `~/.local/bin`, where the Dev Bootstrap installer puts its shim.
 */
export async function findDevbootstrap(): Promise<string | undefined> {
	const configured = process.env.DEVBOOTSTRAP_BIN;
	if (configured) return (await isExecutable(configured)) ? configured : undefined;
	const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
	dirs.push(join(homedir(), '.local', 'bin'));
	for (const dir of dirs) {
		const file = join(dir, 'devbootstrap');
		if (await isExecutable(file)) return file;
	}
	return undefined;
}

/** Environment of Dev Bootstrap: the filtered terminal environment, without prompts. */
export function devbootstrapEnv(): Record<string, string> {
	const env = buildFilteredEnv();
	const home = env.HOME || homedir();
	const localBin = join(home, '.local', 'bin');
	if (!(env.PATH ?? '').split(delimiter).includes(localBin))
		env.PATH = [localBin, env.PATH].filter(Boolean).join(delimiter);
	env.GIT_TERMINAL_PROMPT = '0';
	return env;
}

interface RunOptions {
	input?: string;
	signal?: AbortSignal;
	timeoutMs: number;
}

interface RunResult {
	document: Record<string, unknown>;
	stdout: string;
}

/** Last non-empty line of stderr, for an error message. */
function lastLine(text: string): string {
	return (
		text
			.split('\n')
			.map((l) => l.trim())
			.filter(Boolean)
			.pop() ?? ''
	);
}

/** Turn the end of one `devbootstrap api` process into a document or an error. */
function settle(code: number | null, stdout: string, stderr: string, timedOut: boolean): RunResult {
	if (timedOut) throw new DevbootstrapError('timeout', 'Dev Bootstrap did not answer in time.');
	let document: Record<string, unknown> | undefined;
	try {
		const value = JSON.parse(stdout.trim());
		if (value && typeof value === 'object' && !Array.isArray(value)) document = value;
	} catch {
		document = undefined;
	}
	if (document?.kind === 'error') {
		const failure = (document.error ?? {}) as {
			code?: string;
			message?: string;
			details?: unknown;
		};
		throw new DevbootstrapError(
			failure.code ?? 'internal_error',
			failure.message ?? 'Dev Bootstrap reported an error.',
			failure.details
		);
	}
	if (code === 0 && document) {
		if (document.schema_version !== GUIDED_SCHEMA_VERSION)
			throw new DevbootstrapError(
				'unsupported_schema_version',
				`Dev Bootstrap answered with schema ${String(document.schema_version)}. DevHarbour supports schema ${GUIDED_SCHEMA_VERSION}.`
			);
		return { document, stdout };
	}
	// An older tool has no `api` command: argparse refuses it with exit code 2.
	if (code === 2 && /invalid choice|unrecognized arguments/.test(stderr))
		throw new DevbootstrapError(
			'no_api',
			'This Dev Bootstrap has no machine interface. Update it to use guided setup.'
		);
	throw new DevbootstrapError(
		'bad_output',
		lastLine(stderr) || `Dev Bootstrap stopped with exit code ${code ?? 'unknown'}.`
	);
}

/** Run `devbootstrap api <args>` and return its JSON document. */
async function runApi(args: string[], options: RunOptions): Promise<RunResult> {
	const file = await findDevbootstrap();
	if (!file) throw new DevbootstrapError('not_installed', 'Dev Bootstrap is not installed.');
	options.signal?.throwIfAborted();
	return new Promise<RunResult>((resolve, reject) => {
		const child = spawn(file, ['api', ...args], {
			cwd: homedir(),
			env: devbootstrapEnv(),
			stdio: ['pipe', 'pipe', 'pipe']
		});
		let stdout = '';
		let stderr = '';
		let timedOut = false;
		// SIGTERM lets Dev Bootstrap remove its temporary clone before it exits.
		const stop = () => child.kill('SIGTERM');
		const timer = setTimeout(() => {
			timedOut = true;
			stop();
		}, options.timeoutMs);
		options.signal?.addEventListener('abort', stop, { once: true });
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
			if (stdout.length < MAX_STDOUT_CHARS) stdout += chunk;
		});
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
			stderr = (stderr + chunk).slice(-STDERR_TAIL_CHARS);
		});
		child.on('error', (cause) => {
			clearTimeout(timer);
			reject(
				new DevbootstrapError('internal_error', `Could not start Dev Bootstrap: ${cause.message}`)
			);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			options.signal?.removeEventListener('abort', stop);
			if (options.signal?.aborted) {
				reject(new DevbootstrapError('cancelled', 'The request was cancelled.'));
				return;
			}
			try {
				resolve(settle(code, stdout, stderr, timedOut));
			} catch (cause) {
				reject(cause);
			}
		});
		child.stdin.on('error', () => {});
		child.stdin.end(options.input ?? '');
	});
}

/** `catalog`: the solutions and commands of the installed tool. */
export async function readCatalog(signal?: AbortSignal): Promise<DbCatalog> {
	const { document } = await runApi(['catalog'], { signal, timeoutMs: CATALOG_TIMEOUT_MS });
	if (document.kind !== 'catalog' || !Array.isArray(document.solutions))
		throw new DevbootstrapError('bad_output', 'Dev Bootstrap returned no catalog.');
	const catalog = document as unknown as DbCatalog;
	for (const command of ['describe', 'plan', 'apply'])
		if (!catalog.commands?.includes(command))
			throw new DevbootstrapError('no_api', `This Dev Bootstrap has no "${command}" command.`);
	return catalog;
}

/** State of a folder name below the workspace root. A symbolic link counts as existing. */
export async function folderState(name: string): Promise<FolderState> {
	if (!validFolderName(name)) return 'invalid';
	const path = join(WORKSPACE_ROOT, name);
	try {
		const stat = await lstat(path);
		if (!stat.isDirectory()) return 'exists';
		return (await readdir(path)).length === 0 ? 'empty' : 'exists';
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
		throw cause;
	}
}

/** Names in the workspace root, to choose a free default folder. */
async function workspaceNames(): Promise<Set<string>> {
	try {
		return new Set(await readdir(WORKSPACE_ROOT));
	} catch {
		return new Set();
	}
}

function requireSolution(solution: unknown): string {
	if (typeof solution !== 'string' || !validIdentifier(solution))
		throw new DevbootstrapError('invalid_request', 'Choose a solution from the list.');
	return solution;
}

function requireRef(ref: unknown): string {
	if (ref === undefined || ref === null) return '';
	if (typeof ref !== 'string' || !validRefName(ref))
		throw new DevbootstrapError('unknown_ref', 'This is not a valid tag or branch name.');
	return ref;
}

/** `describe`: refs, projects, versions, features and defaults of one solution at one ref. */
export async function describeSolution(
	solution: unknown,
	ref: unknown,
	signal?: AbortSignal
): Promise<GuidedDescription> {
	const id = requireSolution(solution);
	const version = requireRef(ref);
	const args = ['describe', '--solution', id];
	if (version) args.push('--ref', version);
	const { document } = await runApi(args, { signal, timeoutMs: DISCOVERY_TIMEOUT_MS });
	if (document.kind !== 'description')
		throw new DevbootstrapError('bad_output', 'Dev Bootstrap returned no description.');
	const description = document as unknown as DbDescription;
	const names = await workspaceNames();
	const destinationName = validFolderName(description.defaults?.destination_name ?? '')
		? description.defaults.destination_name
		: `git.${id}`;
	// Dev Bootstrap reports the default branch with an empty name.
	const versionName = description.selected_ref?.name || description.refs?.default_branch || version;
	const suggestedFolder = suggestFolder(destinationName, versionName, (name) => names.has(name));
	return {
		description,
		workspaceRoot: WORKSPACE_ROOT,
		suggestedFolder,
		defaultFolderTaken: names.has(destinationName)
	};
}

/** A list of names, or `null`. Every entry must be a plain identifier. */
function nameList(value: unknown, field: string, allowNull: boolean): string[] | null {
	if (value === null && allowNull) return null;
	if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !validIdentifier(v)))
		throw new DevbootstrapError('invalid_request', `${field} must be a list of names.`);
	return [...new Set(value as string[])];
}

function flag(value: unknown, field: string, fallback: boolean): boolean {
	if (value === undefined) return fallback;
	if (typeof value !== 'boolean')
		throw new DevbootstrapError('invalid_request', `${field} must be true or false.`);
	return value;
}

/** Write the `plan` request from the browser input. The destination is always new. */
export function buildRequest(input: unknown): DbPlanRequest {
	if (!input || typeof input !== 'object')
		throw new DevbootstrapError('invalid_request', 'The request must be an object.');
	const body = input as Partial<Record<keyof GuidedPlanInput, unknown>>;
	if (typeof body.folder !== 'string' || !validFolderName(body.folder))
		throw new DevbootstrapError(
			'invalid_destination',
			'The folder must be a simple name, for example git.polaris-ice.'
		);
	const mode = body.mode ?? null;
	if (mode !== null && mode !== 'release' && mode !== 'snapshot')
		throw new DevbootstrapError('invalid_request', 'The package mode must be release or snapshot.');
	const projects = nameList(body.projects ?? null, 'Projects', true);
	if (projects && projects.length === 0)
		throw new DevbootstrapError('invalid_request', 'Select at least one project.');
	return {
		schema_version: GUIDED_SCHEMA_VERSION,
		solution: requireSolution(body.solution),
		destination: join(WORKSPACE_ROOT, body.folder),
		ref: requireRef(body.ref),
		projects,
		mode,
		excluded_features: nameList(body.excluded_features ?? [], 'Excluded features', false) ?? [],
		gpu: flag(body.gpu, 'GPU access', false),
		shell_config: flag(body.shell_config, 'Shell configuration', false),
		backup: false,
		local_features: flag(body.local_features, 'Local features', true)
	};
}

/** A plan that this server made, with the exact document text for `apply`. */
export interface StoredPlan {
	plan: DbPlan;
	text: string;
	storedAt: number;
}

const g = globalThis as typeof globalThis & { __guidedPlans?: Map<string, StoredPlan> };
const plans = (g.__guidedPlans ??= new Map());

function prunePlans(now = Date.now()): void {
	for (const [id, stored] of plans) if (now - stored.storedAt > PLAN_TTL_MS) plans.delete(id);
	while (plans.size > MAX_PLANS) plans.delete(plans.keys().next().value as string);
}

/** `plan`: validate the request and return the intended work. Nothing is written. */
export async function createPlan(input: unknown, signal?: AbortSignal): Promise<DbPlan> {
	const request = buildRequest(input);
	const folder = request.destination.slice(WORKSPACE_ROOT.length + 1);
	const state = await folderState(folder);
	if (state === 'exists')
		throw new DevbootstrapError(
			'destination_not_empty',
			`${folder} exists and is not empty. Choose another folder.`
		);
	const { document, stdout } = await runApi(['plan', '--request', '-'], {
		input: JSON.stringify(request),
		signal,
		timeoutMs: DISCOVERY_TIMEOUT_MS
	});
	const plan = document as unknown as DbPlan;
	if (
		plan.kind !== 'plan' ||
		typeof plan.plan_id !== 'string' ||
		plan.request?.destination !== request.destination ||
		dirname(plan.request.destination) !== WORKSPACE_ROOT
	)
		throw new DevbootstrapError('bad_output', 'Dev Bootstrap returned an unexpected plan.');
	prunePlans();
	plans.delete(plan.plan_id);
	plans.set(plan.plan_id, {
		plan,
		text: stdout.trim() + '\n',
		storedAt: Date.now()
	});
	return plan;
}

/** A stored plan, or undefined when this server did not make it or it expired. */
export function storedPlan(planId: unknown): StoredPlan | undefined {
	prunePlans();
	return typeof planId === 'string' ? plans.get(planId) : undefined;
}

/**
 * Run one guided-bootstrap route. A DevbootstrapError becomes a JSON error with its code;
 * other errors keep the default SvelteKit handling.
 */
export async function guidedResponse(
	work: () => Promise<unknown>,
	status = 200
): Promise<Response> {
	try {
		return Response.json(await work(), { status });
	} catch (cause) {
		if (cause instanceof DevbootstrapError)
			return Response.json(errorBody(cause), { status: cause.status });
		throw cause;
	}
}
