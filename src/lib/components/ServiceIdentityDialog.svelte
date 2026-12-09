<script lang="ts">
	import RequestError from './RequestError.svelte';
	import { isAppContainer } from '$lib/devcontainerIdentity';
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { SERVICE_APPS, type ServiceOverride } from '$lib/serviceIdentity';
	import { serviceGraphic } from '$lib/servicePresentation';
	import type { ContainerData, ServicePortPolicy } from '$lib/types';

	let {
		container,
		port,
		policy,
		onClose,
		onSaved
	}: {
		container: ContainerData;
		port: string;
		policy: ServicePortPolicy;
		onClose: () => void;
		onSaved: () => void;
	} = $props();
	const initial = $derived(container.serviceIdentities?.[port]);
	let settings = $state<ServiceOverride>({
		name: '',
		protocol: 'http',
		app: 'web',
		path: '/',
		launch: 'viewer',
		allowInViewer: false
	});
	let dialog: HTMLDialogElement;
	let busy = $state(false);
	let failure = $state('');
	let pathError = $state(false);
	const uid = $props.id();
	const preview = $derived(serviceGraphic(port, { ...settings, source: 'yours' }));
	const Icon = $derived(preview.icon);

	onMount(() => {
		settings = {
			name: serviceGraphic(port, initial).name,
			protocol: container.serviceAppProtocols?.[port] ?? policy[port] ?? 'http',
			app: 'web',
			path: '/',
			launch: 'viewer',
			allowInViewer: false,
			...initial
		};
		dialog.showModal();
	});

	/** Save the current values or remove the local layer without touching project files. */
	async function persist(method: 'PUT' | 'DELETE') {
		if (busy) return;
		if (method === 'PUT' && settings.protocol !== 'off' && !settings.path.startsWith('/')) {
			pathError = true;
			return;
		}
		busy = true;
		failure = '';
		try {
			const response = await fetch(resolve('/api/services/identities'), {
				method,
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ containerId: container.id, port, settings })
			});
			if (!response.ok) {
				const data = await response.json().catch(() => null);
				failure =
					response.status < 500
						? (data?.message ?? 'Could not save service settings.')
						: 'Could not write DevHarbour service settings.';
				return;
			}
			onSaved();
			dialog.close();
		} catch {
			failure = 'Could not reach DevHarbour. Try again.';
		} finally {
			busy = false;
		}
	}
</script>

<dialog
	bind:this={dialog}
	aria-labelledby={`${uid}-title`}
	onclose={onClose}
	oncancel={(event) => {
		if (busy) event.preventDefault();
	}}
	class="m-auto max-h-[90dvh] w-[min(26rem,calc(100%-2rem))] rounded-xl border border-[#d8dee9] bg-[#eceff4] p-5 text-[#2e3440] shadow-xl backdrop:bg-black/50 dark:border-[#4c566a] dark:bg-[#2e3440] dark:text-[#eceff4]"
>
	<form
		class="grid gap-3"
		onsubmit={(event) => {
			event.preventDefault();
			void persist('PUT');
		}}
	>
		<div class="flex items-center gap-3">
			<Icon size={24} class={preview.accent} />
			<div>
				<h2 id={`${uid}-title`} class="text-lg font-bold">
					{isAppContainer(container) ? 'Configure app' : 'Configure service'}
				</h2>
				<p class="text-sm">
					{container.composeService ?? container.projectName} · {port}{container.ports[port]
						? ` → ${container.ports[port]}`
						: ''}
				</p>
			</div>
		</div>
		<label class="grid gap-1 text-sm font-semibold"
			>Name<input
				required
				maxlength="40"
				bind:value={settings.name}
				class="rounded-md bg-transparent"
			/></label
		>
		<label class="grid gap-1 text-sm font-semibold"
			>Protocol<select bind:value={settings.protocol} class="rounded-md dark:bg-[#3b4252]"
				><option value="http">HTTP</option><option value="https">HTTPS</option><option value="off"
					>Not a web service</option
				></select
			></label
		>
		{#if settings.protocol !== 'off'}
			<label class="grid gap-1 text-sm font-semibold"
				>App type<select bind:value={settings.app} class="rounded-md dark:bg-[#3b4252]"
					>{#each SERVICE_APPS as app (app)}<option value={app}>{app}</option>{/each}</select
				></label
			>
			<label class="grid gap-1 text-sm font-semibold"
				>Start path<input
					required
					maxlength="512"
					bind:value={settings.path}
					oninput={() => (pathError = false)}
					aria-invalid={pathError}
					aria-describedby={pathError ? `${uid}-path-error` : undefined}
					placeholder="/"
					class="rounded-md bg-transparent"
				/>
				{#if pathError}<span
						id={`${uid}-path-error`}
						role="alert"
						class="font-normal text-[#963c46] dark:text-[#e3969e]"
						>Start the path with /, for example /ui/.</span
					>{/if}
			</label>
			<label class="grid gap-1 text-sm font-semibold"
				>Open by default<select bind:value={settings.launch} class="rounded-md dark:bg-[#3b4252]"
					><option value="viewer">Prefer DevHarbour</option><option value="direct"
						>Open directly in a new tab</option
					></select
				></label
			>
			<p class="text-xs">
				{isAppContainer(container)
					? 'This container is in the dock, so this app opens inside DevHarbour. Protocol is between DevHarbour and the app. In-app viewing requires an isolated HTTPS service origin.'
					: 'Add this container to the dock to open its ports inside DevHarbour.'}
			</p>
		{/if}
		<p class="text-xs">
			Saved on this DevHarbour instance. Container rebuilds keep this setting when the service
			identity stays the same.
		</p>
		<RequestError message={failure} source="Service settings" />
		<div class="flex flex-wrap justify-end gap-2 text-sm">
			{#if initial?.source === 'yours'}<button
					type="button"
					disabled={busy}
					class="mr-auto rounded px-2 py-1 underline"
					onclick={() => void persist('DELETE')}>Reset to default</button
				>{/if}
			<button
				type="button"
				disabled={busy}
				class="rounded px-3 py-1 hover:bg-black/10"
				onclick={() => dialog.close()}>Cancel</button
			>
			<button
				type="submit"
				disabled={busy}
				class="rounded bg-[#5e81ac] px-3 py-1 font-semibold text-white disabled:opacity-50"
				>{busy ? 'Saving…' : 'Save'}</button
			>
		</div>
	</form>
</dialog>
