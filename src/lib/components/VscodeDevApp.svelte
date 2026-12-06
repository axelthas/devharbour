<script lang="ts">
	/**
	 * The vscode.dev page of one container. It names the terms of a VS Code tunnel, starts
	 * the tunnel on the operator's command, shows the real start steps and the GitHub device
	 * code, and links to vscode.dev. It never loads vscode.dev in a frame.
	 */
	import {
		Check,
		CircleAlert,
		Copy,
		ExternalLink,
		LoaderCircle,
		Play,
		Square,
		Trash2
	} from 'lucide-svelte';
	import { resolve } from '$app/paths';
	import type { VscodeDevStore } from '$lib/vscodeDev.svelte';
	import { GITHUB_DEVICE_URL } from '$lib/vscodeDevTypes';

	interface Props {
		store: VscodeDevStore;
		/** Container ID of the route. */
		container: string;
		/** Display name of the container. */
		title: string;
		/** False while the container is stopped or unknown. */
		running: boolean;
	}
	let { store, container, title, running }: Props = $props();

	const tunnel = $derived(store.tunnelFor(container));
	const failure = $derived(store.errors[container]);
	const busy = $derived(Boolean(store.busy[container]));
	// Accept an address of vscode.dev only. The server builds it from the tunnel name.
	const address = $derived(
		tunnel?.url?.startsWith('https://vscode.dev/tunnel/') ? tunnel.url : undefined
	);
	let agreed = $state(false);
	let copied = $state(false);

	/** Copy the device code, and confirm it for two seconds. */
	async function copyCode(code: string) {
		try {
			await navigator.clipboard.writeText(code);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			// The operator can select the code.
		}
	}
</script>

