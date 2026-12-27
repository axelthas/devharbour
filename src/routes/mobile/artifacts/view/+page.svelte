<script lang="ts">
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { Maximize2, MoreHorizontal, Minimize2, RotateCw } from 'lucide-svelte';
	import MGroup from '$lib/components/mobile/MGroup.svelte';
	import MIconButton from '$lib/components/mobile/MIconButton.svelte';
	import MRow from '$lib/components/mobile/MRow.svelte';
	import MSheet from '$lib/components/mobile/MSheet.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let surface: HTMLDivElement;
	let fullscreen = $state(false);
	let canFullscreen = $state(false);
	let controls = $state(false);
	let generation = $state(0);
	const src = $derived(resolve('/api/artifacts/pages/[id]/open', { id: data.id }));
	onMount(() => {
		canFullscreen = document.fullscreenEnabled;
	});

	/** Native fullscreen remains optional for static Pages. */
	async function toggleFullscreen() {
		try {
			if (fullscreen) await document.exitFullscreen();
			else await surface.requestFullscreen();
		} catch {
			canFullscreen = false;
		}
		controls = false;
	}
</script>

<svelte:head><title>{data.title} · DevHarbour</title></svelte:head>
<svelte:document onfullscreenchange={() => (fullscreen = document.fullscreenElement === surface)} />

<div
	bind:this={surface}
	class="fixed inset-x-0 bg-m-screen"
	style:top="var(--visual-viewport-top, 0px)"
	style:height="var(--visual-viewport-height, 100dvh)"
	data-testid="artifact-viewer"
>
	<div
		class="artifact-frame-area"
		class:artifact-frame-area-full-top={fullscreen}
		data-testid="artifact-viewport"
	>
		{#key `${src}:${generation}`}
			<iframe {src} title={data.title} class="absolute inset-0 size-full border-0 bg-white"
			></iframe>
		{/key}
	</div>
	<div
		class="absolute z-40 rounded-full bg-m-screen/90 shadow-md"
		style:right="calc(env(safe-area-inset-right, 0px) + 8px)"
		style:top="calc(env(safe-area-inset-top, 0px) + 8px)"
	>
		<MIconButton
			icon={MoreHorizontal}
			label="Artifact controls"
			onclick={() => (controls = true)}
		/>
	</div>
	<MSheet open={controls} title={data.title} onClose={() => (controls = false)}>
		<MGroup>
			<MRow title="Back to Artifacts" href={resolve('/mobile/artifacts')} />
			{#if canFullscreen || fullscreen}
				<MRow
					title={fullscreen ? 'Exit native fullscreen' : 'Enter native fullscreen'}
					onclick={toggleFullscreen}
				>
					{#snippet icon()}{#if fullscreen}<Minimize2 size={16} />{:else}<Maximize2
								size={16}
							/>{/if}{/snippet}
				</MRow>
			{/if}
			<MRow
				title="Reload"
				onclick={() => {
					generation++;
					controls = false;
				}}
			>
				{#snippet icon()}<RotateCw size={16} />{/snippet}
			</MRow>
		</MGroup>
		<a
			href={src}
			target="_blank"
			rel="noopener noreferrer"
			class="mx-4 grid min-h-11 place-items-center rounded-xl bg-m-raised text-sm font-semibold text-m-frost"
			>Open in browser tab</a
		>
	</MSheet>
</div>
