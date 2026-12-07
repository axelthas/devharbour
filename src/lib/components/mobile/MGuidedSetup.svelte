<script lang="ts">
	/**
	 * Guided setup of a new workspace on the phone: Solution, Configure, Review and Run on
	 * one pushed screen. The screen renders one `GuidedSetup`, the same state as the desktop
	 * dialog, so both follow the same rules. Leaving the screen during a run does not stop
	 * the run. Sheets hold the long lists: versions, projects and features.
	 */
	import {
		Ban,
		Check,
		Download,
		File,
		Folder,
		GitBranch,
		Globe,
		Loader2,
		Lock,
		Package,
		Play,
		Puzzle,
		RefreshCw,
		Settings,
		Tag,
		Trash2,
		TriangleAlert,
		X
	} from 'lucide-svelte';
	import {
		baseName,
		dateLabel,
		duration,
		phaseLabel,
		phaseStateOf,
		refChoices,
		refKindLabel,
		shortPlanId,
		time,
		type DbCatalog,
		type PackageMode,
		type RefChoice
	} from '$lib/guidedBootstrap';
	import { GuidedSetup } from '$lib/guidedSetup.svelte';
	import MBanner from './MBanner.svelte';
	import MButton from './MButton.svelte';
	import MConfirm from './MConfirm.svelte';
	import MGroup from './MGroup.svelte';
	import MNavBar from './MNavBar.svelte';
	import MRow from './MRow.svelte';
	import MSearch from './MSearch.svelte';
	import MSegmented from './MSegmented.svelte';
	import MSheet from './MSheet.svelte';

	interface Props {
		catalog: DbCatalog;
		workspaceRoot: string;
		/** Open an existing run instead of a new setup. */
		runId?: string;
		/** Resolved link of the screen that opened the setup. */
		backHref: string;
		/** The setup is over. `readyFolder` is the folder of a finished run. */
		onClose: (readyFolder?: string) => void;
		/** The run on screen changed. The page keeps its ID in the address for a reload. */
		onRun?: (id: string | undefined) => void;
	}

	let { catalog, workspaceRoot, runId, backHref, onClose, onRun }: Props = $props();

	// svelte-ignore state_referenced_locally
	const g = new GuidedSetup({
		catalog: () => catalog,
		runId,
		onClose: () => onClose(g.run?.state === 'finished' ? g.run.folder : undefined)
	});

	type Sheet = 'version' | 'projects' | 'features' | 'versions' | 'remove' | 'removeAgain';
	type ModeChoice = PackageMode | 'auto';
	const TAG_LIMIT = 60;
	const MODES: { value: ModeChoice; label: string }[] = [
		{ value: 'auto', label: 'Auto' },
		{ value: 'snapshot', label: 'Snapshot' },
		{ value: 'release', label: 'Release' }
	];
	const ICON_TONE = 'bg-m-frost/15 text-m-frost';
	const HEADING = 'mx-4 mb-1.5 px-4 text-[13px] font-semibold tracking-wide text-m-dim uppercase';

	let sheet = $state<Sheet | null>(null);
	let refQuery = $state('');
	let log = $state<HTMLPreElement>();
	let followLog = true;

	// Report the run on screen. A run that is still loading is not a change.
	$effect(() => {
		if (g.step === 'run' && !g.run) return;
		onRun?.(g.step === 'run' ? g.run?.id : undefined);
	});

	// Each step starts at the top of the screen.
	$effect(() => {
		void g.step;
		window.scrollTo({ top: 0 });
	});

	// Keep the newest output visible unless the operator scrolled up.
	$effect(() => {
		void g.run?.log;
		if (log && followLog) log.scrollTop = log.scrollHeight;
	});

	function onLogScroll() {
		if (log) followLog = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
	}

	/** Open a sheet with an empty search. */
	function openSheet(next: Sheet) {
		refQuery = '';
		g.listQuery = '';
		sheet = next;
	}

	function chooseRef(choice: RefChoice) {
		sheet = null;
		if (choice.value !== g.ref) void g.describe(choice.value);
	}

	/** Remove the folder of the run. The sheet stays open when the removal fails. */
	async function confirmRemove(again: boolean) {
		await g.removeFolder(again);
		if (!g.runError) sheet = null;
	}

	const back = $derived(
		g.step === 'configure'
			? { label: 'Solutions', onclick: g.goSolution }
			: g.step === 'review'
				? { label: 'Configure', onclick: g.goConfigure }
				: { label: 'Dev Bootstrap', href: backHref }
	);
	const eyebrow = $derived(
		g.step === 'run' && g.run
			? `${g.run.solutionName} · ${g.run.ref || 'default branch'}`
			: g.step === 'solution'
				? g.subtitle
				: `New workspace · step ${g.stepNumber} of 4`
	);
	const heading = $derived(
		g.step === 'solution'
			? 'Choose a solution'
			: g.step === 'configure'
				? (g.solution?.display_name ?? g.solutionId ?? '')
				: g.step === 'review'
					? 'Review the plan'
					: g.title
	);

	const selectedRef = $derived(g.description?.selected_ref);
	const versionDetail = $derived.by(() => {
		if (!selectedRef) return '';
		const kind = refKindLabel(selectedRef.kind);
		const date = dateLabel(g.description?.refs?.tags.find((t) => t.name === g.ref)?.date);
		return [kind[0].toUpperCase() + kind.slice(1), date, selectedRef.commit.slice(0, 7)]
			.filter(Boolean)
			.join(' · ');
	});
	const folderHint = $derived.by(() => {
		if (g.folderCheck === 'exists') return 'This folder exists and is not empty. Use another name.';
		if (g.folderCheck === 'invalid')
			return 'Use one name with letters, digits, dots, dashes or underscores.';
		const where = `Created in ${workspaceRoot}.`;
		return g.described?.defaultFolderTaken && g.folder === g.described.suggestedFolder
			? `${g.description?.defaults.destination_name} exists, so the name has the version. ${where}`
			: where;
	});
	const projectsText = $derived(
		g.allSelected
			? `All ${g.allProjects.length}`
			: `${g.selectedProjects.length} of ${g.allProjects.length}`
	);
	const featuresText = $derived(
		g.featureCount ? `${g.keptFeatures} of ${g.featureCount} included` : 'No optional features'
	);
	const versionCount = $derived(Object.keys(g.description?.package_versions ?? {}).length);
	const choices = $derived(
		g.description?.refs ? refChoices(g.description.refs, refQuery, TAG_LIMIT) : null
	);
	const hasChoices = $derived(
		!!choices &&
			choices.def.length + choices.release.length + choices.tags.length + choices.custom.length > 0
	);
	const planRefName = $derived(g.planRef?.name || (g.description ? g.refName : 'default branch'));
	const removing = $derived(g.acting === 'remove' || g.acting === 'again');
