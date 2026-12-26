<script lang="ts">
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';

	let { id, network, onClose }: { id: string; network: string; onClose: () => void } = $props();
	type Source = {
		id: string;
		network: string;
		networkId: string;
		project: string;
		service: string;
		name: string;
	};
	type Review = { revision: string; mappings: string[]; conflicts: string[]; skipped: string[] };
	let sources = $state<Source[]>([]);
	let selected = $state('');
	let review = $state<Review>();
	let active = $state(false);
	let replace = $state(false);
	let busy = $state(false);
	let failure = $state('');
	let message = $state('');
	let dialog: HTMLDialogElement;
	const source = $derived(sources.find((entry) => entry.id === selected));
	const uid = $props.id();

	async function call(action?: string) {
		if (busy) return;
		busy = true;
		failure = '';
		message = '';
		if (action === 'preview') {
			review = undefined;
			replace = false;
		}
		try {
			const response = await fetch(
				resolve('/api/containers/[id]/compose-hosts', { id }),
				action
					? {
							method: 'POST',
							headers: { 'content-type': 'application/json', accept: 'application/json' },
							body: JSON.stringify({
								action,
								source: source?.id,
								network: source?.networkId,
								revision: review?.revision,
								replace
							})
						}
					: { headers: { accept: 'application/json' } }
			);
			const data = await response.json();
			if (!response.ok) throw new Error(data.message || 'Could not complete the hosts operation.');
			if (!action) {
				sources = (data.sources as Source[]).filter((entry) => entry.network === network);
				active = data.active;
			} else if (action === 'preview') {
				review = data;
			} else {
				active = data.active;
				review = undefined;
				replace = false;
				message = active ? 'Hosts mappings applied.' : 'Imported mappings removed.';
			}
		} catch (cause) {
			failure = cause instanceof Error ? cause.message : 'Hosts operation failed.';
			if (action === 'apply') {
				review = undefined;
				replace = false;
			}
		} finally {
			busy = false;
		}
	}

	onMount(() => {
		dialog.showModal();
		void call();
	});
</script>

<dialog
	bind:this={dialog}
	onclose={onClose}
	oncancel={(event) => {
		if (busy) event.preventDefault();
	}}
	aria-labelledby={uid}
	class="m-auto max-h-[85vh] w-[min(95vw,44rem)] overflow-auto rounded-xl border border-[#4c566a] bg-[#eceff4] p-5 text-sm text-[#2e3440] backdrop:bg-black/50 dark:bg-[#2e3440] dark:text-[#eceff4]"
>
	<h2 id={uid} class="text-base font-bold">Import hosts from Compose</h2>
	<p class="my-2 text-xs">
		Read a running container’s /etc/hosts on <span class="font-mono">{network}</span>. Docker
		DNS-only aliases are not copied. Remove the import before disconnecting. Reapply after a
		rebuild.
	</p>
	<label class="my-3 flex flex-col gap-1">
		Source container
		<select
			bind:value={selected}
			disabled={busy}
			onchange={() => {
				review = undefined;
				replace = false;
			}}
			class="rounded border border-[#4c566a] bg-transparent p-2"
		>
			<option value=""
				>{sources.length ? 'Choose a running source' : 'No shared Compose sources found'}</option
			>
			{#each sources as item (item.id)}
				<option value={item.id}>{item.project} / {item.service} ({item.name})</option>
			{/each}
		</select>
	</label>
	{#if failure}<p role="alert" class="my-2 text-[#bf616a]">{failure}</p>{/if}
	{#if message}<p role="status" class="my-2">{message}</p>{/if}
	{#if review}
		<div class="my-3 grid gap-3">
			{#each [{ label: 'Mappings to import', items: review.mappings }, { label: 'Existing mappings to replace', items: review.conflicts }, { label: 'Skipped: another Docker network', items: review.skipped }] as { label, items } (label)}
				{#if items.length}
					<div>
						<h3 class="font-semibold">{label}</h3>
						<pre class="max-h-40 overflow-auto rounded bg-[#4c566a]/15 p-2 text-xs">{items.join(
								'\n'
							)}</pre>
					</div>
				{/if}
			{/each}
			{#if !review.mappings.length}<p>No eligible mappings were found.</p>{/if}
			{#if review.conflicts.length}
				<label class="flex items-center gap-2"
					><input type="checkbox" bind:checked={replace} disabled={busy} /> Replace the listed mappings</label
				>
			{/if}
		</div>
	{/if}
	<div
		class="mt-4 flex flex-wrap justify-end gap-2 [&>button]:rounded [&>button]:border [&>button]:border-[#4c566a] [&>button]:px-3 [&>button]:py-1.5 [&>button:disabled]:opacity-50"
	>
		<button type="button" onclick={() => dialog.close()} disabled={busy}>Close</button>
		{#if active}<button type="button" onclick={() => void call('remove')} disabled={busy}
				>Remove import</button
			>{/if}
		<button type="button" onclick={() => void call('preview')} disabled={!source || busy}
			>{busy ? 'Working…' : 'Preview'}</button
		>
		{#if review}<button
				type="button"
				onclick={() => void call('apply')}
				disabled={busy || !review.mappings.length || Boolean(review.conflicts.length && !replace)}
				>Apply mappings</button
			>{/if}
	</div>
</dialog>
