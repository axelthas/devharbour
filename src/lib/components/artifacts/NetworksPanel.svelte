<script lang="ts">
	/** Inspector content that shows and changes the Docker networks of one web app. */
	import { enhance } from '$app/forms';
	import { btn, input, primary } from '$lib/artifactUi';

	type Network = { id: string; name: string; driver: string; subnets: string[] };
	let {
		appId,
		draft,
		branch,
		networks,
		pending,
		submit
	}: {
		appId: string;
		draft: boolean;
		branch?: string;
		networks: {
			internet: { name: string; connected: boolean };
			attached: Network[];
			missing: Pick<Network, 'id' | 'name'>[];
			available: Network[];
		};
		pending: boolean;
		submit: Parameters<typeof enhance>[1];
	} = $props();
	const suffix = $derived(
		`&app=${appId}${draft ? '&working=1' : ''}${draft && branch ? `&branch=${encodeURIComponent(branch)}` : ''}`
	);
	const heading = 'text-xs font-semibold tracking-wide uppercase opacity-60';
</script>

<div class="space-y-5 overflow-auto p-4 text-sm">
	<section class="space-y-1">
		<h4 class={heading}>Internet</h4>
		<form
			method="POST"
			action={`?/setInternetNetwork${suffix}`}
			use:enhance={submit}
			class="flex items-center gap-2"
		>
			<input type="hidden" name="id" value={appId} />
			<input type="hidden" name="connected" value={String(!networks.internet.connected)} />
			<span class="min-w-0 flex-1">
				<code>{networks.internet.name}</code>
				<span class="block text-xs opacity-60"
					>{networks.internet.connected ? 'Connected' : 'Disconnected'}</span
				>
			</span>
			<button
				class={btn}
				disabled={pending || (networks.internet.connected && !networks.attached.length)}
			>
				{networks.internet.connected ? 'Disconnect' : 'Reconnect'} internet network
			</button>
		</form>
		<p class="text-xs opacity-60">
			{#if networks.internet.connected && !networks.attached.length}
				Connect another network first.
			{:else}
				Disconnect this bridge to use another network for multicast. Other networks may still
				provide internet access.
			{/if}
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
	{#if networks.missing.length}
		<section class="space-y-2">
			<h4 class={heading}>No longer available</h4>
			{#each networks.missing as network (network.id)}
				<form
					method="POST"
					action={`?/disconnectNetwork${suffix}`}
					use:enhance={submit}
					class="flex items-center gap-2"
				>
					<input type="hidden" name="id" value={appId} />
					<input type="hidden" name="network" value={network.id} />
					<code class="min-w-0 flex-1 truncate">{network.name}</code>
					<button class={btn} disabled={pending}>Forget</button>
				</form>
			{/each}
			<p>Connect another network below to restore access to its services.</p>
		</section>
	{/if}
	<p class="text-xs opacity-60">
		If a runner started with no network, restart it after reconnecting.
	</p>
	{#if networks.available.length}
		<form method="POST" action={`?/connectNetwork${suffix}`} use:enhance={submit} class="space-y-2">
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
