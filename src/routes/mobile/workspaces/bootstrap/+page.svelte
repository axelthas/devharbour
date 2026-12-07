<script lang="ts">
	/**
	 * Dev Bootstrap: guided setup of a new workspace, the guided runs, commands from presets,
	 * the version and source ref, and updates. Without a tool, the page offers the install.
	 * The ref sheet is the same as on a repository page: search, branches and tags.
	 * Update runs the provider update command, so the page has no separate pull.
	 * Every run opens its own terminal and continues on the host if the phone leaves.
	 * Preset editing stays on the desktop dashboard.
	 */
	import {
		Ban,
		Check,
		Download,
		FolderPlus,
		GitBranch,
		Loader2,
		Package,
		Play,
		RefreshCw,
		Tag,
		TriangleAlert
	} from 'lucide-svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { errorMessage, RequestError, requestJson } from '$lib/requests';
	import { useMobileDashboard } from '$lib/mobile/dashboard.svelte';
	import { runStateLabel, type GuidedStatus } from '$lib/guidedBootstrap';
	import type {
		BootstrapPreset,
		BootstrapProvider,
		BootstrapToolInfo,
		RepoRefsResponse
	} from '$lib/types';
	import MBanner from '$lib/components/mobile/MBanner.svelte';
	import MChip from '$lib/components/mobile/MChip.svelte';
	import MConfirm from '$lib/components/mobile/MConfirm.svelte';
	import MGroup from '$lib/components/mobile/MGroup.svelte';
	import MInstallBootstrapSheet from '$lib/components/mobile/MInstallBootstrapSheet.svelte';
	import MNavBar from '$lib/components/mobile/MNavBar.svelte';
	import MRow from '$lib/components/mobile/MRow.svelte';
	import MNewWorkspaceSheet from '$lib/components/mobile/MNewWorkspaceSheet.svelte';
	import MSearch from '$lib/components/mobile/MSearch.svelte';
	import MSheet from '$lib/components/mobile/MSheet.svelte';

	const dashboard = useMobileDashboard();
	let info = $state<BootstrapToolInfo | null>(null);
	let provider = $state<BootstrapProvider | null>(null);
	let presets = $state<BootstrapPreset[]>([]);
	/** Guided setup support of the installed tool, and the guided runs. */
	let guided = $state<GuidedStatus | null>(null);
	let installOpen = $state(false);
	const guidedHref = resolve('/mobile/workspaces/bootstrap/guided');
	const GUIDED_POLL_MS = 3000;
	let loading = $state(true);
	let error = $state('');
	let busy = $state<'checkout' | null>(null);
	let sheet = $state<'ref' | 'force' | null>(null);
	/** The preset whose form is open in the New workspace sheet. */
	let preset = $state<BootstrapPreset | null>(null);

	// Branches and tags for the ref sheet, read when it opens.
	let refs = $state<{ branches: string[]; tags: string[] } | null>(null);
	let refsError = $state('');
	let refQuery = $state('');
	let pendingRef = $state<{ branch?: string; tag?: string } | null>(null);
	const REF_LIMIT = 60;
	const filteredRefs = $derived.by(() => {
		const needle = refQuery.trim().toLowerCase();
		const match = (name: string) => !needle || name.toLowerCase().includes(needle);
		return {
			tags: (refs?.tags ?? []).filter(match).slice(0, REF_LIMIT),
			branches: (refs?.branches ?? []).filter(match).slice(0, REF_LIMIT)
		};
	});
	const currentRef = $derived(info?.currentBranch ?? info?.currentTag);

	async function load() {
		loading = true;
		error = '';
		try {
			const [nextInfo, providers, nextPresets] = await Promise.all([
				requestJson<BootstrapToolInfo>('/api/bootstrap'),
				requestJson<BootstrapProvider[]>('/api/bootstrap/providers'),
				requestJson<BootstrapPreset[]>('/api/presets')
			]);
			info = nextInfo;
			provider = providers[0] ?? null;
			presets = nextPresets;
			await loadGuided();
		} catch (cause) {
			error = errorMessage(cause);
		} finally {
			loading = false;
		}
	}
	$effect(() => {
		void load();
	});

	/** Read guided setup support and the guided runs. A failure hides both. */
	async function loadGuided() {
		try {
			guided = await requestJson<GuidedStatus>('/api/bootstrap/guided');
		} catch {
			guided = null;
		}
	}

	// Follow the guided runs while one is running.
	$effect(() => {
		if (!guided?.runs.some((run) => run.state === 'running')) return;
		const timer = setInterval(() => void loadGuided(), GUIDED_POLL_MS);
		return () => clearInterval(timer);
	});

	/** Open the ref sheet and read the branches and tags of the bootstrap checkout. */
	async function openRefs() {
		sheet = 'ref';
		refs = null;
		refsError = '';
		refQuery = '';
		try {
			const data = await requestJson<RepoRefsResponse>('/api/bootstrap/branches');
			refs = { branches: data.branches, tags: data.tags ?? [] };
		} catch (cause) {
			refsError = errorMessage(cause);
		}
	}

	/** Check out a branch or tag; a dirty tree asks before a forced checkout. */
	async function checkout(ref: { branch?: string; tag?: string }, force = false) {
		const current =
			(ref.branch && ref.branch === info?.currentBranch) ||
			(ref.tag && !info?.currentBranch && ref.tag === info?.currentTag);
		if (current) {
			sheet = null;
			return;
		}
		busy = 'checkout';
		try {
			await requestJson('/api/bootstrap/checkout', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...ref, force })
			});
			sheet = null;
			pendingRef = null;
			dashboard.toast(`Checked out ${ref.branch ?? ref.tag}`);
			await load();
		} catch (cause) {
			if (!force && cause instanceof RequestError && cause.status === 409) {
				pendingRef = ref;
				sheet = 'force';
				return;
			}
			error = errorMessage(cause);
			sheet = null;
		} finally {
			busy = null;
		}
	}

	/** The update runs in its own terminal, as on the desktop. */
	function update() {
		if (!provider) return;
		const id = dashboard.openTerminal({
			name: `Update ${provider.name}`,
			command: provider.commands.update,
			kind: 'bootstrap'
		});
		void goto(resolve('/mobile/terminals/[id]', { id: id }));
	}
