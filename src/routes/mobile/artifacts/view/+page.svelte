<script lang="ts">
	import { enhance } from '$app/forms';
	import { afterNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		ChevronDown,
		ChevronLeft,
		ChevronUp,
		Maximize2,
		MoreHorizontal,
		Minimize2,
		RotateCw
	} from 'lucide-svelte';
	import MRunnerCard from '$lib/components/mobile/MRunnerCard.svelte';
	import MGroup from '$lib/components/mobile/MGroup.svelte';
	import MIconButton from '$lib/components/mobile/MIconButton.svelte';
	import MRow from '$lib/components/mobile/MRow.svelte';
	import MSheet from '$lib/components/mobile/MSheet.svelte';
	import { keepLoaded, reloadLoaded, type LoadedService } from '$lib/mobile/serviceView';
	import { runnerFrameQuery, type ArtifactRunner } from '$lib/runningArtifacts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let immersive = $state(false);
	let switcher = $state<'all' | 'app' | 'options' | null>(null);
	let stopTarget = $state<{ id: string; name: string; runner: ArtifactRunner }>();
	let stopping = $state(false);
	let desktopCanvas = $state(false);
	let frameWidth = $state(0);
	const canvasScale = $derived(Math.min(1, (frameWidth || 1024) / 1024));
	let pullStart: number | undefined;
	let loaded = $state.raw<LoadedService[]>([]);
	const library = resolve('/mobile/artifacts');
	const runningCount = $derived(data.running.reduce((count, app) => count + app.runners.length, 0));
	const active = $derived.by(() => {
		const { id, isPage, runner, title } = data;
		if (isPage)
			return { id: `page:${id}`, title, src: resolve('/api/artifacts/pages/[id]/open', { id }) };
		if (!runner) return null;
		return {
			id: `${id}:${runner.kind}:${runner.ref}`,
			title,
			src: `${resolve('/api/artifacts/[id]/frame', { id })}?${runnerFrameQuery(runner)}`
		};
	});
	afterNavigate(() => {
		if (active) loaded = keepLoaded(loaded, active);
		try {
			desktopCanvas =
				localStorage.getItem(`devharbour-mobile-artifact-canvas:${data.id}`) === 'desktop';
		} catch {
			desktopCanvas = false;
		}
	});

	/** Open the same switcher with a tap or a deliberate pull above the home indicator. */
	function releaseBar(event: PointerEvent) {
		if (pullStart !== undefined && pullStart - event.clientY > 45) switcher = 'all';
		pullStart = undefined;
	}

	/** Store the layout preference on this device only. */
	function toggleCanvas() {
		desktopCanvas = !desktopCanvas;
		try {
			localStorage.setItem(
				`devharbour-mobile-artifact-canvas:${data.id}`,
				desktopCanvas ? 'desktop' : 'phone'
			);
		} catch {
			/* The current view still works without storage. */
		}
		switcher = null;
	}

	/** Replace the runner route so Back does not step through every switch. */
	function showRunner(id: string, { kind, ref }: ArtifactRunner) {
		switcher = null;
		void goto(resolve(`/mobile/artifacts/view?${new URLSearchParams({ id, kind, ref })}`), {
			replaceState: true
		});
	}
</script>

<svelte:head><title>{data.title} · DevHarbour</title></svelte:head>

<div
	class="fixed inset-x-0 flex flex-col bg-m-screen"
	style:top="var(--visual-viewport-top, 0px)"
	style:height="var(--visual-viewport-height, 100dvh)"
