<!--
@component
The Terminal and OpenCode TUI apps of the running devcontainers, in the main area.

Each app keeps its sessions mounted while other apps are shown, so a shell continues in
the background. The Terminal app has tabs. When the process of a tab exits, the tab starts
a new session in the same place. Three exits within three seconds each stop the restarts
until the operator starts the tab again.

Each Terminal tab has its own engine, wterm by default. The engine switcher in the tab bar
replaces the viewer of the active tab in place; the process keeps running. A new tab uses
the engine of the active tab. The OpenCode TUI always uses wterm.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { Plus, X } from 'lucide-svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import TerminalTab from './TerminalTab.svelte';
	import TerminalEngineSwitcher from './TerminalEngineSwitcher.svelte';
	import {
		APP_TERMINAL_ENGINE,
		OPENCODE_TUI_ENGINE,
		type TerminalEngineId,
		type TerminalViewIdentity
	} from '$lib/terminalView';
	import type { ContainerData } from '$lib/types';
	import {
		containerOpenCodeCommand,
		containerShellCommand,
		serviceShellCommand
	} from '$lib/containerOpenTargets';
	import { isAppContainer } from '$lib/devcontainerIdentity';
	import { generateId } from '$lib';
	import {
		readAppTerminal,
		retireAppTerminalSession,
		writeAppTerminal
	} from '$lib/appTerminalStore';

	type Kind = 'terminal' | 'opencode';
	interface Props {
		/** Every known container. Apps of containers that stop are removed. */
		containers: ContainerData[];
		/** The container and app of the current route, when the route shows an app terminal. */
		container?: ContainerData;
		kind?: Kind;
		/** True while the route shows an app terminal. */
		shown: boolean;
		/** OpenCode availability per container id; missing while the check runs. */
		openCode: ReadonlyMap<string, boolean>;
		/** Working directory when a container has no known host folder. */
		workspaceRoot: string;
		/** The dashboard session expired; nothing may attach. */
		expired: boolean;
	}
	let { containers, container, kind, shown, openCode, workspaceRoot, expired }: Props = $props();

	/** Exits sooner than this after a start count as a failed start. */
	const QUICK_EXIT_MS = 3000;
	const MAX_QUICK_EXITS = 3;

	type Tab = {
		sessionId: string;
		/** Set only for a new session. An existing session is attached and never restarted. */
		command?: string;
		name?: string;
		cwd?: string;
		/** Browser viewer engine. A switch replaces the viewer, never the process. */
		engine: TerminalEngineId;
		startedAt: number;
		quickExits: number;
		stalled?: boolean;
	};
	type App = {
		key: string;
		containerId: string;
		kind: Kind;
		tabs: Tab[];
		active: string;
		ready: boolean;
	};
	let apps = $state<App[]>([]);

	const currentKey = $derived(container && kind ? `${container.id}:${kind}` : '');
	const current = $derived(apps.find((app) => app.key === currentKey));
	/** Core and renderer that each tab's viewer actually initialized, per session id. */
	const identities = new SvelteMap<string, TerminalViewIdentity>();

	/** The engine of a new tab: wterm for the OpenCode TUI, else the given engine. */
	function engineOf(appKind: Kind, engine: TerminalEngineId = APP_TERMINAL_ENGINE) {
		return appKind === 'opencode' ? OPENCODE_TUI_ENGINE : engine;
	}

	/** Replace the viewer of one Terminal tab in place. The OpenCode TUI keeps wterm. */
	function switchEngine(key: string, sessionId: string, engine: TerminalEngineId) {
		update(key, (app) =>
			app.kind === 'opencode'
				? app
				: {
						...app,
						tabs: app.tabs.map((tab) => (tab.sessionId === sessionId ? { ...tab, engine } : tab))
					}
		);
	}

	/** Track what each viewer reports; a disposed viewer reports undefined. */
	function setIdentity(sessionId: string, identity: TerminalViewIdentity | undefined) {
		if (identity) identities.set(sessionId, identity);
		else identities.delete(sessionId);
	}

	/** The label of a tab. Only the Terminal app numbers its tabs. */
	function tabLabel(app: App, index: number): string {
		return app.kind === 'opencode' ? 'OpenCode TUI' : `Terminal ${index + 1}`;
	}

	/**
	 * The command of an app in a container, or null when it cannot run there. A Docker container
	 * in the dock gets the plain Docker shell (bash, else sh, as the image user) and no OpenCode TUI.
	 */
	function commandFor(target: ContainerData, appKind: Kind): string | null {
		if (!target.isDevcontainer) return appKind === 'terminal' ? serviceShellCommand(target) : null;
		if (appKind === 'opencode' && openCode.get(target.id) !== true) return null;
		return appKind === 'terminal'
			? containerShellCommand(target)
			: containerOpenCodeCommand(target);
	}

	/** A tab that starts a new process. */
	function newTab(
		target: ContainerData,
		appKind: Kind,
		label: string,
		engine?: TerminalEngineId
	): Tab | undefined {
		const command = commandFor(target, appKind);
		if (!command) return undefined;
		return {
			sessionId: generateId(),
			command,
			name: `${target.projectName} · ${label}`,
			cwd: target.localWorkspacePath ?? workspaceRoot,
			engine: engineOf(appKind, engine),
			startedAt: Date.now(),
			quickExits: 0
		};
	}

	/** True when the server still runs this session, so a tab can attach to it. */
	async function sessionRuns(sessionId: string): Promise<boolean> {
		try {
			const response = await fetch(`/api/terminal/sessions?id=${encodeURIComponent(sessionId)}`, {
				cache: 'no-store'
			});
			if (!response.ok) return false;
			const body = (await response.json()) as { status?: string };
			return body.status !== 'exited';
		} catch {
			return false;
		}
	}

	/** Save the tabs of an app for the rest of the browser session. */
	function persist(app: App) {
		writeAppTerminal(sessionStorage, app.key, {
			tabs: app.tabs.map((tab) => tab.sessionId),
			active: app.active
		});
	}

	/** Replace the state of one app and save it. */
	function update(key: string, change: (app: App) => App) {
		apps = apps.map((app) => {
			if (app.key !== key) return app;
			const next = change(app);
			persist(next);
			return next;
		});
	}

	/**
	 * Open an app once. Saved tabs attach to their running sessions. A saved session that
	 * no longer runs is replaced by a new one, and an app without tabs gets its first tab.
	 */
	async function openApp(target: ContainerData, appKind: Kind) {
		const key = `${target.id}:${appKind}`;
		if (apps.some((app) => app.key === key) || !commandFor(target, appKind)) return;
		apps = [
			...apps,
			{ key, containerId: target.id, kind: appKind, tabs: [], active: '', ready: false }
		];
		const saved = readAppTerminal(sessionStorage, key);
		const running = saved
			? await Promise.all(saved.tabs.map(async (id) => ((await sessionRuns(id)) ? id : null)))
			: [];
		if (!apps.some((app) => app.key === key)) return;
		for (const id of saved?.tabs ?? [])
			if (!running.includes(id)) retireAppTerminalSession(sessionStorage, id);
		const tabs: Tab[] = running
			.filter((id): id is string => Boolean(id))
			.map((sessionId) => ({
				sessionId,
				engine: engineOf(appKind),
				startedAt: Date.now(),
				quickExits: 0
			}));
		if (!tabs.length) {
			const first = newTab(target, appKind, appKind === 'opencode' ? 'OpenCode TUI' : 'Terminal 1');
			if (first) tabs.push(first);
		}
		const active =
			saved && tabs.some((tab) => tab.sessionId === saved.active)
				? saved.active
				: (tabs[0]?.sessionId ?? '');
		update(key, (app) => ({ ...app, tabs, active, ready: true }));
	}

	/** Add a Terminal tab after the last one and show it. It uses the engine of the active tab. */
	function addTab(app: App) {
		const target = containers.find((entry) => entry.id === app.containerId);
		const engine = app.tabs.find((entry) => entry.sessionId === app.active)?.engine;
		const tab = target && newTab(target, app.kind, tabLabel(app, app.tabs.length), engine);
		if (!tab) return;
		update(app.key, (entry) => ({ ...entry, tabs: [...entry.tabs, tab], active: tab.sessionId }));
	}

	/** Close a tab and end its process. The last tab of an app cannot close. */
	function closeTab(app: App, tab: Tab) {
		if (app.tabs.length < 2) return;
		retireAppTerminalSession(sessionStorage, tab.sessionId);
		void fetch('/api/terminal/sessions', {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id: tab.sessionId })
		}).catch(() => {});
		update(app.key, (entry) => {
			const index = entry.tabs.findIndex((item) => item.sessionId === tab.sessionId);
			const tabs = entry.tabs.filter((item) => item.sessionId !== tab.sessionId);
			const active =
				entry.active === tab.sessionId
					? (tabs[Math.min(index, tabs.length - 1)]?.sessionId ?? '')
					: entry.active;
			return { ...entry, tabs, active };
		});
	}

	/**
	 * Start a new session in place of an exited one. Repeated quick exits stop the
	 * restarts, so a broken shell command cannot start processes without end.
	 */
	function restartTab(key: string, sessionId: string, manual = false) {
		const app = apps.find((entry) => entry.key === key);
		const index = app?.tabs.findIndex((tab) => tab.sessionId === sessionId) ?? -1;
		const target = containers.find((entry) => entry.id === app?.containerId);
		if (!app || index < 0 || !target) return;
		const old = app.tabs[index];
		const quick = !manual && Date.now() - old.startedAt < QUICK_EXIT_MS;
		const quickExits = quick ? old.quickExits + 1 : 0;
		if (quickExits >= MAX_QUICK_EXITS) {
			update(key, (entry) => ({
				...entry,
				tabs: entry.tabs.map((tab, at) => (at === index ? { ...tab, stalled: true } : tab))
			}));
			return;
		}
		const replacement = newTab(target, app.kind, tabLabel(app, index), old.engine);
		if (!replacement) return;
		replacement.quickExits = quickExits;
		retireAppTerminalSession(sessionStorage, sessionId);
		update(key, (entry) => ({
			...entry,
			tabs: entry.tabs.map((tab, at) => (at === index ? replacement : tab)),
			active: entry.active === sessionId ? replacement.sessionId : entry.active
		}));
	}

	// Open the app of the current route. OpenCode waits for its availability check.
	$effect(() => {
		const target = container;
		const appKind = kind;
		const available = target && appKind === 'opencode' ? openCode.get(target.id) : true;
		if (target && appKind && available) untrack(() => void openApp(target, appKind));
	});

	/** End every session of an app and forget its tabs. */
	function endApp(app: App) {
		for (const tab of app.tabs) {
			retireAppTerminalSession(sessionStorage, tab.sessionId);
			void fetch('/api/terminal/sessions', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: tab.sessionId })
			}).catch(() => {});
		}
		writeAppTerminal(sessionStorage, app.key, { tabs: [], active: '' });
	}

	// A stopped or removed container takes its apps with it. A running container that left the
	// dock also ends its Terminal sessions, because nothing else shows them.
	$effect(() => {
		const live = new Set(
			containers
				.filter((entry) => isAppContainer(entry) && entry.state === 'running')
				.map((entry) => entry.id)
		);
		const removed = new Set(
			containers
				.filter((entry) => !isAppContainer(entry) && entry.state === 'running')
				.map((entry) => entry.id)
		);
		untrack(() => {
			if (!apps.some((app) => !live.has(app.containerId))) return;
			for (const app of apps) if (removed.has(app.containerId)) endApp(app);
			apps = apps.filter((app) => live.has(app.containerId));
		});
	});
