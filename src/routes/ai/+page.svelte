<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import AiViewerHeader from '$lib/components/AiViewerHeader.svelte';
	import TerminalTab from '$lib/components/TerminalTab.svelte';
	import { OPENCODE_TUI_ENGINE } from '$lib/terminalView';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let terminalId = $state('');
	let message = $state('');
	let busy = $state(false);
	let dark = $state(true);
	const label = $derived(data.viewer.tool === 'opencode' ? 'OpenCode TUI' : 'OpenChamber');

	onMount(() => {
		dark = localStorage.getItem('devcontainer-dashboard-theme') !== 'light';
		const syncTheme = (event: StorageEvent) => {
			if (event.key === 'devcontainer-dashboard-theme') dark = event.newValue !== 'light';
		};
		window.addEventListener('storage', syncTheme);
		const controller = new AbortController();
		void openViewer(controller.signal);
		return () => {
			controller.abort();
			window.removeEventListener('storage', syncTheme);
		};
	});

	/** Open a directory-only window; reloads reattach to the same live PTY, not a new conversation. */
	async function openViewer(signal?: AbortSignal) {
		if (busy) return;
		busy = true;
		message = '';
		try {
			const response = await fetch('/api/ai/open', {
				method: 'POST',
				signal,
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...data.viewer, path: data.path })
			});
			if (!response.ok)
				throw new Error(
					response.status === 401
						? 'Sign in to the dashboard, then reload this window.'
						: 'Cannot open AI. Check the DevHarbour logs.'
				);
			const result: { path: string; terminalId?: string } = await response.json();
			if (signal?.aborted) return;
			if (data.viewer.tool === 'opencode' && result.terminalId) terminalId = result.terminalId;
			else if (data.viewer.tool === 'openchamber' && result.path) {
				const query = new URLSearchParams({
					local: 'openchamber',
					directory: result.path,
					label: 'OpenChamber',
					project: data.path.split('/').pop() ?? '',
					container: 'Dashboard',
					path: data.path
				});
				// A normal browser navigation avoids router-initialization races.
				window.location.replace(resolve(`/service?${query}`));
			} else throw new Error('Invalid AI launch response.');
		} catch (error) {
			if (!signal?.aborted) message = error instanceof Error ? error.message : 'Cannot open AI.';
		} finally {
			if (!signal?.aborted) busy = false;
		}
	}
</script>

<svelte:head>
	<title>{label} | {data.path}</title>
</svelte:head>

<div class:dark>
	<main
		class="flex h-dvh flex-col bg-[#eceff4] text-[#2e3440] dark:bg-[#2e3440] dark:text-[#eceff4]"
	>
		<AiViewerHeader path={data.path} {label} {dark} />
		{#if terminalId}
			<div class="min-h-0 flex-1 bg-[#2e3440] p-2">
				<TerminalTab
					sessionId={terminalId}
					engine={OPENCODE_TUI_ENGINE}
					active={true}
					focusOnActivate={true}
				/>
			</div>
		{:else}
			<section
				class="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
				aria-live="polite"
			>
				<p>{busy ? 'Opening AI service...' : 'AI service window'}</p>
				{#if message}
					<p role="alert" class="max-w-xl text-[#bf616a]">{message}</p>
					<button
						type="button"
						disabled={busy}
						onclick={() => openViewer()}
						class="rounded border border-[#81a1c1] px-4 py-2">Retry connection</button
					>
				{/if}
			</section>
		{/if}
	</main>
</div>
