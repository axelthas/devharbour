<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ArtifactLaunch } from '$lib/artifactLaunch';

	let {
		id,
		name,
		buttonClass,
		launch = { kind: 'release' }
	}: {
		id: string;
		name: string;
		buttonClass: string;
		launch?: ArtifactLaunch;
	} = $props();
	let url = $state('');
	let message = $state('');
	let pending = $state(false);
	let manual = $state(false);

	/** Fetch the durable URL without opening the app. */
	async function getLink() {
		const endpoint = resolve('/api/artifacts/[id]/launch-link', { id });
		const query = launch.kind !== 'release' ? `?${new URLSearchParams(launch)}` : '';
		const response = await fetch(`${endpoint}${query}`, { method: 'POST' });
		const result = await response.json();
		if (!response.ok || typeof result.url !== 'string') throw new Error(result.message);
		return result.url as string;
	}

	/** Start the clipboard write in the click handler, as Safari requires. */
	async function copy() {
		pending = true;
		message = '';
		manual = false;
		const link = getLink();
		try {
			if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
				const text = link.then((value) => new Blob([value], { type: 'text/plain' }));
				// A denied clipboard operation may never consume the ClipboardItem promise.
				void text.catch(() => {});
				await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]);
			} else {
				await navigator.clipboard.writeText(await link);
			}
			message =
				launch.kind === 'release'
					? 'Link copied. Open it in Safari. Use Share → Add to Home Screen on the app itself.'
					: 'Branch link copied. This link is not the published app’s install URL.';
		} catch {
			try {
				url = await link;
				manual = true;
			} catch (cause) {
				message = cause instanceof Error ? cause.message : 'Could not get the app link. Try again.';
			}
		} finally {
			pending = false;
		}
	}
</script>

<button type="button" class={buttonClass} onclick={copy} disabled={pending}>
	{launch.kind === 'branch' ? `Copy ${launch.ref} link` : 'Copy app link'}<span class="sr-only">
		for {name}</span
	>
</button>
<div role="status">
	{#if message}<p class="pb-2 text-sm">{message}</p>{/if}
	{#if manual}
		<label class="block pb-2 text-sm">
			Copy this link and paste it in Safari.
			<input
				class="mt-1 block w-full rounded border bg-transparent text-sm select-all"
				type="url"
				value={url}
				readonly
			/>
		</label>
	{/if}
</div>
