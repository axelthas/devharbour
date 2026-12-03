<!--
	One line per published port in the row details of devcontainers and Docker containers:
	the app name, the port mapping, how the host exposes it, local http and https links, and
	Configure. The local links point at this host, so they only work in a browser on it.
-->
<script lang="ts">
	import { ExternalLink } from 'lucide-svelte';
	import { isAppContainer } from '$lib/devcontainerIdentity';
	import { localUrl, portDetails, type PortDetail } from '$lib/publishedPorts';
	import { serviceGraphic } from '$lib/servicePresentation';
	import type { ContainerData, ServicePortPolicy } from '$lib/types';

	let {
		container,
		policy = {},
		onConfigure
	}: {
		container: ContainerData;
		policy?: ServicePortPolicy;
		onConfigure?: (port: string) => void;
	} = $props();

	const SCHEMES = ['http', 'https'] as const;
	/** Describe only what Docker reports, not firewall or network reachability. */
	const EXPOSURE = {
		all: 'All interfaces',
		loopback: 'Loopback only',
		specific: 'Specific interface',
		default: 'Default interface'
	};
	const rows = $derived(
		portDetails(container.ports, container.portBindings).map((port) => ({
			...port,
			...describe(port)
		}))
	);
	const anyWildcard = $derived(rows.some((row) => row.exposure === 'all'));

	/** Name, configured protocol and start path of one port. UDP ports get no web details. */
	function describe(port: PortDetail) {
		const identity = container.serviceIdentities?.[port.containerPort];
		const name =
			port.protocol === 'tcp' ? serviceGraphic(port.containerPort, identity).name : 'UDP';
		const protocol = isAppContainer(container)
			? (container.serviceAppProtocols?.[port.containerPort] ?? identity?.protocol ?? 'http')
			: (identity?.protocol ?? policy[port.containerPort]);
		return {
			name,
			web: port.protocol === 'tcp' ? protocol : undefined,
			path: identity?.path ?? '/'
		};
	}
</script>

{#if rows.length > 0}
	<ul aria-label="Ports" class="grid gap-1">
		{#each rows as row (`${row.containerPort}/${row.protocol}/${row.hostPort}`)}
			<li class="flex flex-wrap items-center gap-x-3 gap-y-0.5">
				<span class="w-28 shrink-0 truncate text-[#4c566a] dark:text-[#d8dee9]/70" title={row.name}
					>{row.name}</span
				>
				<span class="font-mono text-[#2e3440] tabular-nums dark:text-[#d8dee9]"
					>{row.containerPort}{row.protocol === 'tcp' ? '' : `/${row.protocol}`} → {row.hostPort}</span
				>
				{#if row.exposure}
					<span
						class={['exposure', { wide: row.exposure === 'all' }]}
						title={row.addresses.join(', ') || 'Default address'}
						>{row.exposure === 'specific'
							? row.addresses.filter(Boolean).join(', ')
							: EXPOSURE[row.exposure]}</span
					>
				{/if}
				{#if row.protocol === 'tcp'}
					<span class="ml-auto flex items-center gap-2">
						{#each SCHEMES as scheme (scheme)}
							{@const href = localUrl(row, scheme, row.path)}
							<!-- eslint-disable svelte/no-navigation-without-resolve -- the link leaves DevHarbour for the published port on this host -->
							<a
								{href}
								target="_blank"
								rel="noopener noreferrer external"
								class={['local-link', { configured: scheme === row.web }]}
								title={`${href} (works in a browser on this host)`}
								aria-label={`Open ${row.name} over ${scheme.toUpperCase()} on this host`}
								>{scheme}<ExternalLink size={10} /></a
							>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{/each}
						{#if onConfigure && container.serviceDockRefs?.[row.containerPort]}
							<button
								type="button"
								class="configure"
								aria-label={`Configure ${row.name}`}
								onclick={() => onConfigure(row.containerPort)}>Configure</button
							>
						{/if}
					</span>
				{/if}
			</li>
		{/each}
	</ul>
	{#if anyWildcard}
		<p class="mt-1 text-[#b48ead]">
			HTTPS proxying does not close all-interface ports. Direct access still depends on your host
			firewall.
		</p>
	{/if}
{:else}
	<span class="text-[#4c566a] dark:text-[#d8dee9]/60">No published ports</span>
{/if}

<style>
	.exposure {
		border-radius: 0.375rem;
		background: #4c566a1a;
		padding: 0 0.375rem;
		color: #4c566a;
	}
	:global(.dark) .exposure {
		background: #d8dee914;
		color: #d8dee9b3;
	}
	.exposure.wide {
		background: #b48ead26;
		color: #b48ead;
	}
	.local-link,
	.configure {
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		border-radius: 0.375rem;
		padding: 0 0.3rem;
		color: #5e81ac;
	}
	:global(.dark) .local-link,
	:global(.dark) .configure {
		color: #88c0d0;
	}
	.local-link:hover,
	.configure:hover {
		background: #88c0d026;
		text-decoration: underline;
	}
	.local-link {
		opacity: 0.7;
	}
	.local-link.configured {
		opacity: 1;
		font-weight: 700;
	}
</style>
