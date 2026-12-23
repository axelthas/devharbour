<script lang="ts">
	/** One search and state filter for devcontainers, Compose stacks and standalone services. */
	import {
		BrainCircuit,
		Boxes,
		ChevronDown,
		ChevronRight,
		Plus,
		Server,
		WifiOff
	} from 'lucide-svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { useBrainAccess } from '$lib/brainAccess.svelte';
	import { sandboxVersion } from '$lib/imageReference';
	import { portEntries } from '$lib/mobile/ports';
	import { serviceActions } from '$lib/servicePresentation';
	import { useMobileDashboard, type ComposeStack } from '$lib/mobile/dashboard.svelte';
	import type { ContainerData } from '$lib/types';
	import MBanner from '$lib/components/mobile/MBanner.svelte';
	import MChip from '$lib/components/mobile/MChip.svelte';
	import MDot from '$lib/components/mobile/MDot.svelte';
	import MGroup from '$lib/components/mobile/MGroup.svelte';
	import MIconButton from '$lib/components/mobile/MIconButton.svelte';
	import MNavBar from '$lib/components/mobile/MNavBar.svelte';
	import MNewShellSheet from '$lib/components/mobile/MNewShellSheet.svelte';
	import MRow from '$lib/components/mobile/MRow.svelte';
	import MSearch from '$lib/components/mobile/MSearch.svelte';
	import MSegmented from '$lib/components/mobile/MSegmented.svelte';

	const dashboard = useMobileDashboard();
	const brain = useBrainAccess();
	type Filter = 'running' | 'stopped' | 'all';
	let query = $state(dashboard.ui.containerQuery ?? '');
	let expanded = $state<string[]>([]);
	const filter = $derived((dashboard.ui.containerFilter as Filter | undefined) ?? 'running');
	const needle = $derived(query.trim().toLowerCase());
	$effect(() => {
		dashboard.ui.containerQuery = query;
	});

	/** Apply the state filter consistently to every container type. */
	function stateMatches(c: ContainerData): boolean {
		return (
			filter === 'all' || (filter === 'running' ? c.state === 'running' : c.state !== 'running')
		);
	}
	/** Search names, projects, image and workspace without assuming all fields are present. */
	function matches(c: ContainerData): boolean {
		return (
			!needle ||
			`${c.projectName} ${c.name} ${c.composeService ?? ''} ${c.image ?? ''} ${dashboard.workspaceOf(c.localWorkspacePath)?.name ?? c.localWorkspacePath ?? ''}`
				.toLowerCase()
				.includes(needle)
		);
	}
	const devcontainers = $derived(
		dashboard.devcontainers.filter((c) => stateMatches(c) && matches(c))
	);
	const standalone = $derived(dashboard.standalone.filter((c) => stateMatches(c) && matches(c)));
	const stacks = $derived(
		dashboard.stacks.filter((stack) =>
			stack.containers.some(
				(c) => stateMatches(c) && (stack.name.toLowerCase().includes(needle) || matches(c))
			)
		)
	);
	const readAt = $derived(
		dashboard.lastContainerRead ? ` from ${dashboard.lastContainerRead}` : ''
	);
	/** Compute the same version label as the existing service screen. */
	function version(stack: ComposeStack): string {
		return sandboxVersion(
			stack.name,
			stack.containers.map((c) => ({
				image: c.image,
				service: c.composeService ?? c.name,
				sandboxTag: c.sandboxTag
			}))
		).label;
	}
	/** Open a published web port using the established mobile service routing policy. */
	function openPort(container: ContainerData, port: string) {
		const routes = serviceActions(
			container,
			port,
			dashboard.servicePorts,
			dashboard.serviceAccess,
			page.url.hostname
		);
		if (routes.primary && routes.primary === routes.viewer)
			void goto(resolve(`/mobile/services/view?${routes.primary.split('?')[1]}`));
		else if (routes.primary) window.open(routes.primary, '_blank', 'noopener,noreferrer');
		else
			dashboard.toast(
				'No route for the selected destination. Check the binding or service settings.'
			);
	}
</script>

