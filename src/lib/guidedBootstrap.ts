/**
 * Guided bootstrap: types and pure helpers that the server and the browser share.
 *
 * DevHarbour drives Dev Bootstrap through its machine interface, `devbootstrap api`,
 * schema 1 (see `MACHINE_INTERFACE.md` in the Dev Bootstrap repository). The `Db*` types
 * mirror the fields of that contract that DevHarbour reads. Dev Bootstrap can add output
 * fields in any release; DevHarbour ignores fields that it does not know.
 * This module has no server imports, so client components can use it.
 */

/** The only schema version that this DevHarbour release understands. */
export const GUIDED_SCHEMA_VERSION = 1;

/** `tool` object of every Dev Bootstrap document. */
export interface DbTool {
	name: string;
	version: string;
	source_revision: string | null;
	modified: boolean;
}

/** A solution, from `catalog` or `describe`. */
export interface DbSolution {
	id: string;
	display_name: string;
	status: string | null;
	message: string | null;
}

export interface DbCatalog {
	schema_version: number;
	kind: 'catalog';
	tool: DbTool;
	commands: string[];
	solutions: DbSolution[];
}

export interface DbTagRef {
	name: string;
	date: string | null;
}

export interface DbRefs {
	default_branch: string;
	release_branches: string[];
	tags: DbTagRef[];
}

export type DbRefKind = 'tag' | 'branch' | 'default_branch';

export interface DbSelectedRef {
	name: string;
	kind: DbRefKind;
	commit: string;
}

export interface DbProject {
	name: string;
	url: string | null;
	required: boolean;
	version: string | null;
	status: string | null;
	message: string | null;
}

export interface DbFeature {
	name: string;
	description: string;
	depends_on: string[];
}

export type PackageMode = 'release' | 'snapshot';

export interface DbDefaults {
	destination_name: string;
	mode: PackageMode | null;
}

export interface DbDescription {
	schema_version: number;
	kind: 'description';
	tool: DbTool;
	solution: DbSolution;
	configuration_repository: { name: string; url: string | null; read_from: string } | null;
	refs: DbRefs | null;
	selected_ref: DbSelectedRef | null;
	projects: DbProject[];
	features: DbFeature[];
	package_versions: Record<string, string>;
	tern_release_target: string | null;
	defaults: DbDefaults;
}

/** Request of `plan`, as Dev Bootstrap normalised it. */
export interface DbPlanRequest {
	schema_version: number;
	solution: string;
	destination: string;
	ref: string;
	projects: string[] | null;
	mode: PackageMode | null;
	excluded_features: string[];
	gpu: boolean;
	shell_config: boolean;
	backup: boolean;
	local_features: boolean;
}

export interface DbEffects {
	creates: string[];
	clones: string[];
	writes: string[];
	installs_settings: { project: string; directories: string[] }[];
	installs_workspace_files: boolean;
	network_hosts: string[];
	not_performed: string[];
}

export interface DbResolvedProject {
	name: string;
	path: string;
	url: string | null;
	version: string | null;
}

export interface DbPlan {
	schema_version: number;
	kind: 'plan';
	tool: DbTool;
	plan_id: string;
	created_at: string;
	request: DbPlanRequest;
	resolved: {
		configuration_repository: { name: string; url: string | null; ref: DbSelectedRef } | null;
		projects: DbResolvedProject[];
		mode: PackageMode;
		excluded_features: string[];
		package_versions: Record<string, string>;
		tern_release_target: string | null;
	};
	phases: string[];
	effects: DbEffects;
	warnings: string[];
}

/** `error` object of an error document or a `failed` event. */
export interface DbError {
	code: string;
	message: string;
	details?: unknown;
}

/** One JSON Lines event of `apply`. */
export type DbEvent =
	| { event: 'started'; time: string; plan_id: string; destination: string; phases: string[] }
	| { event: 'warning'; time: string; message: string }
	| { event: 'phase_started'; time: string; phase: string; index: number | null; total: number }
	| { event: 'phase_finished'; time: string; phase: string }
	| { event: 'project_clone'; time: string; project: string; index: number; total: number }
	| { event: 'finished'; time: string; status: string; destination: string; metadata_file: string }
	| { event: 'failed'; time: string; phase: string | null; error: DbError }
	| { event: 'cancelled'; time: string; phase: string | null; removed_destination: boolean };

// ---------------------------------------------------------------------------
// DevHarbour API shapes
// ---------------------------------------------------------------------------

