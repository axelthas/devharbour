<script lang="ts">
	/**
	 * One choice action as a segmented switch. For an observable action, the option that the hosts
	 * report is highlighted; coverage problems appear as one chip that opens per-host details.
	 */
	import { Loader2, RefreshCw, TriangleAlert } from 'lucide-svelte';
	import { composeQuery, type ComposeSelection } from '$lib/composeCommands';
	import { latestRequest, requestJson } from '$lib/requests';
	import {
		choiceLabel,
		type ChoiceActionView,
		type ChoiceHost,
		type ChoiceObservation
	} from '$lib/stackKinds/types';

	interface Props {
		action: ChoiceActionView;
		/** Expected Compose project of the observation */
		project: string;
		/** Selection of the target; without it the action has no verified source */
		request?: { repoPath: string; instance?: string } & ComposeSelection;
		disabled: boolean;
		/** Option whose request is in flight */
		busyOption?: string | null;
		/** Option that waits for a second click to confirm */
		confirmOption?: string | null;
		/** Increment to read the observation again */
		refresh: number;
		size?: 'sm' | 'md';
		onChoose: (option: string) => void;
	}
	let {
		action,
		project,
		request,
		disabled,
		busyOption = null,
		confirmOption = null,
		refresh,
		size = 'md',
		onChoose
	}: Props = $props();

	const reads = latestRequest();
	let result = $state<ChoiceObservation | null>(null);
	let loading = $state(false);
	let unavailable = $state(false);
	let manualRefresh = $state(0);
	let showHosts = $state(false);
	/** URL of the observation in `result`; a new target never shows the old highlight. */
	let resultUrl = '';

	const url = $derived.by(() => {
		if (!action.observable || !request) return '';
		const query = composeQuery(request.repoPath, request);
		const instance = request.instance ? `&instance=${encodeURIComponent(request.instance)}` : '';
		return `/api/compose/observation?${query}&project=${encodeURIComponent(project)}&action=${encodeURIComponent(action.id)}${instance}`;
	});

	/** Read the observation; a refresh of the same target keeps the highlight until it answers. */
	async function load(path: string) {
		if (path !== resultUrl) {
			result = null;
			showHosts = false;
		}
		unavailable = false;
		loading = Boolean(path);
		if (!path) return;
		try {
			await reads.run(
				(signal) => requestJson<ChoiceObservation>(path, { signal }),
				(value) => {
					result = value;
					resultUrl = path;
					loading = false;
				}
			);
		} catch {
			result = null;
			resultUrl = '';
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

	/** Hosts that report each option, for mixed highlights. */
	const counts = $derived.by(() => {
		const map: Record<string, number> = {};
		for (const host of result?.hosts ?? [])
			if (host.status === 'observed') map[host.option] = (map[host.option] ?? 0) + 1;
		return map;
	});
	/** The highlighted option: only when every observed host agrees. */
	const current = $derived(result?.status === 'mixed' ? undefined : result?.option);
	/** Hosts that disagree or cannot answer come first in the detail list. */
	const hosts = $derived(
		[...(result?.hosts ?? [])].sort(
			(a, b) =>
				Number(a.status === 'observed' && a.option === current) -
				Number(b.status === 'observed' && b.option === current)
		)
	);
	const problem = $derived.by(() => {
		if (!action.observable) return null;
		if (!request || unavailable) return { tone: 'muted', label: 'Unavailable' } as const;
		if (!result) return null;
		if (result.status === 'mixed') return { tone: 'warn', label: 'Mixed' } as const;
		if (result.status === 'unknown') return { tone: 'muted', label: 'Unknown' } as const;
		if (result.status === 'incomplete')
			return { tone: 'warn', label: `${result.verified}/${result.hosts.length}` } as const;
		return null;
	});

	/** One readable line per host for the detail list. */
	function hostState(host: ChoiceHost): string {
		return host.status === 'observed' ? choiceLabel(action, host.option) : host.status;
	}

	/** Accessible name of an option; a pending confirmation names the second click. */
	function optionName(option: string, label: string): string {
		if (confirmOption === option) return `Confirm ${label}`;
		return label;
	}

	const pad = $derived(size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm');
</script>

<div class="flex min-w-0 flex-wrap items-center gap-2">
	<div
		role="group"
		aria-label={action.label}
		aria-busy={loading}
		class="flex flex-wrap items-center gap-1 rounded-lg bg-[#e5e9f0] p-1 dark:bg-[#2e3440]"
	>
		{#each action.options as option (option)}
			{@const label = choiceLabel(action, option)}
			{@const active = current === option}
			{@const partial = !active && counts[option] !== undefined}
			<button
				type="button"
				aria-label={optionName(option, label)}
				aria-current={active ? 'true' : undefined}
				title={active
					? `${result?.verified}/${result?.hosts.length} hosts report ${label}`
					: partial
						? `${counts[option]} of ${result?.hosts.length} hosts report ${label}`
						: undefined}
				disabled={disabled || busyOption !== null}
				onclick={() => onChoose(option)}
				class="relative flex items-center gap-1.5 rounded-md font-medium transition-colors duration-150 disabled:cursor-not-allowed {pad}
					{active
					? 'bg-[#5e81ac] text-white shadow-sm dark:bg-[#88c0d0] dark:text-[#2e3440]'
					: confirmOption === option
						? 'bg-[#d08770] text-white'
						: partial
							? 'text-[#2e3440] ring-1 ring-[#5e81ac]/70 ring-inset hover:bg-[#d8dee9] dark:text-[#eceff4] dark:ring-[#88c0d0]/70 dark:hover:bg-[#434c5e]'
							: 'text-[#4c566a] hover:bg-[#d8dee9] hover:text-[#2e3440] disabled:opacity-50 dark:text-[#d8dee9] dark:hover:bg-[#434c5e] dark:hover:text-[#eceff4]'}"
			>
				{#if busyOption === option}
					<Loader2 size={12} class="animate-spin" />
				{:else if active}
					<span
						class="size-1.5 rounded-full {result?.status === 'incomplete'
							? 'bg-[#ebcb8b]'
							: 'bg-current'}"
						aria-hidden="true"
					></span>
				{/if}
				{confirmOption === option ? `Confirm ${label}` : label}
				{#if partial}
					<span
						class="rounded-full bg-[#5e81ac]/15 px-1.5 text-[11px] leading-4 text-[#5e81ac] dark:bg-[#88c0d0]/20 dark:text-[#88c0d0]"
						>{counts[option]}</span
					>
				{/if}
			</button>
		{/each}
		{#if url}
			<button
				type="button"
				aria-label={`Refresh ${action.label.toLowerCase()}`}
				title={`Read the current ${action.label.toLowerCase()} again`}
				disabled={loading}
				onclick={() => manualRefresh++}
				class="ml-0.5 rounded-md p-1.5 text-[#4c566a] transition-colors hover:bg-[#d8dee9] hover:text-[#2e3440] disabled:cursor-wait dark:text-[#d8dee9]/70 dark:hover:bg-[#434c5e] dark:hover:text-[#eceff4]"
			>
				<RefreshCw size={size === 'sm' ? 12 : 14} class={loading ? 'animate-spin' : ''} />
			</button>
		{/if}
	</div>

	{#if problem}
		<button
			type="button"
			aria-expanded={result?.hosts.length ? showHosts : undefined}
			disabled={!result?.hosts.length}
			onclick={() => (showHosts = !showHosts)}
			title={problem.label === 'Unavailable'
				? `DevHarbour cannot verify this ${action.label.toLowerCase()}`
				: 'Show host details'}
			class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium disabled:cursor-default
				{problem.tone === 'warn'
				? 'border-[#ebcb8b]/40 bg-[#ebcb8b]/15 text-[#9a7b2d] dark:text-[#ebcb8b]'
				: 'border-[#4c566a]/30 bg-[#4c566a]/10 text-[#4c566a] dark:text-[#d8dee9]/70'}"
		>
			{#if problem.tone === 'warn'}<TriangleAlert size={12} />{/if}
			{problem.label}{problem.tone === 'warn' && result?.status === 'incomplete' ? ' hosts' : ''}
		</button>
	{/if}

	{#if showHosts && result}
		<ul class="flex basis-full flex-wrap gap-1.5 text-xs" aria-label={`${action.label} per host`}>
			{#each hosts as host (`${host.service}:${host.container ?? ''}`)}
				<li
					class="rounded-md border px-2 py-0.5 {host.status === 'observed'
						? host.option === current
							? 'border-[#5e81ac]/30 text-[#4c566a] dark:border-[#88c0d0]/30 dark:text-[#d8dee9]'
							: 'border-[#d08770]/40 text-[#d08770]'
						: 'border-[#bf616a]/40 text-[#bf616a]'}"
				>
					<span class="font-medium">{host.service}</span>
					<span class="opacity-80">{hostState(host)}</span>
				</li>
			{/each}
		</ul>
	{/if}
</div>
