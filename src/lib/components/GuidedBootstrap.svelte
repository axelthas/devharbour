<script lang="ts">
	/**
	 * Guided setup of a new workspace through `devbootstrap api` (desktop dialog).
	 *
	 * Steps: Solution (`catalog`), Configure (`describe`, again for each version), Review
	 * (`plan`, shown unchanged) and Run (`apply` events). Closing the dialog during a run
	 * does not stop the run: it continues as a bootstrap run in Local Workspaces, and the
	 * Bootstrap strip opens it again. After a failure or a cancellation the folder stays
	 * until the operator removes it here.
	 */
	import { onDestroy } from 'svelte';
	import {
		Ban,
		Check,
		CircleAlert,
		Clock,
		File,
		Folder,
		GitBranch,
		Globe,
		Loader,
		Lock,
		Minimize2,
		Package,
		Play,
		RefreshCw,
		Search,
		Settings,
		ShieldCheck,
		Tag,
		Trash2,
		Download
	} from 'lucide-svelte';
	import { errorMessage, requestJson } from '$lib/requests';
	import {
		baseName,
		inputFromRequest,
		phaseLabel,
		requiredByKept,
		shortPlanId,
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
	import GuidedDialog from './guided/GuidedDialog.svelte';
	import GuidedBanner from './guided/GuidedBanner.svelte';
	import GuidedRefMenu from './guided/GuidedRefMenu.svelte';
	import GuidedRunView from './guided/GuidedRunView.svelte';
	import { ui } from './guided/styles';

	interface Props {
		catalog: DbCatalog;
		workspaceRoot: string;
		/** Open an existing run instead of a new setup. */
		runId?: string;
		onClose: () => void;
		/** A run started, ended or was dismissed: the strip reads the runs again. */
		onChanged?: () => void;
	}

	let { catalog, workspaceRoot, runId, onClose, onChanged }: Props = $props();

	type Step = 'solution' | 'configure' | 'review' | 'run';
	type Tab = 'projects' | 'features' | 'versions';
	const POLL_MS = 1000;

	// svelte-ignore state_referenced_locally
	let step = $state<Step>(runId ? 'run' : 'solution');
	let query = $state('');
	let solutionId = $state<string | null>(null);

	let described = $state<GuidedDescription | null>(null);
	let describing = $state(false);
	/** The version that `describe` is reading. */
	let pendingRef = $state('');
	let describeError = $state('');
	let describeController: AbortController | undefined;

	let ref = $state('');
	let folder = $state('');
	let folderEdited = $state(false);
	let folderCheck = $state<FolderState | null>(null);
	let mode = $state<PackageMode | null>(null);
	let gpu = $state(false);
	let shellConfig = $state(false);
	let localFeatures = $state(true);
	/** Selected projects, or `null` for all. */
	let projects = $state<string[] | null>(null);
	let excluded = $state<string[]>([]);
	let tab = $state<Tab>('projects');
	let listQuery = $state('');

	let plan = $state<DbPlan | null>(null);
	let planning = $state(false);
	let planError = $state('');
	let planController: AbortController | undefined;

	let run = $state<GuidedRunSnapshot | null>(null);
	let runError = $state('');
	let acting = $state<string | null>(null);
	let now = $state(Date.now());
	let disposed = false;

	onDestroy(() => {
		disposed = true;
		describeController?.abort();
		planController?.abort();
	});

	const subtitle = $derived(
		`Dev Bootstrap ${catalog.tool.version} · devbootstrap api v${catalog.schema_version}`
	);
	const solution = $derived(catalog.solutions.find((s) => s.id === solutionId));
	const description = $derived(described?.description);
	/** Name of the described version. Dev Bootstrap reports the default branch with an empty name. */
	const refName = $derived(
		description?.selected_ref?.name || description?.refs?.default_branch || 'default branch'
	);
	const solutionMatches = $derived.by(() => {
		const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		return catalog.solutions.filter((s) =>
			words.every((w) => `${s.display_name} ${s.id}`.toLowerCase().includes(w))
		);
	});

	const allProjects = $derived(description?.projects ?? []);
	const selectedProjects = $derived(
		projects === null
			? allProjects.map((p) => p.name)
			: allProjects.filter((p) => p.required || projects!.includes(p.name)).map((p) => p.name)
	);
	const allSelected = $derived(selectedProjects.length === allProjects.length);
	const hasPins = $derived(allProjects.some((p) => p.version));
	const excludedSet = $derived(new Set(excluded));
	const keptByDependency = $derived(requiredByKept(description?.features ?? [], excludedSet));
	const featureCount = $derived(description?.features.length ?? 0);
	const keptFeatures = $derived(
		featureCount - excluded.filter((f) => !keptByDependency.has(f)).length
	);

	const input = $derived<GuidedPlanInput | null>(
		solutionId
			? {
					solution: solutionId,
					ref,
					folder: folder.trim(),
					projects:
						projects === null || selectedProjects.length === allProjects.length
							? null
							: selectedProjects,
					mode,
					excluded_features: excluded,
					gpu,
					shell_config: shellConfig,
					local_features: localFeatures
				}
			: null
	);
	const folderOk = $derived(folderCheck === 'absent' || folderCheck === 'empty');
	const canReview = $derived(
		!!described && !describing && folderOk && selectedProjects.length > 0 && !planning
	);

	const summary = $derived.by(() => {
		const items: { label: string; value: string }[] = [];
		const name = solution?.display_name ?? run?.solutionName;
		if (step !== 'solution' && name) items.push({ label: 'Solution', value: name });
		const version =
			run && step === 'run' ? run.ref || 'default branch' : description ? refName : '';
		if (step !== 'solution' && version) items.push({ label: 'Version', value: version });
		const where = run && step === 'run' ? run.folder : folder;
		if (step !== 'solution' && where) items.push({ label: 'Folder', value: where });
		return items;
	});

	// ---------------------------------------------------------------- describe

	/** Read the solution at a version. A failed read keeps the earlier version on screen. */
	async function describe(nextRef: string) {
		if (!solutionId) return;
		describeController?.abort();
		const controller = new AbortController();
		describeController = controller;
		describing = true;
		pendingRef = nextRef;
		describeError = '';
		try {
			const data = await requestJson<GuidedDescription>('/api/bootstrap/guided/describe', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ solution: solutionId, ref: nextRef }),
				signal: controller.signal
			});
			if (disposed || controller.signal.aborted) return;
			described = data;
			ref = nextRef;
			if (!folderEdited) folder = data.suggestedFolder;
			// Keep choices that still exist at the new version.
			const names = new Set(data.description.projects.map((p) => p.name));
			if (projects) projects = projects.filter((p) => names.has(p));
			const features = new Set(data.description.features.map((f) => f.name));
			excluded = excluded.filter((f) => features.has(f));
		} catch (cause) {
			if (!controller.signal.aborted && !disposed) describeError = errorMessage(cause);
		} finally {
			if (describeController === controller) describing = false;
		}
	}

	function chooseSolution(id: string) {
		if (id !== solutionId) {
			solutionId = id;
			described = null;
			ref = '';
			folderEdited = false;
			folder = '';
			projects = null;
			excluded = [];
			mode = null;
			gpu = false;
			shellConfig = false;
			localFeatures = true;
			tab = 'projects';
		}
		step = 'configure';
		if (!described) void describe(ref);
	}

	/** Put the choices of an earlier request back, for Back to configure and Start again. */
	function restore(request: DbPlanRequest) {
		const same = solutionId === request.solution && ref === request.ref;
		solutionId = request.solution;
		ref = request.ref;
		folder = baseName(request.destination);
		folderEdited = true;
		projects = request.projects;
		excluded = request.excluded_features;
		mode = request.mode;
		gpu = request.gpu;
		shellConfig = request.shell_config;
		localFeatures = request.local_features;
		if (!same) described = null;
	}

	function goConfigure() {
		step = 'configure';
		planError = '';
		if (!described && !describing) void describe(ref);
	}

	// ------------------------------------------------------------ folder check

	// Check the folder name after a short pause in typing.
	$effect(() => {
		const name = folder.trim();
		if (step !== 'configure') return;
		if (!validFolderName(name)) {
			folderCheck = 'invalid';
			return;
		}
		folderCheck = null;
		const controller = new AbortController();
		const timer = setTimeout(async () => {
			try {
				const data = await requestJson<{ state: FolderState }>(
					`/api/bootstrap/guided/folder?name=${encodeURIComponent(name)}`,
					{ signal: controller.signal }
				);
				if (!controller.signal.aborted) folderCheck = data.state;
			} catch {
				if (!controller.signal.aborted) folderCheck = null;
			}
		}, 250);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	// -------------------------------------------------------------------- plan

	/** Ask Dev Bootstrap for a plan and show it unchanged. */
	async function review(planInput: GuidedPlanInput | null = input) {
		if (!planInput) return;
		planController?.abort();
		const controller = new AbortController();
		planController = controller;
		planning = true;
		planError = '';
		try {
			const data = await requestJson<DbPlan>('/api/bootstrap/guided/plan', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(planInput),
				signal: controller.signal
			});
			if (disposed || controller.signal.aborted) return;
			plan = data;
			step = 'review';
		} catch (cause) {
			if (!controller.signal.aborted && !disposed) planError = errorMessage(cause);
		} finally {
			if (planController === controller) planning = false;
		}
	}

	// --------------------------------------------------------------------- run

	async function start() {
		if (!plan || acting) return;
		acting = 'start';
		planError = '';
		try {
			run = await requestJson<GuidedRunSnapshot>('/api/bootstrap/guided/runs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ planId: plan.plan_id })
			});
			step = 'run';
			onChanged?.();
		} catch (cause) {
			planError = errorMessage(cause);
		} finally {
			acting = null;
		}
	}

	async function readRun(id: string) {
		try {
			const next = await requestJson<GuidedRunSnapshot>(
				`/api/bootstrap/guided/runs/${encodeURIComponent(id)}`
			);
			if (disposed) return;
			const ended = run?.state === 'running' && next.state !== 'running';
			run = next;
			runError = '';
			if (ended) onChanged?.();
		} catch (cause) {
			if (!disposed) runError = errorMessage(cause);
		}
	}

	// Open an existing run.
	$effect(() => {
		if (runId) void readRun(runId);
	});

	// Poll a running run, and tick the clock for the elapsed time.
	$effect(() => {
		const id = run?.id;
		if (step !== 'run' || !id || run?.state !== 'running') return;
		const timer = setInterval(() => {
			now = Date.now();
			void readRun(id);
		}, POLL_MS);
		return () => clearInterval(timer);
	});

	/** Run one action on the run, then refresh it. */
	async function act(name: string, work: () => Promise<void>) {
		if (acting) return;
		acting = name;
		runError = '';
		try {
			await work();
		} catch (cause) {
			runError = errorMessage(cause);
		} finally {
			acting = null;
		}
	}

	function runUrl(suffix = '') {
		return `/api/bootstrap/guided/runs/${encodeURIComponent(run!.id)}${suffix}`;
	}

	const cancelRun = () =>
		act('cancel', async () => {
			run = await requestJson<GuidedRunSnapshot>(runUrl('/cancel'), { method: 'POST' });
			onChanged?.();
		});

	/** Forget the run and close. The folder stays. */
	const dismiss = () =>
		act('dismiss', async () => {
			await requestJson(runUrl(), { method: 'DELETE' });
			onChanged?.();
			onClose();
		});

	/** Remove the folder of a failed or cancelled run, then close or plan again. */
	const removeFolder = (again: boolean) =>
		act(again ? 'again' : 'remove', async () => {
			const request = run!.request;
			await requestJson<GuidedRunSnapshot>(runUrl('/remove-folder'), { method: 'POST' });
			await requestJson(runUrl(), { method: 'DELETE' });
			onChanged?.();
			if (!again) return onClose();
			startAgain(request);
		});

	/** Plan the same request again and go to Review, for Start again and a stale plan. */
	function startAgain(request: DbPlanRequest) {
		restore(request);
		run = null;
		plan = null;
		step = 'configure';
		void review(inputFromRequest(request));
	}

	const reviewStale = () =>
		act('again', async () => {
			const request = run!.request;
			await requestJson(runUrl(), { method: 'DELETE' });
			onChanged?.();
			startAgain(request);
		});

	const staleToConfigure = () =>
		act('configure', async () => {
			const request = run!.request;
			await requestJson(runUrl(), { method: 'DELETE' });
			onChanged?.();
			restore(request);
			run = null;
			plan = null;
			goConfigure();
		});

	// ------------------------------------------------------------ presentation

	function time(iso: string | undefined): string {
		return iso
			? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
			: '';
	}

	function duration(from: string, to: number): string {
		const seconds = Math.max(0, Math.round((to - Date.parse(from)) / 1000));
		const m = Math.floor(seconds / 60);
		return m ? `${m} min ${seconds % 60} s` : `${seconds} s`;
	}

	const refKindLabel = (kind: string | null | undefined) =>
		kind === 'tag' ? 'tag' : kind === 'default_branch' ? 'default branch' : 'branch';

	const title = $derived.by(() => {
		if (step !== 'run' || !run) return 'New workspace';
		if (run.state === 'running') return `Bootstrapping ${run.folder}`;
		if (run.state === 'finished') return `${run.folder} is ready`;
		if (run.state === 'stale') return 'The plan is out of date';
		if (run.state === 'cancelled') return 'Bootstrap cancelled';
		return 'Bootstrap failed';
	});
	const stepNumber = $derived(
		{ solution: 1, configure: 2, review: 3, run: 4 }[step] as 1 | 2 | 3 | 4
	);
	const bad = $derived(
		step === 'run' && !!run && run.state !== 'running' && run.state !== 'finished'
	);
	const stoppedAt = $derived(
		run?.phase
			? `${phaseLabel(run.phase)}${run.phase === 'clone_projects' && run.project ? ` at ${run.project.name} (${run.project.index} of ${run.project.total})` : ''}`
			: 'validation'
	);

	function close() {
		// A running run continues in the background; the strip shows it.
		onClose();
	}

	const filteredProjects = $derived(
		allProjects.filter((p) => p.name.toLowerCase().includes(listQuery.trim().toLowerCase()))
	);
	const filteredFeatures = $derived(
		(description?.features ?? []).filter((f) =>
			`${f.name} ${f.description}`.toLowerCase().includes(listQuery.trim().toLowerCase())
		)
	);

	function toggleProject(name: string) {
		const current = selectedProjects.includes(name)
			? selectedProjects.filter((p) => p !== name)
			: [...selectedProjects, name];
		projects = allProjects.filter((p) => p.required || current.includes(p.name)).map((p) => p.name);
	}

	function toggleFeature(name: string) {
		excluded = excludedSet.has(name) ? excluded.filter((f) => f !== name) : [...excluded, name];
	}

	const modeOptions = $derived<{ value: PackageMode | null; label: string }[]>([
		{ value: null, label: 'Auto' },
		{ value: 'snapshot', label: 'Snapshot' },
		{ value: 'release', label: 'Release' }
	]);

	const tabs = $derived<{ id: Tab; label: string; count: string }[]>([
		{
			id: 'projects',
			label: 'Projects',
			count: `${selectedProjects.length} of ${allProjects.length}`
		},
		{ id: 'features', label: 'Features', count: `${keptFeatures} of ${featureCount}` },
		{
			id: 'versions',
			label: 'Versions',
			count: String(Object.keys(description?.package_versions ?? {}).length)
		}
	]);

	const effects = $derived(plan?.effects);
	const planRef = $derived(plan?.resolved.configuration_repository?.ref);
	const settingsText = $derived.by(() => {
		const count = effects?.installs_settings.length ?? 0;
		const parts = [];
		if (count) parts.push(`.vscode and .devcontainer in ${count} projects`);
		if (effects?.installs_workspace_files) parts.push('the workspace files');
		return parts.join(', and ');
	});
	const clonePreview = $derived(
		(plan?.resolved.projects ?? [])
			.slice(0, 4)
			.map((p) => (p.version ? `${p.name} ${p.version}` : p.name))
	);
