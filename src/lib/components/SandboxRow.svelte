<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Check, ChevronRight, Copy, ExternalLink, Globe, Loader2, Pin } from 'lucide-svelte';
	import { page } from '$app/state';
	import type { ContainerData, ServiceAccess, ServicePortPolicy } from '$lib/types';
	import { ContainerActions, TRANSITION_LABELS } from '$lib/containerActions.svelte';
	import { containerExposure } from '$lib/publishedPorts';
	import { DEFAULT_NETWORKS } from '$lib/networkRules';
	import { serviceShellCommand } from '$lib/containerOpenTargets';
	import { serviceActions, serviceGraphic } from '$lib/servicePresentation';
	import { setDockPromotion } from '$lib/dockPromotion';
	import BrainAccessButton from './BrainAccessButton.svelte';
	import DevcontainerControls from './DevcontainerControls.svelte';
	import PublishedPorts from './PublishedPorts.svelte';
	import ServiceIdentityDialog from './ServiceIdentityDialog.svelte';

	interface Props {
		container: ContainerData;
		vscodeSshHost: string;
		/** Which container ports are web services, and how the dashboard opens them */
		servicePorts?: ServicePortPolicy;
		serviceAccess?: ServiceAccess;
		/** Outside a Compose group there is no group header, so the row labels its own exposure. */
		standalone?: boolean;
		onRefresh: () => Promise<void>;
		onConnectNetwork?: (container: ContainerData) => void;
	}

	let {
		container,
		vscodeSshHost,
		servicePorts = {},
		serviceAccess = 'direct',
		standalone = false,
		onRefresh,
		onConnectNetwork
	}: Props = $props();

	// Start, stop, restart and remove. Plain Docker services have no rebuild.
	const actions = new ContainerActions(() => ({ id: container.id, onRefresh }));
	onDestroy(() => {
		actions.dispose();
		clearTimeout(statusTimer);
	});

	const uid = $props.id();
	const detailsId = `sandbox-details-${uid}`;
	let expanded = $state(false);
	const isRunning = $derived(container.state === 'running');
	const transition = $derived(
		actions.loadingAction ? TRANSITION_LABELS[actions.loadingAction] : ''
	);
	const containerName = $derived(container.name.replace(/^\//, ''));
	/** Published TCP ports, each with its app name and the address to open in a new tab. */
	const portRows = $derived(
		(container.portBindings ?? [])
			.filter((binding) => binding.protocol === 'tcp')
			.filter(
				(binding, index, all) =>
					all.findIndex((other) => other.containerPort === binding.containerPort) === index
			)
			.map((binding) => {
				const port = binding.containerPort;
				const routes = serviceActions(
					container,
					port,
					servicePorts,
					serviceAccess,
					page.url.hostname
				);
				return {
					port,
					hostPort: binding.hostPort,
					label: serviceGraphic(port, container.serviceIdentities?.[port]).name,
					open: routes.direct ?? routes.viewer
				};
			})
	);
	let configuredPort = $state<string | null>(null);
	let saving = $state(false);

	/** Add the container to the dock, or remove it. The dock follows after the refresh. */
	async function toggleDock() {
		saving = true;
		try {
			await setDockPromotion(container.id, !container.isPromoted);
			showStatus(container.isPromoted ? 'Removed from the dock' : 'Added to the dock');
			await onRefresh();
		} catch (cause) {
			showStatus(cause instanceof Error ? cause.message : 'Could not change the dock');
		} finally {
			saving = false;
		}
	}
	const exposedToAll = $derived(containerExposure(container.portBindings) === 'all');
	/** The shell of the Terminal app; the same for every plain Docker container. */
	const terminalCommand = $derived(serviceShellCommand(container));
	/** Every network of the container, default networks included, for the details. */
	const networkRows = $derived(
		(container.networks ?? []).map((network) => ({
			...network,
			address: network.ip || network.configuredIp || '',
			isDefault: DEFAULT_NETWORKS.has(network.name)
		}))
	);

	let status = $state('');
	let statusTimer: ReturnType<typeof setTimeout> | undefined;

	/** Show a short copy result in the row, then clear it. */
	function showStatus(message: string) {
		clearTimeout(statusTimer);
		status = message;
		statusTimer = setTimeout(() => (status = ''), 3000);
	}

	/** Copy the terminal command. The clipboard API needs a secure context. */
	async function copyCommand() {
		try {
			await navigator.clipboard.writeText(terminalCommand);
			showStatus('Copied the terminal command');
		} catch {
			showStatus('Copy failed: select the command and copy it manually.');
		}
	}
</script>

<!-- Same skeleton as a devcontainer row: chevron, identity, marks, then the action pill. -->
<div
	data-container-id={container.id}
	class="transition-colors duration-300
		{isRunning
		? 'hover:bg-[#eceff4]/50 dark:hover:bg-[#434c5e]/50'
		: 'bg-[#e5e9f0]/50 hover:bg-[#e5e9f0] dark:bg-[#2e3440]/30 dark:hover:bg-[#2e3440]/50'}"
>
	<div class="flex flex-wrap items-center justify-between gap-3 px-5 py-2">
		<div class="flex min-w-0 items-center gap-3">
			<button
				type="button"
				onclick={() => (expanded = !expanded)}
				aria-expanded={expanded}
				aria-controls={expanded ? detailsId : undefined}
				aria-label={`Details: ${container.projectName}`}
				class="shrink-0 rounded p-0.5 text-[#4c566a] transition-colors hover:bg-[#e5e9f0] dark:text-[#d8dee9]/60 dark:hover:bg-[#434c5e]"
			>
				<ChevronRight size={16} class="transition-transform {expanded ? 'rotate-90' : ''}" />
			</button>
			<span
				aria-hidden="true"
				class="h-2.5 w-2.5 shrink-0 rounded-full
					{transition
					? 'animate-pulse bg-[#ebcb8b]'
					: isRunning
						? 'bg-[#a3be8c] shadow-[0_0_8px_rgba(163,190,140,0.5)]'
						: 'bg-[#4c566a]'}"
			></span>
			<span
				class="truncate font-semibold
					{isRunning ? 'text-[#2e3440] dark:text-[#eceff4]' : 'text-[#4c566a] dark:text-[#d8dee9]/70'}"
				title={`${containerName} · ${container.image}`}>{container.projectName}</span
			>
			{#if exposedToAll}
				{#if standalone}
					<span
						class="flex shrink-0 items-center gap-1 rounded-full border border-[#b48ead]/40 bg-[#b48ead]/10 px-2 py-0.5 text-xs font-medium text-[#b48ead]"
						title="Ports are published on all host interfaces"
					>
						<Globe size={11} />All interfaces
					</span>
				{:else}
					<span title="Ports are published on all host interfaces" class="shrink-0 text-[#b48ead]">
						<Globe size={13} aria-label="Published on all interfaces" />
					</span>
				{/if}
			{/if}
		</div>

		<div class="ml-auto flex shrink-0 items-center gap-2">
			{#if status}
				<span role="status" class="px-2 text-xs text-[#4c566a] dark:text-[#d8dee9]/70"
					>{status}</span
				>
			{/if}
			{#if transition}
				<span
					role="status"
					class="flex items-center gap-1.5 px-2 text-xs font-medium text-[#ebcb8b]"
				>
					<Loader2 size={12} class="animate-spin" />
					{transition}…
				</span>
			{:else}
				<button
					type="button"
					class={['dock-toggle', { on: container.isPromoted }]}
					aria-pressed={Boolean(container.isPromoted)}
					disabled={saving}
					title={container.isPromoted
						? 'In the dock. Press to remove it; the container keeps running.'
						: 'Add this container to the dock. Its ports open in DevHarbour over HTTP.'}
					onclick={() => void toggleDock()}
				>
					{#if container.isPromoted}<Check size={13} />{:else}<Pin size={13} />{/if}
					<span>{container.isPromoted ? 'In dock' : 'Add to dock'}</span>
				</button>
				<BrainAccessButton {container} />
			{/if}
			<DevcontainerControls
				{container}
				{actions}
				{vscodeSshHost}
				rebuild={false}
				onConnectNetwork={onConnectNetwork ? () => onConnectNetwork?.(container) : undefined}
			/>
		</div>
	</div>

	{#if actions.actionError}
		<p role="alert" class="px-5 pb-2 text-right text-xs text-[#bf616a]">{actions.actionError}</p>
	{/if}

	{#if expanded}
		<div
			id={detailsId}
			class="mr-5 mb-3 ml-14 grid gap-3 rounded-lg border border-[#d8dee9] bg-[#f0f4f8] p-3 text-xs dark:border-[#4c566a] dark:bg-[#2e3440]"
		>
			<dl class="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
				<dt class="text-[#4c566a] dark:text-[#d8dee9]/60">Container</dt>
				<dd class="min-w-0 truncate font-mono text-[#2e3440] dark:text-[#d8dee9]">
					{containerName}
				</dd>

				<dt class="text-[#4c566a] dark:text-[#d8dee9]/60">Image</dt>
				<dd
					class="min-w-0 truncate font-mono text-[#2e3440] dark:text-[#d8dee9]"
					title={container.image}
				>
					{container.image}
				</dd>

				<dt class="text-[#4c566a] dark:text-[#d8dee9]/60">Ports</dt>
				<dd class="min-w-0">
					{#if portRows.length > 0}
						<ul aria-label="Port mapping" class="grid gap-0.5">
							{#each portRows as row (row.port)}
								<li class="flex flex-wrap items-center gap-x-2">
									<span class="w-24 shrink-0 truncate text-[#4c566a] dark:text-[#d8dee9]/60"
										>{row.label}</span
									>
									<span class="font-mono text-[#2e3440] dark:text-[#d8dee9]"
										>{row.port} → host {row.hostPort}</span
									>
									{#if row.open && !container.isPromoted}
										<!-- eslint-disable svelte/no-navigation-without-resolve -- service addresses leave DevHarbour -->
										<a
											href={row.open}
											target="_blank"
											rel="noopener noreferrer external"
											class="inline-flex items-center gap-1 underline"
											aria-label={`Open ${row.label} in a new tab`}
											>Open <ExternalLink size={11} /></a
										>
										<!-- eslint-enable svelte/no-navigation-without-resolve -->
									{/if}
									{#if container.serviceDockRefs?.[row.port]}<button
											type="button"
											class="underline"
											onclick={() => (configuredPort = row.port)}
											>{container.isPromoted ? 'Configure app' : 'Configure service'}</button
										>{/if}
								</li>
							{/each}
						</ul>
					{:else}
						<span class="text-[#4c566a] dark:text-[#d8dee9]/60">No published ports</span>
					{/if}
					<PublishedPorts bindings={container.portBindings} />
				</dd>

				<dt class="text-[#4c566a] dark:text-[#d8dee9]/60">Networks</dt>
				<dd class="min-w-0">
					{#if networkRows.length > 0}
						<ul aria-label="Networks" class="grid gap-0.5">
							{#each networkRows as network (network.name)}
								<li class="flex flex-wrap gap-x-2">
									<span
										class="font-mono break-all {network.isDefault
											? 'text-[#4c566a] dark:text-[#d8dee9]/60'
											: 'text-[#4f8584] dark:text-[#8fbcbb]'}">{network.name}</span
									>
									<span class="font-mono text-[#2e3440] dark:text-[#d8dee9]"
										>{network.address || 'no address while stopped'}</span
									>
									{#if network.aliases.length > 0}
										<span class="text-[#4c566a] dark:text-[#d8dee9]/60"
											>alias <span class="font-mono">{network.aliases.join(', ')}</span></span
										>
									{/if}
								</li>
							{/each}
						</ul>
					{:else}
						<span class="text-[#4c566a] dark:text-[#d8dee9]/60">No networks reported</span>
					{/if}
				</dd>

				<dt class="text-[#4c566a] dark:text-[#d8dee9]/60">Terminal command</dt>
				<dd class="flex min-w-0 items-start gap-2">
					<code
						class="min-w-0 flex-1 font-mono break-all whitespace-pre-wrap text-[#2e3440] dark:text-[#d8dee9]"
						>{terminalCommand}</code
					>
					<button
						type="button"
						aria-label="Copy Terminal command"
						title="Copy Terminal command"
						onclick={() => void copyCommand()}
						class="shrink-0 rounded p-0.5 text-[#4c566a] transition-colors hover:bg-[#e5e9f0] dark:text-[#d8dee9]/60 dark:hover:bg-[#434c5e]"
					>
						{#if status === 'Copied the terminal command'}
							<Check size={13} class="text-[#a3be8c]" />
						{:else}
							<Copy size={13} />
						{/if}
					</button>
				</dd>
			</dl>
		</div>
	{/if}
</div>

{#if configuredPort}<ServiceIdentityDialog
		{container}
		port={configuredPort}
		policy={servicePorts}
		onClose={() => (configuredPort = null)}
		onSaved={() => void onRefresh()}
	/>{/if}

<style>
	/* The same control shape as the row controls; dashed while the container is outside the dock. */
	.dock-toggle {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		min-height: 2rem;
		padding: 0.25rem 0.6rem;
		border: 1px dashed #5e81ac99;
		border-radius: 0.5rem;
		color: #5e81ac;
		font-size: 0.75rem;
		font-weight: 600;
		white-space: nowrap;
		transition:
			background-color 120ms ease,
			transform 120ms ease;
	}
	:global(.dark) .dock-toggle {
		border-color: #88c0d099;
		color: #88c0d0;
	}
	.dock-toggle:hover {
		background: #88c0d01f;
	}
	.dock-toggle:active {
		transform: scale(0.96);
	}
	.dock-toggle.on {
		border-style: solid;
		border-color: #88c0d059;
		background: #88c0d02e;
		color: inherit;
	}
	.dock-toggle:disabled {
		opacity: 0.5;
	}
</style>
