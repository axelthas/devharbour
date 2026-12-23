<script lang="ts">
	import { resolve } from '$app/paths';
	import { SvelteMap } from 'svelte/reactivity';
	import { BrainCircuit, ChevronDown } from 'lucide-svelte';
	import { buildActivity, isRunningStep, stepResult } from '$lib/brainActivity';
	import type { BrainAuditEntry, BrainStatus } from '$lib/brainTypes';

	let {
		status,
		onOpen,
		mobileLinks
	}: {
		status: BrainStatus;
		onOpen?: (executionId: string, commandId?: string) => void;
		mobileLinks?: boolean;
	} = $props();
	let grouping = $state<'session' | 'target'>('session');
	let filter = $state<'all' | 'running' | 'problems'>('all');
	const steps = $derived(
		new SvelteMap(
			buildActivity(status).groups.flatMap(({ steps }) =>
				steps.map((step) => [step.key, step] as const)
			)
		)
	);
	const groups = $derived.by(() => {
		const found = new SvelteMap<string, BrainAuditEntry[]>();
		for (const entry of status.audit) {
			if (!entry.callId) continue;
			const step = entry.executionId
				? steps.get(entry.commandId ? `${entry.executionId}:${entry.commandId}` : entry.executionId)
				: undefined;
			if (filter === 'running' && !(entry.tool === 'execute' && step && isRunningStep(step)))
				continue;
			if (
				filter === 'problems' &&
				entry.outcome === 'ok' &&
				!(
					entry.tool === 'execute' &&
					step &&
					(step.status === 'failed' || (step.exitCode ?? 0) !== 0)
				)
			)
				continue;
			const key =
				grouping === 'session' ? (entry.work?.id ?? 'unreported') : (entry.target ?? 'No target');
			const rows = found.get(key);
			if (rows) rows.push(entry);
			else found.set(key, [entry]);
		}
		return [...found];
	});
	const latestWork = $derived.by(() => {
		const sessions = new SvelteMap<string, NonNullable<BrainAuditEntry['work']>>();
		for (const entry of status.audit) {
			if (entry.work && !sessions.has(entry.work.id)) sessions.set(entry.work.id, entry.work);
		}
		return sessions;
	});
	const currentGoal = (id: string) =>
		status.audit.find(
			(entry) => entry.work?.id === id && entry.tool !== 'set_session' && entry.goal
		)?.goal;
	const time = (at: string) =>
		new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
</script>

<section
	aria-label="Tool activity"
	class="grid min-w-0 gap-3 pb-4 text-[#2e3440] dark:text-[#eceff4]"
