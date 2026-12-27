<script lang="ts">
	/**
	 * Live view of the Brain browser for the operator: the page as Brain sees it, with the drawn
	 * pointer, about four frames per second. Stop revokes the browser grant, which closes the
	 * browser and ends its sign-in at once.
	 */
	import { Eye, EyeOff, Maximize2, Square } from 'lucide-svelte';
	import { resolve } from '$app/paths';
	import type { BrainAccess } from '$lib/brainAccess.svelte';
	import { errorMessage } from '$lib/requests';

	interface Props {
		access: BrainAccess;
	}

	let { access }: Props = $props();
	const grant = $derived((access.status?.grants ?? []).find((item) => item.kind === 'browser'));
	let watching = $state(true);
	/** Changes the stream URL so a retry opens a new stream. */
	let attempt = $state(0);
	let streamFailed = $state(false);
	let stopping = $state(false);
	let failure = $state('');
	const source = $derived(`/api/brain/browser/live?view=${grant?.id ?? ''}-${attempt}`);

	/** Revoke the browser grant; the live stream ends with it. */
	async function stop() {
		if (!grant) return;
		stopping = true;
		failure = '';
		try {
			await access.revoke(grant.id);
		} catch (cause) {
			failure = errorMessage(cause);
		} finally {
			stopping = false;
		}
	}

	/** Open a new stream after the previous one ended. */
	function retry() {
		streamFailed = false;
		attempt += 1;
	}
</script>

{#if grant}
	<section
		class="mb-4 rounded-lg border border-[#d8dee9] bg-white p-3 text-xs dark:border-[#4c566a] dark:bg-[#3b4252]"
		aria-label="Brain browser live view"
	>
		<div class="mb-2 flex items-center gap-2">
			<span class="relative flex h-2 w-2" aria-hidden="true">
				<span
					class="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#bf616a] opacity-60 motion-reduce:animate-none"
				></span>
				<span class="relative inline-flex h-2 w-2 rounded-full bg-[#bf616a]"></span>
			</span>
			<h3 class="min-w-0 flex-1 truncate text-sm font-semibold">Brain's browser</h3>
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded-lg border border-[#d8dee9] px-2 py-1 font-medium transition-colors hover:bg-[#e5e9f0] focus-visible:outline-2 focus-visible:outline-[#88c0d0] dark:border-[#4c566a] dark:hover:bg-[#434c5e]"
				aria-pressed={watching}
				onclick={() => (watching = !watching)}
			>
				{#if watching}<EyeOff size={13} />Hide{:else}<Eye size={13} />Watch live{/if}
			</button>
			<a
				class="inline-flex items-center gap-1 rounded-lg border border-[#d8dee9] px-2 py-1 font-medium transition-colors hover:bg-[#e5e9f0] focus-visible:outline-2 focus-visible:outline-[#88c0d0] dark:border-[#4c566a] dark:hover:bg-[#434c5e]"
				href={resolve('/api/brain/browser/live')}
				target="_blank"
				rel="noopener"
				title="Open the live view in a new tab"><Maximize2 size={13} />Larger</a
			>
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded-lg bg-[#bf616a] px-2 py-1 font-medium text-white transition-colors hover:bg-[#a5545c] focus-visible:outline-2 focus-visible:outline-[#88c0d0] disabled:opacity-60"
				disabled={stopping}
				onclick={stop}
			>
				<Square size={12} />{stopping ? 'Stopping…' : 'Stop'}
			</button>
		</div>
		{#if watching}
			{#if streamFailed}
				<div
					class="flex aspect-[16/10] w-full flex-col items-center justify-center gap-2 rounded bg-[#e5e9f0] text-[#4c566a] dark:bg-[#2e3440] dark:text-[#d8dee9]"
				>
					The live view stopped.
					<button
						type="button"
						class="inline-flex items-center gap-1 rounded-lg border border-[#d8dee9] px-2 py-1 font-medium transition-colors hover:bg-[#e5e9f0] focus-visible:outline-2 focus-visible:outline-[#88c0d0] dark:border-[#4c566a] dark:hover:bg-[#434c5e]"
						onclick={retry}>Reconnect</button
					>
				</div>
			{:else}
				<img
					src={source}
					alt="Live view of the page that Brain sees and controls"
					class="aspect-[16/10] w-full rounded-md border border-[#d8dee9] bg-[#2e3440] object-contain dark:border-[#4c566a]"
					onerror={() => (streamFailed = true)}
				/>
			{/if}
		{/if}
		{#if failure}<p role="alert" class="mt-2 text-xs text-[#bf616a]">{failure}</p>{/if}
	</section>
{/if}
