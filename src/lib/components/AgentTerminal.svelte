<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Bot } from 'lucide-svelte';
	import { errorMessage, requestJson } from '$lib/requests';
	import RequestError from './RequestError.svelte';
	import TerminalTab from './TerminalTab.svelte';
	import { OPENCODE_TUI_ENGINE } from '$lib/terminalView';

	let { workspaceRoot, visible }: { workspaceRoot: string; visible: boolean } = $props();
	let terminalId = $state('');
	let failure = $state('');
	let busy = $state(false);
	let launch = '';
	let pending: AbortController | undefined;
	onDestroy(() => pending?.abort());

	/** Reuse the same launch identity on retry so a lost response cannot fork a second PTY. */
	async function start() {
		if (busy) return;
		busy = true;
		failure = '';
		launch ||= `dha-${crypto.randomUUID()}`;
		const controller = (pending = new AbortController());
		try {
			const result = await requestJson<{ terminalId?: string }>('/api/ai/open', {
				method: 'POST',
				signal: controller.signal,
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ launch, path: workspaceRoot, tool: 'opencode' })
			});
			if (!result.terminalId) throw new Error('OpenCode did not return a terminal.');
			if (!controller.signal.aborted) terminalId = result.terminalId;
		} catch (cause) {
			if (!controller.signal.aborted) failure = errorMessage(cause);
		} finally {
			if (!controller.signal.aborted) busy = false;
		}
	}

	/** Explicit exit frees the view and lets the operator start a fresh shell. */
	function ended() {
		terminalId = '';
		launch = '';
	}
</script>

{#if terminalId}
	<div class="h-full bg-[#2e3440] p-2" data-agent-terminal>
		{#key terminalId}
			<TerminalTab
				sessionId={terminalId}
				attachOnly
				engine={OPENCODE_TUI_ENGINE}
				active={visible}
				{visible}
				focusOnActivate={true}
				onExit={ended}
			/>
		{/key}
	</div>
{:else}
	<section class="grid h-full place-items-center p-6" aria-label="OpenCode">
		<div class="w-full max-w-md space-y-3">
			<Bot size={28} class="text-[#5e81ac] dark:text-[#b48ead]" />
			<h2 class="text-xl font-semibold">OpenCode TUI</h2>
			<p class="text-sm opacity-80">
				OpenCode has DevHarbour MCP by default. MCP commands require a container grant. OpenCode's
				own tools also have this instance's local filesystem and Docker access.
			</p>
			<button
				type="button"
				disabled={busy}
				class="rounded-lg bg-[#88c0d0] px-3 py-2 text-sm font-semibold text-[#2e3440] disabled:opacity-60"
				onclick={start}>{busy ? 'Opening OpenCode…' : 'Open OpenCode'}</button
			>
			<RequestError message={failure} source="OpenCode" />
		</div>
	</section>
{/if}
