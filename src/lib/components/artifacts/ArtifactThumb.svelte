<script lang="ts">
	import { resolve } from '$app/paths';
	import { withArtifactCsp } from '$lib/agentArtifactPreview';

	let {
		kind,
		id,
		name,
		live
	}: { kind: 'webapp' | 'page'; id: string; name: string; live: boolean } = $props();

	// Render previews at a desktop width, then scale them into the card.
	const WIDTH = 960;
	const HEIGHT = 800;
	let box = $state<HTMLDivElement>();
	let width = $state(0);
	let visible = $state(false);
	let html = $state<string | null>(null);
	let failed = $state(false);

	// Load a preview only when its card is near the viewport.
	$effect(() => {
		if (!box || visible) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					visible = true;
					observer.disconnect();
				}
			},
			{ rootMargin: '200px' }
		);
		observer.observe(box);
		return () => observer.disconnect();
	});

	// Fetch Page HTML once. It renders in an opaque-origin sandbox with the artifact CSP.
	$effect(() => {
		if (!visible || kind !== 'page' || html !== null) return;
		const controller = new AbortController();
		fetch(resolve('/api/artifacts/pages/[id]/preview', { id }), { signal: controller.signal })
			.then((response) => (response.ok ? response.json() : Promise.reject(new Error('preview'))))
			.then((body: { html: string }) => (html = body.html))
			.catch(() => {
				if (!controller.signal.aborted) failed = true;
			});
		return () => controller.abort();
	});

	const scale = $derived(width / WIDTH);
</script>

<div
	bind:this={box}
	bind:clientWidth={width}
	class="relative aspect-[16/10] overflow-hidden border-b border-[#d8dee9] bg-[#e5e9f0] dark:border-[#434c5e] dark:bg-[#2e3440]"
>
	{#if visible && kind === 'page' && html !== null}
		<iframe
			title={`Preview of ${name}`}
			tabindex="-1"
			sandbox="allow-scripts"
			referrerpolicy="no-referrer"
			srcdoc={withArtifactCsp(html)}
			class="pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-white"
			style:width="{WIDTH}px"
			style:height="{HEIGHT}px"
			style:transform="scale({scale})"
		></iframe>
	{:else if visible && kind === 'webapp' && live}
		<iframe
			title={`Live preview of ${name}`}
			tabindex="-1"
			src={resolve('/api/artifacts/[id]/frame', { id })}
			referrerpolicy="no-referrer"
			class="pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-white"
			style:width="{WIDTH}px"
			style:height="{HEIGHT}px"
			style:transform="scale({scale})"
		></iframe>
	{:else if kind === 'webapp'}
		<div
			class="absolute inset-3 rounded-lg border border-[#d8dee9] bg-white/70 p-3 dark:border-[#4c566a] dark:bg-[#3b4252]/70"
			aria-hidden="true"
		>
			<div class="flex gap-1">
				<span class="size-1.5 rounded-full bg-[#bf616a]/60"></span><span
					class="size-1.5 rounded-full bg-[#ebcb8b]/70"
				></span><span class="size-1.5 rounded-full bg-[#a3be8c]/70"></span>
			</div>
			<div class="mt-3 h-2 w-2/5 rounded bg-[#4c566a]/25 dark:bg-[#d8dee9]/20"></div>
			<div class="mt-2 h-1.5 w-3/5 rounded bg-[#4c566a]/15 dark:bg-[#d8dee9]/10"></div>
			<div class="mt-3 grid grid-cols-3 gap-2">
				<div class="h-8 rounded bg-[#4c566a]/10 dark:bg-[#d8dee9]/10"></div>
				<div class="h-8 rounded bg-[#4c566a]/10 dark:bg-[#d8dee9]/10"></div>
				<div class="h-8 rounded bg-[#4c566a]/10 dark:bg-[#d8dee9]/10"></div>
			</div>
		</div>
	{:else}
		<div
			class="absolute inset-0 grid place-items-center text-xs text-[#4c566a] dark:text-[#d8dee9]/70"
		>
			{failed ? 'Preview unavailable' : 'Loading preview…'}
		</div>
	{/if}
</div>
