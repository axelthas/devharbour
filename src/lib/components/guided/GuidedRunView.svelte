<script lang="ts">
	/**
	 * Progress of one guided run: the phases from the plan with their state, the project
	 * clone progress, and the tail of the Dev Bootstrap output. The output follows new
	 * lines while the operator is at the bottom.
	 */
	import { Ban, Check, Download, Loader, Terminal, X } from 'lucide-svelte';
	import { phaseLabel, type GuidedRunSnapshot } from '$lib/guidedBootstrap';

	interface Props {
		run: GuidedRunSnapshot;
	}

	let { run }: Props = $props();

	let log = $state<HTMLPreElement>();
	let follow = true;

	type PhaseState = 'done' | 'now' | 'bad' | 'cut' | 'todo';

	/** State of one phase from the events. */
	function phaseState(phase: string): PhaseState {
		if (run.phasesDone.includes(phase)) return 'done';
		if (run.state === 'finished') return 'done';
		if (phase !== run.phase) return 'todo';
		if (run.state === 'running') return 'now';
		if (run.state === 'cancelled') return 'cut';
		return 'bad';
	}

	const cloning = $derived(run.phase === 'clone_projects' && run.project ? run.project : null);
	const stepText = $derived(
		run.phase
			? `Phase ${Math.max(1, run.phases.indexOf(run.phase) + 1)} of ${run.phases.length}`
			: ''
	);

	function onScroll() {
		if (!log) return;
		follow = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
	}

	// Keep the newest output visible unless the operator scrolled up.
	$effect(() => {
		void run.log;
		if (log && follow) log.scrollTop = log.scrollHeight;
	});
</script>

<div class="grid min-h-0 flex-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
	<div
		class="self-start rounded-lg border border-[#d8dee9] bg-white dark:border-[#4c566a] dark:bg-[#3b4252]"
	>
		<div
			class="flex items-center border-b border-[#d8dee9] px-3 py-2 text-[11px] font-semibold tracking-wide text-[#4c566a] uppercase dark:border-[#4c566a] dark:text-[#d8dee9]/70"
		>
			Progress
			<span class="ml-auto font-normal normal-case">{stepText}</span>
		</div>
		<ol class="py-1" aria-label="Phases">
			{#each run.phases as phase, i (phase)}
				{@const state = phaseState(phase)}
				<li class="px-3 py-1.5" data-state={state}>
					<div
						class="flex items-center gap-2 text-xs {state === 'todo'
							? 'text-[#4c566a]/70 dark:text-[#d8dee9]/40'
							: state === 'bad'
								? 'font-semibold text-[#bf616a]'
								: state === 'now' || state === 'cut'
									? 'font-semibold text-[#2e3440] dark:text-[#eceff4]'
									: 'text-[#2e3440] dark:text-[#d8dee9]'}"
					>
						<span
							class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold {state ===
							'done'
								? 'bg-[#a3be8c]/25 text-[#4f7a35] dark:text-[#a3be8c]'
								: state === 'now'
									? 'bg-[#88c0d0]/25 text-[#5e81ac] dark:text-[#88c0d0]'
									: state === 'bad'
										? 'bg-[#bf616a]/20 text-[#bf616a]'
										: state === 'cut'
											? 'bg-[#ebcb8b]/25 text-[#a07e2c] dark:text-[#ebcb8b]'
											: 'bg-[#e5e9f0] dark:bg-[#434c5e]'}"
						>
							{#if state === 'done'}<Check size={11} />{:else if state === 'now'}<Loader
									size={11}
									class="animate-spin"
								/>{:else if state === 'bad'}<X size={11} />{:else if state === 'cut'}<Ban
									size={11}
								/>{:else}{i + 1}{/if}
						</span>
						<span class="min-w-0 flex-1 truncate">{phaseLabel(phase)}</span>
						{#if phase === 'clone_projects' && run.project && state !== 'todo' && state !== 'done'}
							<span class="shrink-0 text-[10px] font-normal tabular-nums">
								{state === 'now' ? '' : state === 'cut' ? 'stopped at ' : 'failed at '}{run.project
									.index} of {run.project.total}
							</span>
						{/if}
					</div>
					{#if state === 'now' && cloning}
						<div class="mt-1.5 pl-7">
							<div
								class="h-1.5 overflow-hidden rounded-full bg-[#e5e9f0] dark:bg-[#434c5e]"
								role="progressbar"
								aria-valuemin={0}
								aria-valuemax={cloning.total}
								aria-valuenow={cloning.index}
							>
								<div
									class="h-full rounded-full bg-[#88c0d0] transition-[width] duration-500"
									style="width: {Math.round(
										((cloning.index - 1) / Math.max(1, cloning.total)) * 100
									)}%"
								></div>
							</div>
							<p
								class="mt-1 flex items-center gap-1 truncate text-[11px] text-[#4c566a] dark:text-[#d8dee9]/60"
							>
								<Download size={11} class="shrink-0" />Cloning
								<code class="font-mono">{cloning.name}</code>
							</p>
						</div>
					{/if}
				</li>
			{/each}
		</ol>
	</div>

	<div class="flex min-h-0 min-w-0 flex-col gap-1.5">
		<p class="flex items-center gap-1.5 text-[11px] text-[#4c566a] dark:text-[#d8dee9]/60">
			<Terminal size={12} />Dev Bootstrap output
		</p>
		<pre
			bind:this={log}
			onscroll={onScroll}
			role="log"
			aria-label="Dev Bootstrap output"
			class="min-h-48 flex-1 overflow-auto rounded-lg border border-[#4c566a] bg-[#2e3440] p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[#d8dee9]">{run.log ||
				'Waiting for output…'}</pre>
	</div>
</div>