>
	<header
		class="shrink-0 bg-m-screen"
		style:padding-top="var(--mobile-safe-area-top, env(safe-area-inset-top, 0px))"
	>
		{#if !immersive}
			<div class="flex h-[52px] items-center gap-1 border-b border-m-edge px-1">
				<a
					href={library}
					aria-label="Back to Artifacts"
					class="grid size-11 shrink-0 place-items-center text-m-frost"><ChevronLeft size={28} /></a
				>
				{#if data.runner}
					<button
						type="button"
						onclick={() => (switcher = 'app')}
						class="flex min-h-11 min-w-0 flex-1 flex-col justify-center text-left"
					>
						<span class="flex max-w-full items-center gap-1.5 font-semibold"
							><span class="truncate">{data.title}</span><ChevronDown
								size={16}
								class="shrink-0 text-m-dim"
							/></span
						>
						<span class="max-w-full truncate font-mono text-sm text-m-dim">{data.runner.label}</span
						>
					</button>
				{:else}
					<h1 class="min-w-0 flex-1 truncate font-semibold">{data.title}</h1>
				{/if}
				{#if active}
					<MIconButton icon={Maximize2} label="Full screen" onclick={() => (immersive = true)} />
					<MIconButton
						icon={MoreHorizontal}
						label="Artifact options"
						onclick={() => (switcher = 'options')}
					/>
				{/if}
			</div>
		{/if}
	</header>
	<div class="relative min-h-0 flex-1 overflow-hidden" bind:clientWidth={frameWidth}>
		{#each loaded as entry (`${entry.id}:${entry.generation}`)}
			{@const visible = entry.id === active?.id}
			<iframe
				src={entry.src}
				title={entry.title}
				inert={!visible}
				aria-hidden={!visible}
				class="absolute inset-0 size-full border-0 bg-white"
				class:invisible={!visible}
				style:width={visible && desktopCanvas && !data.isPage ? '1024px' : undefined}
				style:height={visible && desktopCanvas && !data.isPage
					? `${100 / canvasScale}%`
					: undefined}
				style:transform={visible && desktopCanvas && !data.isPage
					? `scale(${canvasScale})`
					: undefined}
				style:transform-origin="top left"
			></iframe>
		{/each}
		{#if !active}
			<div class="grid h-full place-content-center gap-3 px-8 text-center">
				<h2 class="text-xl font-semibold">This runner is not available</h2>
				<p class="text-m-dim">It may have stopped. Return to Artifacts to choose a runner.</p>
				<a href={library} class="grid min-h-11 place-items-center font-semibold text-m-frost"
					>Back to Artifacts</a
				>
			</div>
		{/if}
		{#if immersive}
			<button
				type="button"
				class="absolute top-2 left-1/2 flex min-h-11 -translate-x-1/2 items-center gap-2 rounded-full bg-m-screen px-4 text-sm font-semibold text-m-frost shadow-md"
				onclick={() => (immersive = false)}><Minimize2 size={16} />Exit full screen</button
			>
		{/if}
	</div>
	{#if !data.isPage && runningCount}
		<div
			class="flex shrink-0 justify-center border-t border-m-edge bg-m-screen"
			style:padding-bottom="env(safe-area-inset-bottom)"
		>
			<button
				type="button"
				class="flex min-h-11 touch-none items-center gap-2 px-4 text-sm font-semibold text-m-frost"
				onpointerdown={(event) => {
					pullStart = event.clientY;
					event.currentTarget.setPointerCapture(event.pointerId);
				}}
				onpointerup={releaseBar}
				onpointercancel={() => (pullStart = undefined)}
				onclick={() => (switcher = 'all')}><ChevronUp size={16} />{runningCount} running</button
			>
		</div>
	{/if}
</div>

<MSheet
	open={switcher !== null}
	title={stopTarget
		? 'Stop runner'
		: switcher === 'options'
			? 'Artifact options'
			: switcher === 'app'
				? `${data.title} runners`
				: 'Running artifacts'}
	closeDisabled={stopping}
	onClose={() => {
		switcher = null;
		stopTarget = undefined;
	}}
>
	{#if stopTarget}
		<form
			method="POST"
			action="?/stop"
			class="space-y-4 px-4"
			use:enhance={() => {
				const target = stopTarget;
				stopping = true;
				return async ({ result, update }) => {
					try {
						await update({ reset: false });
						if (result.type === 'success' && target) {
							const key = `${target.id}:${target.runner.kind}:${target.runner.ref}`;
							loaded = loaded.filter((entry) => entry.id !== key);
							stopTarget = undefined;
						}
					} finally {
						stopping = false;
					}
				};
			}}
		>
			<input type="hidden" name="id" value={stopTarget.id} />
			<input type="hidden" name="kind" value={stopTarget.runner.kind} />
			<input type="hidden" name="ref" value={stopTarget.runner.ref} />
			<p class="text-m-dim">
				Stop {stopTarget.name} · {stopTarget.runner.label}? Other runners and saved files stay in
				place.
			</p>
			{#if form?.message}<p role="alert" class="text-m-stop">{form.message}</p>{/if}
			<div class="grid grid-cols-2 gap-2">
				<button
					type="button"
					onclick={() => (stopTarget = undefined)}
					disabled={stopping}
					class="min-h-11 rounded-xl bg-m-raised font-semibold">Cancel</button
				>
				<button
					disabled={stopping}
					class="min-h-11 rounded-xl bg-m-stop font-semibold text-m-screen"
					>{stopping ? 'Stopping…' : 'Stop runner'}</button
				>
			</div>
		</form>
	{:else if switcher === 'options' && active}
		<MGroup>
			<MRow
				title="Reload"
				onclick={() => {
					if (active) loaded = reloadLoaded(loaded, active.id);
					switcher = null;
				}}
			>
				{#snippet icon()}<RotateCw size={16} />{/snippet}
			</MRow>
			{#if !data.isPage}
				<MRow
					title={desktopCanvas ? 'Use phone layout' : 'Use desktop canvas'}
					subtitle="Display preference for this app on this device"
					onclick={toggleCanvas}
				/>
			{/if}
		</MGroup>
		<!-- eslint-disable svelte/no-navigation-without-resolve -- active.src is built with resolve above -->
		<a
			href={active.src}
			target="_blank"
			rel="noopener noreferrer"
			class="mx-4 grid min-h-11 place-items-center rounded-xl bg-m-raised text-sm font-semibold text-m-frost"
			>Open in browser tab</a
		>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{:else if switcher === 'all'}
		{#if runningCount}
			<p class="mx-4 mb-3 text-sm text-m-dim">
				Tap to switch. Swipe up on a card to stop its runner.
			</p>
			<div class="flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pt-4 pb-3">
				{#each data.running as app (app.id)}
					{#each app.runners as runner (`${runner.kind}:${runner.ref}`)}
						<MRunnerCard
							id={app.id}
							name={app.name}
							{runner}
							current={app.id === data.id &&
								runner.kind === data.runner?.kind &&
								runner.ref === data.runner?.ref}
							onOpen={() => showRunner(app.id, runner)}
							onStop={() => (stopTarget = { id: app.id, name: app.name, runner })}
						/>
					{/each}
				{/each}
			</div>
		{:else}
			<p class="px-4 text-m-dim">No runners are active. Start one from Artifacts.</p>
		{/if}
	{:else if switcher === 'app'}
		{#each data.running.filter((app) => app.id === data.id) as app (app.id)}
			<MGroup title={app.name}>
				{#each app.runners as runner (`${runner.kind}:${runner.ref}`)}
					<MRow
						title={runner.label}
						subtitle={runner.ref === data.runner?.ref && runner.kind === data.runner?.kind
							? 'Open now'
							: runner.kind === 'branch'
								? 'Branch'
								: 'Version'}
						onclick={() => showRunner(app.id, runner)}
						mono
					/>
				{/each}
			</MGroup>
		{/each}
	{/if}
</MSheet>