</script>

{#if !expired}
	{#each apps as app (app.key)}
		{@const appShown = shown && app.key === currentKey}
		{@const activeTab = app.tabs.find((tab) => tab.sessionId === app.active)}
		<div
			class="pointer-events-auto absolute inset-0 flex flex-col {appShown ? '' : 'invisible'}"
			inert={!appShown}
			aria-hidden={!appShown}
			data-app-terminal={app.key}
		>
			{#if app.kind === 'terminal'}
				<div
					class="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-[#d8dee9] bg-[#e5e9f0] px-2 dark:border-[#434c5e] dark:bg-[#2e3440]"
				>
					<div role="tablist" aria-label="Terminal tabs" class="flex min-w-0 items-center gap-1">
						{#each app.tabs as tab, index (tab.sessionId)}
							{@const selected = app.active === tab.sessionId}
							<div class={['app-tab', { selected }]}>
								<button
									type="button"
									role="tab"
									aria-selected={selected}
									data-app-terminal-tab={tab.sessionId}
									class="px-2 py-1 whitespace-nowrap"
									onclick={() => update(app.key, (entry) => ({ ...entry, active: tab.sessionId }))}
									>{tabLabel(app, index)}</button
								>
								{#if app.tabs.length > 1}<button
										type="button"
										class="tab-close"
										aria-label={`Close ${tabLabel(app, index)}`}
										title={`Close ${tabLabel(app, index)} and end its shell`}
										onclick={() => closeTab(app, tab)}><X size={13} /></button
									>{/if}
							</div>
						{/each}
					</div>
					<button
						type="button"
						class="tab-add"
						aria-label="New terminal tab"
						title="New terminal tab"
						disabled={!app.ready}
						onclick={() => addTab(app)}><Plus size={15} /></button
					>
					{#if activeTab && !activeTab.stalled}
						{@const sessionId = activeTab.sessionId}
						<div class="ml-auto shrink-0 rounded-md bg-[#2e3440]">
							<TerminalEngineSwitcher
								value={activeTab.engine}
								identity={identities.get(sessionId)}
								onSelect={(engine) => switchEngine(app.key, sessionId, engine)}
							/>
						</div>
					{/if}
				</div>
			{/if}
			<div class="relative min-h-0 flex-1">
				{#each app.tabs as tab, index (tab.sessionId)}
					{@const visible = appShown && app.active === tab.sessionId}
					<div
						class="absolute inset-0 {visible ? '' : 'invisible'}"
						inert={!visible}
						role={app.kind === 'terminal' ? 'tabpanel' : undefined}
						aria-label={tabLabel(app, index)}
					>
						{#if tab.stalled}
							<div role="status" class="grid h-full place-items-center p-6 text-center">
								<div class="space-y-3">
									<p>The shell exited {MAX_QUICK_EXITS} times right after it started.</p>
									<button
										type="button"
										class="rounded-lg border border-[#4c566a55] px-3 py-1.5 hover:bg-[#88c0d026]"
										onclick={() => restartTab(app.key, tab.sessionId, true)}>Start again</button
									>
								</div>
							</div>
						{:else}
							<TerminalTab
								sessionId={tab.sessionId}
								name={tab.name}
								command={tab.command}
								cwd={tab.cwd}
								engine={tab.engine}
								active={visible}
								{visible}
								focusOnActivate={true}
								onExit={() => restartTab(app.key, tab.sessionId)}
								onIdentity={(identity) => setIdentity(tab.sessionId, identity)}
								onUseFallback={app.kind === 'terminal'
									? () => switchEngine(app.key, tab.sessionId, 'xterm')
									: undefined}
							/>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/each}
{/if}
{#if shown && (expired || !current?.tabs.length)}
	<div class="pointer-events-auto grid h-full place-items-center p-6">
		<div role="status" class="space-y-3 text-center">
			{#if expired}Your dashboard session expired. <a class="underline" href={resolve('/login')}
					>Sign in</a
				>
			{:else if !container || !kind}This container or app is unavailable.
			{:else if current && !current.ready}Opening the terminal…
			{:else if kind === 'opencode' && openCode.get(container.id) === undefined}Checking OpenCode…
			{:else if kind === 'opencode' && !openCode.get(container.id)}OpenCode is not installed or
				could not be checked.
			{:else}This terminal is unavailable. Check the container user and workspace settings.{/if}
		</div>
	</div>
{/if}

<style>
	.app-tab {
		display: flex;
		align-items: center;
		border-radius: 0.5rem;
		font-size: 0.8125rem;
		color: #4c566a;
	}
	:global(.dark) .app-tab {
		color: #d8dee9;
	}
	.app-tab:hover {
		background: #88c0d01f;
	}
	.app-tab.selected {
		background: #88c0d02e;
		box-shadow: inset 0 0 0 1px #88c0d059;
		font-weight: 600;
	}
	.tab-close,
	.tab-add {
		display: grid;
		place-items: center;
		border-radius: 0.375rem;
		padding: 0.25rem;
		opacity: 0.7;
	}
	.tab-close {
		margin-right: 0.15rem;
	}
	.tab-close:hover,
	.tab-add:hover {
		background: #88c0d033;
		opacity: 1;
	}
	.tab-add:disabled {
		opacity: 0.35;
	}
</style>
