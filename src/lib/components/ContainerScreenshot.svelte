<script lang="ts">
	import { resolve } from '$app/paths';
	import { Camera, Download, RefreshCw, X } from 'lucide-svelte';
	import { onDestroy } from 'svelte';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import type { ContainerData } from '$lib/types';
	import type { ScreenshotQuality } from '$lib/screenshotQuality';

	interface Props {
		container: ContainerData;
	}
	let { container }: Props = $props();
	let dialog: HTMLDialogElement;
	let image = $state('');
	let busy = $state(false);
	let failure = $state('');
	let brighten = $state(false);
	let quality = $state<ScreenshotQuality>('balanced');
	let dimensions = $state('');
	let actualSize = $state(false);
	let pending: AbortController | undefined;
	const uid = $props.id();
	const name = $derived(container.composeService ?? container.projectName);
	const control =
		'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-semibold hover:bg-[#d8dee9] focus-visible:ring-2 focus-visible:ring-[#81a1c1] disabled:opacity-50 dark:hover:bg-[#434c5e]';

	/** Discard the client-side image and abort work when the viewer closes. */
	function clear() {
		pending?.abort();
		pending = undefined;
		if (image) URL.revokeObjectURL(image);
		image = '';
		dimensions = '';
		busy = false;
		failure = '';
	}
	onDestroy(clear);

	/** Request one fresh image with the selected quality and brightness. */
	async function capture() {
		clear();
		const attempt = new AbortController();
		pending = attempt;
		busy = true;
		try {
			const path = resolve('/api/containers/[id]/screenshot', { id: container.id });
			const query = new SvelteURLSearchParams({ quality });
			if (brighten) query.set('boost', '1');
			const response = await fetch(`${path}?${query}`, {
				method: 'POST',
				signal: attempt.signal
			});
			if (!response.ok) {
				const body = await response.json().catch(() => null);
				throw new Error(body?.message ?? 'Could not capture this display.');
			}
			if (response.headers.get('content-type') !== 'image/jpeg')
				throw new Error('DevHarbour did not return a screenshot.');
			const blob = await response.blob();
			if (!attempt.signal.aborted) image = URL.createObjectURL(blob);
		} catch (cause) {
			if (!attempt.signal.aborted)
				failure = cause instanceof Error ? cause.message : 'Could not capture this display.';
		} finally {
			if (pending === attempt) {
				pending = undefined;
				busy = false;
			}
		}
	}

	/** Open the modal without activating the surrounding row. */
	function open(event: MouseEvent) {
		event.stopPropagation();
		actualSize = false;
		dialog.showModal();
		void capture();
	}
</script>

<button
	type="button"
	class={control}
	aria-label={`Capture screenshot: ${name}`}
	title="Capture screenshot"
	onclick={open}
>
	<Camera size={15} aria-hidden="true" />
	<span class="hidden lg:inline">Screenshot</span>
</button>

<dialog
	bind:this={dialog}
	aria-labelledby={`${uid}-title`}
	onclose={clear}
	class="m-auto max-h-[92dvh] w-[min(72rem,calc(100%-2rem))] overflow-auto rounded-xl border border-[#d8dee9] bg-[#eceff4] text-[#2e3440] shadow-xl backdrop:bg-black/60 dark:border-[#4c566a] dark:bg-[#2e3440] dark:text-[#eceff4]"
>
	<header class="flex items-start justify-between gap-4 px-5 py-4">
		<div class="min-w-0">
			<h2 id={`${uid}-title`} class="text-lg font-bold">Container screenshot</h2>
			<p class="truncate text-sm opacity-75">
				{name} · View only{dimensions ? ` · ${dimensions}` : ''}
			</p>
		</div>
		<button
			type="button"
			class={control}
			aria-label="Close screenshot"
			onclick={() => dialog.close()}><X size={18} /></button
		>
	</header>
	<div
		class="grid max-h-[68dvh] min-h-40 overflow-auto bg-[#242933] text-[#eceff4]"
		class:place-items-center={!actualSize || !image}
	>
		{#if busy}<p class="p-5 text-sm" role="status">Capturing display…</p>
		{:else if failure}<p class="p-5 text-center text-sm text-[#ebcb8b]" role="alert">{failure}</p>
		{:else if image}<img
				src={image}
				alt={`Screenshot of ${name}`}
				class={actualSize ? 'max-w-none' : 'max-h-[68dvh] w-full object-contain'}
				onload={({ currentTarget }) => {
					if (currentTarget instanceof HTMLImageElement)
						dimensions = `${currentTarget.naturalWidth} × ${currentTarget.naturalHeight}`;
				}}
			/>
		{/if}
	</div>
	<footer class="flex flex-wrap items-center gap-2 px-4 py-3">
		<label class="flex items-center gap-2 px-1 text-sm">
			Quality
			<select
				bind:value={quality}
				disabled={busy}
				onchange={() => void capture()}
				class="rounded-md border border-[#d8dee9] px-2 py-1 dark:border-[#4c566a] dark:bg-[#3b4252]"
			>
				<option value="compact">Compact</option>
				<option value="balanced">Balanced</option>
				<option value="native">Full resolution</option>
			</select>
		</label>
		<label class="mr-auto flex items-center gap-2 px-1 text-sm">
			<input
				type="checkbox"
				bind:checked={brighten}
				disabled={busy}
				onchange={() => void capture()}
			/> Brighten
		</label>
		<button type="button" class={control} disabled={busy} onclick={() => void capture()}
			><RefreshCw size={15} /> Capture again</button
		>
		{#if image}
			<button
				type="button"
				class={control}
				aria-pressed={actualSize}
				onclick={() => (actualSize = !actualSize)}>Actual size</button
			>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the browser-generated blob URL is not an app route -->
			<a class={control} href={image} download={`${name}-screenshot.jpg`}
				><Download size={15} /> Download</a
			>{/if}
	</footer>
</dialog>
