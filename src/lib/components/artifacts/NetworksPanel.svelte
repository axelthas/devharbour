<script lang="ts">
	/** Side panel that shows and changes the Docker networks of one web app. */
	import { enhance } from '$app/forms';
	import { btn, iconBtn, input, primary } from '$lib/artifactUi';
	import { X } from 'lucide-svelte';

	type Network = { id: string; name: string; driver: string; subnets: string[] };
	let {
		appId,
		draft,
		networks,
		pending,
		submit,
		onclose
	}: {
		appId: string;
		draft: boolean;
		networks: { internet: { name: string }; attached: Network[]; available: Network[] };
		pending: boolean;
		submit: Parameters<typeof enhance>[1];
		onclose: () => void;
	} = $props();
	const suffix = $derived(`&app=${appId}${draft ? '&draft=1' : ''}`);
	const heading = 'text-xs font-semibold tracking-wide uppercase opacity-60';
</script>

<aside
	class="absolute inset-y-0 right-0 z-10 flex w-80 max-w-full flex-col border-l border-[#d8dee9] bg-[#eceff4] shadow-xl dark:border-[#434c5e] dark:bg-[#2e3440]"
	aria-label="Networks"
>
	<div
		class="flex h-11 shrink-0 items-center justify-between border-b border-[#d8dee9] px-4 dark:border-[#434c5e]"
	>
		<h3 class="text-sm font-semibold">Networks</h3>
		<button type="button" class={iconBtn} aria-label="Close networks" onclick={onclose}
			><X size={16} /></button
		>
	</div>
	<div class="space-y-5 overflow-auto p-4 text-sm">
		<section class="space-y-1">
			<h4 class={heading}>Internet</h4>
			<p>
				<code>{networks.internet.name}</code>
				<span class="text-xs opacity-60">always connected</span>
			</p>
		</section>
		<section class="space-y-2">
			<h4 class={heading}>Connected</h4>
			{#each networks.attached as network (network.id)}
				<form
					method="POST"
					action={`?/disconnectNetwork${suffix}`}
					use:enhance={submit}
					class="flex items-center gap-2 rounded-md border border-[#d8dee9] bg-white px-2.5 py-1.5 dark:border-[#4c566a] dark:bg-[#3b4252]"
				>
					<input type="hidden" name="id" value={appId} />
					<input type="hidden" name="network" value={network.id} />
					<span class="min-w-0 flex-1">
						<span class="block truncate font-medium">{network.name}</span>
						<span class="block truncate text-xs opacity-60"
							>{network.driver}{network.subnets.length
								? ` · ${network.subnets.join(', ')}`
								: ''}</span
						>
					</span>
					<button class={btn} disabled={pending}>Disconnect</button>
				</form>
			{:else}
				<p class="text-xs opacity-60">No other networks yet.</p>
			{/each}
		</section>
		{#if networks.available.length}
			<form
				method="POST"
				action={`?/connectNetwork${suffix}`}
				use:enhance={submit}
				class="space-y-2"
			>
				<input type="hidden" name="id" value={appId} />
				<label class="block space-y-1">
					<span class={heading}>Connect a network</span>
					<select class="{input} h-9 py-1" name="network" required>
						{#each networks.available as network (network.id)}
							<option value={network.id}>{network.name}</option>
						{/each}
					</select>
				</label>
				<button class="{primary} w-full justify-center" disabled={pending}>Connect</button>
			</form>
		{/if}
		<p class="text-xs opacity-60">
			The draft and the published app both join these networks. Running containers change at once.
		</p>
	</div>
</aside>
