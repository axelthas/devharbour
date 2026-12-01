<script lang="ts">
	import {
		Sun,
		Moon,
		Box,
		Cpu,
		Power,
		Server,
		LayoutGrid,
		List,
		Eye,
		EyeOff,
		LogOut,
		Smartphone,
		BrainCircuit,
		Settings,
		House,
		ExternalLink,
		RotateCw,
		X,
		Terminal
	} from 'lucide-svelte';
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		dockContainer,
		dockRevision,
		dockService,
		requestsNewTab,
		type DockService
	} from '$lib/appDock';
	import { AppDock } from '$lib/appDock.svelte';
	import { provideDockLaunch } from '$lib/dockLaunch';
	import { serviceActions, serviceGraphic } from '$lib/servicePresentation';
	import BrainAccessButton from '$lib/components/BrainAccessButton.svelte';
	import SettingsBanner from '$lib/settings/SettingsBanner.svelte';
	import { untrack, type Snippet } from 'svelte';
	import brandIcon from '$lib/assets/favicon.svg';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import type {
		ContainerData,
		LocalWorkspaceData,
		NetworkData,
		NetworkDrawerTarget,
		TerminalSession,
		ServiceAccess,
		ServicePortPolicy
	} from '$lib/types';
	import DevcontainerCard from '$lib/components/DevcontainerCard.svelte';
	import DevcontainerRow from '$lib/components/DevcontainerRow.svelte';
	import SandboxRow from '$lib/components/SandboxRow.svelte';
	import ComposeGroupRow from '$lib/components/ComposeGroupRow.svelte';
	import LocalWorkspaces from '$lib/components/LocalWorkspaces.svelte';
	import BootstrapModal from '$lib/components/BootstrapModal.svelte';
	import TerminalManager from '$lib/components/TerminalManager.svelte';
	import RequestError from '$lib/components/RequestError.svelte';
	import NetworkDrawer from '$lib/components/NetworkDrawer.svelte';
	import BrainPane from '$lib/components/BrainPane.svelte';
	import {
		errorMessage,
		latestRequest,
		requestJson,
		RequestError as HttpError
	} from '$lib/requests';
	import { networkMemory } from '$lib/networkMemory.svelte';
	import {
		brainExecutionIdOf,
		brainTabId,
		isRunningStatus,
		provideBrainAccess
	} from '$lib/brainAccess.svelte';
	import type { ConnectRequest } from '$lib/networkRules';

	interface Props {
		children: Snippet;
		data: {
			containers: ContainerData[];

			workspaces: LocalWorkspaceData[];
			workspaceRoot: string;
			vscodeSshHost: string;
			serviceProxyEnabled: boolean;
			servicePorts: ServicePortPolicy;
			serviceAccess: ServiceAccess;
		};
	}

	let { data, children }: Props = $props();

	// Brain grants for rows and cards; descendants read them through context.
	const brainAccess = provideBrainAccess();
	const brainRunning = $derived(
		brainAccess.status?.executions.some((execution) => isRunningStatus(execution.status)) ?? false
	);

	// untrack prevents svelte from treating data.containers as a reactive dep;
	// polling handles subsequent updates
	let containers = $state<ContainerData[]>(untrack(() => data.containers));
	let workspaces = $state<LocalWorkspaceData[]>(untrack(() => data.workspaces));
	let dark = $state(true);
	const dock = new AppDock();
	const selected = $derived(dockService(page.params.serviceRef, page.params.port));
	const appRoute = $derived(page.route.id === '/(desktop)/apps/[serviceRef]/[port]');
	const selectedContainer = $derived(selected ? dockContainer(containers, selected) : undefined);
	const selectedRevision = $derived(selected ? dockRevision(selectedContainer, selected.port) : '');
	const selectedFrame = $derived(
		dock.frames.find((frame) => frame.key === selected?.ref && frame.revision === selectedRevision)
	);
	const selectedActions = $derived(
		selected && selectedContainer && data.servicePorts[selected.port] !== 'off'
			? serviceActions(
					selectedContainer,
					selected.port,
					data.servicePorts,
					data.serviceAccess,
					page.url.hostname
				)
			: {}
	);
	const newTab = $derived(
		dock.expired ? undefined : (selectedActions.direct ?? selectedActions.viewer)
	);
	let reload = $state(0);
	let previousReload = 0;
	let appHeaderHeight = $state(48);
	let dockExpanded = $state(false);

	const appHref = ({ ref, port }: DockService) =>
		resolve('/(desktop)/apps/[serviceRef]/[port]', { serviceRef: ref, port });
	const appEndpoint = ({ ref, port }: DockService) =>
		resolve('/api/services/dock/[serviceRef]/[port]', { serviceRef: ref, port });
	if (untrack(() => data.serviceAccess) === 'https')
		provideDockLaunch((service) => void goto(appHref(service), { noScroll: true }));

	$effect(() => {
		const service = selected;
		const revision = selectedRevision;
		const refresh = reload !== previousReload;
		previousReload = reload;
		untrack(
			() => void dock.select(service, revision, service ? appEndpoint(service) : '', refresh)
		);
	});
	$effect(() => {
		const snapshot = containers;
		untrack(() => dock.reconcile(snapshot));
	});
	$effect(() => () => dock.dispose());

	/** Return Home after closing the selected service. */
	function closeService(service: DockService) {
		dock.close(service.ref);
		void goto(resolve('/'), { noScroll: true });
	}

	function externalHref(url: string) {
		return url.startsWith('/service?') ? resolve(url as `/service?${string}`) : url;
	}

	/** Modifier clicks use the service destination, not a second dashboard shell. */
	function dockNewTab(event: MouseEvent, service: DockService, container?: ContainerData) {
		if (!requestsNewTab(event)) return;
		event.preventDefault();
		if (!container || dock.expired || data.servicePorts[service.port] === 'off') return;
		const routes = serviceActions(
			container,
			service.port,
			data.servicePorts,
			data.serviceAccess,
			page.url.hostname
		);
		const target = routes.direct ?? routes.viewer;
		if (target) window.open(externalHref(target), '_blank', 'noopener,noreferrer');
	}

	const dockGroups = $derived.by(() => {
		const groups = new SvelteMap<
			string,
			{ name: string; entries: { service: DockService; container?: ContainerData }[] }
		>();
		for (const service of dock.entries) {
			const container = dockContainer(containers, service);
			const key = container?.id ?? 'unavailable';
			if (!groups.has(key))
				groups.set(key, { name: container?.projectName ?? 'Unavailable', entries: [] });
			groups.get(key)?.entries.push({ service, container });
		}
		return [...groups.entries()];
	});

	const THEME_KEY = 'devcontainer-dashboard-theme';

	$effect(() => {
		const stored = localStorage.getItem(THEME_KEY);
		if (stored !== null) dark = stored === 'dark';
	});

	$effect(() => {
		localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
	});

	const SSH_HOST_KEY = 'devcontainer-dashboard-vscode-ssh-host';
	let vscodeSshHost = $state(untrack(() => data.vscodeSshHost));

	$effect(() => {
		const stored = localStorage.getItem(SSH_HOST_KEY);
		if (stored !== null) {
			vscodeSshHost = stored;
		} else if (!vscodeSshHost) {
			// Auto-detect from URL hostname when no explicit value is configured
			const urlHostname = window.location.hostname;
			const isLoopback =
				urlHostname === 'localhost' ||
				urlHostname === '127.0.0.1' ||
				urlHostname === '[::1]' ||
				urlHostname === '::1';
			if (!isLoopback) vscodeSshHost = urlHostname;
		}
	});

	$effect(() => {
		localStorage.setItem(SSH_HOST_KEY, vscodeSshHost);
	});

	// View toggle
	const VIEW_KEY = 'devcontainer-dashboard-view';
	let devcontainerView = $state<'grid' | 'list'>('grid');

	$effect(() => {
		const stored = localStorage.getItem(VIEW_KEY);
		if (stored === 'grid' || stored === 'list') devcontainerView = stored;
	});

	$effect(() => {
		localStorage.setItem(VIEW_KEY, devcontainerView);
	});

	// Show/hide stopped devcontainers
	const SHOW_STOPPED_KEY = 'devcontainer-dashboard-show-stopped';
	let showStopped = $state(false);

	$effect(() => {
		const stored = localStorage.getItem(SHOW_STOPPED_KEY);
		if (stored !== null) showStopped = stored === 'true';
	});

	$effect(() => {
		localStorage.setItem(SHOW_STOPPED_KEY, String(showStopped));
	});

	// Saved network connections live in this browser; read them after hydration.
	$effect(() => {
		networkMemory.load();
	});

	const containerReads = latestRequest();
	const workspaceReads = latestRequest();
	const terminalReads = latestRequest();
	const networkReads = latestRequest();
	let containerError = $state('');
	let workspaceError = $state('');
	let terminalError = $state('');
	let networkError = $state('');
	let networks = $state<NetworkData[]>([]);

	// Schedule after completion, not at a fixed rate that can overlap slow requests.
	$effect(() => {
		let stopped = false;
		let timer: ReturnType<typeof setTimeout>;
		async function poll() {
			await Promise.allSettled([
				refreshContainers(),
				refreshTerminalSessions(),
				refreshNetworks(),
				brainAccess.refresh()
			]);
			if (!stopped && workspaceError) await refreshWorkspaces().catch(() => {});
			if (!stopped) timer = setTimeout(poll, 5000);
		}
		untrack(() => void poll());
		return () => {
			stopped = true;
			clearTimeout(timer);
			containerReads.cancel();
			workspaceReads.cancel();
			terminalReads.cancel();
			networkReads.cancel();
			brainAccess.dispose();
		};
	});

	async function refreshContainers() {
		try {
			await containerReads.run(
				(signal) => requestJson<ContainerData[]>('/api/containers', { signal }),
				(value) => {
					containers = value;
					containerError = '';
				}
			);
		} catch (cause) {
			if (cause instanceof HttpError && cause.status === 401) dock.expire();
			containerError = `Container status may be outdated. ${errorMessage(cause)}`;
			throw cause;
		}
	}

	/** Network failures never block container status; the drawer shows them. */
	async function refreshNetworks() {
		try {
			await networkReads.run(
				(signal) => requestJson<NetworkData[]>('/api/networks', { signal }),
				(value) => {
					networks = value;
					networkError = '';
				}
			);
		} catch (cause) {
			networkError = `Network status may be outdated. ${errorMessage(cause)}`;
		}
	}

	/** Refresh after a container or network change, so rows and seats agree. */
	async function refreshContainersAndNetworks() {
		await Promise.all([refreshContainers(), refreshNetworks()]);
	}

	async function refreshWorkspaces() {
		try {
			await workspaceReads.run(
				(signal) => requestJson<LocalWorkspaceData[]>('/api/workspaces', { signal }),
				(value) => {
					workspaces = value;
					workspaceError = '';
				}
			);
		} catch (cause) {
			workspaceError = `Workspace status may be outdated. ${errorMessage(cause)}`;
			throw cause;
		}
	}

	// Auto-poll workspaces every 3 s while any bootstrap run or devcontainer build is active
	const hasActiveBuilds = $derived(
		workspaces.some(
			(w) =>
				w.buildSession?.status === 'running' ||
				w.repos.some((r) => r.buildSession?.status === 'running')
		)
	);

	$effect(() => {
		if (!hasActiveBuilds) return;
		let stopped = false;
		let timer: ReturnType<typeof setTimeout>;
		async function poll() {
			await refreshWorkspaces().catch(() => {});
			if (!stopped) timer = setTimeout(poll, 3000);
		}
		timer = setTimeout(poll, 3000);
		return () => {
			stopped = true;
			clearTimeout(timer);
		};
	});

	function sortContainers(list: ContainerData[]) {
		return [...list].sort((a, b) => {
			const aRunning = a.state === 'running' ? 0 : 1;
			const bRunning = b.state === 'running' ? 0 : 1;
			return aRunning - bRunning;
		});
	}

	const devcontainers = $derived(sortContainers(containers.filter((c) => c.isDevcontainer)));
	const sandboxes = $derived(sortContainers(containers.filter((c) => !c.isDevcontainer)));
	const standaloneSandboxes = $derived(sandboxes.filter((c) => !c.composeProject));
	const composeGroups = $derived.by(() => {
		const map = new SvelteMap<string, ContainerData[]>();
		for (const c of sandboxes) {
			if (!c.composeProject) continue;
			const list = map.get(c.composeProject);
			if (list) list.push(c);
			else map.set(c.composeProject, [c]);
		}
		return [...map.entries()]
			.map(([name, ctrs]) => ({ projectName: name, containers: ctrs }))
			.sort((a, b) => {
				const aRunning = a.containers.filter((c) => c.state === 'running').length;
				const bRunning = b.containers.filter((c) => c.state === 'running').length;
				return bRunning - aRunning;
			});
	});
	const runningCount = $derived(containers.filter((c) => c.state === 'running').length);
	const stoppedCount = $derived(containers.filter((c) => c.state !== 'running').length);
	const stoppedDevcontainerCount = $derived(
		devcontainers.filter((c) => c.state !== 'running').length
	);
	const visibleDevcontainers = $derived(
		showStopped ? devcontainers : devcontainers.filter((c) => c.state === 'running')
	);

	// Network drawer: the target keeps the container ID, so polling updates the container.
	let networkTarget = $state<NetworkDrawerTarget | null>(null);
	const networkContainer = $derived(
		networkTarget ? (containers.find((c) => c.id === networkTarget?.containerId) ?? null) : null
	);

	function openNetworkDrawer(container: ContainerData, network?: string, seatIp?: string) {
		networkTarget = { containerId: container.id, network, seatIp };
		void refreshNetworks();
	}

	/** Remember or forget the connection, then refresh rows and seats. */
	async function handleNetworkConnected(
		container: ContainerData,
		request: ConnectRequest,
		remember: boolean
	) {
		if (remember) {
			const { network, ip, alias, setHostname } = request;
			networkMemory.remember(container, { network, ip, alias, setHostname });
		} else {
			networkMemory.forget(container, request.network);
		}
		await refreshContainersAndNetworks().catch(() => {});
	}

	/** Networks that a Compose project created or has containers on. */
	const projectNetworks = (projectName: string) =>
		networks.filter((network) => network.projects.includes(projectName));

	// Bootstrap modal
	let bootstrapModalOpen = $state(false);

	// Terminal manager state
	const WORKSPACE_ROOT = $derived(data.workspaceRoot);

	let terminalOpen = $state(false);
	let terminalSessions = $state<TerminalSession[]>([]);
	let activeTerminalId = $state<string | null>(null);
	let terminalRevision = 0;
	let terminalPoll = 0;
	const closedTerminalIds = new SvelteSet<string>();

	function openTerminalWith(id: string) {
		terminalOpen = true;
		activeTerminalId = id;
	}
	// "Open in terminal" in the Brain pane shows that command's tab. No tab opens otherwise.
	brainAccess.revealHandler = (executionId) => openTerminalWith(brainTabId(executionId));
	// A Brain chip on a container row shows that container's group in the Brain pane.
	brainAccess.focusHandler = () => (brainPaneOpen = true);

	/**
	 * Brain split view: the pane takes `brainWidth` of the page on wide screens and the whole
	 * screen below the lg breakpoint. Both sides stay interactive; nothing needs dismissal.
	 */
	const BRAIN_PANE_KEY = 'devharbour-brain-pane';
	const BRAIN_SNAPS = [1 / 3, 1 / 2, 2 / 3];
	let brainPaneOpen = $state(false);
	let brainWidth = $state(1 / 3);
	let followApp = $state(true);
	const followedGrant = $derived(
		followApp && brainPaneOpen && selectedContainer
			? brainAccess.grantFor(selectedContainer.id)?.id
			: undefined
	);
	$effect(() => {
		const grant = followedGrant;
		if (grant) untrack(() => brainAccess.focus(grant));
	});
	let brainPaneLoaded = false;
	let hoveredContainerId = $state<string | null>(null);

	/** Keep the share between a quarter and three quarters, and snap near the presets. */
	function clampBrainWidth(value: number): number {
		const share = Math.min(0.75, Math.max(0.25, value));
		return BRAIN_SNAPS.find((snap) => Math.abs(snap - share) < 0.02) ?? share;
	}

	// Restore the split once. Without a saved choice, the pane opens while a grant exists.
	$effect(() => {
		if (brainPaneLoaded || !brainAccess.status) return;
		brainPaneLoaded = true;
		untrack(() => {
			try {
				const saved = JSON.parse(localStorage.getItem(BRAIN_PANE_KEY) ?? 'null');
				if (saved && typeof saved.open === 'boolean') brainPaneOpen = saved.open;
				else brainPaneOpen = Boolean(brainAccess.status?.grants.length);
				if (saved && typeof saved.follow === 'boolean') followApp = saved.follow;
				if (saved && typeof saved.width === 'number') brainWidth = clampBrainWidth(saved.width);
			} catch {
				brainPaneOpen = Boolean(brainAccess.status?.grants.length);
			}
		});
	});
	$effect(() => {
		const value = JSON.stringify({ open: brainPaneOpen, width: brainWidth, follow: followApp });
		if (brainPaneLoaded) localStorage.setItem(BRAIN_PANE_KEY, value);
	});

	/** Drag the divider. The share comes from the pointer position, so the pane follows it. */
	function startBrainResize(event: PointerEvent) {
		if (event.button !== 0) return;
		event.preventDefault();
		const move = (next: PointerEvent) =>
			(brainWidth = clampBrainWidth((window.innerWidth - next.clientX) / window.innerWidth));
		const stop = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', stop);
			document.body.style.userSelect = '';
		};
		document.body.style.userSelect = 'none';
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', stop);
	}

	/** Arrow keys move the divider in steps of 5 percent; Home resets it to half. */
	function resizeBrainWithKeys(event: KeyboardEvent) {
		const step = event.key === 'ArrowLeft' ? 0.05 : event.key === 'ArrowRight' ? -0.05 : 0;
		if (step) brainWidth = clampBrainWidth(brainWidth + step);
		else if (event.key === 'Home') brainWidth = 0.5;
		else return;
		event.preventDefault();
	}

	// Pointing at a Brain group highlights its container row on the left.
	$effect(() => {
		const id = hoveredContainerId;
		if (!id) return;
		const rows = document.querySelectorAll(`[data-container-id="${CSS.escape(id)}"]`);
		for (const row of rows) row.classList.add('brain-hover');
		return () => {
			for (const row of rows) row.classList.remove('brain-hover');
		};
	});

	/** The first Brain tab, as a fallback when the last shell tab closes. */
	function firstBrainTabId(): string | null {
		const execution = brainAccess.tabs[0];
		return execution ? brainTabId(execution.id) : null;
	}

	function addTerminalSession(session: TerminalSession) {
		terminalRevision++;
		terminalSessions = [...terminalSessions, session];
	}

	function removeTerminalSessionLocally(id: string) {
		terminalRevision++;
		closedTerminalIds.add(id);
		terminalSessions = terminalSessions.filter((s) => s.id !== id);
		confirmedTerminalSessionIds.delete(id);
		if (activeTerminalId === id) {
			activeTerminalId = terminalSessions[terminalSessions.length - 1]?.id ?? firstBrainTabId();
		}
		if (terminalSessions.length === 0 && brainAccess.tabs.length === 0) terminalOpen = false;
	}

	async function closeTerminalSession(id: string) {
		await requestJson('/api/terminal/sessions', {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id })
		});
		removeTerminalSessionLocally(id);
	}

	// Tracks which local tabs have been confirmed to exist server-side at least once, so a
	// freshly-opened tab isn't dropped by reconciliation before its WebSocket has connected.
	const confirmedTerminalSessionIds = new SvelteSet<string>();

	async function refreshTerminalSessions() {
		const poll = ++terminalPoll;
		const revision = terminalRevision;
		try {
			await terminalReads.run(
				(signal) => requestJson<TerminalSession[]>('/api/terminal/sessions', { signal }),
				(serverSessions) => {
					terminalError = '';
					reconcileTerminalSessions(serverSessions, poll, revision);
				}
			);
		} catch (cause) {
			terminalError = `Terminal status may be outdated. ${errorMessage(cause)}`;
		}
	}

	function reconcileTerminalSessions(
		serverSessions: TerminalSession[],
		poll: number,
		revision: number
	) {
		if (poll !== terminalPoll || revision !== terminalRevision) return;
		const serverIds = new SvelteSet(serverSessions.map((s) => s.id));
		const localIds = new SvelteSet(terminalSessions.map((s) => s.id));

		for (const id of serverIds) confirmedTerminalSessionIds.add(id);

		// Drop local tabs whose confirmed session no longer exists server-side (killed/exited
		// elsewhere); leave not-yet-confirmed tabs alone so brand-new tabs aren't removed early.
		const kept = terminalSessions.filter(
			(s) => serverIds.has(s.id) || !confirmedTerminalSessionIds.has(s.id)
		);
		// Add tabs for sessions that exist server-side but aren't open locally yet
		const added = serverSessions.filter((s) => !localIds.has(s.id) && !closedTerminalIds.has(s.id));

		if (kept.length !== terminalSessions.length || added.length > 0) {
			terminalSessions = [...kept, ...added];
			// Brain tabs are not shell sessions; keep one selected while its tab is open.
			if (
				activeTerminalId &&
				!brainExecutionIdOf(activeTerminalId) &&
				!terminalSessions.some((s) => s.id === activeTerminalId)
			) {
				activeTerminalId = terminalSessions[terminalSessions.length - 1]?.id ?? firstBrainTabId();
			}
			if (terminalSessions.length === 0 && brainAccess.tabs.length === 0) terminalOpen = false;
		}
	}

	function handleRunBackground() {
		// Workspace row is tracked server-side; refresh so it appears immediately
		void refreshWorkspaces().catch(() => {});
	}

	function handleOpenTerminal(id: string, command: string, name: string, cwd: string) {
		addTerminalSession({ id, name, command, cwd });
		openTerminalWith(id);
	}

	function scrollToContainer(containerId: string) {
		const el = document.querySelector(`[data-container-id="${containerId}"]`);
		if (!el) return;
		el.scrollIntoView({ behavior: 'smooth', block: 'center' });
		el.classList.add('highlight-flash');
		setTimeout(() => el.classList.remove('highlight-flash'), 1500);
	}
