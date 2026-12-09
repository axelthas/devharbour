<script lang="ts">
	import { page } from '$app/state';
	import { launchServiceChoice, useDockLaunch } from '$lib/dockLaunch';
	import { serviceActions, serviceGraphic } from '$lib/servicePresentation';
	import type { ContainerData, ServiceAccess, ServicePortPolicy } from '$lib/types';
	import { PORT_MAP, fallbackColorClass, disabledClass } from '$lib/portConfig';
	import { openContainerService } from '$lib/serviceLaunch';

	interface Props {
		containerPort: string;
		hostPort: string;
		running: boolean;
		variant?: 'card' | 'row';
		containerName?: string;
		projectName?: string;
		workspacePath?: string;
		allPorts?: Record<string, string>;
		containerId?: string;
		serviceProxyEnabled?: boolean;
		container?: ContainerData;
		servicePorts?: ServicePortPolicy;
		serviceAccess?: ServiceAccess;
	}

	let {
		containerPort,
		hostPort,
		running,
		variant = 'card',
		containerName,
		projectName,
		workspacePath,
		allPorts,
		containerId,
		serviceProxyEnabled,
		container,
		servicePorts = {},
		serviceAccess = 'direct'
	}: Props = $props();

	/** The Services menu uses the same launch function, so both open the same viewer. */
	const dock = useDockLaunch();
	function openService(event: MouseEvent) {
		if (!running || (event.type === 'auxclick' && event.button !== 1)) return;
		if (container) {
			if (actions.primary)
				launchServiceChoice(dock, container, containerPort, actions, actions.primary, event);
			return;
		}
		openContainerService({
			containerPort,
			hostPort,
			label,
			containerName,
			projectName,
			workspacePath,
			allPorts,
			containerId,
			serviceProxyEnabled
		});
	}

	const identity = $derived(container?.serviceIdentities?.[containerPort]);
	const config = $derived(PORT_MAP[containerPort]);
	const graphic = $derived(serviceGraphic(containerPort, identity));
	const actions = $derived(
		container
			? serviceActions(container, containerPort, servicePorts, serviceAccess, page.url.hostname)
			: {}
	);
	const usable = $derived(running && (!container || Boolean(actions.primary)));
	const label = $derived(graphic.name);
	const IconComponent = $derived(graphic.icon);
	const colorClass = $derived(
		identity
			? `${fallbackColorClass} ${graphic.accent}`
			: (config?.colorClass ?? fallbackColorClass)
	);
</script>

{#if variant === 'card'}
	<button
		class="flex w-full items-center gap-2.5 rounded-xl border p-3 text-left transition-all
			{usable ? `${colorClass} cursor-pointer hover:shadow-sm active:scale-95` : disabledClass}"
		disabled={!usable}
		title={usable ? undefined : 'No route. Use the Services menu to configure this port.'}
		onclick={openService}
		onauxclick={openService}
	>
		<IconComponent size={20} class="shrink-0" />
		<span class="truncate text-sm font-bold">{label}</span>
	</button>
{:else}
	<button
		class="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all
			{usable ? `${colorClass} cursor-pointer active:scale-95` : disabledClass}"
		disabled={!usable}
		title={usable ? undefined : 'No route. Use the Services menu to configure this port.'}
		onclick={openService}
		onauxclick={openService}
	>
		<IconComponent size={14} />
		<span>{label}</span>
	</button>
{/if}