<div class="pointer-events-auto absolute inset-0 grid place-items-center overflow-auto p-6">
	<div class="w-full max-w-xl space-y-4">
		{#if store.expired}
			<p>Your dashboard session expired.</p>
			<a class="underline" href={resolve('/login')}>Sign in</a>
		{:else if !store.loaded}
			<p class="text-sm opacity-80" role="status">Reading the tunnel state</p>
		{:else if !store.status.enabled}
			<p class="font-semibold">vscode.dev is not enabled in this deployment.</p>
			<p class="text-sm opacity-80">
				A tunnel sends editor traffic through a Microsoft service. Start DevHarbour with
				<code class="font-mono">VSCODE_DEV_ENABLED=1</code> to enable it.
			</p>
		{:else if !tunnel}
			<h2 class="font-semibold">Open {title} in vscode.dev</h2>
			<p class="text-sm">
				DevHarbour starts a VS Code tunnel in this container. vscode.dev then opens the project in a
				new browser tab. VS Code Server and its extensions run in the container.
			</p>
			<!-- eslint-disable svelte/no-navigation-without-resolve -- fixed addresses of the Microsoft terms -->
			<ul class="list-disc space-y-1 pl-5 text-sm">
				<li>
					The tunnel uses the Microsoft dev tunnels service. Editor traffic leaves the tailnet.
				</li>
				<li>
					The
					<a
						class="underline"
						href="https://aka.ms/vscode-server-license"
						target="_blank"
						rel="noopener noreferrer">Visual Studio Code Server License Terms</a
					>
					and the
					<a
						class="underline"
						href="https://privacy.microsoft.com/en-US/privacystatement"
						target="_blank"
						rel="noopener noreferrer">Microsoft Privacy Statement</a
					> apply.
				</li>
				<li>
					The tunnel is registered to the GitHub account that signs in. An account can register 10
					tunnels. At that limit, the VS Code CLI deletes an unused tunnel of the account.
				</li>
				<li>The container needs outbound HTTPS access and CA certificates.</li>
			</ul>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{#if !store.status.accepted}
				<label class="flex items-start gap-2 text-sm">
					<input type="checkbox" class="mt-0.5 rounded" bind:checked={agreed} />
					<span>I accept these terms for the tunnels that this DevHarbour starts.</span>
				</label>
			{/if}
			{#if failure}
				<p class="flex items-start gap-2 text-sm text-[#bf616a]" role="alert">
					<CircleAlert size={16} class="mt-0.5 shrink-0" />{failure}
				</p>
			{/if}
			<button
				type="button"
				class="action primary"
				disabled={!running || busy || (!store.status.accepted && !agreed)}
				onclick={() => void store.start(container, !store.status.accepted)}
				><Play size={15} />Start tunnel</button
			>
			{#if !running}<p class="text-sm opacity-80">Start the container first.</p>{/if}
		{:else if tunnel.state === 'failed'}
			<p class="flex items-center gap-2 font-semibold text-[#bf616a]" role="alert">
				<CircleAlert size={18} /> The tunnel did not start
			</p>
			<p class="text-sm break-words">{failure ?? tunnel.message}</p>
			<div class="flex flex-wrap gap-2">
				<button
					type="button"
					class="action"
					disabled={!running || busy}
					onclick={() => void store.start(container)}>Try again</button
				>
				<button
					type="button"
					class="action danger"
					disabled={busy}
					title="Unregister the tunnel from the GitHub account and sign the CLI out in this container"
					onclick={() => void store.stop(container, true)}><Trash2 size={14} />Remove</button
				>
			</div>
		{:else if tunnel.state === 'starting'}
			<p class="font-semibold" role="status">Starting the tunnel in {tunnel.containerName}</p>
			<ol class="space-y-2 text-sm">
				{#each tunnel.steps as item, index (index)}
					<li class="flex items-center gap-2 {item.state === 'pending' ? 'opacity-60' : ''}">
						{#if item.state === 'done'}<Check size={16} class="shrink-0 text-[#a3be8c]" />
						{:else if item.state === 'active'}<LoaderCircle
								size={16}
								class="shrink-0 text-[#88c0d0] motion-safe:animate-spin"
							/>
						{:else}<span class="grid size-4 shrink-0 place-items-center" aria-hidden="true"
								><span class="size-1.5 rounded-full bg-current opacity-60"></span></span
							>{/if}
						<span>{item.text}</span>
					</li>
				{/each}
			</ol>
			{#if tunnel.signIn}
				<div class="space-y-3 rounded-lg border border-[#4c566a]/40 p-4">
					<p class="text-sm">
						GitHub registers the tunnel to your account. Open the GitHub device page and enter this
						code:
					</p>
					<div class="flex items-center gap-3">
						<code class="font-mono text-2xl font-semibold tracking-widest select-all"
							>{tunnel.signIn.code}</code
						>
						<button
							type="button"
							class="action"
							aria-label="Copy the device code"
							onclick={() => void copyCode(tunnel.signIn?.code ?? '')}
							>{#if copied}<Check size={14} />Copied{:else}<Copy size={14} />Copy{/if}</button
						>
					</div>
					<!-- eslint-disable svelte/no-navigation-without-resolve -- the fixed GitHub device page -->
					<a
						class="action primary"
						href={GITHUB_DEVICE_URL}
						target="_blank"
						rel="noopener noreferrer"><ExternalLink size={15} />Open github.com/login/device</a
					>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
					<p class="text-xs opacity-70">
						The code is valid for 15 minutes. The sign-in stays in this container, for the user
						<span class="font-mono">{tunnel.user}</span>.
					</p>
				</div>
			{/if}
			<button
				type="button"
				class="action"
				disabled={busy}
				onclick={() => void store.stop(container)}><Square size={13} />Cancel</button
			>
		{:else}
			<p class="flex items-center gap-2 font-semibold" role="status">
				<Check size={18} class="text-[#a3be8c]" /> The tunnel runs in {tunnel.containerName}
			</p>
			<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
				<dt class="opacity-70">Tunnel</dt>
				<dd class="font-mono">{tunnel.name}</dd>
				<dt class="opacity-70">User</dt>
				<dd class="font-mono">{tunnel.user}</dd>
				<dt class="opacity-70">Folder</dt>
				<dd class="font-mono break-all">{tunnel.folder}</dd>
			</dl>
			{#if !tunnel.connected}
				<p class="text-sm text-[#d08770]">
					The tunnel has no connection to the tunnel service at this time. The VS Code CLI connects
					again.
				</p>
			{/if}
			{#if address}
				<!-- eslint-disable svelte/no-navigation-without-resolve -- the checked vscode.dev address of this tunnel -->
				<a class="action primary" href={address} target="_blank" rel="noopener noreferrer"
					><ExternalLink size={15} />Open vscode.dev</a
				>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{/if}
			<p class="text-xs opacity-70">
				vscode.dev opens in a new tab and asks for the same GitHub account once per browser. The
				tunnel runs until you stop it or the container stops.
			</p>
			{#if failure}
				<p class="flex items-start gap-2 text-sm text-[#bf616a]" role="alert">
					<CircleAlert size={16} class="mt-0.5 shrink-0" />{failure}
				</p>
			{/if}
			<div class="flex flex-wrap gap-2">
				<button
					type="button"
					class="action"
					disabled={busy}
					title="End the tunnel and VS Code Server in this container. The sign-in stays."
					onclick={() => void store.stop(container)}><Square size={13} />Stop tunnel</button
				>
				<button
					type="button"
					class="action danger"
					disabled={busy}
					title="Stop the tunnel, unregister it from the GitHub account and sign the CLI out"
					onclick={() => void store.stop(container, true)}><Trash2 size={14} />Remove</button
				>
			</div>
		{/if}
	</div>
</div>

<style>
	.action {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		border: 1px solid #4c566a66;
		border-radius: 0.5rem;
		padding: 0.375rem 0.75rem;
		font-size: 0.875rem;
		font-weight: 600;
	}
	.action:hover {
		background: #81a1c133;
	}
	.action:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.primary {
		border-color: #5e81ac;
		background: #5e81ac;
		color: #eceff4;
	}
	.primary:hover {
		background: #81a1c1;
	}
	.danger {
		color: #bf616a;
	}
</style>
