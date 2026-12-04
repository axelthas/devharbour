<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidate } from '$app/navigation';
	import LogViewer from '$lib/components/LogViewer.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let filter = $state('all');
	let log = $state<{ id: string; target: string }>();
	const visible = $derived(data.runs.filter((run) => filter === 'all' || run.status === filter));

	onMount(() => {
		const timer = setInterval(() => void invalidate('devharbour:activity').catch(() => {}), 5000);
		return () => clearInterval(timer);
	});
</script>

<section class="h-full overflow-auto p-4" aria-label="Activity runs">
	<div class="mx-auto max-w-4xl space-y-4">
		<label class="flex items-center gap-2 text-sm"
			>Show
			<select
				class="rounded-lg border-[#81a1c1]/50 bg-transparent py-1.5 text-sm"
				bind:value={filter}
			>
				<option value="all">All runs</option><option value="running">Running</option><option
					value="failed">Failed</option
				>
			</select>
		</label>
		{#if visible.length}
			<ul class="divide-y divide-[#81a1c1]/25 rounded-lg border border-[#81a1c1]/30">
				{#each visible as run (run.id)}
					<li class="flex flex-wrap items-center gap-3 p-3 text-sm">
						<div class="min-w-0 flex-1">
							<p class="font-semibold">{run.label}</p>
							<p class="break-words opacity-80">{run.target}</p>
						</div>
						<time class="opacity-80" datetime={run.startedAt}
							>{run.startedAt.slice(0, 16).replace('T', ' ')} UTC</time
						>
						<span class="rounded-full bg-[#81a1c1]/20 px-2 py-1"
							>{run.status === 'success'
								? 'Succeeded'
								: run.status === 'running'
									? 'Running'
									: 'Failed'}</span
						>
						{#if run.hasLog}<button
								class="rounded-lg border border-[#81a1c1]/50 px-2 py-1 font-medium"
								type="button"
								onclick={() => (log = run)}>View log</button
							>{/if}
					</li>
				{/each}
			</ul>
		{:else}<p class="text-sm opacity-80">No matching runs.</p>{/if}
	</div>
</section>

{#if log}<LogViewer logId={log.id} title={log.target} onClose={() => (log = undefined)} />{/if}
