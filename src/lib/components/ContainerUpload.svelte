<script lang="ts">
	import { Copy, Upload } from 'lucide-svelte';

	interface Props {
		id: string;
		name: string;
	}
	let { id, name }: Props = $props();
	let picker: HTMLInputElement;
	let busy = $state(false);
	let progress = $state('');
	let results = $state<{ path: string; name: string }[]>([]);
	let notice = $state('');

	/** Send one file as bytes and report browser-to-server progress. */
	function send(file: File, target: string): Promise<{ path: string; name: string }> {
		return new Promise((resolve, reject) => {
			const request = new XMLHttpRequest();
			request.open('POST', `/api/containers/${target}/uploads`);
			request.responseType = 'json';
			request.timeout = 6 * 60_000;
			request.setRequestHeader('Content-Type', 'application/octet-stream');
			request.setRequestHeader('X-DevHarbour-Filename', encodeURIComponent(file.name));
			request.upload.onprogress = ({ lengthComputable, loaded, total }) => {
				progress =
					lengthComputable && loaded < total
						? `Uploading ${file.name}: ${Math.floor((100 * loaded) / total)}%`
						: `Saving ${file.name} to the inbox`;
			};
			request.onload = () => {
				if (request.status === 201 && typeof request.response?.path === 'string')
					resolve(request.response);
				else reject(new Error(request.response?.message ?? 'Upload failed.'));
			};
			request.onerror =
				request.ontimeout =
				request.onabort =
					() => reject(new Error('Upload interrupted.'));
			request.send(file);
		});
	}

	/** Use the selected container for all files in this batch. */
	export async function upload(files: FileList) {
		if (busy || !files.length) return;
		const target = id;
		const selected = [...files];
		busy = true;
		notice = '';
		try {
			for (const file of selected) {
				progress = `Uploading ${file.name}`;
				const saved = await send(file, target);
				results = [saved, ...results.filter((entry) => entry.path !== saved.path)].slice(0, 20);
			}
		} catch (cause) {
			notice = cause instanceof Error ? cause.message : 'Upload failed.';
		} finally {
			busy = false;
			progress = '';
		}
	}

	/** Copy only the final path returned by the server. */
	async function copy(path: string) {
		try {
			await navigator.clipboard.writeText(path);
		} catch {
			notice = 'Could not copy the path. Select the path to copy it.';
		}
	}
</script>

<div class="relative ml-2">
	<input
		bind:this={picker}
		type="file"
		multiple
		hidden
		onchange={(event) => {
			const files = event.currentTarget.files;
			if (files) void upload(files);
			event.currentTarget.value = '';
		}}
	/>
	<button
		type="button"
		aria-label={`Upload files to ${name}`}
		disabled={busy}
		onclick={() => picker.click()}
		class="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-[#4c566a] hover:bg-[#e5e9f0] disabled:opacity-60 dark:text-[#d8dee9] dark:hover:bg-[#434c5e]"
	>
		<Upload size={14} /> Upload
	</button>
	{#if progress}<span role="status" class="text-xs">{progress}</span>{/if}
	{#if notice}<span role="alert" class="text-xs text-[#bf616a]">{notice}</span>{/if}
	{#if results.length}
		<details class="text-xs">
			<summary class="cursor-pointer">Inbox · {results.length}</summary>
			<ul
				class="absolute right-0 z-10 grid w-72 max-w-[80vw] gap-2 rounded-lg border border-[#d8dee9] bg-[#eceff4] p-3 shadow-lg dark:border-[#4c566a] dark:bg-[#2e3440]"
			>
				{#each results as file (file.path)}
					<li class="flex items-start gap-2">
						<span class="min-w-0 flex-1 font-mono break-all">{file.path}</span>
						<button
							type="button"
							aria-label={`Copy path of ${file.name}`}
							onclick={() => void copy(file.path)}><Copy size={14} /></button
						>
					</li>
				{/each}
			</ul>
		</details>
	{/if}
</div>
