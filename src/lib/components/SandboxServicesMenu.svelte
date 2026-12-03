<script lang="ts">
	import { ChevronDown, Copy, ExternalLink, Settings2 } from 'lucide-svelte';
	import { page } from '$app/state';
	import { invalidateAll } from '$app/navigation';
	import { portEntries, tcpAddress, type PortEntry } from '$lib/mobile/ports';
	import { launchServiceChoice, useDockLaunch } from '$lib/dockLaunch';
	import { serviceActions, serviceGraphic } from '$lib/servicePresentation';
	import type { ContainerData, ServiceAccess, ServicePortPolicy } from '$lib/types';
	import RowMenu from './RowMenu.svelte';
	import ServiceIdentityDialog from './ServiceIdentityDialog.svelte';

	let {
		container,
		servicePorts = {},
		serviceAccess = 'direct',
		onCopied = () => {},
		onSaved = () => {
			void invalidateAll();
		}
	}: {
		container: ContainerData;
		servicePorts?: ServicePortPolicy;
		serviceAccess?: ServiceAccess;
		onCopied?: (message: string) => void;
		onSaved?: () => void;
	} = $props();
	let editing = $state<string | undefined>();
	const ports = $derived(portEntries(container, servicePorts));

	const dock = useDockLaunch();

	function open(
		close: () => void,
		port: string,
		routes: { viewer?: string; direct?: string },
		choice: string,
		event: MouseEvent
	) {
		if (event.type === 'auxclick' && event.button !== 1) return;
		close();
		launchServiceChoice(dock, container, port, routes, choice, event);
	}

	/** Copy the address even when no browser route is available. */
	async function copy(close: () => void, entry: PortEntry) {
		close();
		const address = tcpAddress(entry, page.url.hostname);
		try {
			await navigator.clipboard.writeText(address);
			onCopied(`Copied ${address}`);
		} catch {
			onCopied(`Copy failed. Address: ${address}`);
		}
	}
</script>

<RowMenu
	label={`Services: ${container.projectName}`}
	menuLabel={`Services of ${container.projectName}`}
	title="Open or configure a service"
	width={290}
	height={40 + ports.length * 106}
	align="end"
	disabled={container.state !== 'running'}
	triggerClass="flex items-center gap-2 rounded-lg px-2 py-1 text-xs font-semibold whitespace-nowrap text-[#4c566a] hover:bg-[#e5e9f0] disabled:opacity-50 dark:text-[#d8dee9] dark:hover:bg-[#434c5e]"
>
	{#snippet trigger()}
		<span class="flex items-center -space-x-1.5" aria-hidden="true">
			{#each Object.keys(container.ports) as port (port)}
				{@const graphic = serviceGraphic(port, container.serviceIdentities?.[port])}
				<span
					class="flex h-5 w-5 items-center justify-center rounded-full border-2 border-white bg-[#eceff4] dark:border-[#3b4252] dark:bg-[#2e3440]"
					><graphic.icon size={11} class={graphic.accent} /></span
				>
			{/each}
		</span>
		Services <ChevronDown size={13} />
	{/snippet}
	{#snippet children(close: () => void)}
		{#each ports as entry (`${entry.containerPort}/${entry.port.protocol}/${entry.port.hostPort}`)}
			{@const identity =
				entry.port.protocol === 'tcp'
					? container.serviceIdentities?.[entry.containerPort]
					: undefined}
			{@const graphic = serviceGraphic(entry.containerPort, identity)}
			{@const routes = entry.web
				? serviceActions(
						container,
						entry.containerPort,
						servicePorts,
						serviceAccess,
						page.url.hostname,
						identity
					)
				: {}}
			<span class="menu-caption"
				>{graphic.name} · {entry.containerPort} → {entry.port.hostPort}{identity
					? ` · ${identity.source}`
					: entry.web
						? ' · default'
						: ''}</span
			>
			{#if routes.primary}
				<button
					type="button"
					role="menuitem"
					tabindex="-1"
					onclick={(event) => open(close, entry.containerPort, routes, routes.primary!, event)}
					onauxclick={(event) => open(close, entry.containerPort, routes, routes.primary!, event)}
					><graphic.icon size={15} class={graphic.accent} /><span class="menu-text"
						>{routes.primary === routes.viewer
							? 'Open in DevHarbour'
							: 'Open directly in new tab'}</span
					><ExternalLink size={12} /></button
				>
				{#if routes.viewer && routes.direct}
					<button
						type="button"
						role="menuitem"
						tabindex="-1"
						onclick={(event) =>
							open(
								close,
								entry.containerPort,
								routes,
								(routes.primary === routes.viewer ? routes.direct : routes.viewer)!,
								event
							)}
						onauxclick={(event) =>
							open(
								close,
								entry.containerPort,
								routes,
								(routes.primary === routes.viewer ? routes.direct : routes.viewer)!,
								event
							)}
						><ExternalLink size={13} /><span class="menu-text"
							>{routes.primary === routes.viewer
								? 'Open directly in new tab'
								: 'Open in DevHarbour'}</span
						></button
					>
				{/if}
			{:else}
				{#if entry.web}<span class="menu-caption">No route for the selected destination</span>{/if}
				<button role="menuitem" tabindex="-1" type="button" onclick={() => void copy(close, entry)}
					><Copy size={14} /><span class="menu-text"
						>{identity?.protocol === 'off'
							? 'Not a web service · '
							: !entry.web && entry.port.protocol === 'tcp'
								? 'Not classified · '
								: ''}Copy address</span
					></button
				>
			{/if}
			{#if entry.port.protocol === 'tcp'}
				<button
					role="menuitem"
					tabindex="-1"
					type="button"
					onclick={() => {
						close();
						editing = entry.containerPort;
					}}><Settings2 size={14} /><span class="menu-text">Configure service</span></button
				>
			{/if}
		{/each}
	{/snippet}
</RowMenu>
{#if editing}<ServiceIdentityDialog
		{container}
		port={editing}
		policy={servicePorts}
		{onSaved}
		onClose={() => (editing = undefined)}
	/>{/if}
