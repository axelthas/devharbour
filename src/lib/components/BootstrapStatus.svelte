<script lang="ts">
	/**
	 * Dev Bootstrap strip of Local Workspaces: version, the Git ref menu of the bootstrap
	 * checkout, guided setup support, New workspace, Run command, Update and refresh.
	 * Update runs the provider update command in a terminal, so the strip has no Pull.
	 * Guided runs show as chips that open their dialog again. Without a tool, the strip
	 * offers Install Dev Bootstrap.
	 */
	import { onDestroy } from 'svelte';
	import {
		errorMessage,
		latestRequest,
		requestJson,
		RequestError as RequestFailure
	} from '$lib/requests';
	import RequestError from './RequestError.svelte';
	import {
		Ban,
		Check,
		CircleAlert,
		Download,
		FolderPlus,
		Loader,
		RefreshCw,
		RotateCcw,
		Settings,
		SquareTerminal,
		X
	} from 'lucide-svelte';
	import { generateId } from '$lib/index';
	import { BOOTSTRAP_REF_API, type RefTarget } from '$lib/gitRefs';
	import type { BootstrapToolInfo, BootstrapProvider } from '$lib/types';
	import { runStateLabel, type GuidedStatus } from '$lib/guidedBootstrap';
	import GuidedBootstrap from './GuidedBootstrap.svelte';
	import InstallBootstrapDialog from './InstallBootstrapDialog.svelte';
	import GitRefMenu from './GitRefMenu.svelte';
	import TerminalTab from './TerminalTab.svelte';

	interface Props {
		onBootstrap?: () => void;
		/** Hide the not-installed strip, for example while the first-workspace panel shows. */
		hideInstallHint?: boolean;
		/** Called when the install state of the tool is known or changes. */
		onStatus?: (installed: boolean) => void;
	}

	let { onBootstrap, hideInstallHint = false, onStatus }: Props = $props();

	/** Open the install dialog from the parent. */
	export function openInstall() {
		installOpen = true;
	}

	$effect(() => {
		if (info && !loading) onStatus?.(Boolean(info.installed));
	});

	let info = $state<BootstrapToolInfo | null>(null);
	let provider = $state<BootstrapProvider | null>(null);
	let loading = $state(true);
	let refMenuOpen = $state(false);
	let guided = $state<GuidedStatus | null>(null);
	/** The open guided dialog: a new setup, or one existing run. */
	let guidedDialog = $state<{ runId?: string } | null>(null);
	let installOpen = $state(false);
	const guidedReads = latestRequest();
	let checkingOut = $state(false);
	let updating = $state(false);
	let updateSessionId = $state<string | null>(null);
	let updateTerminalVisible = $state(false);
	let updateFailed = $state(false);
	let versionHighlight = $state(false);
	let previousVersion = $state<string | null>(null);
	let statusError = $state('');
	let checkoutError = $state('');
	const statusReads = latestRequest();
	let statusRevision = 0;
	let disposed = false;
	onDestroy(() => {
		disposed = true;
		statusReads.cancel();
		guidedReads.cancel();
	});

	$effect(() => {
		fetchBootstrapInfo();
		void fetchGuided();
	});

	/** Read guided setup support (`catalog`) and the guided runs. A failure hides both. */
	async function fetchGuided() {
		try {
			await guidedReads.run(
				(signal) => requestJson<GuidedStatus>('/api/bootstrap/guided', { signal }),
				(data) => (guided = data)
			);
		} catch {
			if (!disposed) guided = null;
		}
	}

	function refreshAll() {
		void fetchBootstrapInfo();
		void fetchGuided();
	}

	// Follow running guided runs while their dialog is closed.
	$effect(() => {
		if (guidedDialog || !guided?.runs.some((r) => r.state === 'running')) return;
		const timer = setInterval(() => void fetchGuided(), 3000);
		return () => clearInterval(timer);
	});

	const guidedReady = $derived(!!guided?.available && !!guided.catalog);
	const guidedHint = $derived(
		guided?.available
			? 'Create a workspace from a solution with guided setup'
			: (guided?.message ?? 'Reading Dev Bootstrap…')
	);

	// Watch for version changes and trigger highlight
	$effect(() => {
		if (info?.version && previousVersion !== null && info.version !== previousVersion) {
			versionHighlight = true;
			setTimeout(() => (versionHighlight = false), 2000);
		}
		if (info?.version) {
			previousVersion = info.version;
		}
	});

	async function fetchBootstrapInfo() {
		const revision = ++statusRevision;
		loading = true;
		try {
			await statusReads.run(
				(signal) =>
					Promise.all([
						requestJson<BootstrapToolInfo>('/api/bootstrap', { signal }),
						requestJson<BootstrapProvider[]>('/api/bootstrap/providers', { signal })
					]),
				([nextInfo, providers]) => {
					info = nextInfo;
					provider = providers[0] ?? null;
					statusError = '';
				}
			);
		} catch (cause) {
			if (!disposed) statusError = `Bootstrap status unavailable. ${errorMessage(cause)}`;
		} finally {
			if (!disposed && revision === statusRevision) loading = false;
		}
	}

	/** True when the target is the branch or tag that is checked out now. */
	function isCurrent(target: RefTarget): boolean {
		if ('branch' in target) return target.branch === info?.currentBranch;
		if ('tag' in target) return !info?.currentBranch && target.tag === info?.currentTag;
		return false;
	}

	/**
	 * Check out a local branch, a remote branch or a tag from the Git ref menu.
	 * A dirty working tree asks before a forced checkout, as in the repository rows.
	 */
	async function checkoutRef(target: RefTarget) {
		if (!info || checkingOut) return;
		if (isCurrent(target)) {
			refMenuOpen = false;
			return;
		}
		checkingOut = true;
		checkoutError = '';
		const checkout = (force = false) =>
			requestJson('/api/bootstrap/checkout', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...target, force })
			});
		try {
			try {
				await checkout();
			} catch (cause) {
				if (!(cause instanceof RequestFailure) || cause.status !== 409) throw cause;
				if (!confirm('Working tree has uncommitted changes. Force checkout anyway?')) return;
				await checkout(true);
			}
			if (!disposed) await fetchBootstrapInfo();
		} catch (cause) {
			if (!disposed) checkoutError = errorMessage(cause);
		} finally {
			if (!disposed) {
				checkingOut = false;
				refMenuOpen = false;
			}
		}
	}

	function updateBootstrap() {
		if (!provider || updating) return;
		updating = true;
		updateFailed = false;
		updateSessionId = generateId();
		updateTerminalVisible = true;
	}

	function onUpdateExit(exitCode: number) {
		// Failed output stays in the mounted viewer until dismissal or retry.
		updating = false;
		if (exitCode === 0) {
			updateTerminalVisible = false;
			updateSessionId = null;
			refreshAll();
		} else {
			updateFailed = true;
		}
	}

	function dismissUpdateTerminal() {
		updateTerminalVisible = false;
		updateSessionId = null;
		updateFailed = false;
	}
