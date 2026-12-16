<script lang="ts">
	import { resolve } from '$app/paths';
	let {
		kind,
		id,
		name,
		cacheKey = 0
	}: { kind: 'webapp' | 'page'; id: string; name: string; cacheKey?: number } = $props();
	const source = $derived(
		kind === 'webapp'
			? resolve('/api/artifacts/apps/[id]/preview', { id })
			: resolve('/api/artifacts/pages/[id]/image', { id })
	);
</script>

<div
	class="relative aspect-[16/10] overflow-hidden border-b border-[#d8dee9] bg-[#e5e9f0] dark:border-[#434c5e] dark:bg-[#2e3440]"
>
	<img
		src={`${source}?v=${cacheKey}`}
		alt={`Preview of ${name}`}
		class="absolute inset-0 h-full w-full object-cover"
		loading="lazy"
	/>
</div>
