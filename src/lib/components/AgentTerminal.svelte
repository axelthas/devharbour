<!--
	The OpenCode TUI attached to one Agent session (`opencode --session`), in its scratch folder.
	Each session keeps its own TUI while the app runs, so switching back does not start another.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { SquareTerminal } from 'lucide-svelte';
	import { errorMessage, requestJson } from '$lib/requests';
	import RequestError from './RequestError.svelte';
	import TerminalTab from './TerminalTab.svelte';
	import { OPENCODE_TUI_ENGINE } from '$lib/terminalView';

	let { session, visible }: { session: string | null; visible: boolean } = $props();
	/** Session ID to terminal ID, and session ID to launch identity for safe retries. */
	const terminals = new SvelteMap<string, string>();
	const launches = new SvelteMap<string, string>();
	let failure = $state('');
	let busy = $state(false);
	let pending: AbortController | undefined;
	onDestroy(() => pending?.abort());
	const terminalId = $derived(session ? terminals.get(session) : undefined);

	/** Open the TUI on this session. A retry reuses the launch identity, so it never forks a PTY. */
	async function start() {
		if (busy || !session) return;
		const id = session;
		busy = true;
		failure = '';
		if (!launches.has(id)) launches.set(id, `dha-${crypto.randomUUID()}`);
		const controller = (pending = new AbortController());
		try {
			const result = await requestJson<{ terminalId?: string }>('/api/ai/open', {
				method: 'POST',
				signal: controller.signal,
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ launch: launches.get(id), session: id, tool: 'opencode' })
			});
			if (!result.terminalId) throw new Error('OpenCode did not return a terminal.');
			if (!controller.signal.aborted) terminals.set(id, result.terminalId);
		} catch (cause) {
			if (!controller.signal.aborted) failure = errorMessage(cause);
		} finally {
			if (!controller.signal.aborted) busy = false;
		}
	}
	/** An exit frees the view; the next open starts a new TUI on the same session. */
	function ended(id: string) {
		terminals.delete(id);
		launches.delete(id);
	}
</script>

{#if session && terminalId}
	<div class="h-full bg-[#2e3440] p-2" data-agent-terminal>
		{#key terminalId}
			<TerminalTab
				sessionId={terminalId}
				attachOnly
				engine={OPENCODE_TUI_ENGINE}
				active={visible}
				{visible}
				focusOnActivate={true}
				onExit={() => ended(session)}
			/>
		{/key}
	</div>
{:else}
	<section class="grid h-full place-items-center p-6" aria-label="OpenCode TUI">
		<div class="w-full max-w-md space-y-3">
			<SquareTerminal size={28} class="text-[#b48ead]" />
			<h2 class="text-xl font-semibold">OpenCode TUI</h2>
			{#if session}
				<p class="text-sm opacity-80">
					Open this session in the OpenCode TUI. Chat and TUI show the same conversation.
				</p>
				<button
					type="button"
					disabled={busy}
					class="rounded-lg bg-[#88c0d0] px-3 py-2 text-sm font-semibold text-[#2e3440] disabled:opacity-60"
					onclick={start}>{busy ? 'Opening the TUI…' : 'Open in TUI'}</button
				>
			{:else}
				<p class="text-sm opacity-80">
					Send a first message in Chat, or pick a session from the list. The TUI then opens that
					session.
				</p>
			{/if}
			<RequestError message={failure} source="OpenCode" />
		</div>
	</section>
{/if}
