<script lang="ts">
	/**
	 * Install Dev Bootstrap from the phone. The sheet shows what the installer needs, starts
	 * the bundled installer in a terminal session and opens that terminal. The installer never
	 * prompts: Git access must work with the forwarded SSH agent.
	 */
	import {
		Check,
		Download,
		GitBranch,
		Loader2,
		Lock,
		Package,
		TriangleAlert,
		X
	} from 'lucide-svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { errorMessage, requestJson } from '$lib/requests';
	import type { InstallPreflight } from '$lib/guidedBootstrap';
	import MBanner from './MBanner.svelte';
	import MButton from './MButton.svelte';
	import MGroup from './MGroup.svelte';
	import MRow from './MRow.svelte';
	import MSheet from './MSheet.svelte';

	interface Props {
		open: boolean;
		onClose: () => void;
	}
	let { open, onClose }: Props = $props();

	let preflight = $state<InstallPreflight | null>(null);
	let error = $state('');
	let starting = $state(false);
	const passed = $derived(preflight?.checks.filter((c) => c.ok).length ?? 0);

	async function load() {
		error = '';
		try {
			preflight = await requestJson<InstallPreflight>('/api/bootstrap/install');
		} catch (cause) {
			error = errorMessage(cause);
		}
	}

	// Run the checks each time the sheet opens.
	$effect(() => {
		if (open) void load();
	});

	/** Start the installer and open its terminal. The installer continues if the phone leaves. */
	async function install() {
		if (!preflight?.ready || starting) return;
		starting = true;
		error = '';
		try {
			const data = await requestJson<{ sessionId: string }>('/api/bootstrap/install', {
				method: 'POST'
			});
			onClose();
			await goto(resolve('/mobile/terminals/[id]', { id: data.sessionId }));
		} catch (cause) {
			error = errorMessage(cause);
		} finally {
			starting = false;
		}
	}
</script>

<MSheet
	{open}
	title="Install Dev Bootstrap"
	{onClose}
	closeDisabled={starting}
	testid="install-sheet"
>
	{#if error}
		<MBanner
			icon={TriangleAlert}
			tone="bg-m-stop/15 text-m-stop"
			title="The installer is not available"
			detail={error}
			action="Retry"
			onAction={() => void load()}
		/>
	{/if}
	{#if preflight}
		<MGroup
			title="Source"
			footer="The installer runs in a terminal. Update changes the version later."
		>
			<MRow title={preflight.repository} mono subtitle="Repository">
				{#snippet icon()}<Package size={17} />{/snippet}
			</MRow>
			<MRow title="Default branch" subtitle="Branch">
				{#snippet icon()}<GitBranch size={17} />{/snippet}
			</MRow>
			<MRow title={preflight.installPath} mono subtitle="Install location">
				{#snippet icon()}<Lock size={17} />{/snippet}
			</MRow>
		</MGroup>
		<MGroup
			title="Checks · {passed} of {preflight.checks.length} passed"
			footer="Dev Bootstrap never asks for a password or a host key. Install needs every check to pass."
		>
			{#each preflight.checks as check (check.id)}
				<MRow
					title={check.label}
					subtitle={check.detail}
					tone={check.ok ? 'bg-m-run/15 text-m-run' : 'bg-m-stop/15 text-m-stop'}
					testid="install-check"
				>
					{#snippet icon()}
						{#if check.ok}<Check size={17} />{:else}<X size={17} />{/if}
					{/snippet}
				</MRow>
			{/each}
		</MGroup>
		<div class="px-4">
			<MButton
				onclick={() => void install()}
				disabled={!preflight.ready || starting}
				testid="install-start"
			>
				{#if starting}<Loader2 size={18} class="animate-spin" />{:else}<Download size={18} />{/if}
				Install in a terminal
			</MButton>
		</div>
	{:else if !error}
		<p role="status" class="py-6 text-center text-[15px] text-m-dim">Running the checks…</p>
	{/if}
</MSheet>