</script>

<MNavBar back={{ href: resolve('/mobile/workspaces'), label: 'Workspaces' }} />

<div class="px-5 pb-5">
	<div class="flex items-center gap-2 text-[15px] text-m-dim">
		<Package size={16} />Dev Bootstrap
	</div>
	{#if info?.installed}
		<div class="flex flex-wrap items-baseline gap-2">
			<h2 class="font-mono text-[30px] font-bold">{info.version ?? 'unknown'}</h2>
			{#if currentRef}<MChip tone="border-m-brain/50 text-m-brain">{currentRef}</MChip>{/if}
			{#if guided?.available}
				<MChip tone="border-m-run/50 text-m-run">API v{guided.catalog?.schema_version}</MChip>
			{:else if guided && guided.reason !== 'not_installed'}
				<MChip tone="border-m-warn/50 text-m-warn">no API</MChip>
			{/if}
		</div>
	{:else if loading}
		<p role="status" class="mt-2 text-[16px] text-m-dim">Reading the installation…</p>
	{:else}
		<h2 class="text-[26px] font-bold">Not installed</h2>
	{/if}
</div>

{#if error}
	<MBanner
		icon={TriangleAlert}
		tone="bg-m-stop/15 text-m-stop"
		title="Bootstrap status unavailable"
		detail={error}
		action="Retry"
		onAction={() => void load()}
	/>
{/if}

{#if info?.installed}
	{#if guided && !guided.available && guided.reason !== 'not_installed'}
		<MBanner
			icon={TriangleAlert}
			tone="bg-m-warn/15 text-m-warn"
			title={guided.reason === 'error'
				? 'Guided setup is not available'
				: 'Guided setup needs a newer Dev Bootstrap'}
			detail={guided.message}
			action={provider && guided.reason !== 'error' ? 'Update' : undefined}
			onAction={update}
			testid="guided-unavailable"
		/>
	{/if}
	<MGroup title="New workspace">
		<MRow
			title="Guided setup"
			subtitle="Solution, version, projects and features"
			tone="bg-m-frost/15 text-m-frost"
			href={guidedHref}
			disabled={!guided?.available}
			chevron
			testid="guided-new"
		>
			{#snippet icon()}<FolderPlus size={18} />{/snippet}
		</MRow>
	</MGroup>
	{#if guided?.runs.length}
		<MGroup title="Guided runs" footer="A run continues on the host when the phone leaves.">
			{#each guided.runs as run (run.id)}
				<MRow
					title={run.folder}
					mono
					subtitle="{run.solutionName} · {runStateLabel(run)}"
					tone={run.state === 'running'
						? 'bg-m-frost/15 text-m-frost'
						: run.state === 'finished'
							? 'bg-m-run/15 text-m-run'
							: run.state === 'failed'
								? 'bg-m-stop/15 text-m-stop'
								: 'bg-m-warn/15 text-m-warn'}
					href="{guidedHref}?run={encodeURIComponent(run.id)}"
					chevron
					testid="guided-run"
				>
					{#snippet icon()}
						{#if run.state === 'running'}
							<Loader2 size={17} class="animate-spin" />
						{:else if run.state === 'finished'}
							<Check size={17} />
						{:else if run.state === 'cancelled'}
							<Ban size={17} />
						{:else}
							<TriangleAlert size={17} />
						{/if}
					{/snippet}
				</MRow>
			{/each}
		</MGroup>
	{/if}
{:else if info && !loading}
	<MGroup footer="Dev Bootstrap creates workspaces from a solution.">
		<MRow
			title="Install Dev Bootstrap"
			subtitle="Checks the host, then runs the installer in a terminal"
			tone="bg-m-frost/15 text-m-frost"
			onclick={() => (installOpen = true)}
			chevron
			testid="install-open"
		>
			{#snippet icon()}<Download size={18} />{/snippet}
		</MRow>
	</MGroup>
{/if}

{#if presets.length}
	<MGroup
		title="Run a command"
		footer="Each run opens its own terminal. Edit presets on the desktop dashboard."
	>
		{#each presets as item (item.id)}
			<MRow
				title={item.name}
				subtitle={item.command}
				onclick={() => (preset = item)}
				chevron
				testid="bootstrap-preset"
			>
				{#snippet icon()}<Play size={17} />{/snippet}
			</MRow>
		{/each}
	</MGroup>
{:else if !loading}
	<p class="px-8 py-6 text-center text-[15px] text-m-dim">
		No presets. Add them on the desktop dashboard.
	</p>
{/if}

{#if info?.installed}
	<MGroup title="Source" footer={info.repoPath}>
		<MRow
			title={info.currentBranch || !info.currentTag ? 'Branch' : 'Tag'}
			subtitle={currentRef ?? 'Detached'}
			onclick={() => void openRefs()}
			disabled={busy !== null}
			testid="bootstrap-ref"
		>
			{#snippet icon()}<GitBranch size={18} />{/snippet}
			{#snippet trailing()}{#if busy === 'checkout'}<Loader2
						size={18}
						class="animate-spin text-m-frost"
					/>{:else}<span class="shrink-0 text-[16px] text-m-frost">Change</span>{/if}{/snippet}
		</MRow>
		{#if provider}
			<MRow
				title={`Update ${provider.name}`}
				subtitle="Runs the installer in a terminal"
				tone="bg-m-brain/15 text-m-brain"
				onclick={update}
				chevron
			>
				{#snippet icon()}<RefreshCw size={18} />{/snippet}
			</MRow>
		{/if}
	</MGroup>
{/if}

<MSheet
	open={sheet === 'ref'}
	title="Check out · Dev Bootstrap"
	onClose={() => (sheet = null)}
	testid="bootstrap-ref-sheet"
>
	<MSearch bind:value={refQuery} placeholder="Search branches and tags" />
	{#if refsError}
		<p role="alert" class="mx-5 mb-4 text-[15px] text-m-stop">{refsError}</p>
	{:else if !refs}
		<p role="status" class="py-6 text-center text-[15px] text-m-dim">Reading branches and tags…</p>
	{:else}
		{#if filteredRefs.branches.length}
			<MGroup title="Branches">
				{#each filteredRefs.branches as branch (branch)}
					<MRow
						title={branch}
						mono
						tone="bg-transparent text-m-glacier"
						onclick={() => void checkout({ branch })}
						disabled={busy !== null}
					>
						{#snippet icon()}<GitBranch size={16} />{/snippet}
						{#snippet trailing()}{#if branch === info?.currentBranch}<Check
									size={20}
									class="shrink-0 text-m-frost"
								/>{/if}{/snippet}
					</MRow>
				{/each}
			</MGroup>
		{/if}
		{#if filteredRefs.tags.length}
			<MGroup
				title="Tags"
				footer={refs.tags.length > REF_LIMIT ? 'Search to find older tags.' : undefined}
			>
				{#each filteredRefs.tags as tag (tag)}
					<MRow
						title={tag}
						mono
						tone="bg-transparent text-m-run"
						onclick={() => void checkout({ tag })}
						disabled={busy !== null}
					>
						{#snippet icon()}<Tag size={16} />{/snippet}
						{#snippet trailing()}{#if !info?.currentBranch && tag === info?.currentTag}<Check
									size={20}
									class="shrink-0 text-m-frost"
								/>{/if}{/snippet}
					</MRow>
				{/each}
			</MGroup>
		{/if}
		{#if !filteredRefs.branches.length && !filteredRefs.tags.length}
			<p class="py-6 text-center text-[15px] text-m-dim">Nothing matches.</p>
		{/if}
	{/if}
</MSheet>

<MSheet open={sheet === 'force'} title="Uncommitted changes" onClose={() => (sheet = null)}>
	<MConfirm
		title="The working tree has uncommitted changes"
		body={`A forced checkout of ${pendingRef?.branch ?? pendingRef?.tag ?? ''} can discard them.`}
		action="Force checkout"
		tone="warn"
		busy={busy === 'checkout'}
		onConfirm={() => pendingRef && void checkout(pendingRef, true)}
		onCancel={() => (sheet = null)}
	/>
</MSheet>

<MNewWorkspaceSheet
	open={preset !== null}
	onClose={() => (preset = null)}
	{presets}
	initial={preset}
/>

<MInstallBootstrapSheet open={installOpen} onClose={() => (installOpen = false)} />
