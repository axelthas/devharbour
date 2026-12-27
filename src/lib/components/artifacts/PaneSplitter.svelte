<script lang="ts">
	import { onMount } from 'svelte';
	import {
		artifactPanes,
		PANE_DEFAULT_WIDTH,
		PANE_MIN_WIDTH,
		PREVIEW_MIN_WIDTH,
		type ArtifactPane
	} from '$lib/artifactPanes.svelte';

	interface Props {
		/** The pane that this handle resizes. */
		pane: ArtifactPane;
		/** The id of the pane element, a sibling of this handle. */
		controls: string;
		/** The side of the editor that the pane is on. */
		side: 'left' | 'right';
		label: string;
	}
	let { pane, controls, side, label }: Props = $props();
	let handle = $state<HTMLElement>();

	onMount(() => artifactPanes.load());

	/** The largest width that leaves the preview and the other pane their space. */
	function maxWidth() {
		const row = handle?.parentElement;
		if (!row) return undefined;
		let others = 0;
		for (const child of row.children)
			if (child.tagName === 'ASIDE' && child.id !== controls)
				others += child.getBoundingClientRect().width;
		return row.clientWidth - others - PREVIEW_MIN_WIDTH;
	}

	/**
	 * Drag the pane edge. Pointer capture keeps the drag on the handle while the pointer
	 * crosses the preview frame, which would otherwise receive the events.
	 */
	function startResize(event: PointerEvent) {
		const target = document.getElementById(controls);
		if (event.button !== 0 || !handle || !target) return;
		event.preventDefault();
		const grip = handle;
		// Measure from the start of the drag, so the edge does not jump to the pointer.
		const start = target.getBoundingClientRect().width;
		const from = event.clientX;
		const max = maxWidth();
		const move = (next: PointerEvent) => {
			const distance = next.clientX - from;
			artifactPanes.set(pane, start + (side === 'left' ? distance : -distance), max);
		};
		const stop = () => {
			grip.removeEventListener('pointermove', move);
			grip.removeEventListener('pointerup', stop);
			grip.removeEventListener('pointercancel', stop);
			document.body.style.userSelect = '';
		};
		grip.setPointerCapture(event.pointerId);
		document.body.style.userSelect = 'none';
		grip.addEventListener('pointermove', move);
		grip.addEventListener('pointerup', stop);
		grip.addEventListener('pointercancel', stop);
	}

	/** Arrow keys move the edge in steps of 16 px. Home restores the default width. */
	function resizeWithKeys(event: KeyboardEvent) {
		const toPreview = side === 'left' ? 'ArrowRight' : 'ArrowLeft';
		const toPane = side === 'left' ? 'ArrowLeft' : 'ArrowRight';
		const step = event.key === toPreview ? 16 : event.key === toPane ? -16 : 0;
		if (step) artifactPanes.set(pane, artifactPanes.widths[pane] + step, maxWidth());
		else if (event.key === 'Home') artifactPanes.set(pane, PANE_DEFAULT_WIDTH);
		else return;
		event.preventDefault();
	}
</script>

<!-- The WAI-ARIA window splitter is a focusable separator controlled by arrows and Home. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
	bind:this={handle}
	role="separator"
	aria-orientation="vertical"
	aria-label={label}
	aria-controls={controls}
	aria-valuemin={PANE_MIN_WIDTH}
	aria-valuenow={artifactPanes.widths[pane]}
	tabindex="0"
	title="Drag to resize. Double-click to restore the default width."
	onpointerdown={startResize}
	ondblclick={() => artifactPanes.set(pane, PANE_DEFAULT_WIDTH)}
	onkeydown={resizeWithKeys}
	class="group hidden w-1.5 shrink-0 cursor-col-resize touch-none items-center justify-center bg-[#d8dee9] transition-colors outline-none hover:bg-[#5e81ac]/60 focus-visible:bg-[#5e81ac] @3xl/artifact-editor:flex dark:bg-[#434c5e]"
>
	<span class="h-10 w-0.5 rounded-full bg-[#4c566a]/40 group-hover:bg-white dark:bg-[#d8dee9]/30"
	></span>
</div>