/** Why guided setup is not available. */
export type GuidedUnavailableReason = 'not_installed' | 'no_api' | 'unsupported_schema' | 'error';

/** Body of `GET /api/bootstrap/guided`. */
export interface GuidedStatus {
	available: boolean;
	reason?: GuidedUnavailableReason;
	message?: string;
	catalog?: DbCatalog;
	workspaceRoot: string;
	runs: GuidedRunSnapshot[];
}

/** State of a folder name below the workspace root. */
export type FolderState = 'absent' | 'empty' | 'exists' | 'invalid';

/** Body of `GET /api/bootstrap/guided/describe`: the description plus DevHarbour values. */
export interface GuidedDescription {
	description: DbDescription;
	workspaceRoot: string;
	/** `defaults.destination_name`, or that name with the version when the folder exists. */
	suggestedFolder: string;
	/** True when `defaults.destination_name` exists, so the suggestion has the version. */
	defaultFolderTaken: boolean;
}

/** Body of `POST /api/bootstrap/guided/plan`. The server writes the request from it. */
export interface GuidedPlanInput {
	solution: string;
	/** Tag or branch. An empty string selects the default branch. */
	ref: string;
	/** Simple folder name below the workspace root. */
	folder: string;
	/** Projects to clone, or `null` for all. */
	projects: string[] | null;
	mode: PackageMode | null;
	excluded_features: string[];
	gpu: boolean;
	shell_config: boolean;
	local_features: boolean;
}

export type GuidedRunState = 'running' | 'finished' | 'failed' | 'stale' | 'cancelled';

/** What the events of one `apply` say so far. */
export interface GuidedProgress {
	state: GuidedRunState;
	/** The current phase, or the phase where the run stopped. */
	phase: string | null;
	phasesDone: string[];
	/** The project clone in progress, or the last one that started. */
	project?: { name: string; index: number; total: number };
	error?: DbError;
	warnings: string[];
	startedAt?: string;
	endedAt?: string;
}

/** Body of `GET /api/bootstrap/guided/runs/[id]`. */
export interface GuidedRunSnapshot extends GuidedProgress {
	id: string;
	solution: string;
	solutionName: string;
	ref: string;
	refKind: DbRefKind | null;
	folder: string;
	destination: string;
	planId: string;
	/** The request of the plan, so that Start again can plan the same request. */
	request: DbPlanRequest;
	phases: string[];
	projectCount: number;
	createdAt: string;
	exitCode?: number;
	/** True while the terminal session of the run still exists, so a viewer can attach. */
	sessionAlive: boolean;
	folderExists: boolean;
	/** Plain-text tail of the Dev Bootstrap output (stderr). */
	log: string;
}

/** One check before Dev Bootstrap is installed. */
export interface InstallCheck {
	id: string;
	label: string;
	ok: boolean;
	detail: string;
}