</script>

<div class={dark ? 'dark' : ''}>
	{@render children()}
	<div
		class="flex h-dvh flex-col overflow-hidden bg-[#eceff4] font-sans text-[#2e3440] dark:bg-[#2e3440] dark:text-[#d8dee9]"
	>
		<div class="flex min-h-0 flex-1">
			<nav
				aria-label="DevHarbour app dock"
				class="flex shrink-0 flex-col gap-2 border-r border-[#d8dee9] bg-[#e5e9f0] p-2 dark:border-[#434c5e] dark:bg-[#292f3b] {dockExpanded
					? 'w-52'
					: 'w-14'}"
			>
				<button
					type="button"
					aria-label={dockExpanded ? 'Collapse dock' : 'Expand dock'}
					aria-expanded={dockExpanded}
					onclick={() => (dockExpanded = !dockExpanded)}
					class="dock-control"
				>
					<img src={brandIcon} alt="" width="28" height="28" />
					{#if dockExpanded}<span>DevHarbour</span>{/if}
				</button>
				<a
					href={resolve('/')}
					class="dock-control"
					aria-label="Home"
					aria-current={!appRoute ? 'page' : undefined}
					title="Home"
					data-sveltekit-noscroll
					><House size={19} />{#if dockExpanded}<span>Home</span>{/if}</a
				>
				<div class="min-h-0 flex-1 overflow-auto">
					{#each dockGroups as [key, group] (key)}
						<section
							aria-label={group.name}
							class="space-y-1 border-t border-[#d8dee9] py-2 dark:border-[#434c5e]"
						>
							{#if dockExpanded}<p class="truncate px-1 text-xs opacity-70">{group.name}</p>{/if}
							{#each group.entries as { service, container } (service.ref)}
								{@const graphic = serviceGraphic(
									service.port,
									container?.serviceIdentities?.[service.port]
								)}
								{@const loaded = dock.frames.some((frame) => frame.key === service.ref)}
								<a
									href={appHref(service)}
									class="dock-control"
									data-sveltekit-noscroll
									aria-current={selected?.ref === service.ref ? 'page' : undefined}
									aria-label={graphic.name}
									title={`${graphic.name} · ${container?.projectName ?? 'unavailable'} · ${loaded ? 'loaded' : 'not loaded'}`}
									onclick={(event) => dockNewTab(event, service, container)}
									onauxclick={(event) => dockNewTab(event, service, container)}
								>
									<graphic.icon size={19} class={graphic.accent} />
									{#if dockExpanded}<span class="truncate">{graphic.name}</span>{/if}
									{#if loaded}<span
											aria-hidden="true"
											class="absolute right-1 bottom-1 size-1.5 rounded-full bg-[#a3be8c]"
										></span>{/if}
								</a>
							{/each}
						</section>
					{/each}
				</div>
				<button
					type="button"
					class="dock-control text-[#754a77] dark:text-[#d3afd3]"
					aria-label="Brain"
					title={brainRunning ? 'Brain has running activity' : 'Brain'}
					aria-pressed={brainPaneOpen}
					onclick={() => (brainPaneOpen = !brainPaneOpen)}
				>
					<BrainCircuit size={19} />{#if dockExpanded}<span>Brain</span>{/if}
					{#if brainAccess.enabled}<span
							class="absolute top-0 right-0 rounded-full bg-[#b48ead] px-1 text-[10px] font-bold text-[#2e3440] {brainRunning
								? 'motion-safe:animate-pulse'
								: ''}">{brainAccess.status?.grants.length ?? 0}</span
						>{/if}
				</button>
				<button
					type="button"
					class="dock-control"
					aria-label="Toggle terminals"
					title="Terminals"
					aria-pressed={terminalOpen}
					onclick={() => (terminalOpen = !terminalOpen)}
				>
					<Terminal size={19} />{#if dockExpanded}<span>Terminals</span>{/if}
				</button>
			</nav>
			<div class="relative flex min-w-0 flex-1">
				<div class="relative min-w-0 flex-1">
					<div
						class="absolute inset-0 overflow-auto {appRoute ? 'pointer-events-none invisible' : ''}"
						inert={appRoute}
					>
						<!-- Header -->
						<header
							class="sticky top-0 z-10 border-b border-[#d8dee9] bg-[#e5e9f0] transition-colors duration-300 dark:border-[#434c5e] dark:bg-[#3b4252]"
						>
							<div class="dashboard-header-grid">
								<!-- Logo & Title -->
								<div class="flex items-center gap-3">
									<img
										src={brandIcon}
										alt=""
										aria-hidden="true"
										width="48"
										height="48"
										class="shrink-0"
									/>
									<div>
										<h1 class="text-xl leading-tight font-bold text-[#2e3440] dark:text-[#eceff4]">
											<span>Dev</span><span class="text-[#5e81ac] dark:text-[#88c0d0]">Harbour</span
											>
										</h1>
										<p class="text-xs font-medium text-[#4c566a] dark:text-[#d8dee9]/70">
											Your development environments, together.
										</p>
									</div>
								</div>

								<div class="dashboard-header-pills">
									<!-- Quick stats -->
									<div class="flex gap-3 text-sm font-medium">
										<div
											class="flex items-center gap-1.5 rounded-full border border-[#a3be8c]/20 bg-[#a3be8c]/10 px-3 py-1.5 text-[#a3be8c]"
										>
											<Power size={16} />
											<span>{runningCount} Running</span>
										</div>
										<div
											class="flex items-center gap-1.5 rounded-full border border-[#bf616a]/20 bg-[#bf616a]/10 px-3 py-1.5 text-[#bf616a]"
										>
											<Power size={16} />
											<span>{stoppedCount} Stopped</span>
										</div>
									</div>

									<!-- Brain split view toggle: shown once Brain status is known -->
									{#if brainAccess.status}
										{@const grants = brainAccess.status.grants.length}
										<button
											type="button"
											aria-pressed={brainPaneOpen}
											onclick={() => (brainPaneOpen = !brainPaneOpen)}
											title={brainPaneOpen ? 'Hide the Brain pane' : 'Show what Brain does'}
											class="flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors {brainPaneOpen
												? 'border-[#b48ead] bg-[#b48ead] text-[#2e3440]'
												: 'border-[#b48ead]/40 bg-[#b48ead]/10 text-[#b48ead] hover:bg-[#b48ead]/20'}"
										>
											<BrainCircuit size={16} />
											<span
												>{brainAccess.status.enabled
													? `Brain · ${grants} ${grants === 1 ? 'grant' : 'grants'}`
													: 'Brain disabled'}</span
											>
										</button>
									{/if}
								</div>
								<div class="dashboard-header-controls">
									<!-- SSH host for VS Code remote connections -->
									<div
										class="flex items-center gap-1.5 rounded-lg border border-[#d8dee9] bg-[#eceff4] px-3 py-1.5 dark:border-[#434c5e] dark:bg-[#2e3440]"
										title="SSH host for VS Code remote connections"
									>
										<Server size={14} class="shrink-0 text-[#4c566a] dark:text-[#d8dee9]/50" />
										<input
											type="text"
											placeholder="SSH host"
											bind:value={vscodeSshHost}
											class="w-36 border-none bg-transparent text-xs text-[#4c566a] placeholder-[#4c566a]/50 outline-none dark:text-[#d8dee9]/70 dark:placeholder-[#d8dee9]/30"
										/>
									</div>

									<!-- Theme toggle -->
									<button
										onclick={() => (dark = !dark)}
										class="rounded-full border border-[#d8dee9] bg-[#eceff4] p-2 text-[#4c566a] transition-opacity hover:opacity-80 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#ebcb8b]"
										title="Toggle theme"
									>
										{#if dark}
											<Sun size={20} />
										{:else}
											<Moon size={20} />
										{/if}
									</button>

									<!-- Phones open the mobile interface by default; this returns there after a switch. -->
									<!-- eslint-disable svelte/no-navigation-without-resolve -- the href is already resolved -->
									<a
										href={`${resolve('/interface')}?use=mobile`}
										class="rounded-full border border-[#d8dee9] bg-[#eceff4] p-2 text-[#4c566a] transition-opacity hover:opacity-80 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]"
										title="Phone layout"
										aria-label="Phone layout"
									>
										<Smartphone size={20} />
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->

									<a
										href={resolve('/settings')}
										aria-label="Settings"
										title="Settings"
										class="rounded-full border border-[#d8dee9] bg-[#eceff4] p-2 text-[#4c566a] transition-opacity hover:opacity-80 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]"
										><Settings size={20} /></a
									>

									<form method="POST" action="/logout">
										<button
											type="submit"
											class="rounded-full border border-[#d8dee9] bg-[#eceff4] p-2 text-[#4c566a] transition-opacity hover:opacity-80 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]"
											title="Sign out"
											aria-label="Sign out"
										>
											<LogOut size={20} />
										</button>
									</form>
								</div>
							</div>
						</header>

						<SettingsBanner />
						<main
							class="mx-auto mt-8 max-w-7xl min-w-0 space-y-12 px-6 pb-8"
							aria-label="Home dashboard"
						>
							{#if containerError || workspaceError || terminalError || networkError}
								<div>
									<RequestError
										message={containerError}
										onRetry={() => void refreshContainers().catch(() => {})}
									/>
									<RequestError
										message={workspaceError}
										onRetry={() => void refreshWorkspaces().catch(() => {})}
									/>
									<RequestError
										message={terminalError}
										onRetry={() => void refreshTerminalSessions()}
									/>
									<RequestError message={networkError} onRetry={() => void refreshNetworks()} />
								</div>
							{/if}
							<RequestError
								message={brainAccess.error}
								onRetry={() => void brainAccess.refresh()}
							/>
							<!-- Section 1: Active Devcontainers -->
							<section>
								<div
									class="mb-6 flex items-center gap-2 border-b border-[#d8dee9] pb-2 dark:border-[#4c566a]"
								>
									<Box size={20} class="text-[#5e81ac] dark:text-[#81a1c1]" />
									<h2 class="text-xl font-extrabold text-[#2e3440] dark:text-[#eceff4]">
										Active Devcontainers
									</h2>
									<div class="ml-auto flex items-center gap-2">
										{#if stoppedDevcontainerCount > 0}
											<button
												onclick={() => (showStopped = !showStopped)}
												class="flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors {showStopped
													? 'border-[#5e81ac] bg-[#eceff4] text-[#5e81ac] dark:border-[#81a1c1] dark:bg-[#2e3440] dark:text-[#81a1c1]'
													: 'border-[#d8dee9] bg-[#eceff4] text-[#4c566a] hover:text-[#2e3440] dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]/60 dark:hover:text-[#eceff4]'}"
												title={showStopped ? 'Hide stopped containers' : 'Show stopped containers'}
											>
												{#if showStopped}
													<EyeOff size={14} />
												{:else}
													<Eye size={14} />
												{/if}
												<span>{stoppedDevcontainerCount} stopped</span>
											</button>
										{/if}
										<div
											class="flex items-center gap-1 rounded-lg border border-[#d8dee9] bg-[#eceff4] p-0.5 dark:border-[#434c5e] dark:bg-[#2e3440]"
										>
											<button
												onclick={() => (devcontainerView = 'grid')}
												class="rounded-md p-1.5 transition-colors {devcontainerView === 'grid'
													? 'bg-white text-[#5e81ac] shadow-sm dark:bg-[#3b4252] dark:text-[#81a1c1]'
													: 'text-[#4c566a] hover:text-[#2e3440] dark:text-[#d8dee9]/60 dark:hover:text-[#eceff4]'}"
												title="Grid view"
											>
												<LayoutGrid size={16} />
											</button>
											<button
												onclick={() => (devcontainerView = 'list')}
												class="rounded-md p-1.5 transition-colors {devcontainerView === 'list'
													? 'bg-white text-[#5e81ac] shadow-sm dark:bg-[#3b4252] dark:text-[#81a1c1]'
													: 'text-[#4c566a] hover:text-[#2e3440] dark:text-[#d8dee9]/60 dark:hover:text-[#eceff4]'}"
												title="List view"
											>
												<List size={16} />
											</button>
										</div>
									</div>
								</div>

								{#if devcontainers.length === 0}
									<p class="text-[#4c566a] italic dark:text-[#d8dee9]/60">
										No devcontainers found.
									</p>
								{:else if devcontainerView === 'grid'}
									<div class="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
										{#each visibleDevcontainers as container (container.id)}
											<DevcontainerCard
												{container}
												{vscodeSshHost}
												serviceProxyEnabled={data.serviceProxyEnabled}
												servicePorts={data.servicePorts}
												serviceAccess={data.serviceAccess}
												onRefresh={refreshContainersAndNetworks}
												onOpenTerminal={handleOpenTerminal}
												onConnectNetwork={openNetworkDrawer}
											/>
										{/each}
									</div>
								{:else}
									<div
										class="overflow-hidden rounded-xl border border-[#d8dee9] bg-white shadow-sm dark:border-[#4c566a] dark:bg-[#3b4252]"
									>
										<div class="divide-y divide-[#d8dee9] dark:divide-[#4c566a]">
											{#each visibleDevcontainers as container (container.id)}
												<DevcontainerRow
													{container}
													{vscodeSshHost}
													serviceProxyEnabled={data.serviceProxyEnabled}
													servicePorts={data.servicePorts}
													serviceAccess={data.serviceAccess}
													onRefresh={refreshContainersAndNetworks}
													onOpenTerminal={handleOpenTerminal}
													onConnectNetwork={openNetworkDrawer}
												/>
											{/each}
										</div>
									</div>
								{/if}
								{#if !showStopped && stoppedDevcontainerCount > 0}
									<p class="mt-3 text-center text-xs text-[#4c566a]/70 dark:text-[#d8dee9]/40">
										{stoppedDevcontainerCount}
										{stoppedDevcontainerCount === 1 ? 'stopped container' : 'stopped containers'} hidden
										—
										<button
											onclick={() => (showStopped = true)}
											class="underline hover:text-[#4c566a] dark:hover:text-[#d8dee9]/70"
											>show</button
										>
									</p>
								{/if}
							</section>

							<!-- Section 2: Local Workspaces -->
							<LocalWorkspaces
								workspaceRoot={WORKSPACE_ROOT}
								{workspaces}
								{containers}
								{vscodeSshHost}
								serviceProxyEnabled={data.serviceProxyEnabled}
								servicePorts={data.servicePorts}
								serviceAccess={data.serviceAccess}
								onOpenTerminal={handleOpenTerminal}
								onRefreshWorkspaces={refreshWorkspaces}
								onBootstrap={() => (bootstrapModalOpen = true)}
								onScrollToContainer={scrollToContainer}
								onRefreshContainers={refreshContainers}
							/>

							<!-- Section 3: Docker Services -->
							<section>
								<div
									class="mb-6 flex items-center gap-2 border-b border-[#d8dee9] pb-2 dark:border-[#4c566a]"
								>
									<Cpu size={20} class="text-[#4c566a] dark:text-[#d8dee9]/70" />
									<h2 class="text-xl font-extrabold text-[#2e3440] dark:text-[#eceff4]">
										Docker Services
									</h2>
									<span class="ml-2 text-sm font-medium text-[#4c566a] dark:text-[#d8dee9]/60"
										>(Compose stacks, databases, and other containers)</span
									>
								</div>

								{#if composeGroups.length === 0 && standaloneSandboxes.length === 0}
									<div
										class="overflow-hidden rounded-xl border border-[#d8dee9] bg-white shadow-sm dark:border-[#4c566a] dark:bg-[#3b4252]"
									>
										<div class="p-8 text-center text-[#4c566a] italic dark:text-[#d8dee9]/60">
											No Docker services found.
										</div>
									</div>
								{:else}
									<div
										class="overflow-hidden rounded-xl border border-[#d8dee9] bg-white shadow-sm dark:border-[#4c566a] dark:bg-[#3b4252]"
									>
										<div class="divide-y divide-[#d8dee9]/60 dark:divide-[#4c566a]/60">
											{#each composeGroups as group (group.projectName)}
												<ComposeGroupRow
													projectName={group.projectName}
													containers={group.containers}
													{vscodeSshHost}
													servicePorts={data.servicePorts}
													serviceAccess={data.serviceAccess}
													onRefresh={refreshContainersAndNetworks}
													onOpenTerminal={handleOpenTerminal}
													networks={projectNetworks(group.projectName)}
													{devcontainers}
													onConnectNetwork={openNetworkDrawer}
												/>
											{/each}
											{#each standaloneSandboxes as container (container.id)}
												<SandboxRow
													{container}
													{vscodeSshHost}
													servicePorts={data.servicePorts}
													serviceAccess={data.serviceAccess}
													standalone
													onRefresh={refreshContainers}
													onOpenTerminal={handleOpenTerminal}
												/>
											{/each}
										</div>
									</div>
								{/if}
							</section>
						</main>
					</div>
					{#if appRoute}
						{@const graphic = selected
							? serviceGraphic(selected.port, selectedContainer?.serviceIdentities?.[selected.port])
							: null}
						<header
							bind:offsetHeight={appHeaderHeight}
							class="relative z-10 flex min-h-12 flex-wrap items-center gap-2 border-b border-[#d8dee9] bg-[#e5e9f0] px-3 py-2 dark:border-[#434c5e] dark:bg-[#3b4252]"
						>
							{#if graphic}<graphic.icon size={18} class={graphic.accent} />{/if}
							<h1 class="font-semibold">{graphic?.name ?? 'Service'}</h1>
							{#if selectedContainer}<span class="min-w-0 flex-1 truncate text-sm opacity-80"
									>{selectedContainer.projectName} · {selected?.port}</span
								>{/if}
							{#if selectedContainer}<BrainAccessButton container={selectedContainer} />{/if}
							{#if newTab}
								<!-- eslint-disable svelte/no-navigation-without-resolve -- external URLs stay absolute; dashboard links are resolved by externalHref -->
								<a
									class="dock-action"
									href={externalHref(newTab)}
									target="_blank"
									rel="noopener noreferrer"><ExternalLink size={15} /> Open in new tab</a
								>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{/if}
							{#if selected}<button
									class="dock-action"
									type="button"
									aria-label="Reload service"
									onclick={() => reload++}><RotateCw size={16} /></button
								>{/if}
							{#if selected}<button
									class="dock-action"
									type="button"
									aria-label="Close service"
									onclick={() => closeService(selected!)}><X size={18} /></button
								>{/if}
						</header>
					{/if}
					<div class="pointer-events-none absolute inset-0 flex flex-col" aria-hidden={!appRoute}>
						<div class="shrink-0" style:height={`${appHeaderHeight}px`}></div>
						<div class="relative min-h-0 flex-1">
							<!-- Keep DOM order stable: moving an iframe node can reload it. -->
							{#each dock.frames.toSorted((a, b) => a.instance - b.instance) as frame (frame.instance)}
								{@const visible = appRoute && selectedFrame?.instance === frame.instance}
								<iframe
									src={frame.target}
									title={visible
										? `${selectedContainer?.projectName ?? 'DevHarbour'} service`
										: 'Background service'}
									allow="fullscreen; clipboard-read; clipboard-write"
									referrerpolicy="no-referrer"
									inert={!visible}
									class="absolute inset-0 size-full border-0 {visible
										? 'pointer-events-auto'
										: 'invisible'}"
								></iframe>
							{/each}
							{#if appRoute && !selectedFrame}
								<div class="pointer-events-auto grid h-full place-items-center p-6">
									<div class="max-w-md space-y-3 text-center" role="status">
										{#if dock.loading}<p>Opening service…</p>
										{:else if dock.expired}<p>Your dashboard session expired.</p>
											<a class="underline" href={resolve('/login')}>Sign in</a>
										{:else}<p>{dock.reason || 'This service link is unavailable.'}</p>
											{#if newTab}<p class="text-sm opacity-80">
													Use Open in new tab in the toolbar.
												</p>{:else}<a class="underline" href={resolve('/')}>Return Home</a
												>{/if}{/if}
									</div>
								</div>
							{/if}
						</div>
					</div>
				</div>
				{#if brainPaneOpen}
					<!-- The WAI-ARIA window splitter is a focusable separator controlled by arrows and Home. -->
					<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
					<div
						role="separator"
						aria-orientation="vertical"
						aria-label="Resize the Brain pane"
						aria-controls="brain-split-pane"
						aria-valuemin={25}
						aria-valuemax={75}
						aria-valuenow={Math.round(brainWidth * 100)}
						tabindex="0"
						onpointerdown={startBrainResize}
						ondblclick={() => (brainWidth = 0.5)}
						onkeydown={resizeBrainWithKeys}
						class="group hidden h-full w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-[#d8dee9] transition-colors outline-none hover:bg-[#b48ead]/60 focus-visible:bg-[#b48ead] lg:flex dark:bg-[#434c5e]"
					>
						<span
							class="h-10 w-1 rounded-full bg-[#4c566a]/40 group-hover:bg-[#b48ead] dark:bg-[#d8dee9]/30"
						></span>
					</div>
				{/if}
				<aside
					hidden={!brainPaneOpen}
					id="brain-split-pane"
					aria-label="Brain"
					class="absolute inset-y-0 right-0 z-30 w-full sm:w-96 lg:relative lg:z-0 lg:h-full lg:w-[var(--brain-width)] lg:shrink-0"
					style:--brain-width={`${brainWidth * 100}%`}
				>
					<BrainPane
						access={brainAccess}
						width={brainWidth}
						{followApp}
						onFollowApp={(value) => (followApp = value)}
						onResize={(value) => (brainWidth = clampBrainWidth(value))}
						onClose={() => (brainPaneOpen = false)}
						onOpenTerminal={(id) => brainAccess.reveal(id)}
						onHoverGrant={(id) => (hoveredContainerId = id)}
					/>
				</aside>
			</div>
		</div>

		<!-- Bootstrap Modal -->
		{#if bootstrapModalOpen}
			<BootstrapModal
				onClose={() => (bootstrapModalOpen = false)}
				onRunBackground={handleRunBackground}
			/>
		{/if}

		<!-- Network drawer: connect a running devcontainer to an existing network -->
		<NetworkDrawer
			container={networkContainer}
			network={networkTarget?.network}
			seatIp={networkTarget?.seatIp}
			{networks}
			networksError={networkError}
			onClose={() => (networkTarget = null)}
			onConnected={handleNetworkConnected}
		/>

		<!-- Terminal Drawer -->
		<TerminalManager
			inline
			open={terminalOpen}
			sessions={terminalSessions}
			activeId={activeTerminalId}
			workspaceRoot={WORKSPACE_ROOT}
			onToggle={() => (terminalOpen = !terminalOpen)}
			onAddSession={addTerminalSession}
			onCloseSession={closeTerminalSession}
			onSetActive={(id) => (activeTerminalId = id)}
		/>
	</div>
</div>

<style>
	.dock-control {
		position: relative;
		display: flex;
		width: 100%;
		min-height: 2.5rem;
		align-items: center;
		gap: 0.65rem;
		border-radius: 0.65rem;
		padding-inline: 0.55rem;
		font-size: 0.875rem;
	}
	.dock-control[aria-current='page'],
	.dock-control[aria-pressed='true'] {
		background: #88c0d033;
		box-shadow: inset 2px 0 #88c0d0;
	}
	.dock-control:hover,
	.dock-action:hover {
		background-color: #88c0d026;
	}
	.dock-action {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		border-radius: 0.4rem;
		padding: 0.35rem 0.5rem;
		font-size: 0.85rem;
	}

	.dashboard-header-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
		align-items: center;
		gap: 1rem;
		width: 100%;
		padding: 1rem 1.5rem;
	}
	.dashboard-header-pills {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.75rem;
	}
	.dashboard-header-controls {
		display: flex;
		justify-self: end;
		align-items: center;
		justify-content: flex-end;
		gap: 0.75rem;
	}
	.dashboard-header-controls > a,
	.dashboard-header-controls > button,
	.dashboard-header-controls form button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2.5rem;
		height: 2.5rem;
		flex-shrink: 0;
	}
	@media (max-width: 1399px) {
		.dashboard-header-grid {
			grid-template-columns: 1fr auto;
		}
		.dashboard-header-pills {
			grid-column: 1 / -1;
			grid-row: 2;
		}
		.dashboard-header-controls {
			grid-column: 2;
			grid-row: 1;
		}
	}
	@media (max-width: 900px) {
		.dashboard-header-grid {
			grid-template-columns: minmax(0, 1fr);
		}
		.dashboard-header-controls {
			grid-column: 1;
			grid-row: 2;
			justify-self: stretch;
		}
		.dashboard-header-pills {
			grid-column: 1;
			grid-row: 3;
		}
		.dashboard-header-grid {
			padding: 0.75rem 1rem;
			gap: 0.75rem;
		}
		.dashboard-header-controls {
			flex-wrap: wrap;
			gap: 0.5rem;
		}
		.dashboard-header-controls input {
			width: 7rem;
		}
		.dashboard-header-pills {
			flex-wrap: wrap;
		}
	}
</style>
