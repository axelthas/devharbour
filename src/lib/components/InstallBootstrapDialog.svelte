<script lang="ts">
	/**
	 * Install Dev Bootstrap from the Bootstrap strip. The dialog shows what the installer
	 * needs, runs the bundled installer in a terminal session, and reports the result.
	 * The installer never prompts: Git access must work with the forwarded SSH agent.
	 */
	import { onDestroy } from 'svelte';
	import {
		Check,
		CircleAlert,
		Clock,
		Download,
		GitBranch,
		Loader,
		Lock,
		ShieldCheck,
		Terminal,
		X
	} from 'lucide-svelte';
	import { errorMessage, requestJson } from '$lib/requests';
	import type { InstallPreflight } from '$lib/guidedBootstrap';
	import GuidedDialog from './guided/GuidedDialog.svelte';
	import GuidedBanner from './guided/GuidedBanner.svelte';
	import TerminalTab from './TerminalTab.svelte';
	import { ui } from './guided/styles';

	interface Props {
		onClose: () => void;
		/** The installer finished with exit code 0. */
		onInstalled: () => void;
	}

	let { onClose, onInstalled }: Props = $props();

	let preflight = $state<InstallPreflight | null>(null);
	let loadError = $state('');
	let starting = $state(false);
	let sessionId = $state<string | null>(null);
	let exitCode = $state<number | null>(null);
	let disposed = false;
	onDestroy(() => (disposed = true));

	async function load() {
		loadError = '';
		try {
			const data = await requestJson<InstallPreflight>('/api/bootstrap/install');
			if (!disposed) preflight = data;
		} catch (cause) {
			if (!disposed) loadError = errorMessage(cause);
		}
	}

	$effect(() => {
		void load();
	});

	async function install() {
		if (!preflight?.ready || starting) return;
		starting = true;
		loadError = '';
		try {
			const data = await requestJson<{ sessionId: string }>('/api/bootstrap/install', {
				method: 'POST'
			});
			sessionId = data.sessionId;
		} catch (cause) {
			loadError = errorMessage(cause);
		} finally {
			starting = false;
		}
	}

	function onExit(code: number) {
		exitCode = code;
		if (code === 0) onInstalled();
	}

	const passed = $derived(preflight?.checks.filter((c) => c.ok).length ?? 0);
	const running = $derived(!!sessionId && exitCode === null);
</script>

{#snippet info()}
	{#if running}
		<Loader size={12} class="animate-spin" />Installing…
	{:else if exitCode === null}
		<Clock size={12} />About 1 minute
	{/if}
{/snippet}

{#snippet actions()}
	{#if exitCode === 0}
		<button type="button" class={ui.primary} onclick={onClose}><Check size={12} />Done</button>
	{:else if exitCode !== null}
		<button type="button" class={ui.ghost} onclick={onClose}>Close</button>
	{:else if running}
		<button type="button" class={ui.secondary} onclick={onClose}>Continue in background</button>
	{:else}
		<button type="button" class={ui.ghost} onclick={onClose}>Cancel</button>
		<button
			type="button"
			class={ui.primary}
			disabled={!preflight?.ready || starting}
			onclick={install}
			data-testid="install-start"
		>
			{#if starting}<Loader size={12} class="animate-spin" />{:else}<Download size={12} />{/if}
			Install
		</button>
	{/if}
{/snippet}

<GuidedDialog
	title="Install Dev Bootstrap"
	subtitle="Runs in the DevHarbour container as the dashboard user"
	icon={Download}
	{onClose}
	{info}
	{actions}
>
	{#if sessionId}
		<div class="mb-3">
			{#if exitCode === 0}
				<GuidedBanner icon={Check} tone="ok" title="Dev Bootstrap is installed">
					The Bootstrap strip reads the tool again. New workspace is available when the tool has the
					machine interface.
				</GuidedBanner>
			{:else if exitCode !== null}
				<GuidedBanner icon={CircleAlert} tone="bad" title="The installer failed">
					Exit code {exitCode}. The output below has the reason.
				</GuidedBanner>
			{/if}
		</div>
		<div class="h-80 overflow-hidden rounded-lg border border-[#4c566a] bg-[#2e3440]">
			<TerminalTab {sessionId} attachOnly kind="bootstrap" active={true} fontSize={11} {onExit} />
		</div>
	{:else}
		{#if loadError}
			<div class="mb-3">
				<GuidedBanner icon={CircleAlert} tone="bad" title="The checks are not available">
					{loadError}
					<button type="button" class="ml-1 underline" onclick={load}>Retry</button>
				</GuidedBanner>
			</div>
		{/if}
		<div class="grid gap-3 md:grid-cols-2">
			<div class={ui.box}>
				<div class={ui.boxHead}>Source</div>
				<dl class="grid gap-3 px-3 py-3 text-xs">
					<div>
						<dt class={ui.label}>Repository</dt>
						<dd class={ui.control}>
							<span class="font-mono">dev-bootstrap</span>
							<span class="ml-auto text-[11px] {ui.dim}">gitlab.com · SSH</span>
						</dd>
					</div>
					<div>
						<dt class={ui.label}>Branch</dt>
						<dd class={ui.control}>
							<GitBranch size={14} /><span class="font-mono">default branch</span>
							<span class="ml-auto flex items-center gap-1 text-[11px] {ui.dim}"
								><Lock size={11} />fixed</span
							>
						</dd>
					</div>
					<div>
						<dt class={ui.label}>Install location</dt>
						<dd class={ui.control}>
							<span class="font-mono">{preflight?.installPath ?? '~/.devbootstrap'}</span>
							<span class="ml-auto flex items-center gap-1 text-[11px] {ui.dim}"
								><Lock size={11} />fixed</span
							>
						</dd>
					</div>
					<p class="flex items-center gap-1 text-[11px] {ui.dim}">
						<Terminal size={11} />Runs the bundled installer and
						<code class={ui.code}>install.sh</code> in a terminal. Update changes the version later.
					</p>
				</dl>
			</div>
			<div class={ui.box}>
				<div class={ui.boxHead}>
					Checks
					{#if preflight}<span class="ml-auto font-normal normal-case"
							>{passed} of {preflight.checks.length} passed</span
						>{/if}
				</div>
				{#if !preflight}
					<p role="status" class="px-3 py-3 text-xs {ui.dim}">Checking…</p>
				{:else}
					<ul class="grid gap-2 px-3 py-3 text-xs" data-testid="install-checks">
						{#each preflight.checks as check (check.id)}
							<li class="flex gap-2">
								{#if check.ok}
									<Check size={14} class="shrink-0 text-[#a3be8c]" />
								{:else}
									<X size={14} class="shrink-0 text-[#bf616a]" />
								{/if}
								<div class="min-w-0">
									<b class={ui.text}>{check.label}</b>
									<p class="truncate {check.ok ? ui.dim : 'text-[#bf616a]'}" title={check.detail}>
										{check.detail}
									</p>
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</div>
		<div class="mt-3">
			<GuidedBanner icon={ShieldCheck} tone="info" title="No prompts during install or bootstrap">
				Dev Bootstrap never asks for a password or a host key. Git access must work with the SSH
				agent, and the GitLab host key must be trusted. Install needs every check to pass.
			</GuidedBanner>
		</div>
	{/if}
</GuidedDialog>
