/**
 * Guided bootstrap runs: `devbootstrap api apply` as a tracked bootstrap run.
 *
 * The run is a persistent terminal session, like every bootstrap run, so it continues
 * when the browser closes and appears in Local Workspaces. The session runs
 * `devbootstrap api apply --plan <file>` with stdout redirected to an events file:
 * the terminal shows the human output (stderr), and DevHarbour reads the JSON Lines
 * events from the file. No value from the browser reaches the command line.
 *
 * Cancel sends SIGTERM to the process tree. Dev Bootstrap then writes a `cancelled`
 * event and keeps its files. DevHarbour removes a folder only on an explicit request.
 * Run records live in memory and end with a server restart, like terminal sessions.
 */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getActiveRuns, removeBootstrapRun, startBootstrapRun } from './bootstrapRuns.js';
import { DevbootstrapError, findDevbootstrap, readCatalog, storedPlan } from './devbootstrapApi.js';
import { toPlainText } from './runLogs.js';
import { deletePersistentSession, getPersistentSession } from './terminal.js';
import { WORKSPACE_ROOT } from './workspaces.js';
import {
	baseName,
	parseEventLines,
	reduceEvents,
	type DbPlanRequest,
	type DbRefKind,
	type GuidedRunSnapshot
} from '$lib/guidedBootstrap';

/** Finished runs stay visible for a day, as other bootstrap runs. */
const RETENTION_MS = 24 * 60 * 60 * 1000;
const LOG_TAIL_LINES = 400;
const KEPT_OUTPUT_CHARS = 2_000_000;

interface GuidedRunRecord {
	id: string;
	planId: string;
	request: DbPlanRequest;
	solution: string;
	solutionName: string;
	ref: string;
	refKind: DbRefKind | null;
	folder: string;
	destination: string;
	phases: string[];
	projectCount: number;
	createdAt: string;
	stateDir: string;
	eventsPath: string;
	cancelRequested: boolean;
	exit?: { exitCode: number; endedAt: string };
	/** Terminal output kept at exit, because the session itself is removed later. */
	output?: string;
}

const g = globalThis as typeof globalThis & { __guidedRuns?: Map<string, GuidedRunRecord> };
const runs = (g.__guidedRuns ??= new Map());

/** Folder for plan and event files. Only the dashboard user can read it. */
function stateRoot(): string {
	return process.env.GUIDED_BOOTSTRAP_DIR ?? join(tmpdir(), 'devharbour-guided-bootstrap');
}

function notFound(): DevbootstrapError {
	return new DevbootstrapError('run_unknown', 'This guided run does not exist any more.');
}

/** Remove ended runs after the retention time, with their state files. */
function pruneRuns(now = Date.now()): void {
	for (const [id, run] of runs) {
		if (!run.exit || now - Date.parse(run.exit.endedAt) < RETENTION_MS) continue;
		runs.delete(id);
		void rm(run.stateDir, { recursive: true, force: true }).catch(() => {});
	}
}

/** Start `apply` for a plan that this server made. */
export async function startGuidedRun(planId: unknown): Promise<GuidedRunSnapshot> {
	pruneRuns();
	const stored = storedPlan(planId);
	if (!stored)
		throw new DevbootstrapError('plan_unknown', 'This plan is not known any more. Review again.');
	const { plan, text } = stored;
	const destination = plan.request.destination;
	if (dirname(destination) !== WORKSPACE_ROOT)
		throw new DevbootstrapError('invalid_destination', 'The folder is not in the workspace root.');
	const busy =
		[...runs.values()].some((r) => r.destination === destination && !r.exit) ||
		getActiveRuns().some((r) => r.workspacePath === destination && r.status === 'running');
	if (busy)
		throw new DevbootstrapError(
			'destination_not_empty',
			`A bootstrap run for ${baseName(destination)} is running.`
		);
	const file = await findDevbootstrap();
	if (!file) throw new DevbootstrapError('not_installed', 'Dev Bootstrap is not installed.');
	const catalog = await readCatalog().catch(() => undefined);
	const solutionName =
		catalog?.solutions.find((s) => s.id === plan.request.solution)?.display_name ??
		plan.request.solution;

	const id = randomUUID();
	const stateDir = join(stateRoot(), id);
	await mkdir(stateDir, { recursive: true, mode: 0o700 });
	const planPath = join(stateDir, 'plan.json');
	const eventsPath = join(stateDir, 'events.jsonl');
	await writeFile(planPath, text, { mode: 0o600 });
	await writeFile(eventsPath, '', { mode: 0o600 });

	const folder = baseName(destination);
	const ref = plan.resolved.configuration_repository?.ref;
	const run: GuidedRunRecord = {
		id,
		planId: plan.plan_id,
		request: plan.request,
		solution: plan.request.solution,
		solutionName,
		ref: ref?.name ?? plan.request.ref,
		refKind: ref?.kind ?? null,
		folder,
		destination,
		phases: plan.phases,
		projectCount: plan.resolved.projects.length,
		createdAt: new Date().toISOString(),
		stateDir,
		eventsPath,
		cancelRequested: false
	};
	runs.set(id, run);

	// `sh` only redirects stdout. The paths are positional arguments, never part of the script.
	startBootstrapRun(id, `Bootstrap ${folder}`, undefined, folder, {
		executable: {
			file: '/bin/sh',
			args: ['-c', 'exec "$0" api apply --plan "$1" > "$2"', file, planPath, eventsPath]
		},
		onExit: ({ exitCode, output }) => {
			run.exit = { exitCode, endedAt: new Date().toISOString() };
			run.output = output.slice(-KEPT_OUTPUT_CHARS);
			// A stale plan wrote nothing, so it needs no failed row in Local Workspaces.
			return exitCode !== 3;
		}
	});
	// A second start of the same plan is refused above while this run is busy.
	return snapshotOf(run);
}

