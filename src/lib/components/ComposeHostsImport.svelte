<script lang="ts">
	import ComposeHostsReview from './ComposeHostsReview.svelte';

	interface Props {
		id: string;
		network: string;
		onClose: () => void;
		onChanged?: () => void;
	}
	let { id, network, onClose, onChanged }: Props = $props();
	let writing = $state(false);
	const uid = $props.id();
	/** Open the native dialog as soon as it is attached. */
	function show(dialog: HTMLDialogElement) {
		dialog.showModal();
	}
</script>

<dialog
	{@attach show}
	onclose={onClose}
	oncancel={(event) => {
		if (writing) event.preventDefault();
	}}
	aria-labelledby={uid}
	class="m-auto max-h-[85vh] w-[min(95vw,44rem)] space-y-4 overflow-auto rounded-xl border border-[#4c566a] bg-[#eceff4] p-5 text-[#2e3440] backdrop:bg-black/50 dark:bg-[#2e3440] dark:text-[#eceff4]"
>
	<div class="flex items-start justify-between gap-4">
		<div>
			<h2 id={uid} class="font-bold">Import hosts from Compose</h2>
			<p class="font-mono text-xs break-all">{network}</p>
		</div>
		<form method="dialog">
			<button
				type="submit"
				class="rounded-lg border border-[#4c566a]/50 px-3 py-1 text-sm"
				disabled={writing}>Close</button
			>
		</form>
	</div>
	<ComposeHostsReview {id} {network} {onChanged} bind:writing />
</dialog>
