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
		const version = run && step === 'run' ? run.ref : description?.selected_ref?.name;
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
		{ value: null, label: `Auto · ${description?.defaults.mode ?? 'tool default'}` },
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
		<Package size={12} />catalog · {catalog.solutions.length} solutions · schema {catalog.schema_version}
	{:else if step === 'configure' && description?.selected_ref}
		<Package size={12} />describe · {description.solution.id} @ {description.selected_ref.name} · commit
		{description.selected_ref.commit.slice(0, 7)}
	{:else if step === 'configure'}
		<Globe size={12} />Reads the configuration repository
	{:else if step === 'review' && plan}
		<ShieldCheck size={12} />Plan <code class={ui.code}>{shortPlanId(plan.plan_id)}</code> ·
		{time(plan.created_at)}
	{:else if step === 'run' && run}
		{#if run.state === 'running'}
			<Clock size={12} />Started {time(run.createdAt)} · {duration(run.createdAt, now)}
		{:else if run.state === 'stale'}
			<ShieldCheck size={12} />apply exit code {run.exitCode ?? 3}
		{:else}
			<Folder size={12} /><span class="truncate font-mono">{run.destination}</span>
		{/if}
	{/if}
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
			{#if acting === 'start'}<Loader size={12} class="animate-spin" />{:else}<Play
					size={12}
				/>{/if}
			Start bootstrap
		</button>
	{:else if run?.state === 'running'}
		<button type="button" class={ui.danger} disabled={!!acting} onclick={cancelRun}>
			{#if acting === 'cancel'}<Loader size={12} class="animate-spin" />{:else}<Ban
					size={12}
				/>{/if}
			Cancel run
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
			{#if acting === 'again'}<Loader size={12} class="animate-spin" />{:else}<RefreshCw
					size={12}
				/>{/if}
			Review new plan
		</button>
	{:else if run}
		<button type="button" class={ui.ghost} disabled={!!acting} onclick={dismiss}>Keep folder</button
		>
		{#if run.folderExists}
			{#if run.state === 'cancelled'}
				<button
					type="button"
					class={ui.danger}
					disabled={!!acting}
					onclick={() => removeFolder(false)}
				>
					{#if acting === 'remove'}<Loader size={12} class="animate-spin" />{:else}<Trash2
							size={12}
						/>{/if}
					Remove folder
				</button>
			{/if}
			<button
				type="button"
				class={ui.primary}
				disabled={!!acting}
				onclick={() => removeFolder(true)}
			>
				{#if acting === 'again'}<Loader size={12} class="animate-spin" />{:else}<Trash2
						size={12}
					/>{/if}
				Remove folder and start again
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
			class="{ui.chip} {status === 'issues' || status === 'experimental'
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
		<h3 class="text-base font-bold {ui.text}">Choose a solution</h3>
		<p class="mb-3 text-xs {ui.dim}">
			{catalog.solutions.length} solutions in Dev Bootstrap {catalog.tool.version}. The list comes
			from the installed tool.
		</p>
		<label class="{ui.control} mb-3">
			<Search size={14} class="shrink-0 opacity-60" />
			<input
				bind:value={query}
				type="search"
				placeholder="Search solutions"
				aria-label="Search solutions"
				class="min-w-0 flex-1 bg-transparent outline-none"
			/>
		</label>
		<div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="listbox" aria-label="Solutions">
			{#each solutionMatches as item (item.id)}
				<button
					type="button"
					role="option"
					aria-selected={item.id === solutionId}
					data-testid="guided-solution"
					onclick={() => (solutionId = item.id)}
					ondblclick={() => chooseSolution(item.id)}
					title={item.message ?? item.id}
					class="flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2.5 text-left transition-colors {item.id ===
					solutionId
						? 'border-[#88c0d0] bg-[#88c0d0]/15'
						: 'border-[#d8dee9] bg-white hover:border-[#88c0d0]/60 dark:border-[#4c566a] dark:bg-[#3b4252]'} {item.status
						? 'opacity-80'
						: ''}"
				>
					<span class="flex w-full items-center gap-2">
						<b class="truncate text-sm {ui.text}">{item.display_name}</b>
						<span class="ml-auto">{@render statusChip(item.status)}</span>
					</span>
					<span class="font-mono text-[11px] {ui.dim}">{item.id}</span>
				</button>
			{:else}
				<p class="text-xs italic {ui.dim}">No solution matches "{query}"</p>
			{/each}
		</div>
		{#if solution?.status}
			<div class="mt-3">
				<GuidedBanner
					icon={CircleAlert}
					tone="warn"
					title="{solution.display_name} has {solution.status}"
				>
					{solution.message ?? ''} The status comes from the solution metadata and does not block the
					run.
				</GuidedBanner>
			</div>
		{/if}
	{:else if step === 'configure'}
		{#if !described}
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
					Dev Bootstrap clones the configuration repository into a temporary folder and removes it
					afterwards. This takes a few seconds.
				</GuidedBanner>
				<div class="mt-4 grid gap-3 md:grid-cols-2" aria-hidden="true">
					{#each ['Version', 'Projects'] as label (label)}
						<div class="{ui.box} p-3">
							<p class="mb-2 text-[11px] font-semibold uppercase {ui.dim}">{label}</p>
							{#each [80, 60, 72, 50] as width (width)}
								<div
									class="mb-2 h-3 animate-pulse rounded bg-[#e5e9f0] dark:bg-[#434c5e]"
									style="width: {width}%"
								></div>
							{/each}
						</div>
					{/each}
				</div>
			{/if}
		{:else if description}
			<div class="grid gap-4 lg:grid-cols-[minmax(0,340px)_1fr]">
				<div class="grid content-start gap-4">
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
						<p class="mt-1 flex items-center gap-1 text-[11px] {ui.dim}">
							<RefreshCw size={11} />Changing the version reads the solution again.
						</p>
						{#if describeError}
							<p class="mt-1 text-[11px] text-[#bf616a]" role="alert">{describeError}</p>
						{/if}
					</div>

					<div>
						<label class={ui.label} for="guided-folder">Folder</label>
						<div
							class="{ui.control} {folderCheck === 'exists' || folderCheck === 'invalid'
								? 'border-[#bf616a]! dark:border-[#bf616a]!'
								: folderOk
									? 'border-[#a3be8c]! dark:border-[#a3be8c]!'
									: ''}"
						>
							<span class="shrink-0 font-mono text-[11px] {ui.dim}" title={workspaceRoot}
								>…/{baseName(workspaceRoot)}/</span
							>
							<input
								id="guided-folder"
								bind:value={folder}
								oninput={() => (folderEdited = true)}
								spellcheck="false"
								autocomplete="off"
								class="min-w-0 flex-1 bg-transparent font-mono outline-none"
							/>
							<span class="shrink-0 text-[11px]" data-testid="guided-folder-state">
								{#if folderCheck === 'absent' || folderCheck === 'empty'}
									<span class="text-[#4f7a35] dark:text-[#a3be8c]"
										>{folderCheck === 'absent' ? 'new' : 'empty'}</span
									>
								{:else if folderCheck === 'exists' || folderCheck === 'invalid'}
									<span class="text-[#bf616a]">{folderCheck}</span>
								{:else}
									<Loader size={11} class="animate-spin" />
								{/if}
							</span>
						</div>
						<p class="mt-1 text-[11px] {ui.dim}">
							{#if folderCheck === 'exists'}
								This folder exists and is not empty. Choose another name.
							{:else if folderCheck === 'invalid'}
								Use one simple name: letters, digits, dots, dashes and underscores.
							{:else if described.defaultFolderTaken && folder === described.suggestedFolder}
								<code class={ui.code}>{description.defaults.destination_name}</code> exists. DevHarbour
								adds the version to the default name.
							{:else}
								The folder must be absent or empty. It is created in {workspaceRoot}.
							{/if}
						</p>
					</div>

					<fieldset>
						<legend class={ui.label}>Package mode</legend>
						<div
							class="inline-flex rounded-lg border border-[#d8dee9] p-0.5 dark:border-[#4c566a]"
							role="radiogroup"
						>
							{#each modeOptions as option (option.label)}
								<button
									type="button"
									role="radio"
									aria-checked={mode === option.value}
									onclick={() => (mode = option.value)}
									class="rounded-md px-2.5 py-1 text-xs transition-colors {mode === option.value
										? 'bg-[#88c0d0] font-semibold text-[#2e3440]'
										: 'text-[#4c566a] hover:bg-[#e5e9f0] dark:text-[#d8dee9] dark:hover:bg-[#434c5e]'}"
									>{option.label}</button
								>
							{/each}
						</div>
					</fieldset>

					<fieldset class="grid gap-1.5">
						<legend class={ui.label}>Options</legend>
						<label class="flex cursor-pointer items-center gap-2 text-xs {ui.text}">
							<input type="checkbox" bind:checked={gpu} class="accent-[#88c0d0]" />GPU access
							<span class="ml-auto font-mono text-[10px] {ui.dim}">--gpu</span>
						</label>
						<label class="flex cursor-pointer items-center gap-2 text-xs {ui.text}">
							<input type="checkbox" bind:checked={shellConfig} class="accent-[#88c0d0]" />Mount
							local shell configuration
							<span class="ml-auto font-mono text-[10px] {ui.dim}">-c</span>
						</label>
						<label class="flex cursor-pointer items-center gap-2 text-xs {ui.text}">
							<input type="checkbox" bind:checked={localFeatures} class="accent-[#88c0d0]" />Copy
							features from the tool
							<span class="ml-auto font-mono text-[10px] {ui.dim}">default</span>
						</label>
					</fieldset>
				</div>

				<div class="{ui.box} flex min-h-0 flex-col">
					<div class="flex border-b border-[#d8dee9] text-xs dark:border-[#4c566a]" role="tablist">
						{#each tabs as item (item.id)}
							<button
								type="button"
								role="tab"
								aria-selected={tab === item.id}
								onclick={() => {
									tab = item.id;
									listQuery = '';
								}}
								class="-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 transition-colors {tab ===
								item.id
									? 'border-[#88c0d0] font-semibold text-[#2e3440] dark:text-[#eceff4]'
									: 'border-transparent text-[#4c566a] dark:text-[#d8dee9]/60'}"
							>
								{item.label}<em class="text-[10px] not-italic opacity-70">{item.count}</em>
							</button>
						{/each}
					</div>
					{#if tab !== 'versions'}
						<label
							class="flex items-center gap-2 border-b border-[#d8dee9] px-3 py-1.5 text-xs dark:border-[#4c566a]"
						>
							<Search size={12} class="opacity-60" />
							<input
								bind:value={listQuery}
								type="search"
								aria-label="Search"
								placeholder={tab === 'projects'
									? `Search ${allProjects.length} projects`
									: `Search ${featureCount} optional features`}
								class="min-w-0 flex-1 bg-transparent outline-none {ui.text}"
							/>
							{#if tab === 'projects'}
								<button
									type="button"
									class="text-[11px] text-[#5e81ac] hover:underline dark:text-[#88c0d0]"
									onclick={() => (projects = projects === null ? [] : null)}
								>
									{projects === null ? 'Required only' : 'All'}
								</button>
							{/if}
						</label>
					{/if}
					<div class="max-h-80 min-h-0 overflow-y-auto">
						{#if tab === 'projects'}
							{#each filteredProjects as project (project.name)}
								{@const on = project.required || selectedProjects.includes(project.name)}
								<label
									class="flex items-center gap-2 px-3 py-1.5 text-xs {project.required
										? ''
										: 'cursor-pointer hover:bg-[#eceff4] dark:hover:bg-[#434c5e]/50'}"
									title={project.message ?? project.url ?? project.name}
								>
									{#if project.required}
										<Lock size={12} class="shrink-0 {ui.dim}" />
									{:else}
										<input
											type="checkbox"
											checked={on}
											onchange={() => toggleProject(project.name)}
											class="accent-[#88c0d0]"
										/>
									{/if}
									<span class="min-w-0 truncate font-mono {on ? ui.text : ui.dim}"
										>{project.name}</span
									>
									{#if project.required}
										<span class="text-[10px] {ui.dim}">configuration · required</span>
									{/if}
									{@render statusChip(project.status)}
									<span class="ml-auto shrink-0">
										{#if project.version}
											<span
												class="{ui.chip} bg-[#81a1c1]/20 font-mono text-[#5e81ac] dark:text-[#88c0d0]"
												>{project.version}</span
											>
										{:else}
											<span class="text-[10px] {ui.dim}"
												>from {description.selected_ref?.name ?? 'default branch'}</span
											>
										{/if}
									</span>
								</label>
							{:else}
								<p class="px-3 py-2 text-xs italic {ui.dim}">No project matches.</p>
							{/each}
						{:else if tab === 'features'}
							{#each filteredFeatures as feature (feature.name)}
								{@const needed = keptByDependency.get(feature.name)}
								{@const on = !excludedSet.has(feature.name) || !!needed}
								<label
									class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs hover:bg-[#eceff4] dark:hover:bg-[#434c5e]/50"
								>
									<input
										type="checkbox"
										checked={!excludedSet.has(feature.name)}
										onchange={() => toggleFeature(feature.name)}
										class="accent-[#88c0d0]"
									/>
									<span class="shrink-0 font-mono {on ? ui.text : ui.dim}">{feature.name}</span>
									<span class="min-w-0 truncate {ui.dim}">{feature.description}</span>
									<span class="ml-auto shrink-0 text-[10px]">
										{#if needed}
											<span class="text-[#a07e2c] dark:text-[#ebcb8b]"
												>kept · needed by {needed.join(', ')}</span
											>
										{:else if feature.depends_on.length}
											<span class={ui.dim}>needs {feature.depends_on.join(', ')}</span>
										{/if}
									</span>
								</label>
							{:else}
								<p class="px-3 py-2 text-xs italic {ui.dim}">
									{featureCount ? 'No feature matches.' : 'This solution has no optional features.'}
								</p>
							{/each}
						{:else}
							<dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 px-3 py-2 text-xs">
								{#each Object.entries(description.package_versions) as [key, value] (key)}
									<dt class="truncate font-mono {ui.dim}">{key}</dt>
									<dd class="font-mono {ui.text}">{value}</dd>
								{/each}
								<dt class={ui.dim}>Release target</dt>
								<dd class="font-mono {ui.text}">{description.tern_release_target ?? 'none'}</dd>
							</dl>
							<p class="flex items-center gap-1 px-3 pb-2 text-[11px] {ui.dim}">
								<Package size={11} />Read from the configuration repository at
								{description.selected_ref?.name ?? 'the default branch'}.
							</p>
						{/if}
					</div>
				</div>
			</div>
			{#if planError}
				<div class="mt-3">
					<GuidedBanner icon={CircleAlert} tone="bad" title="Dev Bootstrap refused the request">
						{planError}
					</GuidedBanner>
				</div>
			{/if}
		{/if}
	{:else if step === 'review' && plan && effects}
		<h3 class="text-base font-bold {ui.text}">Review the plan</h3>
		<p class="mb-3 text-xs {ui.dim}">
			Nothing is written until you start. Start checks this plan again first.
		</p>
		{#if plan.warnings.length}
			<div class="mb-3">
				<GuidedBanner icon={CircleAlert} tone="warn" title="Dev Bootstrap adjusted the request">
					<ul class="list-disc pl-4">
						{#each plan.warnings as warning (warning)}<li>{warning}</li>{/each}
					</ul>
				</GuidedBanner>
			</div>
		{/if}
		<div class="grid gap-3 lg:grid-cols-2">
			<div class={ui.box}>
				<div class={ui.boxHead}>Request</div>
				<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-3 py-3 text-xs">
					<dt class={ui.dim}>Solution</dt>
					<dd class={ui.text}>{solution?.display_name ?? plan.request.solution}</dd>
					<dt class={ui.dim}>Version</dt>
					<dd class={ui.text}>
						{planRef?.name ?? (plan.request.ref || 'default branch')}
						<span class="{ui.chip} bg-[#81a1c1]/20">{refKindLabel(planRef?.kind)}</span>
						{#if planRef}<br /><code class={ui.code}>{planRef.commit.slice(0, 12)}</code>{/if}
					</dd>
					<dt class={ui.dim}>Folder</dt>
					<dd><code class="{ui.code} break-all">{plan.request.destination}</code></dd>
					<dt class={ui.dim}>Projects</dt>
					<dd class={ui.text}>
						{plan.request.projects === null
							? `All ${plan.resolved.projects.length}`
							: `${plan.resolved.projects.length} of ${allProjects.length || plan.resolved.projects.length}`}
					</dd>
					<dt class={ui.dim}>Features</dt>
					<dd class={ui.text}>
						{#if plan.resolved.excluded_features.length}
							without {plan.resolved.excluded_features.join(', ')}
						{:else}
							All optional features
						{/if}
					</dd>
					<dt class={ui.dim}>Mode</dt>
					<dd class={ui.text}>{plan.resolved.mode}{plan.request.mode === null ? ' (auto)' : ''}</dd>
					<dt class={ui.dim}>Options</dt>
					<dd class={ui.text}>
						{plan.request.gpu ? 'GPU' : 'No GPU'} ·
						{plan.request.shell_config ? 'shell config' : 'no shell config'} ·
						{plan.request.local_features ? 'local features' : 'registry features'}
					</dd>
				</dl>
			</div>
			<div class={ui.box}>
				<div class={ui.boxHead}>
					What Start changes
					<span class="ml-auto font-normal normal-case">{plan.warnings.length} warnings</span>
				</div>
				<ul class="grid gap-2.5 px-3 py-3 text-xs {ui.text}">
					{#each effects.creates as path (path)}
						<li class="flex gap-2">
							<Folder size={14} class="shrink-0 text-[#81a1c1]" />
							<div>
								<b>Creates</b> <code class={ui.code}>{baseName(path)}</code>
								<p class={ui.dim}>The folder must stay absent or empty until Start.</p>
							</div>
						</li>
					{/each}
					<li class="flex gap-2">
						<Download size={14} class="shrink-0 text-[#81a1c1]" />
						<div>
							<b>Clones {effects.clones.length} repositories</b>
							<p class="font-mono {ui.dim}">
								{clonePreview.join(', ')}{effects.clones.length > clonePreview.length
									? ` and ${effects.clones.length - clonePreview.length} more`
									: ''}
							</p>
						</div>
					</li>
					{#if effects.writes.length}
						<li class="flex gap-2">
							<File size={14} class="shrink-0 text-[#81a1c1]" />
							<div><b>Writes</b> {effects.writes.map(baseName).join(', ')}, version files</div>
						</li>
					{/if}
					{#if effects.installs_settings.length || effects.installs_workspace_files}
						<li class="flex gap-2">
							<Settings size={14} class="shrink-0 text-[#81a1c1]" />
							<div><b>Installs settings</b> {settingsText}</div>
						</li>
					{/if}
					{#if effects.network_hosts.length}
						<li class="flex gap-2">
							<Globe size={14} class="shrink-0 text-[#81a1c1]" />
							<div><b>Contacts</b> {effects.network_hosts.join(', ')}</div>
						</li>
					{/if}
					{#if effects.not_performed.length}
						<li class="flex gap-2 {ui.dim}">
							<Ban size={14} class="shrink-0" />
							<div><b>Does not</b> {effects.not_performed.join(' or ')}</div>
						</li>
					{/if}
				</ul>
			</div>
		</div>
		{#if planError}
			<div class="mt-3">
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
			<div class="mb-3 grid gap-2">
				{#if run.state === 'finished'}
					<GuidedBanner icon={Check} tone="ok" title="The workspace is ready">
						{run.folder} is in Local Workspaces. Dev Bootstrap does not build images or start containers.
					</GuidedBanner>
				{:else if run.state === 'failed'}
					<GuidedBanner icon={CircleAlert} tone="bad" title="{stoppedAt} failed">
						<code class={ui.code}>{run.error?.code ?? 'step_failed'}</code>
						{run.error?.message ?? ''}
						{#if run.folderExists}
							Dev Bootstrap kept every file in <code class={ui.code}>{run.folder}</code> for diagnosis.
						{/if}
					</GuidedBanner>
				{:else if run.state === 'stale'}
					<GuidedBanner icon={CircleAlert} tone="warn" title="Nothing was written">
						Dev Bootstrap checked the plan before it started and refused it with
						<code class={ui.code}>plan_stale</code>. {run.error?.message ?? ''}
					</GuidedBanner>
				{:else if run.state === 'cancelled'}
					<GuidedBanner icon={Ban} tone="warn" title="Cancelled during {stoppedAt}">
						DevHarbour stopped Dev Bootstrap.
						{#if run.folderExists}
							Dev Bootstrap kept the files that it wrote in <code class={ui.code}>{run.folder}</code
							>. Remove the folder to start again with this name.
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
			</div>
			{#if run.state !== 'stale'}
				<GuidedRunView {run} />
			{:else}
				<div class="{ui.box} px-3 py-3 text-xs {ui.text}">
					<p class="flex items-center gap-2">
						{#if run.refKind === 'tag'}<Tag size={14} />{:else}<GitBranch size={14} />{/if}
						The plan for {run.ref || 'the default branch'} was made before {time(run.createdAt)}. A
						new commit on the branch, a moved tag or an updated Dev Bootstrap makes a plan stale.
						Review again to see the new projects, versions and effects before you start.
					</p>
				</div>
			{/if}
		{/if}
	{/if}
</GuidedDialog>
