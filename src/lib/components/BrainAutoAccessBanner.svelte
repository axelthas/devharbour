<script lang="ts">
	/**
	 * Persistent banner on the home dashboard and on every phone tab while Brain may grant
	 * itself access to a container. It cannot be dismissed: it shows as long as an
	 * authorization lasts, so the operator sees it right after login.
	 */
	import { Ban, Radio, ShieldAlert, Zap } from 'lucide-svelte';
	import { formatRemaining, type BrainAccess } from '$lib/brainAccess.svelte';
	import { errorMessage } from '$lib/requests';

	interface Props {
		access: BrainAccess;
		/** Show the Brain pane or tab, where each grant and its commands are listed */
		onManage?: () => void;
	}

	let { access, onManage }: Props = $props();

	const entries = $derived(access.autoAccess);
	const inUse = $derived(entries.filter((entry) => entry.grantId).length);
	let working = $state('');
	let failure = $state('');

	/** The broader task Brain reported for its open grant, when it reported one. */
	function intentOf(grantId: string | undefined): string | undefined {
		return grantId
			? access.status?.grants.find((grant) => grant.id === grantId)?.intent
			: undefined;
	}

	/** Stop one authorization, or all of them, after the operator confirms. */
	async function stop(id?: string) {
		const question = id
			? 'Stop automatic access to this container? Brain loses its open grant and its commands stop.'
			: 'Stop automatic access to every container? Brain loses its open grants and their commands stop.';
		if (working || !confirm(question)) return;
		working = id ?? 'all';
		failure = '';
		try {
			await (id ? access.stopAutoAccess(id) : access.stopAllAutoAccess());
		} catch (cause) {
			failure = errorMessage(cause);
		} finally {
			working = '';
		}
	}
</script>

{#if entries.length}
	<section
		aria-label="Automatic Brain access"
		data-testid="brain-auto-access-banner"
		class="mx-auto mt-4 w-[calc(100%-1.5rem)] max-w-7xl rounded-xl border border-[#b48ead]/50 bg-[#b48ead]/10 px-4 py-3 text-sm text-[#2e3440] sm:w-[calc(100%-3rem)] dark:text-[#e5e9f0]"
	>
		<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
			<p class="flex min-w-0 items-center gap-2 font-semibold">
				<Zap size={16} class="shrink-0 text-[#b48ead]" />
				<span>
					Brain can grant itself access to {entries.length}
					{entries.length === 1 ? 'container' : 'containers'}
				</span>
				{#if inUse}
					<span
						class="flex items-center gap-1 rounded-full bg-[#ebcb8b]/25 px-2 py-0.5 text-xs font-medium text-[#9a6b00] dark:text-[#ebcb8b]"
					>
						<Radio size={11} class="animate-pulse" />{inUse} in use
					</span>
				{/if}
			</p>
			<div class="ml-auto flex items-center gap-1">
				{#if onManage}
					<button
						type="button"
						onclick={onManage}
						class="rounded-lg px-2 py-1 text-xs font-medium text-[#5e81ac] transition-colors hover:bg-[#5e81ac]/10 dark:text-[#88c0d0]"
					>
						Show Brain activity
					</button>
				{/if}
				<button
					type="button"
					disabled={Boolean(working)}
					onclick={() => void stop()}
					class="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#bf616a] transition-colors hover:bg-[#bf616a]/10 disabled:opacity-50"
				>
					<Ban size={12} />Stop all
				</button>
			</div>
		</div>
		<ul class="mt-2 grid gap-1.5">
			{#each entries as entry (entry.id)}
				{@const intent = intentOf(entry.grantId)}
				<li
					class="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-white/70 px-3 py-1.5 text-xs dark:bg-[#2e3440]/60"
					data-testid="brain-auto-access-entry"
				>
					<span class="font-mono font-semibold">{entry.containerName}</span>
					<span class="text-[#4c566a] dark:text-[#d8dee9]/70">as {entry.user}</span>
					{#if entry.blocked}
						<span class="flex items-center gap-1 font-medium text-[#bf616a]" title={entry.blocked}>
							<ShieldAlert size={12} />Needs a new review
						</span>
					{:else if entry.grantId}
						<span class="font-medium text-[#9a6b00] dark:text-[#ebcb8b]">
							In use now{intent ? `: ${intent}` : ''}
						</span>
					{:else}
						<span class="text-[#4c566a] dark:text-[#d8dee9]/70">Not in use</span>
					{/if}
					{#if entry.exposure.some((item) => item.level === 'danger')}
						<span
							class="rounded bg-[#bf616a]/15 px-1.5 py-px font-medium text-[#bf616a]"
							title={entry.exposure
								.filter((item) => item.level === 'danger')
								.map((item) => item.message)
								.join('\n')}>Host reach accepted</span
						>
					{/if}
					<span class="ml-auto text-[#4c566a] tabular-nums dark:text-[#d8dee9]/70">
						ends in {formatRemaining(entry.expiresAt, access.now)}
					</span>
					<button
						type="button"
						disabled={Boolean(working)}
						onclick={() => void stop(entry.id)}
						aria-label={`Stop automatic access to ${entry.containerName}`}
						class="rounded px-1.5 py-0.5 font-medium text-[#bf616a] transition-colors hover:bg-[#bf616a]/10 disabled:opacity-50"
					>
						Stop
					</button>
				</li>
			{/each}
		</ul>
		{#if failure}
			<p role="alert" class="mt-2 text-xs text-[#bf616a]">{failure}</p>
		{/if}
	</section>
{/if}