>
	<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
		<div
			role="group"
			aria-label="Group tool activity"
			class="flex gap-1 rounded-lg border border-[#d8dee9] p-0.5 dark:border-[#4c566a]"
		>
			{#each [['session', 'By session'], ['target', 'By target']] as [value, label] (value)}
				<button
					type="button"
					class="rounded-md px-3 py-1 text-sm aria-pressed:bg-[#e5e9f0] dark:aria-pressed:bg-[#434c5e]"
					aria-pressed={grouping === value}
					onclick={() => (grouping = value === 'session' ? 'session' : 'target')}>{label}</button
				>
			{/each}
		</div>
		<div role="group" aria-label="Filter tool activity" class="flex gap-1">
			{#each ['all', 'running', 'problems'] as value (value)}
				<button
					type="button"
					class="rounded-md px-2 py-1 text-sm capitalize aria-pressed:underline"
					aria-pressed={filter === value}
					onclick={() => (filter = value === 'running' || value === 'problems' ? value : 'all')}
					>{value}</button
				>
			{/each}
		</div>
	</div>
	{#each groups as [key, calls] (key)}
		{@const work = grouping === 'session' ? latestWork.get(key) : undefined}
		<section
			class="min-w-0 overflow-hidden rounded-xl border border-[#d8dee9] bg-white dark:border-[#4c566a] dark:bg-[#3b4252]"
		>
			<header class="grid gap-1 border-b border-[#d8dee9] px-4 py-3 dark:border-[#4c566a]">
				<h3 class="flex min-w-0 items-start gap-2 font-semibold [overflow-wrap:anywhere]">
					<BrainCircuit
						size={17}
						class="mt-0.5 shrink-0 text-[#86587f] dark:text-[#d3afd3]"
					/>{grouping === 'target' ? key : (work?.agent ?? 'Unattributed activity')}
				</h3>
				{#if grouping === 'session'}
					{#if work}<p class="text-xs [overflow-wrap:anywhere] text-[#4c566a] dark:text-[#d8dee9]">
							{work.sessionName ?? 'No chat name reported'} · Self-reported
						</p>{/if}
					<p class="text-sm [overflow-wrap:anywhere]">
						<strong>Overall goal:</strong>
						{work?.goal ?? 'Not reported'}
					</p>
					{#if work && currentGoal(work.id)}<p
							class="text-sm [overflow-wrap:anywhere] text-[#4c566a] dark:text-[#d8dee9]"
						>
							Latest step: {currentGoal(work.id)}
						</p>{/if}
				{/if}
			</header>
			<ol class="divide-y divide-[#e5e9f0] dark:divide-[#4c566a]">
				{#each calls as call (call.callId)}
					{@const step = call.executionId
						? steps.get(call.commandId ? `${call.executionId}:${call.commandId}` : call.executionId)
						: undefined}
					<li class="min-w-0 px-4 py-2.5">
						<div class="flex items-start justify-between gap-3">
							<p class="min-w-0 text-sm [overflow-wrap:anywhere]">
								{call.goal ?? 'No call goal reported'}
							</p>
							<time
								datetime={call.at}
								class="shrink-0 font-mono text-xs text-[#4c566a] dark:text-[#d8dee9]"
								>{time(call.at)}</time
							>
						</div>
						<div
							class="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-[#4c566a] dark:text-[#d8dee9]"
						>
							<code class="[overflow-wrap:anywhere] text-[#5e81ac] dark:text-[#88c0d0]"
								>{call.tool}</code
							>
							{#if grouping === 'session' && call.target}<span class="[overflow-wrap:anywhere]"
									>{call.target}</span
								>{/if}
							{#if grouping === 'target'}<span class="[overflow-wrap:anywhere]"
									>{call.work?.agent ?? 'Agent not reported'}</span
								>{/if}
							{#if call.outcome !== 'ok'}<strong class="text-[#a43b46] dark:text-[#f0a8b0]"
									>{call.outcome === 'denied' ? 'Refused' : 'Failed'}{call.result
										? `: ${call.result}`
										: ''}</strong
								>
							{:else}<span
									>{call.tool === 'execute' && step
										? stepResult(step)
										: (call.result ?? 'OK')}</span
								>{/if}
						</div>
						{#if grouping === 'target' && call.work}<p
								class="mt-1 text-xs [overflow-wrap:anywhere]"
							>
								{call.work.sessionName ?? 'No chat name'} · Goal: {call.work.goal}
							</p>{/if}
						{#if call.tool === 'execute' && call.executionId && step}
							{@const id = call.executionId}
							{#if mobileLinks}
								<a
									href="{resolve('/mobile/brain/[id]', { id })}{call.commandId
										? `?command=${encodeURIComponent(call.commandId)}`
										: ''}"
									class="mt-1 inline-flex rounded px-1 py-1 text-sm text-[#5e81ac] hover:underline dark:text-[#88c0d0]"
									>Open command</a
								>
							{:else if onOpen}
								<button
									type="button"
									class="mt-1 inline-flex items-center gap-1 rounded px-1 py-1 text-sm text-[#5e81ac] hover:underline dark:text-[#88c0d0]"
									onclick={() => onOpen?.(id, call.commandId)}
									><ChevronDown size={14} aria-hidden="true" />Open command</button
								>
							{/if}
						{/if}
					</li>
				{/each}
			</ol>
		</section>
	{:else}
		<p class="px-3 py-4 text-center text-sm">
			{filter === 'all' ? 'No tool calls yet.' : 'No matching tool calls.'}
		</p>
	{/each}
</section>
