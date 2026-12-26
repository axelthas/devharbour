<script lang="ts">
	/**
	 * Shows that Autogrant is on, on every dashboard visit, and lists each grant that an AI agent
	 * opened by itself. It cannot be dismissed while Autogrant is on. Turning Autogrant off in
	 * Settings ends every automatic grant.
	 */
	import { resolve } from '$app/paths';
	import { Zap } from 'lucide-svelte';
	import { formatRemaining, type BrainAccess } from '$lib/brainAccess.svelte';

	interface Props {
		access: BrainAccess;
		/** Opens the Brain pane or tab, where every grant is managed. */
		onManage?: () => void;
	}
	let { access, onManage }: Props = $props();

	const on = $derived(access.status?.autogrant === true);
	const automatic = $derived((access.status?.grants ?? []).filter((grant) => grant.automatic));
	let busy = $state(false);

	/** End every automatic grant. Autogrant stays on, so agents can grant themselves again. */
	async function revokeAutomatic() {
		if (busy || !automatic.length) return;
		if (!confirm('End every grant that an AI agent opened by itself? Their commands stop.')) return;
		busy = true;
		try {
			for (const grant of automatic) await access.revoke(grant.id);
		} finally {
			busy = false;
		}
	}
</script>

{#if on}
	<section
		class="mx-4 mt-3 rounded-lg border border-[#ebcb8b]/40 bg-[#ebcb8b]/10 px-4 py-3 text-sm text-[#eceff4]"
		aria-label="Autogrant"
		data-testid="brain-autogrant-banner"
	>
		<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
			<Zap size={16} class="shrink-0 text-[#ebcb8b]" aria-hidden="true" />
			<p class="min-w-0 flex-1 font-medium">
				Autogrant is on: AI agents can grant themselves access to your containers and to a
				DevHarbour browser.
				<span class="font-normal text-[#d8dee9]/80">
					{automatic.length
						? `${automatic.length} automatic ${automatic.length === 1 ? 'grant' : 'grants'} now.`
						: 'No automatic grants now.'}
				</span>
			</p>
			<div class="flex shrink-0 gap-2">
				{#if onManage}
					<button
						type="button"
						class="rounded-md border border-[#4c566a] px-2.5 py-1 hover:bg-[#3b4252]"
						onclick={onManage}>Manage</button
					>
				{/if}
				<a
					class="rounded-md border border-[#4c566a] px-2.5 py-1 hover:bg-[#3b4252]"
					href={resolve('/settings')}>Settings</a
				>
				{#if automatic.length}
					<button
						type="button"
						class="rounded-md border border-[#bf616a]/60 px-2.5 py-1 text-[#ec9aa1] hover:bg-[#bf616a]/15 disabled:opacity-50"
						disabled={busy}
						onclick={revokeAutomatic}>Revoke automatic grants</button
					>
				{/if}
			</div>
		</div>
		{#if automatic.length}
			<ul class="mt-2 flex flex-wrap gap-2" aria-label="Automatic grants">
				{#each automatic as grant (grant.id)}
					<li
						class="flex items-center gap-2 rounded-md border border-[#4c566a] bg-[#2e3440]/60 px-2 py-1"
					>
						<span class="font-medium">{grant.containerName}</span>
						<span class="text-[#d8dee9]/70">as {grant.user}</span>
						{#if grant.intent}<span class="max-w-64 truncate text-[#d8dee9]/70" title={grant.intent}
								>· {grant.intent}</span
							>{/if}
						<span class="text-[#d8dee9]/70 tabular-nums"
							>· {formatRemaining(grant.expiresAt, access.now)} left</span
						>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
{/if}
