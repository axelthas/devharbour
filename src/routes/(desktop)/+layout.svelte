<script lang="ts">
	import {
		Maximize2,
		Minimize2,
		Sun,
		Moon,
		Box,
		Cpu,
		Server,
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
		Terminal,
		Settings2,
		ChevronRight,
		Container,
		PinOff
	} from 'lucide-svelte';
	import { resolve } from '$app/paths';
	import { Code, Layers, EyeOff as Unload, Files, Globe, ListChecks, Square } from 'lucide-svelte';
	import { AppWindow, GitBranch, Hammer, Tag } from 'lucide-svelte';
	import { enhance } from '$app/forms';
	import {
		runnerFrameQuery,
		runnerKey,
		runnerWorkshopQuery,
		type ArtifactRunner,
		type RunningArtifact
	} from '$lib/runningArtifacts';
	import EditorApp from '$lib/components/EditorApp.svelte';
	import EditorSessions from '$lib/components/EditorSessions.svelte';
	import { EditorStore, type EditorTarget } from '$lib/editor.svelte';
	import type { EditorSession } from '$lib/editorTypes';
	import VscodeDevApp from '$lib/components/VscodeDevApp.svelte';
	import { provideVscodeDev } from '$lib/vscodeDev.svelte';
	import type { TunnelSession } from '$lib/vscodeDevTypes';
	import AgentApp from '$lib/components/AgentApp.svelte';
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
	import BrainAutograntBanner from '$lib/components/BrainAutograntBanner.svelte';
	import { untrack, type Snippet, setContext } from 'svelte';
	import brandIcon from '$lib/assets/favicon.svg';
	import brimiIcon from '$lib/assets/brimi.svg';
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
	import DevcontainerRow from '$lib/components/DevcontainerRow.svelte';
	import SandboxRow from '$lib/components/SandboxRow.svelte';
	import ComposeGroupRow from '$lib/components/ComposeGroupRow.svelte';
	import LocalWorkspaces from '$lib/components/LocalWorkspaces.svelte';
	import BootstrapModal from '$lib/components/BootstrapModal.svelte';
	import TerminalManager from '$lib/components/TerminalManager.svelte';
	import AppTerminals from '$lib/components/AppTerminals.svelte';
	import { appTerminalSessionIds } from '$lib/appTerminalStore';
	import ServiceIdentityDialog from '$lib/components/ServiceIdentityDialog.svelte';
	import { containerSolution, isAppContainer } from '$lib/devcontainerIdentity';
	import { setDockPromotion } from '$lib/dockPromotion';
	import {
		clampDockWidth,
		DOCK_DEFAULT_WIDTH,
		DOCK_MAX_WIDTH,
		DOCK_MIN_WIDTH,
		DOCK_WIDTH_KEY,
		readDockWidth
	} from '$lib/dockWidth';
	import RequestError from '$lib/components/RequestError.svelte';
	import Problems from '$lib/components/Problems.svelte';
	import { provideNotices } from '$lib/notices.svelte';
	import NetworkDrawer from '$lib/components/NetworkDrawer.svelte';
	import BrainPane from '$lib/components/BrainPane.svelte';
	import {
		errorMessage,
		latestRequest,
		requestJson,
		RequestError as HttpError
	} from '$lib/requests';
	import { networkMemory } from '$lib/networkMemory.svelte';
	import { brainExecutionIdOf, brainTabId, provideBrainAccess } from '$lib/brainAccess.svelte';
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
	const editingArtifacts = $derived(
		new Set(
			brainAccess.status?.grants.flatMap((grant) => (grant.artifactId ? [grant.artifactId] : []))
		).size
	);
	const brainDockStatus = $derived.by(() => {
		const grants = brainAccess.status?.grants ?? [];
		if (grants.some((grant) => grant.timeRequest?.status === 'pending')) return 'Time requested';
		const ending = grants.filter((grant) => {
			const left = Date.parse(grant.expiresAt) - brainAccess.now;
			return left > 0 && left <= 5 * 60_000;
		}).length;
		if (ending) return `${ending} ending soon`;
		const running = (brainAccess.status?.executions ?? []).filter((run) => {
			if (run.status !== 'running' && run.status !== 'stopping') return false;
			return run.kind === 'command' || run.shell?.busy;
		}).length;
		return running ? `${running} running` : grants.length ? `${grants.length} granted` : '';
	});

	// untrack prevents svelte from treating data.containers as a reactive dep;
	// polling handles subsequent updates
	let containers = $state<ContainerData[]>(untrack(() => data.containers));
	let workspaces = $state<LocalWorkspaceData[]>(untrack(() => data.workspaces));
	let dark = $state(true);
	// Settings in the main area follows the theme of this layout.
	setContext('devharbour-theme', {
		get dark() {
			return dark;
		}
	});
	provideNotices();
	const dock = new AppDock();
	// Maximize changes classes only, so app frames, terminals and editors stay mounted.
	let maximized = $state(false);

	/** Leave maximized mode with Escape when the shell, not an app frame, has focus. */
	function restoreWithEscape(event: KeyboardEvent) {
		if (maximized && event.key === 'Escape' && !event.defaultPrevented) maximized = false;
	}
	const selected = $derived(dockService(page.params.serviceRef, page.params.port));
	const appRoute = $derived(page.route.id === '/(desktop)/apps/[serviceRef]/[port]');
	const containerRoute = $derived(page.route.id === '/(desktop)/containers/[id]/[app]');
	const containerEditorRoute = $derived(containerRoute && page.params.app === 'editor');
	const workspaceEditorRoute = $derived(page.route.id === '/(desktop)/apps/devharbour/editor');
	const editorRoute = $derived(containerEditorRoute || workspaceEditorRoute);
	const containerVscodeDevRoute = $derived(containerRoute && page.params.app === 'vscode-dev');
	const terminalRoute = $derived(
		containerRoute && !containerEditorRoute && !containerVscodeDevRoute
	);
	const localTerminalRoute = $derived(page.route.id === '/(desktop)/apps/devharbour/terminal');
	const activityRoute = $derived(page.route.id === '/(desktop)/apps/devharbour/activity');
	const agentRoute = $derived(page.route.id === '/(desktop)/apps/devharbour/agent');
	const artifactsRoute = $derived(page.route.id === '/(desktop)/apps/devharbour/artifacts');
	const settingsRoute = $derived(page.route.id === '/(desktop)/apps/devharbour/settings');
	// The Stage: one running artifact in the whole main area.
	const stageRoute = $derived(
		page.route.id === '/(desktop)/apps/devharbour/artifacts/run/[id]/[kind]/[ref]'
	);
	let agentOpened = $state(false);
	$effect(() => {
		if (agentRoute) agentOpened = true;
	});
	const inApp = $derived(
		appRoute ||
			terminalRoute ||
			localTerminalRoute ||
			activityRoute ||
			settingsRoute ||
			agentRoute ||
			artifactsRoute ||
			stageRoute ||
			editorRoute ||
			containerVscodeDevRoute
	);
	// Editors: one code-server per container, opened in the app area on an isolated origin.
	const editors = new EditorStore();
	const editorContainer = $derived(
		containerEditorRoute
			? containers.find((c) => c.id === page.params.id && c.state === 'running')
			: undefined
	);
	const editorTarget = $derived<EditorTarget | null>(
		containerEditorRoute && page.params.id
			? { container: page.params.id }
			: workspaceEditorRoute
				? { workspace: true }
				: null
	);
	const editorFolder = $derived(
		workspaceEditorRoute ? (page.url.searchParams.get('folder') ?? undefined) : undefined
	);
	const editorSession = $derived(editors.sessionFor(editorTarget));
	const editorFrame = $derived(editors.frameOf(editorSession?.id));

	/** The route of a session: its container, or the workspace editor. */
	function editorHref(session: EditorSession) {
		return session.kind === 'workspace'
			? resolve('/apps/devharbour/editor')
			: resolve('/(desktop)/containers/[id]/[app]', {
					id: session.containerId.slice(0, 12),
					app: 'editor'
				});
	}

	/** Leave the editor route first, so the route does not start the editor again. */
	async function stopEditorSession(session: EditorSession) {
		if (editorSession?.id === session.id) await goto(resolve('/'), { noScroll: true });
		await editors.stop(session.id);
	}

	/** Remove the frame and return Home. code-server keeps running until its idle time ends. */
	async function unloadEditor(session: EditorSession) {
		await goto(resolve('/'), { noScroll: true });
		editors.unload(session.id);
	}
	// vscode.dev: one VS Code tunnel per container. vscode.dev opens in a new tab, never in a frame.
	const vscodeDev = provideVscodeDev();
	const vscodeDevContainer = $derived(
		containerVscodeDevRoute ? containers.find((c) => c.id === page.params.id) : undefined
	);
	const vscodeDevTunnel = $derived(
		containerVscodeDevRoute ? vscodeDev.tunnelFor(page.params.id) : undefined
	);

	/** The vscode.dev route of the container of a tunnel. */
	function tunnelHref(tunnel: TunnelSession) {
		return resolve('/(desktop)/containers/[id]/[app]', {
			id: tunnel.containerId.slice(0, 12),
			app: 'vscode-dev'
		});
	}
	const terminalContainer = $derived(
		terminalRoute
			? containers.find(
					(c) => isAppContainer(c) && c.id === page.params.id && c.state === 'running'
				)
			: undefined
	);
	const terminalKind = $derived(
		terminalRoute && (page.params.app === 'terminal' || page.params.app === 'opencode')
			? page.params.app
			: undefined
	);
	const selectedContainer = $derived(selected ? dockContainer(containers, selected) : undefined);
	const activeContainer = $derived(
		appRoute
			? selectedContainer
			: containerEditorRoute
				? editorContainer
				: containerVscodeDevRoute
					? vscodeDevContainer?.state === 'running'
						? vscodeDevContainer
						: undefined
					: terminalContainer
	);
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
	let dockExpanded = $state(true);
	let dockWidth = $state(DOCK_DEFAULT_WIDTH);
	let dockWidthLoaded = false;
	// Restore the saved dock width once, then save every change.
	$effect(() => {
		const width = dockWidth;
		if (!dockWidthLoaded) {
			dockWidthLoaded = true;
			dockWidth = readDockWidth(localStorage);
			return;
		}
		localStorage.setItem(DOCK_WIDTH_KEY, String(width));
	});

	/**
	 * Drag the dock edge. Pointer capture keeps the drag on the handle while the pointer
	 * crosses an app frame, which would otherwise receive the events.
	 */
	function startDockResize(event: PointerEvent) {
		if (event.button !== 0) return;
		event.preventDefault();
		const handle = event.currentTarget as HTMLElement;
		const left = handle.parentElement?.getBoundingClientRect().left ?? 0;
		const move = (next: PointerEvent) => (dockWidth = clampDockWidth(next.clientX - left));
		const stop = () => {
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', stop);
			handle.removeEventListener('pointercancel', stop);
			document.body.style.userSelect = '';
		};
		handle.setPointerCapture(event.pointerId);
		document.body.style.userSelect = 'none';
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', stop);
		handle.addEventListener('pointercancel', stop);
	}

	/** Arrow keys move the dock edge in steps of 16 px; Home restores the default width. */
	function resizeDockWithKeys(event: KeyboardEvent) {
		const step = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0;
		if (step) dockWidth = clampDockWidth(dockWidth + step);
		else if (event.key === 'Home') dockWidth = DOCK_DEFAULT_WIDTH;
		else return;
		event.preventDefault();
	}

	/** Hover text of a devcontainer in the dock: project, solution and container. */
	function dockGroupTitle(name: string, container?: ContainerData): string {
		if (!container) return name;
		if (!container.isDevcontainer)
			return [
				name,
				`Container: ${container.name.replace(/^\//, '')}`,
				container.composeProject
					? `Compose project: ${container.composeProject}`
					: 'Standalone container',
				`Image: ${container.image}`
			].join('\n');
		const solution = containerSolution(container.localWorkspacePath);
		return [
			name,
			solution ? `Solution: ${solution}` : '',
			`Container: ${container.name.replace(/^\//, '')}`
		]
			.filter(Boolean)
			.join('\n');
	}
	let configureApp = $state(false);

	const appHref = ({ ref, port }: DockService) =>
		resolve('/(desktop)/apps/[serviceRef]/[port]', { serviceRef: ref, port });
	const appEndpoint = ({ ref, port }: DockService) =>
		resolve('/api/services/dock/[serviceRef]/[port]', { serviceRef: ref, port });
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

	/** Modifier clicks and explicit direct preferences use the service destination. */
	function dockNewTab(event: MouseEvent, service: DockService, container?: ContainerData) {
		if (!requestsNewTab(event) && container?.serviceIdentities?.[service.port]?.launch !== 'direct')
			return;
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
			{
				name: string;
				entries: { service: DockService; container: ContainerData }[];
				container?: ContainerData;
				promoted: boolean;
			}
		>();
		// Devcontainers first, then the Docker containers that the operator added to the dock.
		const running = containers.filter((c) => isAppContainer(c) && c.state === 'running');
		for (const container of [
			...running.filter((c) => c.isDevcontainer),
			...running.filter((c) => !c.isDevcontainer)
		]) {
			const entries = Object.entries(container.serviceDockRefs ?? {})
				.flatMap(([port, ref]) => {
					const service = dockService(ref, port);
					if (
						!service ||
						container.serviceAppProtocols?.[port] === 'off' ||
						container.serviceIdentities?.[port]?.protocol === 'off' ||
						data.servicePorts[port] === 'off'
					)
						return [];
					return [{ service, container }];
				})
				.sort((a, b) => Number(a.service.port) - Number(b.service.port));
			groups.set(container.id, {
				name: container.composeService ?? container.projectName,
				entries,
				container,
				promoted: !container.isDevcontainer
			});
		}
		return [...groups.entries()];
	});
	const firstDevcontainerKey = $derived(dockGroups.find(([, group]) => !group.promoted)?.[0]);
	const firstPromotedKey = $derived(dockGroups.find(([, group]) => group.promoted)?.[0]);

	/** Remove a Docker container from the dock. Its app views close and its Terminal sessions end. */
	async function demote(container: ContainerData) {
		try {
			await setDockPromotion(container.id, false);
		} catch (cause) {
			window.alert(cause instanceof Error ? cause.message : 'Could not remove the container');
			return;
		}
		if (
			terminalContainer?.id === container.id ||
			(selectedContainer && selectedContainer.id === container.id)
		)
			await goto(resolve('/'));
		await refreshContainersAndNetworks();
	}

	// A project that occurs more than once in the dock shows its solution below its name.
	const repeatedProjects = $derived.by(() => {
		const seen = new SvelteMap<string, number>();
		for (const [, group] of dockGroups) seen.set(group.name, (seen.get(group.name) ?? 0) + 1);
		return new SvelteSet([...seen].filter(([, count]) => count > 1).map(([name]) => name));
	});
	const expandedGroups = new SvelteSet<string>();
	const toolAvailability = new SvelteMap<string, boolean>();
	const toolRequests = new SvelteSet<string>();
	const toolChecked = new SvelteMap<string, number>();
	/** Refresh capabilities at most once per minute, only for live devcontainers. */
	async function refreshToolAvailability() {
		for (const container of containers.filter((c) => c.isDevcontainer && c.state === 'running')) {
			if (toolRequests.has(container.id) || (toolChecked.get(container.id) ?? 0) > Date.now())
				continue;
			toolChecked.set(container.id, Date.now() + 60_000);
			toolRequests.add(container.id);
			void requestJson<{ opencode: boolean }>(`/api/containers/${container.id}/apps`)
				.then((result) => toolAvailability.set(container.id, result.opencode))
				.catch(() => {
					toolAvailability.set(container.id, false);
					toolChecked.set(container.id, Date.now() + 10_000);
				})
				.finally(() => toolRequests.delete(container.id));
		}
	}
	$effect(() => {
		const snapshot = containers
			.filter((c) => c.isDevcontainer && c.state === 'running')
			.map((c) => c.id)
			.join(',');
		untrack(() => {
			if (snapshot) void refreshToolAvailability();
		});
	});
	$effect(() => {
		const timer = setInterval(() => void refreshToolAvailability(), 60_000);
		return () => clearInterval(timer);
	});
	$effect(() => {
		const id = activeContainer?.id;
		if (id) untrack(() => expandedGroups.add(id));
	});
	function toggleGroup(id: string) {
		if (expandedGroups.has(id)) expandedGroups.delete(id);
		else expandedGroups.add(id);
	}
	function terminalHref(container: ContainerData, app: 'terminal' | 'opencode') {
		return resolve('/(desktop)/containers/[id]/[app]', { id: container.id, app });
	}
	const terminalKey = $derived(
		terminalContainer && terminalKind ? `${terminalContainer.id}:${terminalKind}` : ''
	);

	// Running artifacts: each web app runner has a dock row and a frame in the main area.
	const artifactsHref = resolve('/apps/devharbour/artifacts');
	const artifactReads = latestRequest();
	let runningArtifacts = $state<RunningArtifact[]>([]);
	let runningArtifactsLoaded = $state(false);

	/** Read the running artifacts. A failed read keeps the last list. */
	async function refreshRunningArtifacts() {
		try {
			await artifactReads.run(
				(signal) => requestJson<RunningArtifact[]>('/api/artifacts/running', { signal }),
				(value) => {
					runningArtifacts = value;
					runningArtifactsLoaded = true;
				}
			);
		} catch {
			// The dock keeps the last list until the next poll.
		}
	}

	const stageArtifact = $derived(
		stageRoute ? runningArtifacts.find((artifact) => artifact.id === page.params.id) : undefined
	);
	const stageRunner = $derived(
		stageArtifact?.runners.find(
			(runner) => runner.kind === page.params.kind && runner.ref === page.params.ref
		)
	);
	const stageKey = $derived(
		stageArtifact && stageRunner ? runnerKey(stageArtifact.id, stageRunner) : ''
	);

	/** The most Stage frames that stay loaded in one browser tab. */
	const STAGE_FRAME_CAP = 6;
	interface StageFrame {
		key: string;
		id: string;
		title: string;
		query: string;
		reload: number;
		used: number;
	}
	let stageFrames = $state<StageFrame[]>([]);
	let stageUse = 0;

	// Keep one frame per opened runner, so a switch shows its page at once with its state.
	// Remove the frame of a runner that stopped, and the least recently used frame above the cap.
	$effect(() => {
		const list = runningArtifacts;
		const artifact = stageArtifact;
		const runner = stageRunner;
		untrack(() => {
			const live = list.flatMap((entry) => entry.runners.map((item) => runnerKey(entry.id, item)));
			let frames = stageFrames.filter((frame) => live.includes(frame.key));
			if (artifact && runner) {
				const key = runnerKey(artifact.id, runner);
				const current = frames.find((frame) => frame.key === key);
				if (current) current.used = ++stageUse;
				else
					frames = [
						...frames,
						{
							key,
							id: artifact.id,
							title: `${artifact.name} ${runner.label}`,
							query: runnerFrameQuery(runner),
							reload: 0,
							used: ++stageUse
						}
					];
				while (frames.length > STAGE_FRAME_CAP) {
					const oldest = frames
						.filter((frame) => frame.key !== key)
						.reduce((a, b) => (a.used <= b.used ? a : b));
					frames = frames.filter((frame) => frame.key !== oldest.key);
				}
			}
			if (
				frames.length !== stageFrames.length ||
				frames.some((frame, index) => frame.key !== stageFrames[index].key)
			)
				stageFrames = frames;
		});
	});
	// The dock group of the artifact on the Stage is open.
	$effect(() => {
		const id = stageArtifact?.id;
		if (id) untrack(() => expandedGroups.add(`artifact:${id}`));
	});

	/** The Stage route of one runner. */
	function stageHref(artifact: RunningArtifact, runner: ArtifactRunner) {
		return resolve('/(desktop)/apps/devharbour/artifacts/run/[id]/[kind]/[ref]', {
			id: artifact.id,
			kind: runner.kind,
			ref: runner.ref
		});
	}

	/** The authenticated frame of one runner. It is also the new-tab destination. */
	function runnerFrameHref(id: string, query: string, reload = 0) {
		return `${resolve('/api/artifacts/[id]/frame', { id })}?${query}${reload ? `&reload=${reload}` : ''}`;
	}

	/** The Artifacts view of one runner, with Brimi and the Inspector. */
	function workshopHref(artifact: RunningArtifact, runner: ArtifactRunner) {
		return `${artifactsHref}?${runnerWorkshopQuery(artifact.id, runner)}`;
	}

	/** Ctrl/Cmd-click and middle-click open the runner in a new tab. */
	function runnerNewTab(event: MouseEvent, artifact: RunningArtifact, runner: ArtifactRunner) {
		if (!requestsNewTab(event)) return;
		event.preventDefault();
		window.open(
			runnerFrameHref(artifact.id, runnerFrameQuery(runner)),
			'_blank',
			'noopener,noreferrer'
		);
	}

	/** Load the frame on the Stage again. */
	function reloadStage() {
		const frame = stageFrames.find((item) => item.key === stageKey);
		if (frame) frame.reload++;
	}

	/** The message of a failed Artifacts action, or the fallback. */
	function actionMessage(
		result: { type: string; data?: Record<string, unknown> },
		fallback: string
	) {
		return typeof result.data?.message === 'string' ? result.data.message : fallback;
	}

	/** Select another running version in Artifacts, then follow the redirect to its view. */
	const openingWorkshop: Parameters<typeof enhance>[1] =
		() =>
		async ({ result, update }) => {
			if (result.type === 'failure' || result.type === 'error')
				window.alert(actionMessage(result, 'Could not open the version in Artifacts.'));
			else await update({ reset: false });
		};

	/** Stop the runner on the Stage. Then show another runner of the artifact, or Home. */
	const stoppingRunner: Parameters<typeof enhance>[1] = () => {
		const id = stageArtifact?.id;
		return async ({ result }) => {
			if (result.type === 'failure' || result.type === 'error') {
				window.alert(actionMessage(result, 'Could not stop the runner.'));
				return;
			}
			await refreshRunningArtifacts();
			if (!stageRoute || page.params.id !== id || stageRunner) return;
			const artifact = runningArtifacts.find((entry) => entry.id === id);
			await goto(artifact ? stageHref(artifact, artifact.runners[0]) : resolve('/'), {
				noScroll: true
			});
		};
	};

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
				refreshRunningArtifacts(),
				brainAccess.refresh(),
				editors.refresh(),
				vscodeDev.refresh()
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
			artifactReads.cancel();
			brainAccess.dispose();
		};
	});

	// Read the start steps every second while an editor starts.
	const editorStarting = $derived(
		editors.status.sessions.some((session) => session.state === 'starting')
	);
	$effect(() => {
		if (!editorStarting) return;
		const timer = setInterval(() => void editors.refresh(), 1000);
		return () => clearInterval(timer);
	});

	// Read the start steps and the device code more often while a tunnel starts.
	const tunnelStarting = $derived(
		vscodeDev.status.tunnels.some((tunnel) => tunnel.state === 'starting')
	);
	$effect(() => {
		if (!tunnelStarting) return;
		const timer = setInterval(() => void vscodeDev.refresh(), 1500);
		return () => clearInterval(timer);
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
			if (cause instanceof HttpError && cause.status === 401) {
				dock.expire();
				editors.expire();
				vscodeDev.expired = true;
			}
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

	let terminalSessions = $state<TerminalSession[]>([]);
	let activeTerminalId = $state<string | null>(null);
	let terminalRevision = 0;
	let terminalPoll = 0;
	const closedTerminalIds = new SvelteSet<string>();

	/** Select a session without disconnecting the other terminal viewers. */
	function openTerminalWith(id: string) {
		activeTerminalId = id;
		if (!localTerminalRoute) void goto(resolve('/apps/devharbour/terminal'));
	}

	$effect(() => {
		if (localTerminalRoute && !activeTerminalId) {
			const id = terminalSessions.at(-1)?.id ?? firstBrainTabId();
			if (id) activeTerminalId = id;
		}
	});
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
		followApp && brainPaneOpen && activeContainer
			? brainAccess.grantFor(activeContainer.id)?.id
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
		// App terminals own their viewers in the main area, never in the drawer.
		const appSessionIds = appTerminalSessionIds(sessionStorage);
		serverSessions = serverSessions.filter(
			(session) => !appSessionIds.has(session.id) && !session.id.startsWith('ai-dha-')
		);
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

<!-- The action that opens a runner in the Artifacts app. Another running version is selected first. -->
{#snippet workshopAction(artifact: RunningArtifact, runner: ArtifactRunner, header: boolean)}
	{@const label = `Open ${artifact.name} ${runner.label} in Artifacts`}
	{#if runner.kind === 'version' && !runner.viewed && runner.tag}
		<form
			method="POST"
			action={`${artifactsHref}?/selectVersion&app=${artifact.id}`}
			use:enhance={openingWorkshop}
			class="contents"
		>
			<input type="hidden" name="id" value={artifact.id} /><input
				type="hidden"
				name="tag"
				value={runner.tag}
			/><input type="hidden" name="from" value="switcher" />
			<button
				class:dock-action={header}
				class:dock-runner-action={!header}
				aria-label={label}
				title="Open in Artifacts, with Brimi and the Inspector"
				><Hammer size={header ? 15 : 14} />{#if header}<span class="hidden xl:inline"
						>Open in Artifacts</span
					>{/if}</button
			>
		</form>
	{:else}
		<!-- eslint-disable svelte/no-navigation-without-resolve -- A resolved Artifacts route with its query. --><a
			href={workshopHref(artifact, runner)}
			class:dock-action={header}
			class:dock-runner-action={!header}
			aria-label={label}
			title="Open in Artifacts, with Brimi and the Inspector"
			><Hammer size={header ? 15 : 14} />{#if header}<span class="hidden xl:inline"
					>Open in Artifacts</span
				>{/if}</a
		><!-- eslint-enable svelte/no-navigation-without-resolve -->
	{/if}
{/snippet}

<!-- One runner in the dock. `lead` is the row of an artifact that shows one runner. -->
{#snippet runnerRow(artifact: RunningArtifact, runner: ArtifactRunner, lead: boolean)}
	<div class="dock-runner relative">
		<a
			href={stageHref(artifact, runner)}
			class="dock-control"
			class:dock-app={!lead && dockExpanded}
			aria-current={stageKey === runnerKey(artifact.id, runner) ? 'page' : undefined}
			aria-label={`${artifact.name}: ${runner.label}`}
			title={`${artifact.name} · ${runner.kind === 'version' ? 'Version' : 'Branch'} ${runner.label}`}
			data-sveltekit-noscroll
			onclick={(event) => runnerNewTab(event, artifact, runner)}
			onauxclick={(event) => runnerNewTab(event, artifact, runner)}
		>
			{#if lead}
				<span class="relative shrink-0" data-artifact-icon>
					<AppWindow size={17} class="text-[#5e81ac] dark:text-[#88c0d0]" />
					<span
						aria-hidden="true"
						class="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-[#a3be8c] ring-2 ring-[#e5e9f0] dark:ring-[#292f3b]"
					></span>
				</span>
				{#if dockExpanded}<span class="min-w-0 flex-1 truncate font-semibold">{artifact.name}</span
					><span class="dock-app-port flex max-w-[45%] min-w-0 items-center gap-1"
						>{#if runner.kind === 'version'}<Tag size={11} class="shrink-0" />{:else}<GitBranch
								size={11}
								class="shrink-0"
							/>{/if}<span class="truncate">{runner.label}</span></span
					>{/if}
			{:else}
				{#if runner.kind === 'version'}<Tag size={15} />{:else}<GitBranch
						size={15}
						class="text-[#b0862f] dark:text-[#ebcb8b]"
					/>{/if}
				<span class="min-w-0 flex-1 truncate">{runner.label}</span>
			{/if}
		</a>
		{#if dockExpanded}
			<span class="dock-runner-actions">
				{@render workshopAction(artifact, runner, false)}
				<!-- eslint-disable svelte/no-navigation-without-resolve -- A resolved frame route with its query. --><a
					href={runnerFrameHref(artifact.id, runnerFrameQuery(runner))}
					target="_blank"
					rel="noopener noreferrer"
					class="dock-runner-action"
					aria-label={`Open ${artifact.name} ${runner.label} in new tab`}
					title="Open in new tab"><ExternalLink size={14} /></a
				><!-- eslint-enable svelte/no-navigation-without-resolve -->
			</span>
		{/if}
	</div>
{/snippet}

<svelte:window onkeydown={restoreWithEscape} />

<div class={dark ? 'dark' : ''}>
	{#if !activityRoute && !settingsRoute && !artifactsRoute}{@render children()}{/if}
	<div
		class="flex h-dvh flex-col overflow-hidden bg-[#eceff4] pt-[env(safe-area-inset-top,0px)] font-sans text-[#2e3440] dark:bg-[#2e3440] dark:text-[#d8dee9]"
	>
		<div class="flex min-h-0 flex-1">
			<nav
				id="devharbour-app-dock"
				aria-label="DevHarbour app dock"
				class="relative {maximized
					? 'hidden'
					: 'flex'} shrink-0 flex-col gap-2 border-r border-[#d8dee9] bg-[#e5e9f0] p-2 dark:border-[#434c5e] dark:bg-[#292f3b] {dockExpanded
					? ''
					: 'w-14'}"
				style:width={dockExpanded ? `${dockWidth}px` : undefined}
			>
				<button
					type="button"
					aria-label={dockExpanded ? 'Collapse dock' : 'Expand dock'}
					aria-expanded={dockExpanded}
					onclick={() => (dockExpanded = !dockExpanded)}
					class="dock-control"
				>
					<img src={brandIcon} alt="" width="28" height="28" />
					{#if dockExpanded}<span
							>Dev<span class="text-[#41668d] dark:text-[#88c0d0]">Harbour</span></span
						>{/if}
				</button>
				<a
					href={resolve('/')}
					class="dock-control"
					aria-label="Home"
					aria-current={!inApp ? 'page' : undefined}
					title="Home"
					data-sveltekit-noscroll
					><House size={19} />{#if dockExpanded}<span>Home</span>{/if}</a
				>
				<a
					href={resolve('/apps/devharbour/agent')}
					class="dock-control"
					aria-current={agentRoute ? 'page' : undefined}
					title="Brimi"
					aria-label="Brimi"
					><img src={brimiIcon} alt="" width="22" height="19" />{#if dockExpanded}<span>Brimi</span
						>{/if}</a
				>
				<!-- Built-in apps stay at the top; only container groups scroll. -->
				<a
					href={resolve('/apps/devharbour/terminal')}
					class="dock-control"
					aria-current={localTerminalRoute ? 'page' : undefined}
					title="Terminal in the DevHarbour container"
					aria-label="DevHarbour Terminal"
					><Terminal size={19} />{#if dockExpanded}<span>Terminal</span>{/if}</a
				>
				<a
					href={resolve('/apps/devharbour/editor')}
					class="dock-control"
					aria-current={workspaceEditorRoute ? 'page' : undefined}
					title="Editor for the local workspaces"
					aria-label="Workspace Editor"
					data-sveltekit-noscroll
					><Files size={19} />{#if dockExpanded}<span>Editor</span>{/if}</a
				>
				<a
					href={resolve('/apps/devharbour/artifacts')}
					class="dock-control"
					aria-current={artifactsRoute ? 'page' : undefined}
					title="Artifacts"
					aria-label="Artifacts"
					><Layers size={19} />{#if dockExpanded}<span>Artifacts</span
						>{/if}{#if editingArtifacts}<span
							class="ml-auto rounded-full bg-[#ebcb8b]/25 px-1.5 text-xs tabular-nums"
							aria-label={`${editingArtifacts} artifacts with agent access`}
							>{editingArtifacts}</span
						>{/if}</a
				>
				<a
					href={resolve('/apps/devharbour/activity')}
					class="dock-control"
					aria-current={activityRoute ? 'page' : undefined}
					title="Activity"
					aria-label="Activity"
					><ListChecks size={19} />{#if dockExpanded}<span>Activity</span>{/if}</a
				>
				<div class="min-h-0 flex-1 overflow-auto" data-dock-groups>
					{#each runningArtifacts as artifact, index (artifact.id)}
						{@const key = `artifact:${artifact.id}`}
						{#if dockExpanded && index === 0}<p class="dock-section-label">
								Running artifacts
							</p>{/if}
						<section
							aria-label={artifact.name}
							data-running-artifact={artifact.id}
							class="dock-group relative space-y-1 border-t border-[#d8dee9] py-2 dark:border-[#434c5e]"
						>
							{#if artifact.runners.length === 1 || !dockExpanded}
								<!-- The collapsed dock shows the runner on the Stage, or the first runner. -->
								{@render runnerRow(
									artifact,
									(stageArtifact?.id === artifact.id ? stageRunner : undefined) ??
										artifact.runners[0],
									true
								)}
							{:else}
								<button
									type="button"
									class="dock-control"
									aria-expanded={expandedGroups.has(key)}
									aria-label={`Runners of ${artifact.name}`}
									title={`${artifact.name} · ${artifact.runners.length} runners`}
									onclick={() => toggleGroup(key)}
								>
									<ChevronRight
										size={15}
										class="shrink-0 opacity-60 transition-transform {expandedGroups.has(key)
											? 'rotate-90'
											: ''}"
									/>
									<span class="relative shrink-0" data-artifact-icon>
										<AppWindow size={17} class="text-[#5e81ac] dark:text-[#88c0d0]" />
										<span
											aria-hidden="true"
											class="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-[#a3be8c] ring-2 ring-[#e5e9f0] dark:ring-[#292f3b]"
										></span>
									</span>
									<span class="min-w-0 flex-1 truncate text-left font-semibold"
										>{artifact.name}</span
									>
									<span
										class="rounded-full bg-[#a3be8c]/25 px-1.5 text-xs tabular-nums"
										aria-label={`${artifact.runners.length} runners`}
										>{artifact.runners.length}</span
									>
								</button>
								{#if expandedGroups.has(key)}
									{#each artifact.runners as runner (runner.kind + runner.ref)}
										{@render runnerRow(artifact, runner, false)}
									{/each}
								{/if}
							{/if}
						</section>
					{/each}
					{#each dockGroups as [key, group] (key)}
						{#if dockExpanded && key === firstDevcontainerKey}<p class="dock-section-label">
								Devcontainers
							</p>{/if}
						{#if group.promoted && key === firstPromotedKey && dockExpanded}<p
								class="dock-section-label"
							>
								Docker containers
							</p>{/if}
						<section
							aria-label={group.name}
							class="dock-group relative space-y-1 border-t border-[#d8dee9] py-2 dark:border-[#434c5e]"
						>
							{#if group.promoted && group.container && dockExpanded}<button
									type="button"
									class="dock-unpin"
									aria-label={`Remove ${group.name} from the dock`}
									title="Remove from the dock. The container keeps running."
									onclick={() => group.container && void demote(group.container)}
									><PinOff size={14} /></button
								>{/if}
							<button
								type="button"
								class="dock-control"
								class:pr-9={group.promoted && dockExpanded}
								aria-expanded={expandedGroups.has(key)}
								aria-label={`Apps in ${group.name}`}
								title={dockGroupTitle(group.name, group.container)}
								onclick={() => toggleGroup(key)}
							>
								{#if dockExpanded}<ChevronRight
										size={15}
										class="shrink-0 opacity-60 transition-transform {expandedGroups.has(key)
											? 'rotate-90'
											: ''}"
									/>{/if}
								<span
									class="relative shrink-0"
									data-devcontainer-icon={group.promoted ? undefined : ''}
									data-container-icon={group.promoted ? '' : undefined}
								>
									{#if group.promoted}<Container
											size={17}
											class="text-[#8fbcbb] dark:text-[#8fbcbb]"
										/>{:else}<Box size={17} class="text-[#5e81ac] dark:text-[#81a1c1]" />{/if}
									{#if group.container?.state === 'running'}<span
											aria-hidden="true"
											class="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-[#a3be8c] ring-2 ring-[#e5e9f0] dark:ring-[#292f3b]"
										></span>{/if}
								</span>
								{#if dockExpanded}{@const solution = containerSolution(
										group.container?.localWorkspacePath
									)}<span class="min-w-0 flex-1 text-left"
										><span class="block truncate font-semibold">{group.name}</span
										>{#if repeatedProjects.has(group.name) && solution}<span
												class="block truncate text-xs opacity-70">{solution}</span
											>{/if}</span
									>{/if}
							</button>
							{#if expandedGroups.has(key)}
								{#if group.container}
									<a
										href={terminalHref(group.container, 'terminal')}
										class="dock-control"
										class:dock-app={dockExpanded}
										aria-label={`Terminal: ${group.name}`}
										title={`Terminal · ${group.name}`}
										aria-current={terminalKey === `${key}:terminal` ? 'page' : undefined}
										data-sveltekit-noscroll
										><Terminal size={17} />{#if dockExpanded}<span>Terminal</span>{/if}</a
									>
									<a
										href={resolve('/(desktop)/containers/[id]/[app]', {
											id: group.container.id,
											app: 'editor'
										})}
										class="dock-control"
										class:dock-app={dockExpanded}
										aria-label={`Editor: ${group.name}`}
										title={`Editor · ${group.name}`}
										aria-current={containerEditorRoute && page.params.id === key
											? 'page'
											: undefined}
										data-sveltekit-noscroll
										><Code size={17} />{#if dockExpanded}<span>Editor</span>{/if}</a
									>
									{#if vscodeDev.tunnelFor(group.container.id)}<a
											href={resolve('/(desktop)/containers/[id]/[app]', {
												id: group.container.id,
												app: 'vscode-dev'
											})}
											class="dock-control"
											class:dock-app={dockExpanded}
											aria-label={`vscode.dev: ${group.name}`}
											title={`vscode.dev tunnel · ${group.name}`}
											aria-current={containerVscodeDevRoute && page.params.id === key
												? 'page'
												: undefined}
											data-sveltekit-noscroll
											><Globe size={17} />{#if dockExpanded}<span>vscode.dev</span>{/if}</a
										>{/if}
									{#if toolAvailability.get(key)}<a
											href={terminalHref(group.container, 'opencode')}
											class="dock-control"
											class:dock-app={dockExpanded}
											aria-label={`OpenCode TUI: ${group.name}`}
											title={`OpenCode TUI · ${group.name}`}
											aria-current={terminalKey === `${key}:opencode` ? 'page' : undefined}
											data-sveltekit-noscroll
											><Terminal size={17} />{#if dockExpanded}<span>OpenCode TUI</span>{/if}</a
										>{/if}
								{/if}
								{#each group.entries as { service, container } (service.ref)}
									{@const graphic = serviceGraphic(
										service.port,
										container.serviceIdentities?.[service.port]
									)}
									{@const loaded = dock.frames.some((frame) => frame.key === service.ref)}
									<a
										href={appHref(service)}
										class="dock-control"
										class:dock-app={dockExpanded}
										data-sveltekit-noscroll
										aria-current={selected?.ref === service.ref ? 'page' : undefined}
										aria-label={`${graphic.name}: ${group.name}`}
										title={`${graphic.name} · ${group.name} · ${service.port} · ${loaded ? 'loaded' : 'not loaded'}`}
										onclick={(event) => dockNewTab(event, service, container)}
										onauxclick={(event) => dockNewTab(event, service, container)}
									>
										<graphic.icon size={17} class={graphic.accent} />{#if dockExpanded}<span
												class="min-w-0 flex-1 truncate">{graphic.name}</span
											><span class="dock-app-port">{service.port}</span>{/if}
										{#if loaded}<span
												aria-hidden="true"
												class="absolute right-1 bottom-1 size-1.5 rounded-full bg-[#a3be8c]"
											></span>{/if}
									</a>
								{/each}
							{/if}
						</section>
					{/each}
				</div>
				<button
					type="button"
					class="dock-control text-[#754a77] dark:text-[#d3afd3]"
					aria-label="Brain"
					aria-describedby={brainDockStatus ? 'brain-dock-status' : undefined}
					title={brainDockStatus ? `Brain: ${brainDockStatus}` : 'Brain'}
					aria-pressed={brainPaneOpen}
					onclick={() => (brainPaneOpen = !brainPaneOpen)}
				>
					<BrainCircuit size={19} />{#if dockExpanded}<span>Brain</span>{/if}
					{#if brainDockStatus && dockExpanded}
						<span
							aria-hidden="true"
							class="ml-auto min-w-0 truncate rounded-full bg-[#b48ead]/20 px-2 py-0.5 text-xs font-semibold tabular-nums"
							>{brainDockStatus}</span
						>
					{:else if brainDockStatus}
						<span
							aria-hidden="true"
							class="absolute right-2 bottom-2 size-1.5 rounded-full bg-current"
						></span>
					{/if}
				</button>
				{#if brainDockStatus}<span id="brain-dock-status" class="sr-only">{brainDockStatus}</span
					>{/if}

				{#if dockExpanded}
					<!-- A WAI-ARIA window splitter: drag it, or focus it and use the arrows and Home. -->
					<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
					<div
						role="separator"
						aria-orientation="vertical"
						aria-label="Resize the dock"
						aria-controls="devharbour-app-dock"
						aria-valuemin={DOCK_MIN_WIDTH}
						aria-valuemax={DOCK_MAX_WIDTH}
						aria-valuenow={dockWidth}
						tabindex="0"
						title="Drag to resize. Double-click to restore the default width."
						onpointerdown={startDockResize}
						ondblclick={() => (dockWidth = DOCK_DEFAULT_WIDTH)}
						onkeydown={resizeDockWithKeys}
						class="dock-resize"
					></div>
				{/if}
			</nav>
			<div class="flex min-w-0 flex-1 flex-col">
				<!-- Toolbar popovers must extend below the header, above the active app. -->
				<header
					aria-label="App header"
					class="relative z-40 {maximized
						? 'hidden'
						: 'flex'} h-14 shrink-0 items-center gap-1 overflow-x-clip border-b border-[#d8dee9] bg-[#e5e9f0] px-3 dark:border-[#434c5e] dark:bg-[#3b4252]"
				>
					{#if appRoute && selected}
						{@const graphic = serviceGraphic(
							selected.port,
							selectedContainer?.serviceIdentities?.[selected.port]
						)}
						<graphic.icon size={19} class={graphic.accent} />
						<div class="min-w-0">
							<h1 class="truncate font-semibold">{graphic.name}</h1>
							<p class="truncate text-xs opacity-70">
								{selectedContainer?.projectName ?? 'Unavailable'} · {selected.port}
							</p>
						</div>
					{:else if stageRoute}
						<AppWindow size={19} class="shrink-0 text-[#5e81ac] dark:text-[#88c0d0]" />
						<div class="min-w-0">
							<h1 class="truncate font-semibold">{stageArtifact?.name ?? 'Artifact'}</h1>
							<p class="truncate text-xs opacity-70">
								{#if stageRunner}{stageRunner.kind === 'version' ? 'Version' : 'Branch'} · {stageRunner.label}{:else}Not
									running{/if}
							</p>
						</div>
						{#if stageArtifact && stageArtifact.runners.length > 1}
							<nav
								aria-label="Running versions and branches"
								class="ml-2 hidden min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-[#eceff4] p-0.5 lg:flex dark:bg-[#2e3440]"
							>
								{#each stageArtifact.runners as runner (runner.kind + runner.ref)}
									<a
										href={stageHref(stageArtifact, runner)}
										data-sveltekit-noscroll
										class="stage-tab"
										aria-current={stageRunner === runner ? 'page' : undefined}
										>{#if runner.kind === 'version'}<Tag size={12} />{:else}<GitBranch
												size={12}
											/>{/if}{runner.label}</a
									>
								{/each}
							</nav>
						{/if}
					{:else if editorRoute}
						{#if workspaceEditorRoute}<Files size={19} />{:else}<Code size={19} />{/if}
						<div class="min-w-0">
							<h1 class="font-semibold">Editor</h1>
							<p class="truncate text-xs opacity-70">
								{#if workspaceEditorRoute}
									Workspace · {editorFolder ?? data.workspaceRoot}
								{:else}
									{editorContainer?.projectName ?? editorSession?.title ?? 'Unavailable'}
									{#if editorSession?.state === 'running'}· code-server as {editorSession.user}{/if}
								{/if}
							</p>
						</div>
					{:else if containerVscodeDevRoute}
						<Globe size={19} />
						<div class="min-w-0">
							<h1 class="font-semibold">vscode.dev</h1>
							<p class="truncate text-xs opacity-70">
								{vscodeDevContainer?.projectName ?? vscodeDevTunnel?.title ?? 'Unavailable'}
								{#if vscodeDevTunnel?.state === 'running'}· tunnel {vscodeDevTunnel.name} as {vscodeDevTunnel.user}{/if}
							</p>
						</div>
					{:else if agentRoute}
						<img src={brimiIcon} alt="" width="24" height="21" />
						<div class="min-w-0">
							<h1 class="font-semibold">Brimi</h1>
							<p class="text-xs opacity-70">OpenCode in this instance</p>
						</div>
					{:else if artifactsRoute}
						<Layers size={19} />
						<div class="min-w-0">
							<h1 class="font-semibold">Artifacts</h1>
							<p class="text-xs opacity-70">Pages and web apps</p>
						</div>
					{:else if settingsRoute}
						<Settings size={19} />
						<div class="min-w-0">
							<h1 class="font-semibold">Settings</h1>
							<p class="text-xs opacity-70">Configure this DevHarbour</p>
						</div>
					{:else if activityRoute}
						<ListChecks size={19} />
						<div class="min-w-0">
							<h1 class="font-semibold">Activity</h1>
							<p class="text-xs opacity-70">Build, bootstrap, and Compose runs</p>
						</div>
					{:else if localTerminalRoute}
						<Terminal size={19} />
						<div class="min-w-0">
							<h1 class="font-semibold">DevHarbour Terminal</h1>
							<p class="text-xs opacity-70">Local to the DevHarbour container</p>
						</div>
						<span
							title="Local shells can control Docker on this host"
							class="rounded-full bg-[#ebcb8b]/35 px-2 py-1 text-xs dark:text-[#ebcb8b]"
							>Docker host access</span
						>
					{:else if terminalRoute}
						<Terminal size={19} />
						<div class="min-w-0">
							<h1 class="truncate font-semibold">
								{terminalKind === 'opencode' ? 'OpenCode TUI' : 'Terminal'}
							</h1>
							<p class="truncate text-xs opacity-70">
								{terminalContainer?.projectName ?? 'Unavailable'}
							</p>
						</div>
					{:else}
						<House size={19} />
						<div class="min-w-0">
							<h1 class="font-semibold">Home</h1>
							<p class="text-xs opacity-70">All development environments</p>
						</div>
						<span class="hidden rounded-full bg-[#a3be8c]/20 px-2 py-1 text-xs xl:inline"
							>{runningCount} Running</span
						><span class="hidden rounded-full bg-[#bf616a]/20 px-2 py-1 text-xs xl:inline"
							>{stoppedCount} Stopped</span
						>
					{/if}
					{#if !inApp && brainAccess.status}
						<button
							type="button"
							class="dock-action"
							aria-pressed={brainPaneOpen}
							onclick={() => (brainPaneOpen = !brainPaneOpen)}
							><BrainCircuit size={16} /> Brain · {brainAccess.status.grants.length}
							{brainAccess.status.grants.length === 1 ? 'grant' : 'grants'}</button
						>
					{/if}
					<div class="min-w-2 flex-1"></div>
					{#if activeContainer}<BrainAccessButton container={activeContainer} />{/if}
					{#if containerEditorRoute && vscodeDev.status.enabled && page.params.id}<a
							class="dock-action"
							href={resolve('/(desktop)/containers/[id]/[app]', {
								id: page.params.id,
								app: 'vscode-dev'
							})}
							data-sveltekit-noscroll
							aria-label="vscode.dev"
							title="Open this container in vscode.dev through a VS Code tunnel"
							><Globe size={15} /><span class="hidden xl:inline">vscode.dev</span></a
						>{/if}
					{#if editorRoute && editorSession}
						{#if editorFrame?.direct}<!-- eslint-disable svelte/no-navigation-without-resolve -- The server-validated editor origin. --><a
								class="dock-action"
								aria-label="Open in new tab"
								title="Open in new tab"
								href={editorFrame.direct}
								target="_blank"
								rel="noopener noreferrer"
								><ExternalLink size={15} /><span class="hidden xl:inline">Open in new tab</span></a
							><!-- eslint-enable svelte/no-navigation-without-resolve -->{/if}
						{#if editorFrame}<button
								type="button"
								class="dock-action"
								aria-label="Unload editor"
								title="Unload the frame. The editor keeps running until its idle time ends."
								onclick={() => void unloadEditor(editorSession)}
								><Unload size={16} /><span class="hidden xl:inline">Unload</span></button
							>{/if}
						<button
							type="button"
							class="dock-action text-[#bf616a]"
							aria-label="Stop editor"
							title="Stop code-server in this container"
							onclick={() => void stopEditorSession(editorSession)}
							><Square size={14} /><span class="hidden xl:inline">Stop editor</span></button
						>
					{/if}
					{#if stageRoute && stageArtifact && stageRunner}
						{@const version = stageRunner.kind === 'version'}
						{@render workshopAction(stageArtifact, stageRunner, true)}
						<button
							type="button"
							class="dock-action"
							aria-label="Reload artifact"
							title="Reload"
							onclick={reloadStage}><RotateCw size={16} /></button
						>
						<!-- eslint-disable svelte/no-navigation-without-resolve -- A resolved frame route with its query. --><a
							class="dock-action"
							aria-label="Open in new tab"
							title="Open in new tab"
							href={runnerFrameHref(stageArtifact.id, runnerFrameQuery(stageRunner))}
							target="_blank"
							rel="noopener noreferrer"
							><ExternalLink size={15} /><span class="hidden xl:inline">Open in new tab</span></a
						><!-- eslint-enable svelte/no-navigation-without-resolve -->
						<form
							method="POST"
							action={`${artifactsHref}?/${version ? 'stopVersion' : 'pause'}`}
							use:enhance={stoppingRunner}
							class="contents"
						>
							<input type="hidden" name="id" value={stageArtifact.id} /><input
								type="hidden"
								name={version ? 'commit' : 'branch'}
								value={stageRunner.ref}
							/>
							<button
								class="dock-action text-[#bf616a]"
								aria-label={version ? 'Stop version' : 'Pause branch'}
								title={version
									? 'Stop the runner of this version. The other runners keep running.'
									: 'Pause the runner of this branch. The branch keeps its files.'}
								><Square size={14} /><span class="hidden xl:inline"
									>{version ? 'Stop' : 'Pause'}</span
								></button
							>
						</form>
					{/if}
					{#if appRoute && selected && selectedContainer}
						<button
							type="button"
							class="dock-action"
							aria-label="Configure"
							title="Configure app"
							onclick={() => (configureApp = true)}
							><Settings2 size={16} /><span class="hidden xl:inline">Configure</span></button
						>
						<button
							type="button"
							class="dock-action"
							aria-label="Reload service"
							onclick={() => reload++}><RotateCw size={16} /></button
						>
						{#if newTab}<!-- eslint-disable svelte/no-navigation-without-resolve -- External app URLs and resolved internal viewer URLs. --><a
								class="dock-action"
								aria-label="Open in new tab"
								title="Open in new tab"
								href={externalHref(newTab)}
								target="_blank"
								rel="noopener noreferrer"
								><ExternalLink size={15} /><span class="hidden xl:inline">Open in new tab</span></a
							><!-- eslint-enable svelte/no-navigation-without-resolve -->{/if}
						<button
							type="button"
							class="dock-action"
							aria-label="Close service"
							onclick={() => closeService(selected!)}><X size={18} /></button
						>
					{/if}
					<div class="ml-auto flex shrink-0 items-center gap-1">
						<label
							class="flex shrink-0 items-center gap-1.5 rounded-lg border border-[#d8dee9] bg-[#eceff4] px-2 py-1 dark:border-[#434c5e] dark:bg-[#2e3440]"
							title="SSH host for VS Code remote connections"
							><Server size={14} /><input
								type="text"
								placeholder="SSH host"
								aria-label="SSH host"
								bind:value={vscodeSshHost}
								class="w-20 border-none bg-transparent text-xs outline-none xl:w-32"
							/></label
						>
						<button
							type="button"
							onclick={() => (dark = !dark)}
							class="dock-action"
							aria-label="Toggle theme"
							title="Toggle theme"
							>{#if dark}<Sun size={18} />{:else}<Moon size={18} />{/if}</button
						>
						<!-- eslint-disable svelte/no-navigation-without-resolve -- the href is already resolved --><a
							href={`${resolve('/interface')}?use=mobile`}
							class="dock-action"
							aria-label="Phone layout"
							title="Phone layout"><Smartphone size={18} /></a
						><!-- eslint-enable svelte/no-navigation-without-resolve -->
						<button
							type="button"
							class="dock-action"
							aria-label="Maximize the app area"
							aria-pressed={maximized}
							title="Maximize the app area. Press Escape or use Restore to return."
							onclick={() => (maximized = true)}><Maximize2 size={18} /></button
						>
						<a
							href={resolve('/apps/devharbour/settings')}
							class="dock-action {settingsRoute ? 'bg-[#d8dee9] dark:bg-[#434c5e]' : ''}"
							aria-current={settingsRoute ? 'page' : undefined}
							aria-label="Settings"
							title="Settings"><Settings size={18} /></a
						>
						<Problems />
						<form method="POST" action="/logout">
							<button type="submit" class="dock-action" aria-label="Sign out" title="Sign out"
								><LogOut size={18} /></button
							>
						</form>
					</div>
				</header>
				<div class="relative flex min-h-0 flex-1">
					<div class="relative min-w-0 flex-1">
						{#if maximized}
							<button
								type="button"
								class="absolute top-2 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[#d8dee9] bg-[#e5e9f0]/90 px-3 py-1 text-xs opacity-40 shadow-md transition-opacity hover:opacity-100 focus-visible:opacity-100 dark:border-[#434c5e] dark:bg-[#3b4252]/90"
								aria-label="Restore the DevHarbour layout"
								title="Restore the dock, header and Brain pane (Escape)"
								onclick={() => (maximized = false)}><Minimize2 size={14} /> Restore</button
							>
						{/if}
						<div
							class="absolute inset-0 overflow-auto {inApp ? 'pointer-events-none invisible' : ''}"
							inert={inApp}
						>
							<!-- Settings shows its own banner, so this one is absent on that route. -->
							{#if !settingsRoute}<SettingsBanner />{/if}
							<BrainAutograntBanner access={brainAccess} onManage={() => (brainPaneOpen = true)} />
							<main
								class="mx-auto mt-8 max-w-7xl min-w-0 space-y-12 px-6 pb-8"
								aria-label="Home dashboard"
							>
								{#if containerError || workspaceError || terminalError || networkError}
									<div>
										<RequestError
											message={containerError}
											source="Containers"
											onRetry={() => void refreshContainers().catch(() => {})}
										/>
										<RequestError
											message={workspaceError}
											source="Local workspaces"
											onRetry={() => void refreshWorkspaces().catch(() => {})}
										/>
										<RequestError
											message={terminalError}
											source="Terminals"
											onRetry={() => void refreshTerminalSessions()}
										/>
										<RequestError
											message={networkError}
											source="Networks"
											onRetry={() => void refreshNetworks()}
										/>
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
													title={showStopped
														? 'Hide stopped containers'
														: 'Show stopped containers'}
												>
													{#if showStopped}
														<EyeOff size={14} />
													{:else}
														<Eye size={14} />
													{/if}
													<span>{stoppedDevcontainerCount} stopped</span>
												</button>
											{/if}
										</div>
									</div>

									{#if devcontainers.length === 0}
										<p class="text-[#4c566a] italic dark:text-[#d8dee9]/60">
											No devcontainers found.
										</p>
									{:else}
										<div
											class="overflow-hidden rounded-xl border border-[#d8dee9] bg-white shadow-sm dark:border-[#4c566a] dark:bg-[#3b4252]"
										>
											<div class="divide-y divide-[#d8dee9] dark:divide-[#4c566a]">
												{#each visibleDevcontainers as container (container.id)}
													<DevcontainerRow
														{container}
														{vscodeSshHost}
														servicePorts={data.servicePorts}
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
														onRefresh={refreshContainersAndNetworks}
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
														standalone
														onRefresh={refreshContainers}
														onConnectNetwork={openNetworkDrawer}
													/>
												{/each}
											</div>
										</div>
									{/if}
								</section>
							</main>
						</div>

						<div class="pointer-events-none absolute inset-0 flex flex-col" aria-hidden={!inApp}>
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
								<!-- One frame per opened runner. A new frame is last, so no frame moves. -->
								{#each stageFrames as frame (frame.key)}
									{@const visible = stageRoute && stageKey === frame.key}
									<iframe
										src={runnerFrameHref(frame.id, frame.query, frame.reload)}
										title={visible ? frame.title : 'Background artifact'}
										data-stage-frame={frame.key}
										allow="fullscreen; clipboard-read; clipboard-write"
										referrerpolicy="no-referrer"
										inert={!visible}
										class="absolute inset-0 size-full border-0 bg-white {visible
											? 'pointer-events-auto'
											: 'invisible'}"
									></iframe>
								{/each}
								{#if stageRoute && !stageRunner}
									<div class="pointer-events-auto absolute inset-0 grid place-items-center p-6">
										<div class="max-w-md space-y-3 text-center" role="status">
											{#if !runningArtifactsLoaded}<p>Opening artifact…</p>
											{:else}<p>This version or branch is not running.</p>
												<a class="underline" href={artifactsHref}>Start it in Artifacts</a>{/if}
										</div>
									</div>
								{/if}
								<div
									class="absolute inset-0 {localTerminalRoute
										? 'pointer-events-auto'
										: 'invisible'}"
									inert={!localTerminalRoute}
								>
									<TerminalManager
										app
										open={localTerminalRoute}
										sessions={terminalSessions}
										activeId={activeTerminalId}
										workspaceRoot={WORKSPACE_ROOT}
										onToggle={() => {}}
										onAddSession={addTerminalSession}
										onCloseSession={closeTerminalSession}
										onSetActive={(id) => (activeTerminalId = id)}
									/>
								</div>
								{#if activityRoute || settingsRoute || artifactsRoute}<div
										class="pointer-events-auto absolute inset-0"
									>
										{@render children()}
									</div>{/if}
								{#if agentRoute || agentOpened}<div
										class="absolute inset-0 {agentRoute ? 'pointer-events-auto' : 'invisible'}"
										inert={!agentRoute}
									>
										<AgentApp
											{containers}
											visible={agentRoute}
											requestedSession={agentRoute ? page.url.searchParams.get('session') : null}
										/>
									</div>{/if}
								<EditorApp
									store={editors}
									target={editorTarget}
									folder={editorFolder}
									visible={editorRoute}
								/>
								{#if containerVscodeDevRoute && page.params.id}
									<VscodeDevApp
										store={vscodeDev}
										container={page.params.id}
										title={vscodeDevContainer?.projectName ??
											vscodeDevTunnel?.title ??
											(page.url.searchParams.get('runner') === 'artifact'
												? 'this web app branch'
												: 'the container')}
										running={vscodeDevContainer
											? vscodeDevContainer.state === 'running'
											: page.url.searchParams.get('runner') === 'artifact'}
									/>
								{/if}
								<AppTerminals
									{containers}
									container={terminalContainer}
									kind={terminalKind}
									shown={terminalRoute}
									openCode={toolAvailability}
									workspaceRoot={data.workspaceRoot}
									expired={dock.expired}
								/>

								{#if appRoute && !selectedFrame}
									<div class="pointer-events-auto grid h-full place-items-center p-6">
										<div class="max-w-md space-y-3 text-center" role="status">
											{#if dock.loading}<p>Opening service…</p>
											{:else if dock.expired}<p>Your dashboard session expired.</p>
												<a class="underline" href={resolve('/login')}>Sign in</a>
											{:else}<p>{dock.reason || 'This service link is unavailable.'}</p>
												{#if selectedContainer}<button
														type="button"
														class="dock-action"
														onclick={() => (configureApp = true)}>Configure app</button
													>{/if}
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
					{#if brainPaneOpen && !maximized}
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
						hidden={!brainPaneOpen || maximized}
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
				{#if editors.status.sessions.length || vscodeDev.status.tunnels.length}
					<EditorSessions
						sessions={editors.status.sessions}
						version={editors.status.version}
						loaded={editors.frames.map((frame) => frame.session)}
						onShow={(session) => void goto(editorHref(session), { noScroll: true })}
						onStop={(session) => void stopEditorSession(session)}
						tunnels={vscodeDev.status.tunnels}
						onShowTunnel={(tunnel) => void goto(tunnelHref(tunnel), { noScroll: true })}
						onStopTunnel={(tunnel) => void vscodeDev.stop(tunnel.containerId.slice(0, 12))}
					/>
				{/if}
			</div>
		</div>

		{#if configureApp && selected && selectedContainer}
			<ServiceIdentityDialog
				container={selectedContainer}
				port={selected.port}
				policy={data.servicePorts}
				onClose={() => (configureApp = false)}
				onSaved={() => {
					void refreshContainers().then(() => reload++);
				}}
			/>
		{/if}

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
	/* The selection pill of the design: a frost tint with a fine frost outline. */
	.dock-section-label {
		margin: 0.5rem 0 0.25rem;
		padding: 0 0.55rem;
		font-size: 0.75rem;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		opacity: 0.6;
	}
	.dock-unpin {
		position: absolute;
		top: 0.8rem;
		right: 0.4rem;
		z-index: 1;
		display: grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border-radius: 0.4rem;
		opacity: 0;
		transition:
			opacity 120ms ease,
			background-color 120ms ease;
	}
	.dock-group:hover .dock-unpin,
	.dock-unpin:focus-visible {
		opacity: 0.8;
	}
	.dock-unpin:hover {
		opacity: 1;
		background: #88c0d02e;
	}
	.dock-unpin:active {
		transform: scale(0.92);
	}
	.dock-control[aria-current='page'] {
		background: #88c0d02e;
		box-shadow: inset 0 0 0 1px #88c0d059;
		font-weight: 600;
	}
	.dock-control[aria-current='page'] :global(svg) {
		color: #5e81ac;
	}
	:global(.dark) .dock-control[aria-current='page'] :global(svg) {
		color: #88c0d0;
	}
	.dock-control[aria-pressed='true'] {
		background: #88c0d026;
	}
	.dock-control {
		transition:
			background-color 120ms ease,
			box-shadow 120ms ease,
			transform 120ms ease;
	}
	.dock-control:active {
		transform: scale(0.98);
	}
	/* Apps inside an open container group: a compact list under the group header. */
	.dock-app {
		min-height: 1.875rem;
		gap: 0.55rem;
		margin-block: 0;
		border-radius: 0.5rem;
		padding-left: 1.6rem;
		font-size: 0.8125rem;
	}
	.dock-app :global(svg) {
		width: 15px;
		height: 15px;
		flex-shrink: 0;
	}
	.dock-app-port {
		font-size: 0.6875rem;
		font-variant-numeric: tabular-nums;
		opacity: 0.55;
	}
	/* A runner row of a running artifact: its actions show on hover and on keyboard focus. */
	.dock-runner-actions {
		position: absolute;
		top: 50%;
		right: 0.3rem;
		z-index: 1;
		display: flex;
		gap: 0.1rem;
		border-radius: 0.45rem;
		background: #e5e9f0;
		opacity: 0;
		transform: translateY(-50%);
		transition: opacity 120ms ease;
	}
	:global(.dark) .dock-runner-actions {
		background: #292f3b;
	}
	.dock-runner:hover .dock-runner-actions,
	.dock-runner-actions:focus-within {
		opacity: 1;
	}
	.dock-runner-action {
		display: grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border-radius: 0.4rem;
		opacity: 0.8;
		transition:
			background-color 120ms ease,
			opacity 120ms ease,
			transform 120ms ease;
	}
	.dock-runner-action:hover {
		opacity: 1;
		background: #88c0d02e;
	}
	.dock-runner-action:active {
		transform: scale(0.92);
	}
	/* The running versions and branches of the artifact on the Stage. */
	.stage-tab {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 0.3rem;
		border-radius: 0.4rem;
		padding: 0.2rem 0.5rem;
		font-size: 0.75rem;
		opacity: 0.75;
	}
	.stage-tab:hover {
		opacity: 1;
	}
	.stage-tab[aria-current='page'] {
		background: #88c0d02e;
		box-shadow: inset 0 0 0 1px #88c0d059;
		font-weight: 600;
		opacity: 1;
	}
	.dock-resize {
		position: absolute;
		top: 0;
		right: -3px;
		bottom: 0;
		z-index: 20;
		width: 6px;
		cursor: col-resize;
		outline: none;
		touch-action: none;
	}
	.dock-resize::after {
		content: '';
		position: absolute;
		inset-block: 0;
		left: 2px;
		width: 2px;
		background: transparent;
		transition: background-color 120ms ease;
	}
	.dock-resize:hover::after,
	.dock-resize:focus-visible::after {
		background: #88c0d0;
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
</style>
