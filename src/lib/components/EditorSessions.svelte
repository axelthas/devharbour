<script lang="ts">
	/**
	 * "Where editors run": one lane per editor session with its route from the browser
	 * to code-server, its runtime source, its state and its Stop control.
	 */
	import { Box, ChevronDown, Code, Container, Files, Square } from 'lucide-svelte';
	import type { EditorSession } from '$lib/editorTypes';

	interface Props {
		sessions: EditorSession[];
		version: string;
		/** Session IDs that have a loaded frame in this browser tab. */
		loaded: string[];
		onShow: (session: EditorSession) => void;
		onStop: (session: EditorSession) => void;
	}
	let { sessions, version, loaded, onShow, onStop }: Props = $props();

	const OPEN_KEY = 'devharbour-editor-sessions-open';
	let open = $state(true);
	let openLoaded = false;
	let now = $state(Date.now());
	$effect(() => {
		const value = open;
		if (!openLoaded) {
			openLoaded = true;
			open = localStorage.getItem(OPEN_KEY) !== 'false';
			return;
		}
		localStorage.setItem(OPEN_KEY, String(value));
	});
	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(timer);
	});

	/** State text of one session. The idle countdown is an estimate of code-server's own timer. */
	function stateText(session: EditorSession): string {
		if (session.state === 'starting')
			return session.steps.find((step) => step.state === 'active')?.text ?? 'Starting';
		if (session.state === 'failed') return 'Did not start';
		if (session.clients > 0 || !session.idleSince) return 'In use';
		const left = Math.max(0, session.idleSince + session.idleMinutes * 60_000 - now);
		const minutes = Math.floor(left / 60_000);
		const seconds = String(Math.floor((left % 60_000) / 1000)).padStart(2, '0');
		return `Idle · stops in about ${minutes}:${seconds}`;
	}
</script>

<section
	aria-label="Where editors run"
	class="shrink-0 border-t border-[#d8dee9] bg-[#e5e9f0] text-sm dark:border-[#434c5e] dark:bg-[#3b4252]"
>
	<button
		type="button"
		class="flex h-9 w-full items-center gap-2 px-3 text-left hover:bg-[#81a1c1]/15"
		aria-expanded={open}
		onclick={() => (open = !open)}
	>
		<ChevronDown size={15} class="transition-transform {open ? '' : '-rotate-90'}" />
		<span class="font-semibold">Where editors run</span>
		<span class="rounded bg-[#eceff4] px-1.5 text-xs tabular-nums dark:bg-[#2e3440]"
			>{sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}</span
		>
		<span class="ml-auto hidden text-xs opacity-70 md:inline">code-server {version}</span>
	</button>
	{#if open}
		<ul class="max-h-48 divide-y divide-[#d8dee9] overflow-auto dark:divide-[#434c5e]">
			{#each sessions as session (session.id)}
				<li class="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
					<span class="flex min-w-0 items-center gap-2">
						{#if session.kind === 'workspace'}<Files size={16} class="shrink-0 text-[#5e81ac]" />
						{:else if session.kind === 'devcontainer'}<Box
								size={16}
								class="shrink-0 text-[#5e81ac]"
							/>
						{:else}<Container size={16} class="shrink-0 text-[#8fbcbb]" />{/if}
						<span class="truncate font-semibold">{session.title}</span>
					</span>
					<span class="min-w-0 truncate text-xs opacity-80">
						Browser → DevHarbour (your sign-in) → docker exec → code-server in
						<span class="font-mono">{session.containerName}</span>
						{#if session.user}as <span class="font-mono">{session.user}</span>{/if}
					</span>
					{#if session.state === 'running'}<span
							class="rounded border border-[#4c566a]/40 px-1.5 text-xs"
							title={session.runtime === 'mounted'
								? 'The runtime comes from the read-only editor volume'
								: 'DevHarbour copied the runtime into this container'}
							>{session.runtime} runtime</span
						>{/if}
					<span class="ml-auto flex shrink-0 items-center gap-2">
						<span
							class="text-xs tabular-nums {session.state === 'failed'
								? 'text-[#bf616a]'
								: 'opacity-80'}">{stateText(session)}</span
						>
						<button
							type="button"
							class="flex items-center gap-1 rounded-lg border border-[#4c566a]/40 px-2 py-1 text-xs hover:bg-[#81a1c1]/20"
							aria-label={`Show the editor of ${session.title}`}
							onclick={() => onShow(session)}
							><Code size={13} />{loaded.includes(session.id) ? 'Show' : 'Open'}</button
						>
						<button
							type="button"
							class="flex items-center gap-1 rounded-lg border border-[#4c566a]/40 px-2 py-1 text-xs text-[#bf616a] hover:bg-[#bf616a]/15"
							aria-label={`Stop the editor of ${session.title}`}
							title="Stop code-server in this container"
							onclick={() => onStop(session)}><Square size={12} />Stop</button
						>
					</span>
				</li>
			{/each}
		</ul>
	{/if}
</section>