</script>

{#snippet tick(on: boolean)}
	<span
		class="flex size-[26px] shrink-0 items-center justify-center rounded-full border-2 {on
			? 'border-m-frost bg-m-frost text-m-on-frost'
			: 'border-m-edge'}"
		>{#if on}<Check size={15} strokeWidth={3} />{/if}</span
	>
{/snippet}

{#snippet option(on: boolean, label: string, detail: string, toggle: () => void)}
	<button
		type="button"
		role="checkbox"
		aria-checked={on}
		onclick={toggle}
		class="flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left"
	>
		{@render tick(on)}
		<span class="min-w-0 flex-1">
			<span class="block text-[17px] leading-snug">{label}</span>
			{#if detail}
				<span class="mt-0.5 block text-[14px] leading-snug text-m-dim">{detail}</span>
			{/if}
		</span>
	</button>
{/snippet}

{#snippet spinnerOr(busy: boolean, Icon: typeof Play)}
	{#if busy}<Loader2 size={18} class="animate-spin" />{:else}<Icon size={18} />{/if}
{/snippet}

{#snippet refRow(choice: RefChoice)}
	<MRow
		title={choice.name}
		mono
		subtitle={choice.kind === 'default'
			? 'Default branch'
			: choice.kind === 'custom'
				? 'Use this branch or tag name'
				: dateLabel(choice.date) || undefined}
		tone={choice.kind === 'tag' ? 'bg-transparent text-m-run' : 'bg-transparent text-m-glacier'}
		onclick={() => chooseRef(choice)}
	>
		{#snippet icon()}
			{#if choice.kind === 'tag'}<Tag size={16} />{:else}<GitBranch size={16} />{/if}
		{/snippet}
		{#snippet trailing()}
			{#if choice.value === g.ref}<Check size={20} class="shrink-0 text-m-frost" />{/if}
		{/snippet}
	</MRow>
{/snippet}

<MNavBar {back} />

<div class="px-5 pb-3">
	<div class="flex items-center gap-2 text-[15px] text-m-dim">
		<Package size={16} class="shrink-0" /><span class="min-w-0 truncate">{eyebrow}</span>
	</div>
	<h2
		class="text-[26px] leading-tight font-bold [overflow-wrap:anywhere]"
		data-testid="guided-heading"
	>
		{heading}
	</h2>
</div>
<div class="mx-5 mb-5 flex gap-1.5" role="img" aria-label="Step {g.stepNumber} of 4">
	{#each [1, 2, 3, 4] as n (n)}
		<span
			class="h-1 flex-1 rounded-full {n < g.stepNumber || (n === g.stepNumber && !g.bad)
				? 'bg-m-frost'
				: n === g.stepNumber
					? 'bg-m-stop'
					: 'bg-m-edge'}"
		></span>
	{/each}
</div>

{#if g.step === 'solution'}
	<MSearch bind:value={g.query} placeholder="Search solutions" />
	{#if g.solutionMatches.length}
		<MGroup
			title="Solutions"
			footer="Dev Bootstrap sets up one workspace folder for the solution. A status does not block the run."
		>
			{#each g.solutionMatches as item (item.id)}
				<MRow
					title={item.display_name}
					onclick={() => g.chooseSolution(item.id)}
					chevron
					testid="guided-solution"
				>
					{#snippet subtitle()}
						{#if item.status}
							<span
								class={item.status === 'issues' || item.status === 'experimental'
									? 'text-m-warn'
									: 'text-m-stop'}>{item.status}</span
							> ·
						{/if}
						<span class="font-mono">{item.id}</span>
					{/snippet}
					{#snippet trailing()}
						{#if item.id === g.solutionId}<Check size={20} class="shrink-0 text-m-frost" />{/if}
					{/snippet}
				</MRow>
			{/each}
		</MGroup>
	{:else}
		<p class="px-8 py-6 text-center text-[15px] text-m-dim">No solution matches "{g.query}".</p>
	{/if}
{:else if g.step === 'configure'}
	{#if !g.described || !g.description}
		{#if g.describeError}
			<MBanner
				icon={TriangleAlert}
				tone="bg-m-stop/15 text-m-stop"
				title="Dev Bootstrap could not read the solution"
				detail={g.describeError}
				action="Retry"
				onAction={() => void g.describe(g.ref)}
			/>
		{:else}
			<p role="status" class="flex items-start gap-3 px-5 py-6 text-[15px] text-m-dim">
				<Loader2 size={18} class="mt-0.5 shrink-0 animate-spin" />
				Reading the configuration repository at {g.ref || 'the default branch'}. This takes a few
				seconds.
			</p>
		{/if}
	{:else}
		<MGroup
			title="Version"
			footer={g.describing ? `Reading ${g.pendingRef || 'the default branch'}…` : undefined}
		>
			<MRow
				title={g.refName}
				mono
				subtitle={versionDetail}
				onclick={() => openSheet('version')}
				disabled={g.planning || !g.description.refs}
				testid="guided-ref"
			>
				{#snippet icon()}
					{#if selectedRef?.kind === 'tag'}<Tag size={17} />{:else}<GitBranch size={17} />{/if}
				{/snippet}
				{#snippet trailing()}
					{#if g.describing}
						<Loader2 size={18} class="shrink-0 animate-spin text-m-frost" />
					{:else}
						<span class="shrink-0 text-[16px] text-m-frost">Change</span>
					{/if}
				{/snippet}
			</MRow>
		</MGroup>
		{#if g.describeError}
			<p role="alert" class="mx-8 -mt-4 mb-5 text-[14px] text-m-stop">{g.describeError}</p>
		{/if}

		<MGroup title="Folder" footer={folderHint}>
			<label class="flex min-h-[52px] items-center gap-3 px-4">
				<input
					type="text"
					bind:value={g.folder}
					oninput={() => (g.folderEdited = true)}
					aria-label="Folder"
					autocapitalize="off"
					autocomplete="off"
					spellcheck="false"
					class="min-w-0 flex-1 border-none bg-transparent p-0 font-mono text-[16px] text-m-ink focus:ring-0"
					data-testid="guided-folder"
				/>
				<span
					class="flex shrink-0 items-center gap-1 text-[14px]"
					data-testid="guided-folder-state"
				>
					{#if g.folderOk}
						<span class="flex items-center gap-1 text-m-run">
							<Check size={15} />{g.folderCheck === 'absent' ? 'new' : 'empty'}
						</span>
					{:else if g.folderCheck}
						<span class="flex items-center gap-1 text-m-stop">
							<TriangleAlert size={15} />{g.folderCheck}
						</span>
					{:else}
						<Loader2 size={16} class="animate-spin text-m-dim" />
					{/if}
				</span>
			</label>
		</MGroup>

		<MGroup title="Contents">
			<MRow
				title="Projects"
				subtitle={projectsText}
				tone={ICON_TONE}
				onclick={() => openSheet('projects')}
				chevron
				testid="guided-projects"
			>
				{#snippet icon()}<Folder size={17} />{/snippet}
			</MRow>
			<MRow
				title="Features"
				subtitle={featuresText}
				tone={ICON_TONE}
				onclick={() => openSheet('features')}
				disabled={!g.featureCount}
				chevron
				testid="guided-features"
			>
				{#snippet icon()}<Puzzle size={17} />{/snippet}
			</MRow>
			<MRow
				title="Package versions"
				subtitle="{versionCount} in the configuration repository"
				tone={ICON_TONE}
				onclick={() => openSheet('versions')}
				chevron
			>
				{#snippet icon()}<Package size={17} />{/snippet}
			</MRow>
		</MGroup>

		<h2 class={HEADING}>Package mode</h2>
		<MSegmented
			label="Package mode"
			options={MODES}
			value={g.mode ?? 'auto'}
			onChange={(value) => (g.mode = value === 'auto' ? null : value)}
		/>
		<p class="mx-4 -mt-1.5 mb-6 px-4 text-[14px] leading-snug text-m-dim">
			{g.mode === null
				? `Auto uses ${g.description.defaults.mode ?? 'the default'} for this version.`
				: `Dev Bootstrap uses ${g.mode} packages.`}
		</p>

		<MGroup title="Options">
			{@render option(g.gpu, 'GPU access', '', () => (g.gpu = !g.gpu))}
			{@render option(
				g.shellConfig,
				'Mount the local shell configuration',
				'',
				() => (g.shellConfig = !g.shellConfig)
			)}
			{@render option(
				g.localFeatures,
				'Use local devcontainer features',
				'Off: the devcontainers use the features from the registry.',
				() => (g.localFeatures = !g.localFeatures)
			)}
		</MGroup>

		{#if g.planError}
			<MBanner
				icon={TriangleAlert}
				tone="bg-m-stop/15 text-m-stop"
				title="Dev Bootstrap refused the request"
				detail={g.planError}
			/>
		{/if}
		<div class="px-4">
			<MButton onclick={() => void g.review()} disabled={!g.canReview} testid="guided-review">
				{#if g.planning}<Loader2 size={18} class="animate-spin" />Planning…{:else}Review{/if}
			</MButton>
		</div>
	{/if}
{:else if g.step === 'review' && g.plan && g.effects}
	{@const plan = g.plan}
	{@const effects = g.effects}
	<p class="mx-5 mb-4 text-[15px] leading-snug text-m-dim">
		Nothing is written until you start. Start checks this plan again first.
	</p>
	{#if plan.warnings.length}
		<MBanner
			icon={TriangleAlert}
			tone="bg-m-warn/15 text-m-warn"
			title="Dev Bootstrap adjusted the request"
			detail={plan.warnings.join(' ')}
		/>
	{/if}
	<MGroup title="Request">
		<MRow
			title={g.solution?.display_name ?? plan.request.solution}
			subtitle="{planRefName} · {refKindLabel(g.planRef?.kind)}{g.planRef
				? ` · ${g.planRef.commit.slice(0, 12)}`
				: ''}"
		/>
		<MRow title={baseName(plan.request.destination)} mono subtitle={plan.request.destination} />
		<MRow
			title={plan.request.projects === null
				? `All ${plan.resolved.projects.length} projects`
				: `${plan.resolved.projects.length} of ${g.allProjects.length || plan.resolved.projects.length} projects`}
			subtitle={plan.resolved.excluded_features.length
				? `All optional features without ${plan.resolved.excluded_features.join(', ')}`
				: 'All optional features'}
		/>
		<MRow
			title="Package mode {plan.resolved.mode}{plan.request.mode === null ? ' (auto)' : ''}"
			subtitle="{plan.request.gpu ? 'GPU access' : 'No GPU access'} · {plan.request.shell_config
				? 'shell configuration mounted'
				: 'no shell configuration'} · {plan.request.local_features
				? 'local features'
				: 'features from the registry'}"
		/>
	</MGroup>
	<MGroup
		title="What Start changes"
		footer="Plan {shortPlanId(plan.plan_id)} · {time(plan.created_at)}"
	>
		{#each effects.creates as path (path)}
			<MRow
				title="Creates the folder"
				subtitle="{baseName(path)}. It must stay absent or empty until Start."
				tone={ICON_TONE}
			>
				{#snippet icon()}<Folder size={17} />{/snippet}
			</MRow>
		{/each}
		<MRow
			title="Clones {effects.clones.length} repositories"
			subtitle="{g.clonePreview.join(', ')}{effects.clones.length > g.clonePreview.length
				? ` and ${effects.clones.length - g.clonePreview.length} more`
				: ''}"
			tone={ICON_TONE}
		>
			{#snippet icon()}<Download size={17} />{/snippet}
		</MRow>
		{#if effects.writes.length}
			<MRow
				title="Writes the metadata and version files"
				subtitle={effects.writes.map(baseName).join(', ')}
				tone={ICON_TONE}
			>
				{#snippet icon()}<File size={17} />{/snippet}
			</MRow>
		{/if}
		{#if g.settingsText}
			<MRow title="Installs settings" subtitle={g.settingsText} tone={ICON_TONE}>
				{#snippet icon()}<Settings size={17} />{/snippet}
			</MRow>
		{/if}
		{#if effects.network_hosts.length}
			<MRow title="Contacts {effects.network_hosts.join(', ')}" tone={ICON_TONE}>
				{#snippet icon()}<Globe size={17} />{/snippet}
			</MRow>
		{/if}
		{#if effects.not_performed.length}
			<MRow title="Does not {effects.not_performed.join(' or ')}" tone="bg-m-raised text-m-dim">
				{#snippet icon()}<Ban size={17} />{/snippet}
			</MRow>
		{/if}
	</MGroup>
	{#if g.planError}
		<MBanner
			icon={TriangleAlert}
			tone="bg-m-stop/15 text-m-stop"
			title="The run did not start"
			detail={g.planError}
		/>
	{/if}
	<div class="px-4">
		<MButton onclick={() => void g.start()} disabled={!!g.acting} testid="guided-start">
			{@render spinnerOr(g.acting === 'start', Play)}Start bootstrap
		</MButton>
	</div>
{:else if g.step === 'run'}
	{#if !g.run}
		{#if g.runError}
			<MBanner
				icon={TriangleAlert}
				tone="bg-m-stop/15 text-m-stop"
				title="The run is not available"
				detail={g.runError}
			/>
		{:else}
			<p role="status" class="px-5 py-6 text-[15px] text-m-dim">Reading the run…</p>
		{/if}
	{:else}
		{@const run = g.run}
		{#if run.state === 'finished'}
			<MBanner
				icon={Check}
				tone="bg-m-run/15 text-m-run"
				title="The workspace is ready"
				detail="{run.folder} is in Workspaces. Dev Bootstrap does not build images or start containers."
				testid="guided-result"
			/>
		{:else if run.state === 'failed'}
			<MBanner
				icon={TriangleAlert}
				tone="bg-m-stop/15 text-m-stop"
				title="{g.stoppedAt} failed"
				detail="{run.error?.code === 'step_failed'
					? 'The output shows the reason.'
					: (run.error?.message ?? '')}{run.folderExists
					? ' Dev Bootstrap kept every file for diagnosis.'
					: ''}"
				testid="guided-result"
			/>
		{:else if run.state === 'stale'}
			<MBanner
				icon={TriangleAlert}
				tone="bg-m-warn/15 text-m-warn"
				title="Nothing was written"
				detail="Dev Bootstrap checked the plan before it started and refused it. {run.error
					?.message ?? ''}"
				testid="guided-result"
			/>
		{:else if run.state === 'cancelled'}
			<MBanner
				icon={Ban}
				tone="bg-m-warn/15 text-m-warn"
				title="Cancelled during {g.stoppedAt}"
				detail={run.folderExists
					? 'Dev Bootstrap kept the files that it wrote. Remove the folder to use this name again.'
					: 'No folder was created.'}
				testid="guided-result"
			/>
		{/if}
		{#if run.warnings.length && run.state === 'running'}
			<MBanner
				icon={TriangleAlert}
				tone="bg-m-warn/15 text-m-warn"
				title="Plan warnings"
				detail={run.warnings.join(' ')}
			/>
		{/if}
		{#if g.runError && !sheet}
			<MBanner
				icon={TriangleAlert}
				tone="bg-m-stop/15 text-m-stop"
				title="The last action failed"
				detail={g.runError}
			/>
		{/if}

		{#if run.state === 'stale'}
			<p class="mx-5 mb-5 text-[15px] leading-snug text-m-dim">
				The plan for <span class="font-mono text-m-ink">{run.ref || 'the default branch'}</span> is out
				of date. A plan goes out of date when the branch gets a new commit, when the tag moves, or when
				Dev Bootstrap is updated. Review the new plan before you start.
			</p>
		{:else}
			<MGroup
				title="Progress"
				footer={run.state === 'running'
					? `Started ${time(run.createdAt)} · ${duration(run.createdAt, g.now)}. The run continues when you leave this screen.`
					: undefined}
			>
				{#each run.phases as phase, i (phase)}
					{@const state = phaseStateOf(run, phase)}
					{@const cloning =
						phase === 'clone_projects' && state !== 'todo' && state !== 'done' ? run.project : null}
					<div class="flex min-h-11 items-center gap-3 px-4 py-2" data-state={state}>
						<span
							class="flex size-7 shrink-0 items-center justify-center rounded-full text-[13px] font-bold {state ===
							'done'
								? 'bg-m-run/15 text-m-run'
								: state === 'now'
									? 'bg-m-frost/15 text-m-frost'
									: state === 'bad'
										? 'bg-m-stop/15 text-m-stop'
										: state === 'cut'
											? 'bg-m-warn/15 text-m-warn'
											: 'bg-m-raised text-m-dim'}"
						>
							{#if state === 'done'}<Check size={15} />{:else if state === 'now'}<Loader2
									size={15}
									class="animate-spin"
								/>{:else if state === 'bad'}<X size={15} />{:else if state === 'cut'}<Ban
									size={15}
								/>{:else}{i + 1}{/if}
						</span>
						<span class="min-w-0 flex-1">
							<span
								class="block text-[16px] leading-snug {state === 'todo'
									? 'text-m-dim'
									: state === 'done'
										? ''
										: 'font-semibold'} {state === 'bad' ? 'text-m-stop' : ''}"
							>
								{phaseLabel(phase)}
							</span>
							{#if cloning}
								<span class="mt-0.5 block text-[14px] leading-snug text-m-dim">
									<span class="font-mono [overflow-wrap:anywhere]">{cloning.name}</span> ·
									<span class="tabular-nums">{cloning.index} of {cloning.total}</span>
								</span>
								{#if state === 'now'}
									<span
										class="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-m-raised"
										role="progressbar"
										aria-valuemin={0}
										aria-valuemax={cloning.total}
										aria-valuenow={cloning.index}
									>
										<span
											class="block h-full rounded-full bg-m-frost transition-[width] duration-500"
											style="width: {Math.round(
												((cloning.index - 1) / Math.max(1, cloning.total)) * 100
											)}%"
										></span>
									</span>
								{/if}
							{/if}
						</span>
					</div>
				{/each}
			</MGroup>

			<h2 class={HEADING}>Dev Bootstrap output</h2>
			<pre
				bind:this={log}
				onscroll={onLogScroll}
				role="log"
				aria-label="Dev Bootstrap output"
				class="mx-4 mb-6 max-h-[36dvh] min-h-24 overflow-auto rounded-[14px] bg-m-term p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-[#d8dee9]">{run.log ||
					'Waiting for output…'}</pre>
		{/if}

		{#if run.state === 'running'}
			<div class="px-4">
				<MButton
					tone="danger"
					onclick={() => void g.cancelRun()}
					disabled={!!g.acting}
					testid="guided-cancel"
				>
					{@render spinnerOr(g.acting === 'cancel', Ban)}Cancel run
				</MButton>
			</div>
		{:else if run.state === 'finished'}
			<div class="px-4">
				<MButton onclick={() => void g.dismiss()} disabled={!!g.acting} testid="guided-done">
					<Check size={18} />Done
				</MButton>
			</div>
		{:else if run.state === 'stale'}
			<div class="grid gap-2 px-4">
				<MButton onclick={() => void g.reviewStale()} disabled={!!g.acting}>
					{@render spinnerOr(g.acting === 'again', RefreshCw)}Review new plan
				</MButton>
				<MButton tone="plain" onclick={() => void g.staleToConfigure()} disabled={!!g.acting}>
					Back to configure
				</MButton>
			</div>
		{:else if run.folderExists}
			<MGroup title="The folder" footer={run.destination}>
				<MRow
					title="Remove folder"
					danger
					tone="bg-m-stop/15 text-m-stop"
					onclick={() => (sheet = 'remove')}
					disabled={!!g.acting}
					testid="guided-remove"
				>
					{#snippet icon()}<Trash2 size={17} />{/snippet}
				</MRow>
				<MRow
					title="Keep folder"
					subtitle="Close this run and leave {run.folder} as it is"
					tone={ICON_TONE}
					onclick={() => void g.dismiss()}
					disabled={!!g.acting}
					testid="guided-keep"
				>
					{#snippet icon()}<Folder size={17} />{/snippet}
				</MRow>
			</MGroup>
			<div class="px-4">
				<MButton
					onclick={() => (sheet = 'removeAgain')}
					disabled={!!g.acting}
					testid="guided-again"
				>
					<RefreshCw size={18} />Remove folder and start again
				</MButton>
			</div>
		{:else}
			<div class="grid gap-2 px-4">
				<MButton onclick={() => g.startAgain(run.request)} disabled={!!g.acting}>
					<RefreshCw size={18} />Start again
				</MButton>
				<MButton tone="plain" onclick={() => void g.dismiss()} disabled={!!g.acting}>Close</MButton>
			</div>
		{/if}
	{/if}
{/if}

<MSheet
	open={sheet === 'version'}
	title="Version"
	onClose={() => (sheet = null)}
	testid="guided-ref-sheet"
>
	<MSearch bind:value={refQuery} placeholder="Search or type a branch or tag" />
	{#if choices && hasChoices}
		{#if choices.def.length + choices.release.length}
			<MGroup title="Branches">
				{#each [...choices.def, ...choices.release] as choice (choice.value)}
					{@render refRow(choice)}
				{/each}
			</MGroup>
		{/if}
		{#if choices.tags.length}
			<MGroup
				title="Tags"
				footer={choices.hiddenTags
					? `${choices.hiddenTags} older tags. Search to find them.`
					: undefined}
			>
				{#each choices.tags as choice (choice.value)}
					{@render refRow(choice)}
				{/each}
			</MGroup>
		{/if}
		{#if choices.custom.length}
			<MGroup title="Other" footer="Dev Bootstrap checks the name when it reads the solution.">
				{#each choices.custom as choice (choice.value)}
					{@render refRow(choice)}
				{/each}
			</MGroup>
		{/if}
	{:else}
		<p class="py-6 text-center text-[15px] text-m-dim">Nothing matches.</p>
	{/if}
</MSheet>

<MSheet
	open={sheet === 'projects'}
	title="Projects · {projectsText}"
	onClose={() => (sheet = null)}
	testid="guided-projects-sheet"
>
	<MSearch bind:value={g.listQuery} placeholder="Search {g.allProjects.length} projects" />
	{#if g.allProjects.length > 1 && !g.listQuery.trim()}
		<MGroup>
			<MRow
				title={g.allSelected ? 'Required only' : 'Select all'}
				onclick={() => (g.projects = g.allSelected ? [] : null)}
				testid="guided-projects-all"
			/>
		</MGroup>
	{/if}
	{#if g.filteredProjects.length}
		<MGroup
			footer={g.hasPins
				? `Projects without a version follow ${g.refName}.`
				: 'Select a tag or a branch to see the pinned project versions.'}
		>
			{#each g.filteredProjects as project (project.name)}
				{@const on = project.required || g.selectedProjects.includes(project.name)}
				<button
					type="button"
					role="checkbox"
					aria-checked={on}
					aria-disabled={project.required}
					onclick={() => !project.required && g.toggleProject(project.name)}
					class="flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left"
				>
					{#if project.required}
						<span class="flex size-[26px] shrink-0 items-center justify-center text-m-dim">
							<Lock size={17} />
						</span>
					{:else}
						{@render tick(on)}
					{/if}
					<span class="min-w-0 flex-1">
						<span
							class="block font-mono text-[15px] leading-snug [overflow-wrap:anywhere] {on
								? ''
								: 'text-m-dim'}">{project.name}</span
						>
						{#if project.required || project.status}
							<span class="mt-0.5 block text-[14px] leading-snug text-m-dim">
								{#if project.required}Configuration repository, required{/if}
								{#if project.status}
									<span
										class={project.status === 'issues' || project.status === 'experimental'
											? 'text-m-warn'
											: 'text-m-stop'}>{project.status}</span
									>
								{/if}
							</span>
						{/if}
					</span>
					{#if project.version}
						<span class="shrink-0 font-mono text-[14px] text-m-dim tabular-nums">
							{project.version}
						</span>
					{/if}
				</button>
			{/each}
		</MGroup>
	{:else}
		<p class="py-6 text-center text-[15px] text-m-dim">No project matches "{g.listQuery}".</p>
	{/if}
</MSheet>

<MSheet
	open={sheet === 'features'}
	title="Features · {g.keptFeatures} of {g.featureCount}"
	onClose={() => (sheet = null)}
	testid="guided-features-sheet"
>
	<MSearch bind:value={g.listQuery} placeholder="Search {g.featureCount} optional features" />
	{#if g.excluded.length && !g.listQuery.trim()}
		<MGroup>
			<MRow title="Select all" onclick={() => (g.excluded = [])} />
		</MGroup>
	{/if}
	{#if g.filteredFeatures.length}
		<MGroup footer="A cleared feature is left out of the devcontainers. Core features always stay.">
			{#each g.filteredFeatures as feature (feature.name)}
				{@const needed = g.keptByDependency.get(feature.name)}
				{@const on = !g.excludedSet.has(feature.name)}
				<button
					type="button"
					role="checkbox"
					aria-checked={needed && !on ? 'mixed' : on}
					onclick={() => g.toggleFeature(feature.name)}
					class="flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left"
				>
					{#if needed && !on}
						<span
							class="flex size-[26px] shrink-0 items-center justify-center rounded-full border-2 border-m-warn text-m-warn"
							><Lock size={13} strokeWidth={2.5} /></span
						>
					{:else}
						{@render tick(on)}
					{/if}
					<span class="min-w-0 flex-1">
						<span
							class="block font-mono text-[15px] leading-snug [overflow-wrap:anywhere] {on || needed
								? ''
								: 'text-m-dim'}">{feature.name}</span
						>
						{#if needed}
							<span class="mt-0.5 block text-[14px] leading-snug text-m-warn">
								Stays, because {needed.join(', ')} needs it
							</span>
						{:else}
							<span class="mt-0.5 block text-[14px] leading-snug text-m-dim">
								{feature.description}{feature.depends_on.length
									? ` · needs ${feature.depends_on.join(', ')}`
									: ''}
							</span>
						{/if}
					</span>
				</button>
			{/each}
		</MGroup>
	{:else}
		<p class="py-6 text-center text-[15px] text-m-dim">No feature matches "{g.listQuery}".</p>
	{/if}
</MSheet>

<MSheet open={sheet === 'versions'} title="Package versions" onClose={() => (sheet = null)}>
	<MGroup footer="Package versions in the configuration repository at {g.refName}.">
		{#each Object.entries(g.description?.package_versions ?? {}) as [key, value] (key)}
			<div class="flex min-h-11 items-center gap-3 px-4 py-2">
				<span class="min-w-0 flex-1 font-mono text-[14px] [overflow-wrap:anywhere] text-m-dim">
					{key}
				</span>
				<span class="shrink-0 font-mono text-[15px] tabular-nums">{value}</span>
			</div>
		{/each}
		<div class="flex min-h-11 items-center gap-3 px-4 py-2">
			<span class="min-w-0 flex-1 text-[15px] text-m-dim">Release target</span>
			<span class="shrink-0 font-mono text-[15px]"
				>{g.description?.tern_release_target ?? 'none'}</span
			>
		</div>
	</MGroup>
</MSheet>

<MSheet
	open={sheet === 'remove' || sheet === 'removeAgain'}
	title="Remove folder"
	onClose={() => (sheet = null)}
	closeDisabled={removing}
>
	<MConfirm
		title="Remove {g.run?.folder ?? 'the folder'}?"
		body="This deletes {g.run?.destination ?? 'the folder'} and every file in it."
		action={sheet === 'removeAgain' ? 'Remove folder and start again' : 'Remove folder'}
		tone="danger-fill"
		busy={removing}
		error={g.runError}
		onConfirm={() => void confirmRemove(sheet === 'removeAgain')}
		onCancel={() => (sheet = null)}
	/>
</MSheet>