</script>

{#if loading && !info}<p role="status" class="text-xs">Loading bootstrap status...</p>{/if}
<RequestError message={statusError} onRetry={() => void fetchBootstrapInfo()} />
<RequestError message={checkoutError} />
{#if info?.installed}
	<div
		class="rounded-xl border border-[#d8dee9] bg-white px-4 py-3 shadow-sm dark:border-[#4c566a] dark:bg-[#3b4252]"
	>
		<div class="flex flex-wrap items-center gap-x-5 gap-y-2">
			<!-- Bootstrap label -->
			<div class="flex items-center gap-1.5">
				<Settings size={14} class="text-[#b48ead]" />
				<span class="text-xs font-bold text-[#2e3440] dark:text-[#eceff4]">Bootstrap</span>
				{#if provider}
					<span class="text-[10px] font-medium text-[#4c566a] dark:text-[#d8dee9]/50"
						>({provider.name})</span
					>
				{/if}
			</div>

			<!-- Version -->
			{#if info.version}
				<div
					class="flex items-center gap-1.5 rounded px-1.5 py-0.5 transition-all duration-500 {versionHighlight
						? 'bg-[#a3be8c]/20 ring-1 ring-[#a3be8c]/50'
						: ''}"
				>
					<span class="text-[11px] text-[#4c566a] dark:text-[#d8dee9]/60">v</span>
					<span class="font-mono text-xs font-semibold text-[#2e3440] dark:text-[#eceff4]"
						>{info.version}</span
					>
				</div>
			{/if}

			<!-- Branch or tag: the same Git ref menu as the repository rows, without Pull -->
			{#if info.currentBranch || info.currentTag}
				<GitRefMenu
					api={BOOTSTRAP_REF_API}
					currentBranch={info.currentBranch}
					currentTag={info.currentTag}
					open={refMenuOpen}
					{checkingOut}
					onToggle={() => (refMenuOpen = !refMenuOpen)}
					onClose={() => (refMenuOpen = false)}
					onCheckout={(target) => void checkoutRef(target)}
				/>
			{/if}

			<!-- Guided setup support of the installed tool -->
			{#if guided?.available}
				<span
					class="flex items-center gap-1 rounded bg-[#a3be8c]/15 px-1.5 py-0.5 text-[11px] font-medium text-[#4f7a35] dark:text-[#a3be8c]"
					title="devbootstrap api catalog answered with schema {guided.catalog?.schema_version}"
					data-testid="guided-api"
				>
					<Check size={11} />Guided setup · API v{guided.catalog?.schema_version}
				</span>
			{:else if guided && guided.reason !== 'not_installed'}
				<span
					class="flex items-center gap-1 rounded bg-[#ebcb8b]/20 px-1.5 py-0.5 text-[11px] font-medium text-[#a07e2c] dark:text-[#ebcb8b]"
					title={guided.message}
					data-testid="guided-api"
				>
					<CircleAlert size={11} />No guided setup
				</span>
			{/if}

			<!-- Guided runs: running, or ended and not dismissed -->
			{#each guided?.runs ?? [] as run (run.id)}
				<button
					type="button"
					onclick={() => (guidedDialog = { runId: run.id })}
					disabled={!guided?.catalog}
					data-testid="guided-run"
					class="flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium transition-colors hover:brightness-95 {run.state ===
					'running'
						? 'border-[#88c0d0]/50 bg-[#88c0d0]/15 text-[#5e81ac] dark:text-[#88c0d0]'
						: run.state === 'finished'
							? 'border-[#a3be8c]/50 bg-[#a3be8c]/15 text-[#4f7a35] dark:text-[#a3be8c]'
							: run.state === 'failed'
								? 'border-[#bf616a]/40 bg-[#bf616a]/10 text-[#bf616a]'
								: 'border-[#ebcb8b]/50 bg-[#ebcb8b]/15 text-[#a07e2c] dark:text-[#ebcb8b]'}"
					title="Open the guided run of {run.folder}"
				>
					{#if run.state === 'running'}<Loader
							size={11}
							class="animate-spin"
						/>{:else if run.state === 'finished'}<Check
							size={11}
						/>{:else if run.state === 'failed'}<X size={11} />{:else}<Ban size={11} />{/if}
					<span class="max-w-[180px] truncate font-mono">{run.folder}</span>
					<span class="opacity-80">· {runStateLabel(run)}</span>
				</button>
			{/each}

			<!-- Action buttons -->
			<div class="ml-auto flex items-center gap-2">
				<button
					onclick={() => (guidedDialog = {})}
					disabled={!guidedReady}
					title={guidedHint}
					data-testid="guided-new"
					class="flex items-center gap-1.5 rounded-lg bg-[#88c0d0] px-3 py-1.5 text-xs font-semibold text-[#2e3440] transition-colors hover:bg-[#81a1c1] disabled:cursor-not-allowed disabled:opacity-50"
					type="button"
				>
					<FolderPlus size={12} />
					New workspace
				</button>
				{#if onBootstrap}
					<button
						onclick={onBootstrap}
						title="Run a preset or a custom bootstrap command in a terminal"
						class="flex items-center gap-1.5 rounded-lg border border-[#d8dee9] bg-[#e5e9f0] px-2.5 py-1.5 text-xs font-medium text-[#5e81ac] transition-colors hover:bg-[#d8dee9] dark:border-[#4c566a] dark:bg-[#434c5e] dark:text-[#88c0d0] dark:hover:bg-[#4c566a]"
						type="button"
					>
						<SquareTerminal size={12} />
						Run command
					</button>
				{/if}
				<button
					onclick={updateBootstrap}
					disabled={updating}
					class="flex items-center gap-1.5 rounded-lg border border-[#b48ead]/30 bg-[#b48ead]/15 px-2.5 py-1.5 text-xs font-medium text-[#b48ead] transition-colors hover:bg-[#b48ead]/25 disabled:opacity-50"
					type="button"
				>
					{#if updating}
						<Loader size={12} class="animate-spin" />
					{:else}
						<RotateCcw size={12} />
					{/if}
					Update
				</button>
				<button
					onclick={refreshAll}
					class="rounded p-1.5 text-[#4c566a] transition-colors hover:bg-[#e5e9f0] hover:text-[#2e3440] dark:text-[#d8dee9]/60 dark:hover:bg-[#4c566a] dark:hover:text-[#eceff4]"
					type="button"
					aria-label="Refresh bootstrap info"
				>
					<RefreshCw size={13} />
				</button>
			</div>
		</div>

		{#if updateTerminalVisible && updateSessionId && provider}
			<div class="mt-2 overflow-hidden rounded border border-[#4c566a] bg-[#2e3440]">
				<div class="flex items-center justify-between border-b border-[#4c566a] px-3 py-1">
					<span class="text-[10px] font-medium text-[#d8dee9]/60">Update Bootstrap</span>
					{#if updateFailed}
						<span class="text-[10px] font-medium text-[#bf616a]">Failed</span>
					{/if}
					{#if !updating}
						<button
							onclick={dismissUpdateTerminal}
							class="text-[10px] text-[#d8dee9]/40 transition-colors hover:text-[#d8dee9]"
							type="button"
						>
							Dismiss
						</button>
					{/if}
				</div>
				{#key updateSessionId}
					<div class="h-40">
						<TerminalTab
							sessionId={updateSessionId}
							command={provider.commands.update}
							kind="bootstrap"
							active={true}
							onExit={onUpdateExit}
						/>
					</div>
				{/key}
			</div>
		{/if}
	</div>
{:else if !loading && !statusError && !info?.installed && !hideInstallHint}
	<div
		class="rounded-xl border border-dashed border-[#d8dee9] bg-[#eceff4]/50 px-4 py-3 dark:border-[#4c566a] dark:bg-[#2e3440]/50"
	>
		<div class="flex flex-wrap items-center gap-3">
			<Settings size={14} class="text-[#4c566a] dark:text-[#d8dee9]/40" />
			<span class="text-xs text-[#4c566a] dark:text-[#d8dee9]/60">No bootstrap tool installed</span>
			<span class="text-[11px] text-[#4c566a]/80 dark:text-[#d8dee9]/40">
				Install Dev Bootstrap to create workspaces from a solution.
			</span>
			<div class="ml-auto flex items-center gap-2">
				{#if onBootstrap}
					<button
						onclick={onBootstrap}
						class="flex items-center gap-1.5 rounded-lg border border-[#d8dee9] bg-[#e5e9f0] px-2.5 py-1.5 text-xs font-medium text-[#5e81ac] transition-colors hover:bg-[#d8dee9] dark:border-[#4c566a] dark:bg-[#434c5e] dark:text-[#88c0d0] dark:hover:bg-[#4c566a]"
						type="button"
					>
						<SquareTerminal size={12} />
						Run command
					</button>
				{/if}
				<button
					onclick={() => (installOpen = true)}
					data-testid="install-open"
					class="flex items-center gap-1.5 rounded-lg bg-[#88c0d0] px-3 py-1.5 text-xs font-semibold text-[#2e3440] transition-colors hover:bg-[#81a1c1]"
					type="button"
				>
					<Download size={12} />
					Install Dev Bootstrap
				</button>
			</div>
		</div>
	</div>
{/if}

{#if guidedDialog && guided?.catalog}
	<GuidedBootstrap
		catalog={guided.catalog}
		workspaceRoot={guided.workspaceRoot}
		runId={guidedDialog.runId}
		onClose={() => {
			guidedDialog = null;
			void fetchGuided();
		}}
		onChanged={() => void fetchGuided()}
	/>
{/if}

{#if installOpen}
	<InstallBootstrapDialog onClose={() => (installOpen = false)} onInstalled={refreshAll} />
{/if}
