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
	const WIDTH = 1280;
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
	{:else}
		<div class="absolute inset-0 grid place-items-center">
			<div class="grid justify-items-center gap-2 text-[#4c566a] dark:text-[#d8dee9]/70">
				<span
					class="grid size-12 place-items-center rounded-xl bg-white text-xl font-semibold shadow-sm dark:bg-[#3b4252]"
					aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span
				>
				<span class="text-xs"
					>{kind === 'webapp'
						? 'Stopped · start it to preview'
						: failed
							? 'Preview unavailable'
							: 'Loading preview…'}</span
				>
			</div>
		</div>
	{/if}
</div>
