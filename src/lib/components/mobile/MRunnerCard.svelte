<script lang="ts">
	import { resolve } from '$app/paths';
	import { Square } from 'lucide-svelte';
	import type { ArtifactRunner } from '$lib/runningArtifacts';
	import MDot from './MDot.svelte';

	interface Props {
		id: string;
		name: string;
		runner: ArtifactRunner;
		current?: boolean;
		onOpen: () => void;
		onStop: () => void;
	}
	let { id, name, runner, current = false, onOpen, onStop }: Props = $props();
	let start: { x: number; y: number; pointer: number } | undefined;
	let offset = $state(0);
	let suppressClick = false;

	/** Keep horizontal scrolling native and use only an upward pull to request a stop. */
	function begin(event: PointerEvent & { currentTarget: HTMLButtonElement }) {
		if (!event.isPrimary || event.button !== 0) return;
		suppressClick = false;
		start = { x: event.clientX, y: event.clientY, pointer: event.pointerId };
		event.currentTarget.setPointerCapture(event.pointerId);
	}

	/** Give the card slight resistance as it follows the pointer. */
	function move(event: PointerEvent) {
		if (start?.pointer !== event.pointerId) return;
		const y = start.y - event.clientY;
		if (y > Math.abs(start.x - event.clientX)) offset = (-90 * y) / (y + 100);
		else offset = 0;
	}

	/** A flick asks to stop; it never stops a runner directly. */
	function end(event: PointerEvent) {
		if (start?.pointer !== event.pointerId) return;
		const y = start.y - event.clientY;
		const x = Math.abs(start.x - event.clientX);
		suppressClick = event.type === 'pointercancel' || Math.max(x, Math.abs(y)) > 12;
		start = undefined;
		offset = 0;
		if (event.type === 'pointerup' && y > 65 && y > x * 1.3) onStop();
	}
</script>

<article
	class="w-[min(66vw,260px)] shrink-0 snap-center overflow-hidden rounded-[18px] border bg-m-surface {current
		? 'border-m-frost'
		: 'border-m-edge'}"
	style:transform={`translateY(${offset}px)`}
>
	<button
		type="button"
		class="block w-full touch-pan-x text-left"
		aria-label={`Open ${name} ${runner.label}`}
		aria-current={current ? 'true' : undefined}
		onpointerdown={begin}
		onpointermove={move}
		onpointerup={end}
		onpointercancel={end}
		onclick={(event) => {
			if (!suppressClick || event.detail === 0) onOpen();
		}}
	>
		<img
			src={resolve('/api/artifacts/apps/[id]/preview', { id })}
			alt=""
			draggable="false"
			loading="lazy"
			class="aspect-video w-full bg-m-raised object-cover"
		/>
		<span class="block px-3 pt-3 font-semibold [overflow-wrap:anywhere]">{name}</span>
		<span class="flex items-center gap-2 px-3 pb-3 text-sm text-m-dim"
			><MDot state="running" /><span class="truncate font-mono">{runner.label}</span></span
		>
	</button>
	<button
		type="button"
		class="flex min-h-11 w-full items-center justify-center gap-2 border-t border-m-edge text-sm font-semibold text-m-stop"
		aria-label={`Stop ${name} ${runner.label}`}
		onclick={onStop}><Square size={14} /> Stop</button
	>
</article>
