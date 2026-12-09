<script lang="ts">
	import { Bell, CircleAlert, X } from 'lucide-svelte';
	import { useNotices } from '$lib/notices.svelte';

	const notices = useNotices();
	let open = $state(false);
	let toggle = $state<HTMLButtonElement>();

	/** Return focus to the toolbar when closing from the panel. */
	function close() {
		open = false;
		toggle?.focus();
	}
</script>

{#if notices}
	<div class="relative">
		<button
			bind:this={toggle}
			type="button"
			title="Problems"
			aria-expanded={open}
			aria-controls="devharbour-problems"
			aria-label={notices.unread ? `Problems, ${notices.unread} new` : 'Problems'}
			class="relative grid size-8 place-items-center rounded-lg hover:bg-[#d8dee9] dark:hover:bg-[#434c5e]"
			onclick={() => {
				open = !open;
				if (open) notices.unread = 0;
			}}
		>
			<Bell size={17} aria-hidden="true" />
			{#if notices.unread}<span
					class="absolute top-0 right-0 rounded-full bg-[#bf616a] px-1 text-[10px] font-bold text-white"
					aria-hidden="true">{notices.unread}</span
				>{/if}
		</button>
		<section
			id="devharbour-problems"
			aria-label="Problems"
			hidden={!open}
			class="absolute top-full right-0 z-50 mt-2 w-[min(25rem,85vw)] rounded-xl border border-[#d8dee9] bg-[#eceff4] shadow-xl dark:border-[#4c566a] dark:bg-[#3b4252]"
		>
			<div
				class="flex items-center gap-2 border-b border-[#d8dee9] px-3 py-2 dark:border-[#4c566a]"
			>
				<h2 class="flex-1 font-semibold">Problems</h2>
				{#if notices.problems.length}<button
						class="rounded px-2 py-1 text-sm hover:bg-[#d8dee9] dark:hover:bg-[#434c5e]"
						type="button"
						onclick={() => {
							notices.clear();
							close();
						}}>Clear history</button
					>{/if}
				<button
					class="rounded p-1.5 hover:bg-[#d8dee9] dark:hover:bg-[#434c5e]"
					type="button"
					aria-label="Close Problems"
					onclick={close}><X size={16} /></button
				>
			</div>
			{#if notices.problems.length}
				<ul class="max-h-[50vh] overflow-auto p-2 text-sm">
					{#each notices.problems as problem (problem.id)}
						<li class="space-y-1 px-2 py-2 break-words">
							<p>{problem.message}</p>
							<p class="text-xs opacity-75">
								{problem.source} ·
								<time datetime={problem.time}>{new Date(problem.time).toLocaleTimeString()}</time>
							</p>
						</li>
					{/each}
				</ul>
			{:else}<p class="px-4 py-3 text-sm">No problems recorded.</p>{/if}
		</section>
	</div>
	{#if notices.toasts.length}
		<div
			class="fixed right-4 bottom-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
			aria-label="Notifications"
		>
			{#each notices.toasts as notice (notice.id)}
				<div
					role="alert"
					class="flex items-start gap-2 rounded-lg border border-[#bf616a]/50 bg-[#eceff4] p-3 text-sm shadow-xl dark:bg-[#3b4252]"
				>
					<CircleAlert
						size={16}
						class="mt-1 shrink-0 text-[#963c46] dark:text-[#e3969e]"
						aria-hidden="true"
					/>
					<div class="min-w-0 flex-1 break-words">
						<p class="font-semibold">{notice.source}</p>
						<p class="mt-1">{notice.message}</p>
					</div>
					<button
						type="button"
						aria-label="Dismiss notification"
						class="rounded p-1 hover:bg-[#bf616a]/20"
						onclick={() => notices.dismiss(notice.id)}><X size={16} /></button
					>
				</div>
			{/each}
		</div>
	{/if}
{/if}