async function exists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch {
		return false;
	}
}

/** Plain-text tail of the terminal output of a run. */
function logTail(run: GuidedRunRecord): string {
	const session = getPersistentSession(run.id);
	const raw = session ? session.outputBuffer.join('') : (run.output ?? '');
	const lines = toPlainText(raw).split('\n');
	return lines.slice(-LOG_TAIL_LINES).join('\n').trimEnd();
}

async function snapshotOf(run: GuidedRunRecord): Promise<GuidedRunSnapshot> {
	// Take the exit snapshot first. If the process exits while the file is being read,
	// a partial read must not be mistaken for the complete event history.
	const exit = run.exit;
	const text = await readFile(run.eventsPath, 'utf8').catch(() => '');
	// After exit the last line is complete even without its newline.
	const events = parseEventLines(exit && text && !text.endsWith('\n') ? text + '\n' : text);
	const progress = reduceEvents(
		exit
			? events
			: events.filter(({ event }) => !['finished', 'failed', 'cancelled'].includes(event)),
		exit ? { ...exit, cancelRequested: run.cancelRequested } : undefined
	);
	const session = getPersistentSession(run.id);
	return {
		...progress,
		id: run.id,
		solution: run.solution,
		solutionName: run.solutionName,
		ref: run.ref,
		refKind: run.refKind,
		folder: run.folder,
		destination: run.destination,
		planId: run.planId,
		request: run.request,
		phases: run.phases,
		projectCount: run.projectCount,
		createdAt: run.createdAt,
		exitCode: exit?.exitCode,
		sessionAlive: !!session,
		folderExists: await exists(run.destination),
		log: logTail(run)
	};
}

/** The current state of one run. */
export async function readGuidedRun(id: string): Promise<GuidedRunSnapshot> {
	const run = runs.get(id);
	if (!run) throw notFound();
	return snapshotOf(run);
}

/** Every run that is not dismissed, newest first. */
export async function listGuidedRuns(): Promise<GuidedRunSnapshot[]> {
	pruneRuns();
	const all = await Promise.all([...runs.values()].map((run) => snapshotOf(run)));
	return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Send SIGTERM to the run. Dev Bootstrap keeps the files that it wrote. */
export async function cancelGuidedRun(id: string): Promise<GuidedRunSnapshot> {
	const run = runs.get(id);
	if (!run) throw notFound();
	if (!run.exit) {
		run.cancelRequested = true;
		await deletePersistentSession(id);
	}
	return snapshotOf(run);
}

/**
 * Remove the folder of an ended run that did not finish. The plan accepted only an absent
 * or empty folder, so the folder holds only what this run wrote.
 */
export async function removeGuidedFolder(id: string): Promise<GuidedRunSnapshot> {
	const run = runs.get(id);
	if (!run) throw notFound();
	const current = await snapshotOf(run);
	if (current.state === 'running' || current.state === 'finished')
		throw new DevbootstrapError(
			'invalid_request',
			'Only the folder of a failed or cancelled run can be removed.'
		);
	if (dirname(run.destination) !== WORKSPACE_ROOT)
		throw new DevbootstrapError('invalid_destination', 'The folder is not in the workspace root.');
	const stat = await lstat(run.destination).catch(() => undefined);
	if (stat?.isSymbolicLink())
		throw new DevbootstrapError('invalid_destination', 'The folder is a symbolic link.');
	if (stat) await rm(run.destination, { recursive: true, force: true });
	// The failed row of this run in Local Workspaces has no folder any more.
	for (const active of getActiveRuns())
		if (active.workspacePath === run.destination && active.status !== 'running')
			await removeBootstrapRun(active.id).catch(() => {});
	return snapshotOf(run);
}

/** Forget an ended run. Its folder stays. */
export async function dismissGuidedRun(id: string): Promise<void> {
	const run = runs.get(id);
	if (!run) return;
	if (!run.exit)
		throw new DevbootstrapError('invalid_request', 'Cancel the run before you dismiss it.');
	runs.delete(id);
	await rm(run.stateDir, { recursive: true, force: true }).catch(() => {});
}
