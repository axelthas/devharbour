<script lang="ts">
	/**
	 * Guided setup of a new workspace through `devbootstrap api` (desktop dialog).
	 *
	 * The dialog renders one `GuidedSetup`, which holds the steps, the choices, the plan and
	 * the run. Closing the dialog during a run does not stop the run: it continues as a
	 * bootstrap run in Local Workspaces, and the Bootstrap strip opens it again.
	 */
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
	import {
		baseName,
		duration,
		refKindLabel,
		shortPlanId,
		time,
		type DbCatalog,
		type PackageMode
	} from '$lib/guidedBootstrap';
	import { GuidedSetup, type GuidedTab } from '$lib/guidedSetup.svelte';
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

	// svelte-ignore state_referenced_locally
	const g = new GuidedSetup({
		catalog: () => catalog,
		runId,
		onClose: () => onClose(),
		onChanged: () => onChanged?.()
	});

	const modeOptions: { value: PackageMode | null; label: string }[] = [
		{ value: null, label: 'Auto' },
		{ value: 'snapshot', label: 'Snapshot' },
		{ value: 'release', label: 'Release' }
	];

	const tabs = $derived<{ id: GuidedTab; label: string; count: string }[]>([
		{
			id: 'projects',
			label: 'Projects',
			count: `${g.selectedProjects.length} of ${g.allProjects.length}`
		},
		{ id: 'features', label: 'Features', count: `${g.keptFeatures} of ${g.featureCount}` },
		{
			id: 'versions',
			label: 'Versions',
			count: String(Object.keys(g.description?.package_versions ?? {}).length)
		}
	]);

	function close() {
		// A running run continues in the background; the strip shows it.
		onClose();
	}
</script>

