<script lang="ts">
	/** One target-scoped, read-only observation shared by the two sandbox views. */
	import { composeQuery, type ComposeSelection } from '$lib/composeCommands';
	import { latestRequest, requestJson } from '$lib/requests';
	import {
		choiceLabel,
		type ChoiceActionView,
		type ChoiceObservation
	} from '$lib/stackKinds/types';

	interface Props {
		action: ChoiceActionView;
		project: string;
		request?: { repoPath: string; instance?: string } & ComposeSelection;
		refresh: number;
	}
	let { action, project, request, refresh }: Props = $props();
	const reads = latestRequest();
	let result = $state<ChoiceObservation | null>(null);
	let loading = $state(false);
	let unavailable = $state(false);
	let manualRefresh = $state(0);
	const url = $derived.by(() => {
		if (!request) return '';
		const query = composeQuery(request.repoPath, request);
		const instance = request.instance ? `&instance=${encodeURIComponent(request.instance)}` : '';
		return `/api/compose/observation?${query}&project=${encodeURIComponent(project)}&action=${encodeURIComponent(action.id)}${instance}`;
	});

	/** Replace only the observation that belongs to this request. */
	async function load(path: string) {
		result = null;
		unavailable = false;
		loading = Boolean(path);
		if (!path) return;
		try {
			await reads.run(
				(signal) => requestJson<ChoiceObservation>(path, { signal }),
				(value) => {
					result = value;
					loading = false;
				}
			);
		} catch {
			unavailable = true;
			loading = false;
		}
	}

	$effect(() => {
		void refresh;
		void manualRefresh;
		void load(url);
		return () => reads.cancel();
	});
</script>

<div class="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 text-xs">
	<span aria-live="polite">
		Current {action.label.toLowerCase()}:
		{#if !url || unavailable}
			Unavailable
		{:else if loading}
			Checking…
		{:else if result?.status === 'mixed'}
			Mixed
		{:else if result?.option}
			{choiceLabel(action, result.option)}
			{#if result.status === 'incomplete'}
				· {result.verified}/{result.hosts.length} verified
			{/if}
		{:else}
			Unknown
		{/if}
	</span>
	{#if url}
		<button
			type="button"
			class="rounded border border-[#d8dee9] px-2 py-0.5 disabled:opacity-50 dark:border-[#4c566a]"
			disabled={loading}
			onclick={() => manualRefresh++}>Refresh {action.label.toLowerCase()}</button
		>
	{/if}
	{#if result?.hosts.length}
		<details class="basis-full">
			<summary class="cursor-pointer">Host observations</summary>
			<ul class="list-disc pl-5">
				{#each result.hosts as host (`${host.service}:${host.container ?? ''}`)}
					<li>
						{host.container ?? host.service}:
						{host.status === 'observed' ? choiceLabel(action, host.option) : host.status}
					</li>
				{/each}
			</ul>
		</details>
	{/if}
</div>
