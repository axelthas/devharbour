<script lang="ts">
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { BrainCircuit, ChevronRight } from 'lucide-svelte';
	import {
		buildActivity,
		GRANT_EVENT_TOOLS,
		grantEventText,
		isRunningStep
	} from '$lib/brainActivity';
	import type { BrainAuditEntry, BrainStatus } from '$lib/brainTypes';

	import BrainCommandStep from './BrainCommandStep.svelte';
	import { errorMessage } from '$lib/requests';

	let {
		status,
		onOpen,
		onStop,
		mobileLinks
	}: {
		status: BrainStatus;
		onOpen?: (executionId: string, commandId?: string) => void;
		onStop?: (executionId: string) => Promise<unknown>;
		mobileLinks?: boolean;
	} = $props();
	const folded = new SvelteSet<string>();
	const uid = $props.id();
	let grouping = $state<'session' | 'target'>('session');
	let filter = $state<'all' | 'running' | 'problems'>('all');
	const activity = $derived(buildActivity(status));
	const steps = $derived(
		new SvelteMap(
			activity.groups.flatMap(({ steps }) => steps.map((step) => [step.key, step] as const))
		)
	);
	const callStepKey = (entry: BrainAuditEntry) =>
		entry.commandId ? `${entry.executionId}:${entry.commandId}` : entry.executionId;
	const rows = $derived.by(() => {
		const entries = status.audit.filter(
			(entry) => entry.callId || GRANT_EVENT_TOOLS.has(entry.tool) || entry.outcome !== 'ok'
		);
		const linked = new Set(
			entries.filter((entry) => entry.tool === 'execute' && entry.outcome === 'ok').map(callStepKey)
		);
		const missing = activity.groups.flatMap((group) =>
			group.steps
				.filter((step) => !linked.has(step.key))
				.map(
					(step): BrainAuditEntry => ({
						callId: `retained:${step.key}`,
						tool: 'execute',
						outcome: 'ok',
						detail: '',
						at: step.startedAt,
						executionId: step.executionId,
						commandId: step.commandId,
						target: group.containerName,
						goal: step.goal
					})
				)
		);
		return [...entries, ...missing].sort((a, b) => b.at.localeCompare(a.at));
	});
	let stopping = $state('');
	let failure = $state('');
	async function stop(id: string) {
		if (!onStop || stopping) return;
		stopping = id;
		failure = '';
		try {
			await onStop(id);
		} catch (cause) {
			failure = errorMessage(cause);
		} finally {
			stopping = '';
		}
	}
	const groups = $derived.by(() => {
		const found = new SvelteMap<string, BrainAuditEntry[]>();
		for (const entry of rows) {
			const step = steps.get(callStepKey(entry) ?? '');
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
	{#if failure}<p role="alert" class="text-sm text-[#bf616a]">{failure}</p>{/if}
	{#each groups as [key, calls], index (key)}
		{@const foldKey = `${grouping}:${key}`}
		{@const open = !folded.has(foldKey)}
		{@const rowsId = `${uid}-rows-${index}`}
		{@const work = grouping === 'session' ? latestWork.get(key) : undefined}
		<section
			class="min-w-0 overflow-hidden rounded-xl border border-[#d8dee9] bg-white dark:border-[#4c566a] dark:bg-[#3b4252]"
		>
			<header class="grid gap-1 border-b border-[#d8dee9] px-4 py-3 dark:border-[#4c566a]">
				<h3 class="min-w-0 font-semibold">
					<button
						type="button"
						aria-expanded={open}
						aria-controls={rowsId}
						class="flex w-full min-w-0 items-start gap-2 rounded text-left [overflow-wrap:anywhere] hover:underline"
						onclick={() => {
							if (open) folded.add(foldKey);
							else folded.delete(foldKey);
						}}
					>
						<ChevronRight
							size={16}
							aria-hidden="true"
							class="mt-0.5 shrink-0 transition-transform {open ? 'rotate-90' : ''}"
						/>
						<BrainCircuit
							size={17}
							aria-hidden="true"
							class="mt-0.5 shrink-0 text-[#86587f] dark:text-[#d3afd3]"
						/>
						<span class="min-w-0 flex-1"
							>{grouping === 'target' ? key : (work?.agent ?? 'Unattributed activity')}</span
						>
						<span aria-hidden="true" class="shrink-0 text-xs font-normal tabular-nums"
							>{calls.length}</span
						>
					</button>
				</h3>
				{#if grouping === 'session'}
					{#if work}<p class="text-xs [overflow-wrap:anywhere] text-[#4c566a] dark:text-[#d8dee9]">
							{work.sessionName ?? 'No chat name reported'} · Self-reported
						</p>{/if}
					<p class="text-sm [overflow-wrap:anywhere]">
						<strong>Overall goal:</strong>
						{work?.goal ?? 'Not reported'}
					</p>
					{#if open && work && currentGoal(work.id)}<p
							class="text-sm [overflow-wrap:anywhere] text-[#4c566a] dark:text-[#d8dee9]"
						>
							Latest step: {currentGoal(work.id)}
						</p>{/if}
				{/if}
			</header>
			<ol id={rowsId} hidden={!open} class="divide-y divide-[#e5e9f0] dark:divide-[#4c566a]">
				{#if open}
					{#each calls as call, index (call.callId ?? `legacy:${index}`)}
						{@const step = steps.get(callStepKey(call) ?? '')}
						{@const event =
							!call.callId && GRANT_EVENT_TOOLS.has(call.tool) ? grantEventText(call) : undefined}
						{#if call.tool === 'execute' && call.outcome === 'ok' && step}
							<BrainCommandStep
								{step}
								onOpenTerminal={onOpen}
								{mobileLinks}
								onStop={onStop ? stop : undefined}
								working={Boolean(stopping)}
								context={grouping === 'session'
									? call.target
									: (call.work?.agent ?? 'Agent not reported')}
							/>
						{:else}
							<li
								class="min-w-0 px-4 py-2.5"
								data-brain-event={event ? call.tool : undefined}
								data-testid={event ? 'brain-event' : undefined}
							>
								<div class="flex items-start justify-between gap-3">
									<p class="min-w-0 text-sm [overflow-wrap:anywhere]">
										{event?.title ?? call.goal ?? 'No call goal reported'}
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
									{:else}<span>{event?.detail ?? call.result ?? 'OK'}</span>{/if}
								</div>
								{#if grouping === 'target' && call.work}<p
										class="mt-1 text-xs [overflow-wrap:anywhere]"
									>
										{call.work.sessionName ?? 'No chat name'} · Goal: {call.work.goal}
									</p>{/if}
							</li>
						{/if}
					{/each}
				{/if}
			</ol>
		</section>
	{:else}
		<p class="px-3 py-4 text-center text-sm">
			{filter === 'all' ? 'No tool calls yet.' : 'No matching tool calls.'}
		</p>
	{/each}
</section>
