/**
 * State and actions of one guided setup through `devbootstrap api`: the solution, the
 * choices, the plan and the run. The desktop dialog and the mobile screen each create one
 * instance and render it, so both follow the same rules.
 *
 * Steps: Solution (`catalog`), Configure (`describe`, again for each version), Review
 * (`plan`, shown unchanged) and Run (`apply` events). Leaving during a run does not stop
 * the run. After a failure or a cancellation the folder stays until the operator removes it.
 *
 * Create the instance during component initialisation: it registers effects and a destroy
 * handler. The actions are arrow functions, so a caller can pass them as event handlers.
 */
import { onDestroy } from 'svelte';
import { errorMessage, requestJson } from '$lib/requests';
import {
	baseName,
	inputFromRequest,
	phaseLabel,
	requiredByKept,
	validFolderName,
	type DbCatalog,
	type DbPlan,
	type DbPlanRequest,
	type FolderState,
	type GuidedDescription,
	type GuidedPlanInput,
	type GuidedRunSnapshot,
	type PackageMode
} from '$lib/guidedBootstrap';

export type GuidedStep = 'solution' | 'configure' | 'review' | 'run';
export type GuidedTab = 'projects' | 'features' | 'versions';

export interface GuidedSetupOptions {
	/** The catalog of the installed tool. A function, so the owner can pass a reactive value. */
	catalog: () => DbCatalog;
	/** Open an existing run instead of a new setup. */
	runId?: string;
	/** The setup is over: the owner closes the dialog or leaves the screen. */
	onClose: () => void;
	/** A run started, ended or was dismissed: the owner reads the runs again. */
	onChanged?: () => void;
}

const POLL_MS = 1000;
const FOLDER_CHECK_DELAY_MS = 250;
const JSON_HEADERS = { 'Content-Type': 'application/json' };

export class GuidedSetup {
	readonly #options: GuidedSetupOptions;
	#disposed = false;
	#describeController: AbortController | undefined;
	#planController: AbortController | undefined;

	step = $state<GuidedStep>('solution');
	/** Search text of the solution list. */
	query = $state('');
	solutionId = $state<string | null>(null);

	described = $state.raw<GuidedDescription | null>(null);
	describing = $state(false);
	/** The version that `describe` is reading. */
	pendingRef = $state('');
	describeError = $state('');

	/** The described version. An empty string is the default branch. */
	ref = $state('');
	folder = $state('');
	/** True after the operator typed a folder name: a new version keeps the name. */
	folderEdited = $state(false);
	folderCheck = $state<FolderState | null>(null);
	mode = $state<PackageMode | null>(null);
	gpu = $state(false);
	shellConfig = $state(false);
	localFeatures = $state(true);
	/** Selected projects, or `null` for all. */
	projects = $state<string[] | null>(null);
	excluded = $state<string[]>([]);
	tab = $state<GuidedTab>('projects');
	/** Search text of the project list and the feature list. */
	listQuery = $state('');

	plan = $state.raw<DbPlan | null>(null);
	planning = $state(false);
	planError = $state('');

	run = $state.raw<GuidedRunSnapshot | null>(null);
	runError = $state('');
	/** Name of the action in progress, for the spinner of its button. */
	acting = $state<string | null>(null);
	/** Clock for the elapsed time of a running run. */
	now = $state(Date.now());