</script>

{#snippet info()}
	{#if step === 'solution'}
		<Package size={12} class="shrink-0" />{catalog.solutions.length} solutions from the installed tool
	{:else if step === 'configure' && description?.selected_ref}
		<Package size={12} class="shrink-0" />
		<span class="truncate"
			>{description.solution.id} at {refName} · commit
			<span class="font-mono">{description.selected_ref.commit.slice(0, 7)}</span></span
		>
	{:else if step === 'configure'}
		<Globe size={12} class="shrink-0" />Reading the configuration repository
	{:else if step === 'review' && plan}
		<ShieldCheck size={12} class="shrink-0" />Plan
		<span class="font-mono">{shortPlanId(plan.plan_id)}</span> · {time(plan.created_at)}
	{:else if step === 'run' && run}
		{#if run.state === 'running'}
			<Clock size={12} class="shrink-0" />Started {time(run.createdAt)} ·
			<span class="tabular-nums">{duration(run.createdAt, now)}</span>
		{:else if run.state === 'stale'}
			<ShieldCheck size={12} class="shrink-0" />Dev Bootstrap exit code {run.exitCode ?? 3}
		{:else}
			<Folder size={12} class="shrink-0" /><span class="truncate font-mono">{run.destination}</span>
		{/if}
	{/if}
{/snippet}

{#snippet spinnerOr(busy: boolean, Icon: typeof Play)}
	{#if busy}<Loader size={12} class="animate-spin" />{:else}<Icon size={12} />{/if}
{/snippet}

{#snippet actions()}
	{#if step === 'solution'}
		<button type="button" class={ui.ghost} onclick={close}>Cancel</button>
		<button
			type="button"
			class={ui.primary}
			disabled={!solutionId}
			onclick={() => solutionId && chooseSolution(solutionId)}>Continue</button
		>
	{:else if step === 'configure'}
		<button type="button" class={ui.ghost} onclick={() => (step = 'solution')}>Back</button>
		<button type="button" class={ui.primary} disabled={!canReview} onclick={() => review()}>
			{#if planning}<Loader size={12} class="animate-spin" />Planning…{:else}Review{/if}
		</button>
	{:else if step === 'review'}
		<button type="button" class={ui.ghost} onclick={goConfigure}>Back</button>
		<button type="button" class={ui.primary} disabled={!plan || !!acting} onclick={start}>
			{@render spinnerOr(acting === 'start', Play)}Start bootstrap
		</button>
	{:else if run?.state === 'running'}
		<button type="button" class={ui.danger} disabled={!!acting} onclick={cancelRun}>
			{@render spinnerOr(acting === 'cancel', Ban)}Cancel run
		</button>
		<button type="button" class={ui.secondary} onclick={close}>
			<Minimize2 size={12} />Continue in background
		</button>
	{:else if run?.state === 'finished'}
		<button type="button" class={ui.primary} disabled={!!acting} onclick={dismiss}>
			<Check size={12} />Done
		</button>
	{:else if run?.state === 'stale'}
		<button type="button" class={ui.ghost} disabled={!!acting} onclick={staleToConfigure}>
			Back to configure
		</button>
		<button type="button" class={ui.primary} disabled={!!acting} onclick={reviewStale}>
			{@render spinnerOr(acting === 'again', RefreshCw)}Review new plan
		</button>
	{:else if run}
		<button type="button" class={ui.ghost} disabled={!!acting} onclick={dismiss}>
			{run.folderExists ? 'Keep folder' : 'Close'}
		</button>
		{#if run.folderExists}
			<button
				type="button"
				class={ui.danger}
				disabled={!!acting}
				onclick={() => removeFolder(false)}
			>
				{@render spinnerOr(acting === 'remove', Trash2)}Remove folder
			</button>
			<button
				type="button"
				class={ui.primary}
				disabled={!!acting}
				onclick={() => removeFolder(true)}
			>
				{@render spinnerOr(acting === 'again', RefreshCw)}Remove folder and start again
			</button>
		{:else}
			<button
				type="button"
				class={ui.primary}
				disabled={!!acting}
				onclick={() => run && startAgain(run.request)}
			>
				<RefreshCw size={12} />Start again
			</button>
		{/if}
	{:else}
		<button type="button" class={ui.ghost} onclick={close}>Close</button>
	{/if}
{/snippet}

{#snippet statusChip(status: string | null)}
	{#if status}
		<span
			class="{ui.chip} shrink-0 {status === 'issues' || status === 'experimental'
				? 'bg-[#ebcb8b]/25 text-[#a07e2c] dark:text-[#ebcb8b]'
				: 'bg-[#bf616a]/15 text-[#bf616a]'}">{status}</span
		>
	{/if}
{/snippet}

<GuidedDialog
	{title}
	{subtitle}
	icon={bad ? CircleAlert : Package}
	step={stepNumber}
	{bad}
	{summary}
	onClose={close}
	{info}
	{actions}
>
	{#if step === 'solution'}
		<div class="mb-3 flex flex-wrap items-end gap-3">
			<div class="min-w-0 flex-1">
				<h3 class="text-base font-bold {ui.text}">Choose a solution</h3>
				<p class="text-xs {ui.dim}">Dev Bootstrap sets up one workspace folder for the solution.</p>
			</div>
			<label class="{ui.control} w-64! py-1.5!">
				<Search size={13} class="shrink-0 opacity-60" />
				<input
					bind:value={query}
					type="search"
					placeholder="Search solutions"
					aria-label="Search solutions"
					class={ui.input}
				/>
			</label>
		</div>
		<div
			class="grid content-start gap-2 sm:grid-cols-2 lg:grid-cols-3"
			role="listbox"
			aria-label="Solutions"
		>
			{#each solutionMatches as item (item.id)}
				{@const on = item.id === solutionId}
				<button
					type="button"
					role="option"
					aria-selected={on}
					data-testid="guided-solution"
					onclick={() => (solutionId = item.id)}
					ondblclick={() => chooseSolution(item.id)}
					title={item.message ?? item.id}
					class="flex min-w-0 items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors {on
						? 'border-[#88c0d0] bg-[#88c0d0]/15'
						: 'border-[#d8dee9] bg-white hover:border-[#88c0d0]/70 dark:border-[#4c566a] dark:bg-[#3b4252] dark:hover:border-[#88c0d0]/70'}"
				>
					<span class="min-w-0 flex-1">
						<span class="block truncate text-sm font-semibold {ui.text}">{item.display_name}</span>
						<span class="block truncate font-mono text-[11px] {ui.dim}">{item.id}</span>
					</span>
					{@render statusChip(item.status)}
					{#if on}<Check size={14} class="shrink-0 text-[#5e81ac] dark:text-[#88c0d0]" />{/if}
				</button>
			{:else}
				<p class="text-xs italic {ui.dim}">No solution matches "{query}".</p>
			{/each}
		</div>
		{#if solution?.status}
			<div class="mt-3">
				<GuidedBanner
					icon={CircleAlert}
					tone="warn"
					title="{solution.display_name} is marked {solution.status}"
				>
					{solution.message ?? ''} The status does not block the run.
				</GuidedBanner>
			</div>
		{/if}
	{:else if step === 'configure'}
		{#if !described || !description}
			<h3 class="text-base font-bold {ui.text}">{solution?.display_name ?? solutionId}</h3>
			<p class="mb-3 text-xs {ui.dim}">
				Reading the configuration repository at {ref || 'the default branch'}.
			</p>
			{#if describeError}
				<GuidedBanner
					icon={CircleAlert}
					tone="bad"
					title="Dev Bootstrap could not read the solution"
				>
					{describeError}
					<button type="button" class="ml-1 underline" onclick={() => describe(ref)}>Retry</button>
				</GuidedBanner>
			{:else}
				<GuidedBanner icon={Loader} spin tone="info" title="Reading solution details">
					Dev Bootstrap reads the configuration repository from a temporary clone. This takes a few
					seconds.
				</GuidedBanner>
				<div
					class="mt-4 grid min-h-0 flex-1 gap-5 lg:grid-cols-[320px_minmax(0,1fr)]"
					aria-hidden="true"
				>
					{#each [[70, 100, 55, 100, 40], [45, 60, 38, 52, 64, 41, 57, 36]] as widths, column (column)}
						<div class={column ? `${ui.box} p-3` : 'pt-1'}>
							{#each widths as width, i (i)}
								<div
									class="mb-3 animate-pulse rounded bg-[#e5e9f0] dark:bg-[#434c5e] {column
										? 'h-3'
										: i % 2
											? 'h-8'
											: 'h-3'}"
									style="width: {width}%"
								></div>
							{/each}
						</div>
					{/each}
				</div>
			{/if}
		{:else}
			<div class="grid min-h-0 flex-1 gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
				<div class="flex min-w-0 flex-col gap-4">
					<div>
						<span class={ui.label}>Version</span>
						{#if description.refs}
							<GuidedRefMenu
								refs={description.refs}
								selected={ref}
								selectedKind={description.selected_ref?.kind ?? null}
								busy={describing}
								disabled={planning}
								onSelect={(next) => describe(next)}
							/>
						{:else}
							<div class={ui.control}><GitBranch size={14} />No configuration repository</div>
						{/if}
						{#if describeError}
							<p class="mt-1 text-[11px] text-[#bf616a]" role="alert">{describeError}</p>
						{/if}
					</div>

					<div>
						<div class="flex items-baseline gap-2">
							<label class={ui.label} for="guided-folder">Folder</label>
							<span
								class="ml-auto min-w-0 truncate font-mono text-[11px] {ui.dim}"
								title={workspaceRoot}
							>
								in {workspaceRoot}
							</span>
						</div>
						<div
							class="{ui.control} {folderCheck === 'exists' || folderCheck === 'invalid'
								? 'border-[#bf616a]! dark:border-[#bf616a]!'
								: ''}"
						>
							<Folder size={14} class="shrink-0 text-[#81a1c1]" />
							<input
								id="guided-folder"
								bind:value={folder}
								oninput={() => (folderEdited = true)}
								spellcheck="false"
								autocomplete="off"
								class="{ui.input} font-mono"
							/>
							<span
								class="flex shrink-0 items-center gap-1 text-[11px]"
								data-testid="guided-folder-state"
							>
								{#if folderOk}
									<span class="flex items-center gap-1 text-[#4f7a35] dark:text-[#a3be8c]">
										<Check size={12} />{folderCheck === 'absent' ? 'new' : 'empty'}
									</span>
								{:else if folderCheck}
									<span class="flex items-center gap-1 text-[#bf616a]">
										<CircleAlert size={12} />{folderCheck}
									</span>
								{:else}
									<Loader size={12} class="animate-spin opacity-60" />
								{/if}
							</span>
						</div>
						{#if folderCheck === 'exists'}
							<p class="mt-1 text-[11px] text-[#bf616a]">
								This folder exists and is not empty. Use another name.
							</p>
						{:else if folderCheck === 'invalid'}
							<p class="mt-1 text-[11px] text-[#bf616a]">
								Use one name with letters, digits, dots, dashes or underscores.
							</p>
						{:else if described.defaultFolderTaken && folder === described.suggestedFolder}
							<p class="mt-1 text-[11px] {ui.dim}">
								<span class="font-mono">{description.defaults.destination_name}</span> exists, so the
								name has the version.
							</p>
						{/if}
					</div>

					<fieldset>
						<legend class={ui.label}>Package mode</legend>
						<div
							class="grid grid-cols-3 gap-0.5 rounded-lg border border-[#d8dee9] bg-white p-0.5 dark:border-[#4c566a] dark:bg-[#2e3440]"
							role="radiogroup"
							aria-label="Package mode"
						>
							{#each modeOptions as option (option.label)}
								<button
									type="button"
									role="radio"
									aria-checked={mode === option.value}
									onclick={() => (mode = option.value)}
									class="truncate rounded-md px-2 py-1 text-xs transition-colors {mode ===
									option.value
										? 'bg-[#88c0d0] font-semibold text-[#2e3440]'
										: 'text-[#4c566a] hover:bg-[#e5e9f0] dark:text-[#d8dee9] dark:hover:bg-[#434c5e]'}"
									>{option.label}</button
								>
							{/each}
						</div>
						{#if mode === null && description.defaults.mode}
							<p class="mt-1 text-[11px] {ui.dim}">
								Auto uses {description.defaults.mode} for this version.
							</p>
						{/if}
					</fieldset>

					<fieldset class="grid gap-2">
						<legend class={ui.label}>Options</legend>
						<label class="flex cursor-pointer items-center gap-2 text-xs {ui.text}">
							<input type="checkbox" bind:checked={gpu} class={ui.checkbox} />GPU access
						</label>
						<label class="flex cursor-pointer items-center gap-2 text-xs {ui.text}">
							<input type="checkbox" bind:checked={shellConfig} class={ui.checkbox} />Mount the
							local shell configuration
						</label>
						<label
							class="flex cursor-pointer items-center gap-2 text-xs {ui.text}"
							title="Dev Bootstrap copies its devcontainer features into the workspace. When this is off, the devcontainers use the features from the registry."
						>
							<input type="checkbox" bind:checked={localFeatures} class={ui.checkbox} />Use local
							devcontainer features
						</label>
					</fieldset>
				</div>

				<div
					class="{ui.box} flex min-h-0 min-w-0 flex-col overflow-hidden transition-opacity max-lg:h-80 {describing
						? 'opacity-60'
						: ''}"
					aria-busy={describing}
				>
					<div
						class="flex shrink-0 items-center gap-1 border-b border-[#d8dee9] px-2 dark:border-[#4c566a]"
						role="tablist"
					>
						{#each tabs as item (item.id)}
							<button
								type="button"
								role="tab"
								aria-selected={tab === item.id}
								onclick={() => {
									tab = item.id;
									listQuery = '';
								}}
								class="flex items-center gap-1.5 border-b-2 px-2.5 pt-2.5 pb-2 text-xs transition-colors {tab ===
								item.id
									? 'border-[#88c0d0] font-semibold text-[#2e3440] dark:text-[#eceff4]'
									: 'border-transparent text-[#4c566a] hover:text-[#2e3440] dark:text-[#d8dee9]/60 dark:hover:text-[#eceff4]'}"
							>
								{item.label}
								<span
									class="rounded-full bg-[#e5e9f0] px-1.5 text-[10px] font-normal tabular-nums dark:bg-[#434c5e]"
									>{item.count}</span
								>
							</button>
						{/each}
						{#if describing}
							<span
								class="ml-auto flex items-center gap-1.5 px-2 text-[11px] {ui.dim}"
								role="status"
							>
								<Loader size={11} class="animate-spin" />Reading {pendingRef ||
									'the default branch'}…
							</span>
						{/if}
					</div>
					{#if tab !== 'versions'}
						<div
							class="flex shrink-0 items-center gap-2 border-b border-[#d8dee9] px-3 py-2 dark:border-[#4c566a]"
						>
							<Search size={12} class="shrink-0 opacity-60 {ui.text}" />
							<input
								bind:value={listQuery}
								type="search"
								aria-label={tab === 'projects' ? 'Search projects' : 'Search features'}
								placeholder={tab === 'projects'
									? `Search ${allProjects.length} projects`
									: `Search ${featureCount} optional features`}
								class={ui.input}
							/>
							{#if tab === 'projects' && allProjects.length > 1}
								<button
									type="button"
									class="shrink-0 text-[11px] text-[#5e81ac] hover:underline dark:text-[#88c0d0]"
									onclick={() => (projects = allSelected ? [] : null)}
								>
									{allSelected ? 'Required only' : 'Select all'}
								</button>
							{:else if tab === 'features' && excluded.length}
								<button
									type="button"
									class="shrink-0 text-[11px] text-[#5e81ac] hover:underline dark:text-[#88c0d0]"
									onclick={() => (excluded = [])}
								>
									Select all
								</button>
							{/if}
						</div>
					{/if}
					<div class="min-h-0 flex-1 overflow-y-auto py-1">
						{#if tab === 'projects'}
							{#each filteredProjects as project (project.name)}
								{@const on = project.required || selectedProjects.includes(project.name)}
								<label
									class="flex items-center gap-2.5 px-3 py-1.5 text-xs {project.required
										? ''
										: 'cursor-pointer hover:bg-[#eceff4] dark:hover:bg-[#434c5e]/50'}"
									title={project.message ?? project.url ?? project.name}
								>
									{#if project.required}
										<span class="flex h-3.5 w-3.5 shrink-0 items-center justify-center {ui.dim}">
											<Lock size={12} />
										</span>
									{:else}
										<input
											type="checkbox"
											checked={on}
											onchange={() => toggleProject(project.name)}
											class={ui.checkbox}
										/>
									{/if}
									<span class="min-w-0 truncate font-mono {on ? ui.text : ui.dim}"
										>{project.name}</span
									>
									{#if project.required}
										<span class="shrink-0 text-[10px] {ui.dim}">configuration · required</span>
									{/if}
									{@render statusChip(project.status)}
									{#if project.version}
										<span class="ml-auto shrink-0 font-mono text-[11px] tabular-nums {ui.dim}">
											{project.version}
										</span>
									{/if}
								</label>
							{:else}
								<p class="px-3 py-2 text-xs italic {ui.dim}">No project matches "{listQuery}".</p>
							{/each}
						{:else if tab === 'features'}
							{#each filteredFeatures as feature (feature.name)}
								{@const needed = keptByDependency.get(feature.name)}
								{@const on = !excludedSet.has(feature.name) || !!needed}
								<label
									class="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-xs hover:bg-[#eceff4] dark:hover:bg-[#434c5e]/50"
									title={feature.description}
								>
									<input
										type="checkbox"
										checked={!excludedSet.has(feature.name)}
										onchange={() => toggleFeature(feature.name)}
										class={ui.checkbox}
									/>
									<span class="w-44 shrink-0 truncate font-mono {on ? ui.text : ui.dim}">
										{feature.name}
									</span>
									{#if needed}
										<span class="min-w-0 flex-1 truncate text-[#a07e2c] dark:text-[#ebcb8b]">
											Stays, because {needed.join(', ')} needs it
										</span>
									{:else}
										<span class="min-w-0 flex-1 truncate {ui.dim}">{feature.description}</span>
										{#if feature.depends_on.length}
											<span class="shrink-0 text-[10px] {ui.dim}">
												needs {feature.depends_on.join(', ')}
											</span>
										{/if}
									{/if}
								</label>
							{:else}
								<p class="px-3 py-2 text-xs italic {ui.dim}">
									{featureCount
										? `No feature matches "${listQuery}".`
										: 'This solution has no optional features.'}
								</p>
							{/each}
						{:else}
							<dl class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 px-3 text-xs">
								{#each Object.entries(description.package_versions) as [key, value] (key)}
									<dt class="truncate py-1.5 font-mono {ui.dim}">{key}</dt>
									<dd class="py-1.5 text-right font-mono tabular-nums {ui.text}">{value}</dd>
								{/each}
								<dt class="py-1.5 {ui.dim}">Release target</dt>
								<dd class="py-1.5 text-right font-mono {ui.text}">
									{description.tern_release_target ?? 'none'}
								</dd>
							</dl>
						{/if}
					</div>
					<p
						class="shrink-0 border-t border-[#d8dee9] px-3 py-1.5 text-[11px] dark:border-[#4c566a] {ui.dim}"
					>
						{#if tab === 'projects'}
							{hasPins
								? `Projects without a version follow ${refName}.`
								: 'Select a tag or a branch to see the pinned project versions.'}
						{:else if tab === 'features'}
							A cleared feature is left out of the devcontainers. Core features always stay.
						{:else}
							Package versions in the configuration repository at {refName}.
						{/if}
					</p>
				</div>
			</div>
			{#if planError}
				<div class="mt-3 shrink-0">
					<GuidedBanner icon={CircleAlert} tone="bad" title="Dev Bootstrap refused the request">
						{planError}
					</GuidedBanner>
				</div>
			{/if}
		{/if}
	{:else if step === 'review' && plan && effects}
		{@const planRefName = planRef?.name || (description ? refName : 'default branch')}
		<div class="mb-3 shrink-0">
			<h3 class="text-base font-bold {ui.text}">Review the plan</h3>
			<p class="text-xs {ui.dim}">
				Nothing is written until you start. Start checks this plan again first.
			</p>
		</div>
		{#if plan.warnings.length}
			<div class="mb-3 shrink-0">
				<GuidedBanner icon={CircleAlert} tone="warn" title="Dev Bootstrap adjusted the request">
					<ul class="list-disc pl-4">
						{#each plan.warnings as warning (warning)}<li>{warning}</li>{/each}
					</ul>
				</GuidedBanner>
			</div>
		{/if}
		<div class="grid content-start gap-4 lg:grid-cols-2">
			<div class={ui.box}>
				<div class={ui.boxHead}>Request</div>
				<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2.5 px-3 py-3 text-xs">
					<dt class={ui.dim}>Solution</dt>
					<dd class={ui.text}>{solution?.display_name ?? plan.request.solution}</dd>
					<dt class={ui.dim}>Version</dt>
					<dd class="flex flex-wrap items-center gap-x-2 gap-y-0.5 {ui.text}">
						<span class="font-mono font-semibold">{planRefName}</span>
						<span class="{ui.chip} bg-[#81a1c1]/20 text-[#5e81ac] dark:text-[#88c0d0]">
							{refKindLabel(planRef?.kind)}
						</span>
						{#if planRef}
							<span class="font-mono text-[11px] {ui.dim}">{planRef.commit.slice(0, 12)}</span>
						{/if}
					</dd>
					<dt class={ui.dim}>Folder</dt>
					<dd class="font-mono break-all {ui.text}">{plan.request.destination}</dd>
					<dt class={ui.dim}>Projects</dt>
					<dd class={ui.text}>
						{plan.request.projects === null
							? `All ${plan.resolved.projects.length}`
							: `${plan.resolved.projects.length} of ${allProjects.length || plan.resolved.projects.length}`}
					</dd>
					<dt class={ui.dim}>Features</dt>
					<dd class={ui.text}>
						{#if plan.resolved.excluded_features.length}
							All optional features without
							<span class="font-mono">{plan.resolved.excluded_features.join(', ')}</span>
						{:else}
							All optional features
						{/if}
					</dd>
					<dt class={ui.dim}>Package mode</dt>
					<dd class={ui.text}>{plan.resolved.mode}{plan.request.mode === null ? ' (auto)' : ''}</dd>
					<dt class={ui.dim}>Options</dt>
					<dd class={ui.text}>
						{plan.request.gpu ? 'GPU access' : 'No GPU access'} ·
						{plan.request.shell_config ? 'shell configuration mounted' : 'no shell configuration'} ·
						{plan.request.local_features ? 'features copied' : 'features from the registry'}
					</dd>
				</dl>
			</div>
			<div class={ui.box}>
				<div class={ui.boxHead}>What Start changes</div>
				<ul class="grid gap-3 px-3 py-3 text-xs {ui.text}">
					{#each effects.creates as path (path)}
						<li class="flex gap-2.5">
							<Folder size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
							<div class="min-w-0">
								<b>Creates</b> the folder <span class="font-mono">{baseName(path)}</span>
								<p class={ui.dim}>The folder must stay absent or empty until Start.</p>
							</div>
						</li>
					{/each}
					<li class="flex gap-2.5">
						<Download size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
						<div class="min-w-0">
							<b>Clones {effects.clones.length} repositories</b>
							<p class={ui.dim}>
								<span class="font-mono">{clonePreview.join(', ')}</span>{effects.clones.length >
								clonePreview.length
									? ` and ${effects.clones.length - clonePreview.length} more`
									: ''}
							</p>
						</div>
					</li>
					{#if effects.writes.length}
						<li class="flex gap-2.5">
							<File size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
							<div class="min-w-0">
								<b>Writes</b>
								<span class="font-mono">{effects.writes.map(baseName).join(', ')}</span> and the version
								files
							</div>
						</li>
					{/if}
					{#if settingsText}
						<li class="flex gap-2.5">
							<Settings size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
							<div class="min-w-0"><b>Installs settings:</b> {settingsText}</div>
						</li>
					{/if}
					{#if effects.network_hosts.length}
						<li class="flex gap-2.5">
							<Globe size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
							<div class="min-w-0">
								<b>Contacts</b> <span class="font-mono">{effects.network_hosts.join(', ')}</span>
							</div>
						</li>
					{/if}
					{#if effects.not_performed.length}
						<li class="flex gap-2.5 {ui.dim}">
							<Ban size={14} class="mt-0.5 shrink-0" />
							<div class="min-w-0"><b>Does not</b> {effects.not_performed.join(' or ')}</div>
						</li>
					{/if}
				</ul>
			</div>
		</div>
		{#if planError}
			<div class="mt-3 shrink-0">
				<GuidedBanner icon={CircleAlert} tone="bad" title="The run did not start">
					{planError}
				</GuidedBanner>
			</div>
		{/if}
	{:else if step === 'run'}
		{#if !run}
			{#if runError}
				<GuidedBanner icon={CircleAlert} tone="bad" title="The run is not available">
					{runError}
				</GuidedBanner>
			{:else}
				<p role="status" class="text-xs {ui.dim}">Reading the run…</p>
			{/if}
		{:else}
			<div class="flex min-h-0 flex-1 flex-col gap-3">
				{#if run.state === 'finished'}
					<GuidedBanner icon={Check} tone="ok" title="The workspace is ready">
						<span class="font-mono">{run.folder}</span> is in Local Workspaces. Dev Bootstrap does not
						build images or start containers.
					</GuidedBanner>
				{:else if run.state === 'failed'}
					<GuidedBanner icon={CircleAlert} tone="bad" title="{stoppedAt} failed">
						{run.error?.code === 'step_failed'
							? 'The output shows the reason.'
							: (run.error?.message ?? '')}
						{#if run.folderExists}
							Dev Bootstrap kept every file in <span class="font-mono">{run.folder}</span> for diagnosis.
						{/if}
					</GuidedBanner>
				{:else if run.state === 'stale'}
					<GuidedBanner icon={CircleAlert} tone="warn" title="Nothing was written">
						Dev Bootstrap checked the plan before it started and refused it.
						{run.error?.message ?? ''}
					</GuidedBanner>
				{:else if run.state === 'cancelled'}
					<GuidedBanner icon={Ban} tone="warn" title="Cancelled during {stoppedAt}">
						{#if run.folderExists}
							Dev Bootstrap kept the files that it wrote in <span class="font-mono"
								>{run.folder}</span
							>. Remove the folder to use this name again.
						{:else}
							No folder was created.
						{/if}
					</GuidedBanner>
				{/if}
				{#if run.warnings.length && run.state === 'running'}
					<GuidedBanner icon={CircleAlert} tone="warn" title="Plan warnings">
						{run.warnings.join(' ')}
					</GuidedBanner>
				{/if}
				{#if runError}
					<GuidedBanner icon={CircleAlert} tone="bad" title="The last action failed">
						{runError}
					</GuidedBanner>
				{/if}
				{#if run.state !== 'stale'}
					<GuidedRunView {run} />
				{:else}
					<div class="{ui.box} flex items-start gap-2.5 px-3 py-3 text-xs {ui.text}">
						{#if run.refKind === 'tag'}
							<Tag size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
						{:else}
							<GitBranch size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
						{/if}
						<p>
							The plan for <span class="font-mono font-semibold"
								>{run.ref || 'the default branch'}</span
							>
							is out of date. A plan goes out of date when the branch gets a new commit, when the tag
							moves, or when Dev Bootstrap is updated. Review the new plan to see the projects, the versions
							and the effects before you start.
						</p>
					</div>
				{/if}
			</div>
		{/if}
	{/if}
</GuidedDialog>
