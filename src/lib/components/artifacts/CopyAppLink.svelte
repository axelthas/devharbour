<script lang="ts">
	import { resolve } from '$app/paths';
	import { artifactLaunchPath } from '$lib/artifactLaunch';

	let { id, name, buttonClass }: { id: string; name: string; buttonClass: string } = $props();
	let url = $state('');
	let result = $state<'copied' | 'manual' | null>(null);

	/** Copy the absolute launch URL, or show it for manual copying. */
	async function copy() {
		url = new URL(resolve(artifactLaunchPath(id)), window.location.origin).href;
		try {
			await navigator.clipboard.writeText(url);
			result = 'copied';
		} catch {
			result = 'manual';
		}
	}
</script>

<button type="button" class={buttonClass} onclick={copy}>
	Copy app link<span class="sr-only"> for {name}</span>
</button>
<div role="status">
	{#if result === 'copied'}
		<p class="pb-2 text-sm">Link copied. Paste it in Safari to open the app.</p>
	{:else if result === 'manual'}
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