/** Body of `GET /api/bootstrap/install`. */
export interface InstallPreflight {
	installed: boolean;
	installPath: string;
	repository: string;
	checks: InstallCheck[];
	/** True when every check passed and the installer can start. */
	ready: boolean;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const PHASE_LABELS: Record<string, string> = {
	prepare_configuration: 'Prepare configuration',
	write_metadata: 'Write metadata',
	clone_projects: 'Clone projects',
	install_vscode_settings: 'Install VS Code settings',
	install_workspace_files: 'Install workspace files',
	install_devcontainer_settings: 'Install Dev Container settings',
	write_version_files: 'Write version files'
};

/** Operator label of a phase. An unknown phase from a newer tool gets a generated label. */
export function phaseLabel(phase: string): string {
	const known = PHASE_LABELS[phase];
	if (known) return known;
	const words = phase.replace(/[_-]+/g, ' ').trim();
	return words ? words[0].toUpperCase() + words.slice(1) : phase;
}

/** A folder name that DevHarbour accepts: one path segment below the workspace root. */
export function validFolderName(name: string): boolean {
	return /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(name) && !name.includes('..');
}

/** A solution id, project name or feature name, as Dev Bootstrap uses them. */
export function validIdentifier(value: string): boolean {
	return /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
}

/**
 * A tag or branch name that DevHarbour passes on. Git checks the name itself; this check
 * keeps option-like and multi-line values out of the command line.
 */
export function validRefName(ref: string): boolean {
	return (
		ref.length <= 200 &&
		!ref.startsWith('-') &&
		!ref.includes('..') &&
		/^[A-Za-z0-9._/+-]*$/.test(ref) &&
		!ref.endsWith('/')
	);
}

/**
 * The default folder: `defaults.destination_name`, or that name with the version when
 * the folder exists. A further number is added until the name is free.
 */
export function suggestFolder(
	destinationName: string,
	version: string | undefined,
	taken: (name: string) => boolean
): string {
	if (!taken(destinationName)) return destinationName;
	const suffix = (version ?? '').replace(/[^A-Za-z0-9._+-]+/g, '-').replace(/^-+|-+$/g, '');
	const base = suffix ? `${destinationName}.${suffix}` : destinationName;
	if (base !== destinationName && !taken(base)) return base;
	for (let n = 2; n < 100; n++) {
		const candidate = `${base}-${n}`;
		if (!taken(candidate)) return candidate;
	}
	return `${base}-${Date.now()}`;
}

/**
 * Optional features that stay because a kept feature depends on them. Dev Bootstrap keeps
 * them too and reports a warning in the plan; DevHarbour shows the reason before the plan.
 */
export function requiredByKept(
	features: DbFeature[],
	excluded: ReadonlySet<string>
): Map<string, string[]> {
	const byName = new Map(features.map((f) => [f.name, f]));
	const needed = new Map<string, string[]>();
	const visit = (name: string, by: string, seen: Set<string>) => {
		if (seen.has(name)) return;
		seen.add(name);
		if (excluded.has(name)) needed.set(name, [...(needed.get(name) ?? []), by]);
		for (const dep of byName.get(name)?.depends_on ?? []) visit(dep, by, seen);
	};
	for (const feature of features) {
		if (excluded.has(feature.name)) continue;
		for (const dep of feature.depends_on) visit(dep, feature.name, new Set());
	}
	return needed;
}

/** Exit facts of an `apply` process, for a run whose events do not end it. */
export interface ApplyExit {
	exitCode: number;
	cancelRequested: boolean;
	endedAt?: string;
}

/** Parse JSON Lines. A last line without a newline is incomplete and is skipped. */
export function parseEventLines(text: string): DbEvent[] {
	const lines = text.split('\n');
	lines.pop();
	const events: DbEvent[] = [];
	for (const line of lines) {
		if (!line.trim()) continue;
		try {
			const value = JSON.parse(line);
			if (value && typeof value === 'object' && typeof value.event === 'string') events.push(value);
		} catch {
			// A line that is not JSON is not an event. Dev Bootstrap writes only JSON on stdout.
		}
	}
	return events;
}

/**
 * Fold the `apply` events into the progress of one run. When the process ended without a
 * final event, the exit facts decide: the contract says to treat that run as failed,
 * except after a cancellation that DevHarbour asked for.
 */
export function reduceEvents(events: DbEvent[], exit?: ApplyExit): GuidedProgress {
	const progress: GuidedProgress = { state: 'running', phase: null, phasesDone: [], warnings: [] };
	for (const event of events) {
		switch (event.event) {
			case 'started':
				progress.startedAt = event.time;
				break;
			case 'warning':
				progress.warnings.push(event.message);
				break;
			case 'phase_started':
				progress.phase = event.phase;
				break;
			case 'phase_finished':
				if (!progress.phasesDone.includes(event.phase)) progress.phasesDone.push(event.phase);
				break;
			case 'project_clone':
				progress.project = { name: event.project, index: event.index, total: event.total };
				break;
			case 'finished':
				progress.state = 'finished';
				progress.phase = null;
				progress.endedAt = event.time;
				break;
			case 'failed':
				progress.state = event.error?.code === 'plan_stale' ? 'stale' : 'failed';
				progress.error = event.error;
				progress.phase = event.phase ?? progress.phase;
				progress.endedAt = event.time;
				break;
			case 'cancelled':
				progress.state = 'cancelled';
				progress.phase = event.phase ?? progress.phase;
				progress.endedAt = event.time;
				break;
		}
	}
	if (progress.state === 'running' && exit) {
		progress.endedAt = exit.endedAt;
		if (exit.cancelRequested) {
			progress.state = 'cancelled';
		} else if (exit.exitCode === 3) {
			progress.state = 'stale';
			progress.error = { code: 'plan_stale', message: 'The plan is out of date.' };
		} else {
			progress.state = 'failed';
			progress.error = {
				code: 'no_final_event',
				message: `Dev Bootstrap stopped with exit code ${exit.exitCode} without a final event.`
			};
		}
	}
	return progress;
}

/** The browser input that gives the same request again. */
export function inputFromRequest(request: DbPlanRequest): GuidedPlanInput {
	return {
		solution: request.solution,
		ref: request.ref,
		folder: baseName(request.destination),
		projects: request.projects,
		mode: request.mode,
		excluded_features: request.excluded_features,
		gpu: request.gpu,
		shell_config: request.shell_config,
		local_features: request.local_features
	};
}

/** Clock time of an ISO timestamp, for example 14:02. */
export function time(iso: string | undefined): string {
	return iso
		? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
		: '';
}

/** Elapsed time from an ISO timestamp to a clock value in milliseconds. */
export function duration(from: string, to: number): string {
	const seconds = Math.max(0, Math.round((to - Date.parse(from)) / 1000));
	const minutes = Math.floor(seconds / 60);
	return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

/** Display word for the kind of a resolved ref. */
export function refKindLabel(kind: string | null | undefined): string {
	return kind === 'tag' ? 'tag' : kind === 'default_branch' ? 'default branch' : 'branch';
}

/** Short state of a guided run, for a chip or a list row. */
export function runStateLabel(run: Pick<GuidedRunSnapshot, 'state' | 'phase' | 'phases'>): string {
	if (run.state === 'running')
		return run.phase
			? `phase ${run.phases.indexOf(run.phase) + 1} of ${run.phases.length}`
			: 'starting';
	if (run.state === 'finished') return 'ready';
	if (run.state === 'stale') return 'plan out of date';
	return run.state;
}

/** State of one phase of a run: finished, in progress, failed, cut by a cancellation, or not started. */
export type PhaseState = 'done' | 'now' | 'bad' | 'cut' | 'todo';

/** State of one phase from the progress of its run. */
export function phaseStateOf(
	run: Pick<GuidedProgress, 'phase' | 'phasesDone' | 'state'>,
	phase: string
): PhaseState {
	if (run.phasesDone.includes(phase) || run.state === 'finished') return 'done';
	if (phase !== run.phase) return 'todo';
	if (run.state === 'running') return 'now';
	return run.state === 'cancelled' ? 'cut' : 'bad';
}

/** One choice of a version picker. `value` is the ref of the request: empty for the default branch. */
export interface RefChoice {
	value: string;
	name: string;
	kind: 'default' | 'branch' | 'tag' | 'custom';
	date?: string | null;
}

/** The choices of a version picker, in sections. */
export interface RefChoices {
	def: RefChoice[];
	release: RefChoice[];
	tags: RefChoice[];
	/** Matching tags that the tag limit left out. */
	hiddenTags: number;
	/** The typed name, when it is a valid ref name that the lists do not have. */
	custom: RefChoice[];
}

/**
 * The choices of a version picker for a search text: the default branch, the release
 * branches and the newest matching tags. Every word of the search text must match.
 */
export function refChoices(refs: DbRefs, query: string, tagLimit: number): RefChoices {
	const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	const matches = (name: string) => words.every((w) => name.toLowerCase().includes(w));
	const allTags = refs.tags.filter((t) => matches(t.name));
	const typed = query.trim();
	const known =
		typed === refs.default_branch ||
		refs.release_branches.includes(typed) ||
		refs.tags.some((t) => t.name === typed);
	return {
		def: matches(refs.default_branch)
			? [{ value: '', name: refs.default_branch, kind: 'default' }]
			: [],
		release: refs.release_branches
			.filter(matches)
			.map((name) => ({ value: name, name, kind: 'branch' })),
		tags: allTags
			.slice(0, tagLimit)
			.map((t) => ({ value: t.name, name: t.name, kind: 'tag', date: t.date })),
		hiddenTags: Math.max(0, allTags.length - tagLimit),
		custom:
			typed && !known && validRefName(typed) ? [{ value: typed, name: typed, kind: 'custom' }] : []
	};
}

/** Short date of an ISO timestamp, for example 1 Dec 2026. */
export function dateLabel(date: string | null | undefined): string {
	if (!date) return '';
	return new Date(date).toLocaleDateString(undefined, {
		day: 'numeric',
		month: 'short',
		year: 'numeric'
	});
}

/** Short form of a `sha256:` plan ID for display. */
export function shortPlanId(planId: string): string {
	const hash = planId.replace(/^sha256:/, '');
	return hash.length > 12 ? `sha256:${hash.slice(0, 4)}…${hash.slice(-4)}` : planId;
}

/** Last path segment. */
export function baseName(path: string): string {
	return path.replace(/\/+$/, '').split('/').pop() ?? path;
}