{#snippet info()}
	{#if g.step === 'solution'}
		<Package size={12} class="shrink-0" />{catalog.solutions.length} solutions from the installed tool
	{:else if g.step === 'configure' && g.description?.selected_ref}
		<Package size={12} class="shrink-0" />
		<span class="truncate"
			>{g.description.solution.id} at {g.refName} · commit
			<span class="font-mono">{g.description.selected_ref.commit.slice(0, 7)}</span></span
		>
	{:else if g.step === 'configure'}
		<Globe size={12} class="shrink-0" />Reading the configuration repository
	{:else if g.step === 'review' && g.plan}
		<ShieldCheck size={12} class="shrink-0" />Plan
		<span class="font-mono">{shortPlanId(g.plan.plan_id)}</span> · {time(g.plan.created_at)}
	{:else if g.step === 'run' && g.run}
		{#if g.run.state === 'running'}
			<Clock size={12} class="shrink-0" />Started {time(g.run.createdAt)} ·
			<span class="tabular-nums">{duration(g.run.createdAt, g.now)}</span>
		{:else if g.run.state === 'stale'}
			<ShieldCheck size={12} class="shrink-0" />Dev Bootstrap exit code {g.run.exitCode ?? 3}
		{:else}
			<Folder size={12} class="shrink-0" /><span class="truncate font-mono"
				>{g.run.destination}</span
			>
		{/if}
	{/if}
{/snippet}

{#snippet spinnerOr(busy: boolean, Icon: typeof Play)}
	{#if busy}<Loader size={12} class="animate-spin" />{:else}<Icon size={12} />{/if}
{/snippet}

{#snippet actions()}
	{#if g.step === 'solution'}
		<button type="button" class={ui.ghost} onclick={close}>Cancel</button>
		<button
			type="button"
			class={ui.primary}
			disabled={!g.solutionId}
			onclick={() => g.solutionId && g.chooseSolution(g.solutionId)}>Continue</button
		>
	{:else if g.step === 'configure'}
		<button type="button" class={ui.ghost} onclick={() => (g.step = 'solution')}>Back</button>
		<button type="button" class={ui.primary} disabled={!g.canReview} onclick={() => g.review()}>
			{#if g.planning}<Loader size={12} class="animate-spin" />Planning…{:else}Review{/if}
		</button>
	{:else if g.step === 'review'}
		<button type="button" class={ui.ghost} onclick={g.goConfigure}>Back</button>
		<button type="button" class={ui.primary} disabled={!g.plan || !!g.acting} onclick={g.start}>
			{@render spinnerOr(g.acting === 'start', Play)}Start bootstrap
		</button>
	{:else if g.run?.state === 'running'}
		<button type="button" class={ui.danger} disabled={!!g.acting} onclick={g.cancelRun}>
			{@render spinnerOr(g.acting === 'cancel', Ban)}Cancel run
		</button>
		<button type="button" class={ui.secondary} onclick={close}>
			<Minimize2 size={12} />Continue in background
		</button>
	{:else if g.run?.state === 'finished'}
		<button type="button" class={ui.primary} disabled={!!g.acting} onclick={g.dismiss}>
			<Check size={12} />Done
		</button>
	{:else if g.run?.state === 'stale'}
		<button type="button" class={ui.ghost} disabled={!!g.acting} onclick={g.staleToConfigure}>
			Back to configure
		</button>
		<button type="button" class={ui.primary} disabled={!!g.acting} onclick={g.reviewStale}>
			{@render spinnerOr(g.acting === 'again', RefreshCw)}Review new plan
		</button>
	{:else if g.run}
		<button type="button" class={ui.ghost} disabled={!!g.acting} onclick={g.dismiss}>
			{g.run.folderExists ? 'Keep folder' : 'Close'}
		</button>
		{#if g.run.folderExists}
			<button
				type="button"
				class={ui.danger}
				disabled={!!g.acting}
				onclick={() => g.removeFolder(false)}
			>
				{@render spinnerOr(g.acting === 'remove', Trash2)}Remove folder
			</button>
			<button
				type="button"
				class={ui.primary}
				disabled={!!g.acting}
				onclick={() => g.removeFolder(true)}
			>
				{@render spinnerOr(g.acting === 'again', RefreshCw)}Remove folder and start again
			</button>
		{:else}
			<button
				type="button"
				class={ui.primary}
				disabled={!!g.acting}
				onclick={() => g.run && g.startAgain(g.run.request)}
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
	title={g.title}
	subtitle={g.subtitle}
	icon={g.bad ? CircleAlert : Package}
	step={g.stepNumber}
	bad={g.bad}
	summary={g.summary}
	onClose={close}
	{info}
	{actions}
>
	{#if g.step === 'solution'}
		<div class="mb-3 flex flex-wrap items-end gap-3">
			<div class="min-w-0 flex-1">
				<h3 class="text-base font-bold {ui.text}">Choose a solution</h3>
				<p class="text-xs {ui.dim}">Dev Bootstrap sets up one workspace folder for the solution.</p>
			</div>
			<label class="{ui.control} w-64! py-1.5!">
				<Search size={13} class="shrink-0 opacity-60" />
				<input
					bind:value={g.query}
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
			{#each g.solutionMatches as item (item.id)}
				{@const on = item.id === g.solutionId}
				<button
					type="button"
					role="option"
					aria-selected={on}
					data-testid="guided-solution"
					onclick={() => (g.solutionId = item.id)}
					ondblclick={() => g.chooseSolution(item.id)}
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
				<p class="text-xs italic {ui.dim}">No solution matches "{g.query}".</p>
			{/each}
		</div>
		{#if g.solution?.status}
			<div class="mt-3">
				<GuidedBanner
					icon={CircleAlert}
					tone="warn"
					title="{g.solution.display_name} is marked {g.solution.status}"
				>
					{g.solution.message ?? ''} The status does not block the run.
				</GuidedBanner>
			</div>
		{/if}
	{:else if g.step === 'configure'}
		{#if !g.described || !g.description}
			<h3 class="text-base font-bold {ui.text}">{g.solution?.display_name ?? g.solutionId}</h3>
			<p class="mb-3 text-xs {ui.dim}">
				Reading the configuration repository at {g.ref || 'the default branch'}.
			</p>
			{#if g.describeError}
				<GuidedBanner
					icon={CircleAlert}
					tone="bad"
					title="Dev Bootstrap could not read the solution"
				>
					{g.describeError}
					<button type="button" class="ml-1 underline" onclick={() => g.describe(g.ref)}
						>Retry</button
					>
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
						{#if g.description.refs}
							<GuidedRefMenu
								refs={g.description.refs}
								selected={g.ref}
								selectedKind={g.description.selected_ref?.kind ?? null}
								busy={g.describing}
								disabled={g.planning}
								onSelect={(next) => g.describe(next)}
							/>
						{:else}
							<div class={ui.control}><GitBranch size={14} />No configuration repository</div>
						{/if}
						{#if g.describeError}
							<p class="mt-1 text-[11px] text-[#bf616a]" role="alert">{g.describeError}</p>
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
							class="{ui.control} {g.folderCheck === 'exists' || g.folderCheck === 'invalid'
								? 'border-[#bf616a]! dark:border-[#bf616a]!'
								: ''}"
						>
							<Folder size={14} class="shrink-0 text-[#81a1c1]" />
							<input
								id="guided-folder"
								bind:value={g.folder}
								oninput={() => (g.folderEdited = true)}
								spellcheck="false"
								autocomplete="off"
								class="{ui.input} font-mono"
							/>
							<span
								class="flex shrink-0 items-center gap-1 text-[11px]"
								data-testid="guided-folder-state"
							>
								{#if g.folderOk}
									<span class="flex items-center gap-1 text-[#4f7a35] dark:text-[#a3be8c]">
										<Check size={12} />{g.folderCheck === 'absent' ? 'new' : 'empty'}
									</span>
								{:else if g.folderCheck}
									<span class="flex items-center gap-1 text-[#bf616a]">
										<CircleAlert size={12} />{g.folderCheck}
									</span>
								{:else}
									<Loader size={12} class="animate-spin opacity-60" />
								{/if}
							</span>
						</div>
						{#if g.folderCheck === 'exists'}
							<p class="mt-1 text-[11px] text-[#bf616a]">
								This folder exists and is not empty. Use another name.
							</p>
						{:else if g.folderCheck === 'invalid'}
							<p class="mt-1 text-[11px] text-[#bf616a]">
								Use one name with letters, digits, dots, dashes or underscores.
							</p>
						{:else if g.described.defaultFolderTaken && g.folder === g.described.suggestedFolder}
							<p class="mt-1 text-[11px] {ui.dim}">
								<span class="font-mono">{g.description.defaults.destination_name}</span> exists, so the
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
									aria-checked={g.mode === option.value}
									onclick={() => (g.mode = option.value)}
									class="truncate rounded-md px-2 py-1 text-xs transition-colors {g.mode ===
									option.value
										? 'bg-[#88c0d0] font-semibold text-[#2e3440]'
										: 'text-[#4c566a] hover:bg-[#e5e9f0] dark:text-[#d8dee9] dark:hover:bg-[#434c5e]'}"
									>{option.label}</button
								>
							{/each}
						</div>
						{#if g.mode === null && g.description.defaults.mode}
							<p class="mt-1 text-[11px] {ui.dim}">
								Auto uses {g.description.defaults.mode} for this version.
							</p>
						{/if}
					</fieldset>

					<fieldset class="grid gap-2">
						<legend class={ui.label}>Options</legend>
						<label class="flex cursor-pointer items-center gap-2 text-xs {ui.text}">
							<input type="checkbox" bind:checked={g.gpu} class={ui.checkbox} />GPU access
						</label>
						<label class="flex cursor-pointer items-center gap-2 text-xs {ui.text}">
							<input type="checkbox" bind:checked={g.shellConfig} class={ui.checkbox} />Mount the
							local shell configuration
						</label>
						<label
							class="flex cursor-pointer items-center gap-2 text-xs {ui.text}"
							title="Dev Bootstrap copies its devcontainer features into the workspace. When this is off, the devcontainers use the features from the registry."
						>
							<input type="checkbox" bind:checked={g.localFeatures} class={ui.checkbox} />Use local
							devcontainer features
						</label>
					</fieldset>
				</div>

				<div
					class="{ui.box} flex min-h-0 min-w-0 flex-col overflow-hidden transition-opacity max-lg:h-80 {g.describing
						? 'opacity-60'
						: ''}"
					aria-busy={g.describing}
				>
					<div
						class="flex shrink-0 items-center gap-1 border-b border-[#d8dee9] px-2 dark:border-[#4c566a]"
						role="tablist"
					>
						{#each tabs as item (item.id)}
							<button
								type="button"
								role="tab"
								aria-selected={g.tab === item.id}
								onclick={() => {
									g.tab = item.id;
									g.listQuery = '';
								}}
								class="flex items-center gap-1.5 border-b-2 px-2.5 pt-2.5 pb-2 text-xs transition-colors {g.tab ===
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
						{#if g.describing}
							<span
								class="ml-auto flex items-center gap-1.5 px-2 text-[11px] {ui.dim}"
								role="status"
							>
								<Loader size={11} class="animate-spin" />Reading {g.pendingRef ||
									'the default branch'}…
							</span>
						{/if}
					</div>
					{#if g.tab !== 'versions'}
						<div
							class="flex shrink-0 items-center gap-2 border-b border-[#d8dee9] px-3 py-2 dark:border-[#4c566a]"
						>
							<Search size={12} class="shrink-0 opacity-60 {ui.text}" />
							<input
								bind:value={g.listQuery}
								type="search"
								aria-label={g.tab === 'projects' ? 'Search projects' : 'Search features'}
								placeholder={g.tab === 'projects'
									? `Search ${g.allProjects.length} projects`
									: `Search ${g.featureCount} optional features`}
								class={ui.input}
							/>
							{#if g.tab === 'projects' && g.allProjects.length > 1}
								<button
									type="button"
									class="shrink-0 text-[11px] text-[#5e81ac] hover:underline dark:text-[#88c0d0]"
									onclick={() => (g.projects = g.allSelected ? [] : null)}
								>
									{g.allSelected ? 'Required only' : 'Select all'}
								</button>
							{:else if g.tab === 'features' && g.excluded.length}
								<button
									type="button"
									class="shrink-0 text-[11px] text-[#5e81ac] hover:underline dark:text-[#88c0d0]"
									onclick={() => (g.excluded = [])}
								>
									Select all
								</button>
							{/if}
						</div>
					{/if}
					<div class="min-h-0 flex-1 overflow-y-auto py-1">
						{#if g.tab === 'projects'}
							{#each g.filteredProjects as project (project.name)}
								{@const on = project.required || g.selectedProjects.includes(project.name)}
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
											onchange={() => g.toggleProject(project.name)}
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
								<p class="px-3 py-2 text-xs italic {ui.dim}">No project matches "{g.listQuery}".</p>
							{/each}
						{:else if g.tab === 'features'}
							{#each g.filteredFeatures as feature (feature.name)}
								{@const needed = g.keptByDependency.get(feature.name)}
								{@const on = !g.excludedSet.has(feature.name) || !!needed}
								<label
									class="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-xs hover:bg-[#eceff4] dark:hover:bg-[#434c5e]/50"
									title={feature.description}
								>
									<input
										type="checkbox"
										checked={!g.excludedSet.has(feature.name)}
										onchange={() => g.toggleFeature(feature.name)}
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
									{g.featureCount
										? `No feature matches "${g.listQuery}".`
										: 'This solution has no optional features.'}
								</p>
							{/each}
						{:else}
							<dl class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 px-3 text-xs">
								{#each Object.entries(g.description.package_versions) as [key, value] (key)}
									<dt class="truncate py-1.5 font-mono {ui.dim}">{key}</dt>
									<dd class="py-1.5 text-right font-mono tabular-nums {ui.text}">{value}</dd>
								{/each}
								<dt class="py-1.5 {ui.dim}">Release target</dt>
								<dd class="py-1.5 text-right font-mono {ui.text}">
									{g.description.tern_release_target ?? 'none'}
								</dd>
							</dl>
						{/if}
					</div>
					<p
						class="shrink-0 border-t border-[#d8dee9] px-3 py-1.5 text-[11px] dark:border-[#4c566a] {ui.dim}"
					>
						{#if g.tab === 'projects'}
							{g.hasPins
								? `Projects without a version follow ${g.refName}.`
								: 'Select a tag or a branch to see the pinned project versions.'}
						{:else if g.tab === 'features'}
							A cleared feature is left out of the devcontainers. Core features always stay.
						{:else}
							Package versions in the configuration repository at {g.refName}.
						{/if}
					</p>
				</div>
			</div>
			{#if g.planError}
				<div class="mt-3 shrink-0">
					<GuidedBanner icon={CircleAlert} tone="bad" title="Dev Bootstrap refused the request">
						{g.planError}
					</GuidedBanner>
				</div>
			{/if}
		{/if}
	{:else if g.step === 'review' && g.plan && g.effects}
		{@const planRefName = g.planRef?.name || (g.description ? g.refName : 'default branch')}
		<div class="mb-3 shrink-0">
			<h3 class="text-base font-bold {ui.text}">Review the plan</h3>
			<p class="text-xs {ui.dim}">
				Nothing is written until you start. Start checks this plan again first.
			</p>
		</div>
		{#if g.plan.warnings.length}
			<div class="mb-3 shrink-0">
				<GuidedBanner icon={CircleAlert} tone="warn" title="Dev Bootstrap adjusted the request">
					<ul class="list-disc pl-4">
						{#each g.plan.warnings as warning (warning)}<li>{warning}</li>{/each}
					</ul>
				</GuidedBanner>
			</div>
		{/if}
		<div class="grid content-start gap-4 lg:grid-cols-2">
			<div class={ui.box}>
				<div class={ui.boxHead}>Request</div>
				<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2.5 px-3 py-3 text-xs">
					<dt class={ui.dim}>Solution</dt>
					<dd class={ui.text}>{g.solution?.display_name ?? g.plan.request.solution}</dd>
					<dt class={ui.dim}>Version</dt>
					<dd class="flex flex-wrap items-center gap-x-2 gap-y-0.5 {ui.text}">
						<span class="font-mono font-semibold">{planRefName}</span>
						<span class="{ui.chip} bg-[#81a1c1]/20 text-[#5e81ac] dark:text-[#88c0d0]">
							{refKindLabel(g.planRef?.kind)}
						</span>
						{#if g.planRef}
							<span class="font-mono text-[11px] {ui.dim}">{g.planRef.commit.slice(0, 12)}</span>
						{/if}
					</dd>
					<dt class={ui.dim}>Folder</dt>
					<dd class="font-mono break-all {ui.text}">{g.plan.request.destination}</dd>
					<dt class={ui.dim}>Projects</dt>
					<dd class={ui.text}>
						{g.plan.request.projects === null
							? `All ${g.plan.resolved.projects.length}`
							: `${g.plan.resolved.projects.length} of ${g.allProjects.length || g.plan.resolved.projects.length}`}
					</dd>
					<dt class={ui.dim}>Features</dt>
					<dd class={ui.text}>
						{#if g.plan.resolved.excluded_features.length}
							All optional features without
							<span class="font-mono">{g.plan.resolved.excluded_features.join(', ')}</span>
						{:else}
							All optional features
						{/if}
					</dd>
					<dt class={ui.dim}>Package mode</dt>
					<dd class={ui.text}>
						{g.plan.resolved.mode}{g.plan.request.mode === null ? ' (auto)' : ''}
					</dd>
					<dt class={ui.dim}>Options</dt>
					<dd class={ui.text}>
						{g.plan.request.gpu ? 'GPU access' : 'No GPU access'} ·
						{g.plan.request.shell_config ? 'shell configuration mounted' : 'no shell configuration'} ·
						{g.plan.request.local_features ? 'features copied' : 'features from the registry'}
					</dd>
				</dl>
			</div>
			<div class={ui.box}>
				<div class={ui.boxHead}>What Start changes</div>
				<ul class="grid gap-3 px-3 py-3 text-xs {ui.text}">
					{#each g.effects.creates as path (path)}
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
							<b>Clones {g.effects.clones.length} repositories</b>
							<p class={ui.dim}>
								<span class="font-mono">{g.clonePreview.join(', ')}</span>{g.effects.clones.length >
								g.clonePreview.length
									? ` and ${g.effects.clones.length - g.clonePreview.length} more`
									: ''}
							</p>
						</div>
					</li>
					{#if g.effects.writes.length}
						<li class="flex gap-2.5">
							<File size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
							<div class="min-w-0">
								<b>Writes</b>
								<span class="font-mono">{g.effects.writes.map(baseName).join(', ')}</span> and the version
								files
							</div>
						</li>
					{/if}
					{#if g.settingsText}
						<li class="flex gap-2.5">
							<Settings size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
							<div class="min-w-0"><b>Installs settings:</b> {g.settingsText}</div>
						</li>
					{/if}
					{#if g.effects.network_hosts.length}
						<li class="flex gap-2.5">
							<Globe size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
							<div class="min-w-0">
								<b>Contacts</b> <span class="font-mono">{g.effects.network_hosts.join(', ')}</span>
							</div>
						</li>
					{/if}
					{#if g.effects.not_performed.length}
						<li class="flex gap-2.5 {ui.dim}">
							<Ban size={14} class="mt-0.5 shrink-0" />
							<div class="min-w-0"><b>Does not</b> {g.effects.not_performed.join(' or ')}</div>
						</li>
					{/if}
				</ul>
			</div>
		</div>
		{#if g.planError}
			<div class="mt-3 shrink-0">
				<GuidedBanner icon={CircleAlert} tone="bad" title="The run did not start">
					{g.planError}
				</GuidedBanner>
			</div>
		{/if}
	{:else if g.step === 'run'}
		{#if !g.run}
			{#if g.runError}
				<GuidedBanner icon={CircleAlert} tone="bad" title="The run is not available">
					{g.runError}
				</GuidedBanner>
			{:else}
				<p role="status" class="text-xs {ui.dim}">Reading the run…</p>
			{/if}
		{:else}
			<div class="flex min-h-0 flex-1 flex-col gap-3">
				{#if g.run.state === 'finished'}
					<GuidedBanner icon={Check} tone="ok" title="The workspace is ready">
						<span class="font-mono">{g.run.folder}</span> is in Local Workspaces. Dev Bootstrap does not
						build images or start containers.
					</GuidedBanner>
				{:else if g.run.state === 'failed'}
					<GuidedBanner icon={CircleAlert} tone="bad" title="{g.stoppedAt} failed">
						{g.run.error?.code === 'step_failed'
							? 'The output shows the reason.'
							: (g.run.error?.message ?? '')}
						{#if g.run.folderExists}
							Dev Bootstrap kept every file in <span class="font-mono">{g.run.folder}</span> for diagnosis.
						{/if}
					</GuidedBanner>
				{:else if g.run.state === 'stale'}
					<GuidedBanner icon={CircleAlert} tone="warn" title="Nothing was written">
						Dev Bootstrap checked the plan before it started and refused it.
						{g.run.error?.message ?? ''}
					</GuidedBanner>
				{:else if g.run.state === 'cancelled'}
					<GuidedBanner icon={Ban} tone="warn" title="Cancelled during {g.stoppedAt}">
						{#if g.run.folderExists}
							Dev Bootstrap kept the files that it wrote in <span class="font-mono"
								>{g.run.folder}</span
							>. Remove the folder to use this name again.
						{:else}
							No folder was created.
						{/if}
					</GuidedBanner>
				{/if}
				{#if g.run.warnings.length && g.run.state === 'running'}
					<GuidedBanner icon={CircleAlert} tone="warn" title="Plan warnings">
						{g.run.warnings.join(' ')}
					</GuidedBanner>
				{/if}
				{#if g.runError}
					<GuidedBanner icon={CircleAlert} tone="bad" title="The last action failed">
						{g.runError}
					</GuidedBanner>
				{/if}
				{#if g.run.state !== 'stale'}
					<GuidedRunView run={g.run} />
				{:else}
					<div class="{ui.box} flex items-start gap-2.5 px-3 py-3 text-xs {ui.text}">
						{#if g.run.refKind === 'tag'}
							<Tag size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
						{:else}
							<GitBranch size={14} class="mt-0.5 shrink-0 text-[#81a1c1]" />
						{/if}
						<p>
							The plan for <span class="font-mono font-semibold"
								>{g.run.ref || 'the default branch'}</span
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