<MNavBar title="Containers">
	{#snippet right()}<MIconButton
			icon={Plus}
			label="New shell"
			onclick={() => (dashboard.newShellOpen = true)}
			testid="new-shell"
		/>{/snippet}
</MNavBar>
<nav
	aria-label="Host resources"
	class="mx-4 mb-3 grid grid-cols-2 rounded-[10px] bg-m-raised/70 p-[3px] text-center text-sm font-semibold"
>
	<a
		href={resolve('/mobile/containers')}
		aria-current="page"
		class="grid min-h-11 place-items-center rounded-lg bg-m-surface text-m-ink shadow-sm"
		>Containers</a
	>
	<a
		href={resolve('/mobile/workspaces')}
		class="grid min-h-11 place-items-center rounded-lg text-m-dim">Workspaces</a
	>
</nav>
<MSearch bind:value={query} placeholder="Search containers, stacks, services" />
<MSegmented
	label="Show"
	value={filter}
	onChange={(value) => (dashboard.ui.containerFilter = value)}
	options={[
		{ value: 'running', label: `Running ${dashboard.runningCount}` },
		{ value: 'stopped', label: `Stopped ${dashboard.stoppedCount}` },
		{ value: 'all', label: 'All' }
	]}
/>
{#if dashboard.containerError}
	<MBanner
		icon={WifiOff}
		tone="bg-m-stop/15 text-m-stop"
		title="Docker is not answering"
		detail={`Showing the last list${readAt}. ${dashboard.containerError}`}
		action="Retry"
		onAction={() => void dashboard.refreshContainers().catch(() => {})}
	/>
{/if}
{#if !devcontainers.length && !stacks.length && !standalone.length}
	<p class="px-8 py-10 text-center text-[15px] text-m-dim" data-testid="containers-empty">
		{needle
			? 'No container matches the search.'
			: filter === 'running'
				? 'No containers are running.'
				: 'No containers match this filter.'}
	</p>
{/if}
{#if devcontainers.length}
	<MGroup title={`Devcontainers · ${devcontainers.length}`}>
		{#each devcontainers as container (container.id)}
			{@const grant = brain?.grantFor(container.id)}
			{@const ports = Object.keys(container.ports).length}
			<MRow
				href={resolve('/mobile/containers/[id]', { id: container.id })}
				tone="bg-transparent"
				testid="container-row"
			>
				{#snippet icon()}<MDot state={container.state} />{/snippet}
				{#snippet title()}<span class="font-semibold">{container.projectName}</span>{/snippet}
				{#snippet subtitle()}<span class="font-mono text-[13px]"
						>{dashboard.workspaceOf(container.localWorkspacePath)?.name ??
							container.localWorkspacePath ??
							'Workspace unknown'}</span
					>{/snippet}
				{#snippet trailing()}
					{#if grant}<MChip tone="border-m-brain/50 text-m-brain"
							><BrainCircuit size={13} />Brain</MChip
						>
					{:else if container.state !== 'running'}<span class="shrink-0 text-[14px] text-m-dim"
							>Stopped</span
						>
					{:else if ports}<span class="shrink-0 text-[14px] text-m-dim"
							>{ports} {ports === 1 ? 'port' : 'ports'}</span
						>{/if}
				{/snippet}
			</MRow>
		{/each}
	</MGroup>
{/if}
{#if stacks.length}
	<MGroup title={`Compose stacks · ${stacks.length}`}>
		{#each stacks as stack (stack.name)}
			<div>
				<button
					type="button"
					class="flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left active:bg-m-raised/60"
					aria-expanded={expanded.includes(stack.name)}
					onclick={() =>
						(expanded = expanded.includes(stack.name)
							? expanded.filter((name) => name !== stack.name)
							: [...expanded, stack.name])}
					data-testid="stack-row"
				>
					<Boxes size={20} class="shrink-0 text-m-frost" /><span class="min-w-0 flex-1"
						><span class="block font-semibold [overflow-wrap:anywhere]">{stack.name}</span><span
							class="block text-[14px] text-m-dim"
							>{stack.running}/{stack.containers.length} running · {version(stack)}</span
						></span
					>
					<MDot
						state={stack.running ? 'running' : 'exited'}
					/>{#if expanded.includes(stack.name)}<ChevronDown size={18} />{:else}<ChevronRight
							size={18}
						/>{/if}
				</button>
				{#if expanded.includes(stack.name)}
					<div class="ml-6 border-l border-m-edge/60">
						{#each stack.containers.filter((c) => stateMatches(c) && (!needle || stack.name
										.toLowerCase()
										.includes(needle) || matches(c))) as container (container.id)}
							<div
								class="flex min-h-11 flex-wrap items-center gap-1 border-t border-m-edge/40 pl-3"
							>
								<a
									href={resolve('/mobile/services/container/[id]', { id: container.id })}
									class="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left"
									><MDot state={container.state} /><span
										class="min-w-0 truncate font-mono text-[14px]"
										>{container.composeService ?? container.name.replace(/^\//, '')}</span
									></a
								>
								{#each portEntries(container, dashboard.servicePorts).filter((entry) => entry.web && container.state === 'running') as entry (entry.containerPort)}
									<button
										type="button"
										class="min-h-11 shrink-0 px-2 text-[13px] font-semibold text-m-frost"
										aria-label={`Open ${container.composeService ?? container.name} port ${entry.containerPort}`}
										onclick={() => openPort(container, entry.containerPort)}
										>:{entry.containerPort} Open</button
									>
								{/each}
							</div>
						{/each}
						<a
							href={resolve('/mobile/services/[stack]', { stack: stack.name })}
							class="flex min-h-11 items-center px-3 text-[14px] font-semibold text-m-frost"
							>Stack details and controls <ChevronRight size={16} /></a
						>
					</div>
				{/if}
			</div>
		{/each}
	</MGroup>
{/if}
{#if standalone.length}
	<MGroup title={`Standalone · ${standalone.length}`}>
		{#each standalone as container (container.id)}
			{@const ports = Object.keys(container.ports)}
			<MRow
				title={container.name.replace(/^\//, '')}
				subtitle={`${container.state === 'running' ? 'Running' : 'Stopped'}${ports.length ? ` · port ${ports.join(', ')}` : ''}`}
				href={resolve('/mobile/services/container/[id]', { id: container.id })}
				testid="standalone-row"
			>
				{#snippet icon()}<Server size={18} />{/snippet}{#snippet trailing()}<MDot
						state={container.state}
					/>{/snippet}
			</MRow>
		{/each}
	</MGroup>
{/if}
<MNewShellSheet />