	constructor(options: GuidedSetupOptions) {
		this.#options = options;
		if (options.runId) this.step = 'run';
		onDestroy(() => {
			this.#disposed = true;
			this.#describeController?.abort();
			this.#planController?.abort();
		});
		$effect(() => this.#checkFolder());
		$effect(() => {
			if (options.runId) void this.#readRun(options.runId);
		});
		$effect(() => this.#pollRun());
	}

	// ------------------------------------------------------------------ derived

	catalog = $derived.by(() => this.#options.catalog());
	subtitle = $derived(
		`Dev Bootstrap ${this.catalog.tool.version} · devbootstrap api v${this.catalog.schema_version}`
	);
	solution = $derived(this.catalog.solutions.find((s) => s.id === this.solutionId));
	description = $derived(this.described?.description);
	/** Name of the described version. Dev Bootstrap reports the default branch with an empty name. */
	refName = $derived(
		this.description?.selected_ref?.name ||
			this.description?.refs?.default_branch ||
			'default branch'
	);
	solutionMatches = $derived.by(() => {
		const words = this.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		return this.catalog.solutions.filter((s) =>
			words.every((w) => `${s.display_name} ${s.id}`.toLowerCase().includes(w))
		);
	});

	allProjects = $derived(this.description?.projects ?? []);
	selectedProjects = $derived.by(() => {
		const chosen = this.projects;
		return this.allProjects
			.filter((p) => chosen === null || p.required || chosen.includes(p.name))
			.map((p) => p.name);
	});
	allSelected = $derived(this.selectedProjects.length === this.allProjects.length);
	hasPins = $derived(this.allProjects.some((p) => p.version));
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a new set for each value; nothing mutates it
	excludedSet = $derived<ReadonlySet<string>>(new Set(this.excluded));
	/** Excluded features that stay, with the kept features that need them. */
	keptByDependency = $derived(requiredByKept(this.description?.features ?? [], this.excludedSet));
	featureCount = $derived(this.description?.features.length ?? 0);
	keptFeatures = $derived(
		this.featureCount - this.excluded.filter((f) => !this.keptByDependency.has(f)).length
	);
	filteredProjects = $derived(
		this.allProjects.filter((p) =>
			p.name.toLowerCase().includes(this.listQuery.trim().toLowerCase())
		)
	);
	filteredFeatures = $derived(
		(this.description?.features ?? []).filter((f) =>
			`${f.name} ${f.description}`.toLowerCase().includes(this.listQuery.trim().toLowerCase())
		)
	);

	/** The choices as the body of a plan request, or `null` before a solution is chosen. */
	input = $derived.by<GuidedPlanInput | null>(() =>
		this.solutionId
			? {
					solution: this.solutionId,
					ref: this.ref,
					folder: this.folder.trim(),
					projects: this.projects === null || this.allSelected ? null : this.selectedProjects,
					mode: this.mode,
					excluded_features: this.excluded,
					gpu: this.gpu,
					shell_config: this.shellConfig,
					local_features: this.localFeatures
				}
			: null
	);
	folderOk = $derived(this.folderCheck === 'absent' || this.folderCheck === 'empty');
	canReview = $derived(
		!!this.described &&
			!this.describing &&
			this.folderOk &&
			this.selectedProjects.length > 0 &&
			!this.planning
	);

	/** Solution, version and folder of the setup, for a side summary. */
	summary = $derived.by(() => {
		const items: { label: string; value: string }[] = [];
		if (this.step === 'solution') return items;
		const onRun = this.step === 'run' ? this.run : null;
		const name = this.solution?.display_name ?? this.run?.solutionName;
		if (name) items.push({ label: 'Solution', value: name });
		const version = onRun ? onRun.ref || 'default branch' : this.description ? this.refName : '';
		if (version) items.push({ label: 'Version', value: version });
		const where = onRun ? onRun.folder : this.folder;
		if (where) items.push({ label: 'Folder', value: where });
		return items;
	});

	title = $derived.by(() => {
		const run = this.run;
		if (this.step !== 'run' || !run) return 'New workspace';
		if (run.state === 'running') return `Bootstrapping ${run.folder}`;
		if (run.state === 'finished') return `${run.folder} is ready`;
		if (run.state === 'stale') return 'The plan is out of date';
		if (run.state === 'cancelled') return 'Bootstrap cancelled';
		return 'Bootstrap failed';
	});
	stepNumber = $derived(({ solution: 1, configure: 2, review: 3, run: 4 } as const)[this.step]);
	/** True when the run ended without a ready workspace. */
	bad = $derived(
		this.step === 'run' &&
			!!this.run &&
			this.run.state !== 'running' &&
			this.run.state !== 'finished'
	);
	/** Where the run stopped, for example `Clone projects at name (8 of 25)`. */
	stoppedAt = $derived.by(() => {
		const run = this.run;
		if (!run?.phase) return 'validation';
		const project =
			run.phase === 'clone_projects' && run.project
				? ` at ${run.project.name} (${run.project.index} of ${run.project.total})`
				: '';
		return `${phaseLabel(run.phase)}${project}`;
	});

	effects = $derived(this.plan?.effects);
	planRef = $derived(this.plan?.resolved.configuration_repository?.ref);
	settingsText = $derived.by(() => {
		const count = this.effects?.installs_settings.length ?? 0;
		const parts = [];
		if (count) parts.push(`.vscode and .devcontainer in ${count} projects`);
		if (this.effects?.installs_workspace_files) parts.push('the workspace files');
		return parts.join(', and ');
	});
	clonePreview = $derived(
		(this.plan?.resolved.projects ?? [])
			.slice(0, 4)
			.map((p) => (p.version ? `${p.name} ${p.version}` : p.name))
	);

	// ----------------------------------------------------------------- describe

	/** Read the solution at a version. A failed read keeps the earlier version on screen. */
	describe = async (nextRef: string) => {
		if (!this.solutionId) return;
		this.#describeController?.abort();
		const controller = new AbortController();
		this.#describeController = controller;
		this.describing = true;
		this.pendingRef = nextRef;
		this.describeError = '';
		try {
			const data = await requestJson<GuidedDescription>('/api/bootstrap/guided/describe', {
				method: 'POST',
				headers: JSON_HEADERS,
				body: JSON.stringify({ solution: this.solutionId, ref: nextRef }),
				signal: controller.signal
			});
			if (this.#disposed || controller.signal.aborted) return;
			this.described = data;
			this.ref = nextRef;
			if (!this.folderEdited) this.folder = data.suggestedFolder;
			// Keep the choices that still exist at the new version.
			const names = data.description.projects.map((p) => p.name);
			if (this.projects) this.projects = this.projects.filter((p) => names.includes(p));
			const features = data.description.features.map((f) => f.name);
			this.excluded = this.excluded.filter((f) => features.includes(f));
		} catch (cause) {
			if (!controller.signal.aborted && !this.#disposed) this.describeError = errorMessage(cause);
		} finally {
			if (this.#describeController === controller) this.describing = false;
		}
	};

	/** Select a solution and go to Configure. A different solution resets the choices. */
	chooseSolution = (id: string) => {
		if (id !== this.solutionId) {
			this.solutionId = id;
			this.described = null;
			this.ref = '';
			this.folderEdited = false;
			this.folder = '';
			this.projects = null;
			this.excluded = [];
			this.mode = null;
			this.gpu = false;
			this.shellConfig = false;
			this.localFeatures = true;
			this.tab = 'projects';
		}
		this.step = 'configure';
		if (!this.described) void this.describe(this.ref);
	};

	/** Put the choices of an earlier request back, for Back to configure and Start again. */
	#restore(request: DbPlanRequest) {
		const same = this.solutionId === request.solution && this.ref === request.ref;
		this.solutionId = request.solution;
		this.ref = request.ref;
		this.folder = baseName(request.destination);
		this.folderEdited = true;
		this.projects = request.projects;
		this.excluded = request.excluded_features;
		this.mode = request.mode;
		this.gpu = request.gpu;
		this.shellConfig = request.shell_config;
		this.localFeatures = request.local_features;
		if (!same) this.described = null;
	}

	goSolution = () => {
		this.step = 'solution';
	};

	goConfigure = () => {
		this.step = 'configure';
		this.planError = '';
		if (!this.described && !this.describing) void this.describe(this.ref);
	};

	toggleProject = (name: string) => {
		const current = this.selectedProjects.includes(name)
			? this.selectedProjects.filter((p) => p !== name)
			: [...this.selectedProjects, name];
		this.projects = this.allProjects
			.filter((p) => p.required || current.includes(p.name))
			.map((p) => p.name);
	};

	toggleFeature = (name: string) => {
		this.excluded = this.excludedSet.has(name)
			? this.excluded.filter((f) => f !== name)
			: [...this.excluded, name];
	};

	/** Check the folder name after a short pause in typing. Returns the effect cleanup. */
	#checkFolder(): (() => void) | undefined {
		const name = this.folder.trim();
		if (this.step !== 'configure') return;
		if (!validFolderName(name)) {
			this.folderCheck = 'invalid';
			return;
		}
		this.folderCheck = null;
		const controller = new AbortController();
		const timer = setTimeout(async () => {
			try {
				const data = await requestJson<{ state: FolderState }>(
					`/api/bootstrap/guided/folder?name=${encodeURIComponent(name)}`,
					{ signal: controller.signal }
				);
				if (!controller.signal.aborted) this.folderCheck = data.state;
			} catch {
				if (!controller.signal.aborted) this.folderCheck = null;
			}
		}, FOLDER_CHECK_DELAY_MS);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}

	// --------------------------------------------------------------------- plan

	/** Ask Dev Bootstrap for a plan and show it unchanged. */
	review = async (planInput: GuidedPlanInput | null = this.input) => {
		if (!planInput) return;
		this.#planController?.abort();
		const controller = new AbortController();
		this.#planController = controller;
		this.planning = true;
		this.planError = '';
		try {
			const data = await requestJson<DbPlan>('/api/bootstrap/guided/plan', {
				method: 'POST',
				headers: JSON_HEADERS,
				body: JSON.stringify(planInput),
				signal: controller.signal
			});
			if (this.#disposed || controller.signal.aborted) return;
			this.plan = data;
			this.step = 'review';
		} catch (cause) {
			if (!controller.signal.aborted && !this.#disposed) this.planError = errorMessage(cause);
		} finally {
			if (this.#planController === controller) this.planning = false;
		}
	};

	// ---------------------------------------------------------------------- run

	/** Start the run of the reviewed plan. */
	start = async () => {
		if (!this.plan || this.acting) return;
		this.acting = 'start';
		this.planError = '';
		try {
			this.run = await requestJson<GuidedRunSnapshot>('/api/bootstrap/guided/runs', {
				method: 'POST',
				headers: JSON_HEADERS,
				body: JSON.stringify({ planId: this.plan.plan_id })
			});
			this.step = 'run';
			this.#options.onChanged?.();
		} catch (cause) {
			this.planError = errorMessage(cause);
		} finally {
			this.acting = null;
		}
	};

	async #readRun(id: string) {
		try {
			const next = await requestJson<GuidedRunSnapshot>(
				`/api/bootstrap/guided/runs/${encodeURIComponent(id)}`
			);
			if (this.#disposed) return;
			const ended = this.run?.state === 'running' && next.state !== 'running';
			this.run = next;
			this.runError = '';
			if (ended) this.#options.onChanged?.();
		} catch (cause) {
			if (!this.#disposed) this.runError = errorMessage(cause);
		}
	}

	/** Poll a running run and tick the clock for the elapsed time. Returns the effect cleanup. */
	#pollRun(): (() => void) | undefined {
		const id = this.run?.id;
		if (this.step !== 'run' || !id || this.run?.state !== 'running') return;
		const timer = setInterval(() => {
			this.now = Date.now();
			void this.#readRun(id);
		}, POLL_MS);
		return () => clearInterval(timer);
	}

	/** Run one action on the run. Only one action runs at a time. */
	async #act(name: string, work: (run: GuidedRunSnapshot) => Promise<void>) {
		const run = this.run;
		if (this.acting || !run) return;
		this.acting = name;
		this.runError = '';
		try {
			await work(run);
		} catch (cause) {
			this.runError = errorMessage(cause);
		} finally {
			this.acting = null;
		}
	}

	#runUrl(run: GuidedRunSnapshot, suffix = '') {
		return `/api/bootstrap/guided/runs/${encodeURIComponent(run.id)}${suffix}`;
	}

	/** Forget a run on the server and tell the owner. The folder stays. */
	async #forget(run: GuidedRunSnapshot) {
		await requestJson(this.#runUrl(run), { method: 'DELETE' });
		this.#options.onChanged?.();
	}

	/** Stop Dev Bootstrap. Dev Bootstrap keeps the files that it wrote. */
	cancelRun = () =>
		this.#act('cancel', async (run) => {
			this.run = await requestJson<GuidedRunSnapshot>(this.#runUrl(run, '/cancel'), {
				method: 'POST'
			});
			this.#options.onChanged?.();
		});

	/** Forget the run and close. The folder stays. */
	dismiss = () =>
		this.#act('dismiss', async (run) => {
			await this.#forget(run);
			this.#options.onClose();
		});

	/** Remove the folder of a failed or cancelled run, then close or plan again. */
	removeFolder = (again: boolean) =>
		this.#act(again ? 'again' : 'remove', async (run) => {
			await requestJson<GuidedRunSnapshot>(this.#runUrl(run, '/remove-folder'), { method: 'POST' });
			await this.#forget(run);
			if (!again) return this.#options.onClose();
			this.startAgain(run.request);
		});

	/** Plan the same request again and go to Review, for Start again and a stale plan. */
	startAgain = (request: DbPlanRequest) => {
		this.#restore(request);
		this.run = null;
		this.plan = null;
		this.step = 'configure';
		void this.review(inputFromRequest(request));
	};

	/** Forget a stale run and review a new plan for the same request. */
	reviewStale = () =>
		this.#act('again', async (run) => {
			await this.#forget(run);
			this.startAgain(run.request);
		});

	/** Forget a stale run and go back to Configure with the same choices. */
	staleToConfigure = () =>
		this.#act('configure', async (run) => {
			await this.#forget(run);
			this.#restore(run.request);
			this.run = null;
			this.plan = null;
			this.goConfigure();
		});
}
