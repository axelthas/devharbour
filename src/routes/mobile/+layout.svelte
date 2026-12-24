<script lang="ts">
	/**
	 * Shell of the mobile interface: shared state, the tab bar, the host sheet and toasts.
	 * Screens are separate routes, so Back, deep links and reloads behave like any web page.
	 * The interface reads the same API routes and storage keys as the desktop dashboard.
	 */
	import { page } from '$app/state';
	import { provideBrainAccess } from '$lib/brainAccess.svelte';
	import { KEYBOARD_THRESHOLD_PX } from '$lib/keyboardInset';
	import { trackVisualViewport, visualViewportState } from '$lib/visualViewport.svelte';
	import { provideMobileDashboard, type MobileInitialData } from '$lib/mobile/dashboard.svelte';
	import SettingsBanner from '$lib/settings/SettingsBanner.svelte';
	import MHostSheet from '$lib/components/mobile/MHostSheet.svelte';
	import MTabBar from '$lib/components/mobile/MTabBar.svelte';
	import MBrainStrip from '$lib/components/mobile/MBrainStrip.svelte';
	import { buildActivity } from '$lib/brainActivity';
	import { isEndingSoon } from '$lib/brainAlerts';
	import { onMount, untrack, type Snippet } from 'svelte';

	interface Props {
		data: MobileInitialData;
		children: Snippet;
	}
	let { data, children }: Props = $props();

	// The layout data seeds the state once; polling owns every later update.
	const dashboard = provideMobileDashboard(untrack(() => data));
	const brain = provideBrainAccess();
	let iosHomeScreen = $state(false);
	onMount(() => {
		iosHomeScreen = (navigator as Navigator & { standalone?: boolean }).standalone === true;
	});

	$effect(() => {
		dashboard.loadPreferences();
		const stop = dashboard.start();
		let timer: ReturnType<typeof setTimeout>;
		let stopped = false;
		const pollBrain = async () => {
			await brain.refresh().catch(() => {});
			if (!stopped) timer = setTimeout(pollBrain, 5000);
		};
		void pollBrain();
		return () => {
			stopped = true;
			clearTimeout(timer);
			stop();
			brain.dispose();
		};
	});

	// Visible viewport for the terminal, Brimi and sheets with text fields.
	onMount(() => trackVisualViewport());

	/** Terminal screens and the service viewer use the whole screen, without the tab bar. */
	const FULL_SCREEN = [
		'/mobile/terminals/[id]',
		'/mobile/terminals/brain/',
		'/mobile/services/view',
		'/mobile/artifacts/view'
	];

	/** The tab of the current route; the full-screen terminal has none. */
	const section = $derived.by(() => {
		const id = page.route.id ?? '';
		if (FULL_SCREEN.some((prefix) => id.startsWith(prefix))) return null;
		if (id.startsWith('/mobile/services') || id.startsWith('/mobile/workspaces'))
			return 'containers';
		for (const tab of ['brimi', 'containers', 'artifacts', 'terminals', 'brain'] as const)
			if (id.startsWith(`/mobile/${tab}`)) return tab;
		return null;
	});
	const brainRunning = $derived(buildActivity(brain.status).running > 0);
	/** The Brain strip shows while a command runs or a grant ends soon. */
	const brainStrip = $derived(
		brainRunning || (brain.status?.grants ?? []).some((grant) => isEndingSoon(grant, brain.now))
	);
	const brimi = $derived(section === 'brimi');
	const fullscreen = $derived(
		FULL_SCREEN.some((prefix) => (page.route.id ?? '').startsWith(prefix)) ||
			(brimi && Boolean(dashboard.ui.brimiSession))
	);

	let composerFocusHeight = $state(0);
	// Some browsers reduce both heights. Compare with the pre-keyboard height as well
	// so Brimi does not reserve home-indicator or tab space over a visible keyboard.
	const viewportShrankOnFocus = $derived(
		composerFocusHeight - visualViewportState.height > KEYBOARD_THRESHOLD_PX
	);
	const brimiKeyboard = $derived(
		brimi && (visualViewportState.viewportReduced || viewportShrankOnFocus)
	);

	/** Capture the viewport before the keyboard opens. Focus alone is not a keyboard. */
	function trackComposerFocus(event: FocusEvent) {
		if (
			!(event.target instanceof HTMLTextAreaElement) ||
			!event.target.closest('.brimi-frame [data-brimi-composer]')
		)
			return;
		composerFocusHeight = event.type === 'focusin' ? visualViewportState.height : 0;
	}

	const artifactTheme = $derived(
		page.route.id === '/mobile/artifacts/view' ? page.data.artifactThemeColor : undefined
	);
	$effect(() => {
		if (!artifactTheme) return;
		const style = document.documentElement.style;
		style.setProperty('--artifact-viewer-theme', artifactTheme);
		return () => style.removeProperty('--artifact-viewer-theme');
	});
</script>

<svelte:window onfocusin={trackComposerFocus} onfocusout={trackComposerFocus} />

<svelte:head>
	<title>DevHarbour</title>
	<meta name="theme-color" content={artifactTheme ?? (dashboard.light ? '#eceff4' : '#2e3440')} />
</svelte:head>

<div
	class="mobile-app min-h-dvh bg-m-screen text-m-ink {dashboard.light ? 'mobile-light' : 'dark'}"
	class:ios-home-screen={iosHomeScreen}
	data-testid="mobile-app"
>
	<!--
		WebKit can sample a fixed top surface to tint the native status bar after navigation.
		A zero-height safe area leaves no surface, so retain at least 6px of opaque paint.
		This is a paint floor, not a device inset: header padding still uses the actual inset.
		The strip adds no layout space or touch interception; native modal sheets stay above it.
		Browser tests can override the inset with --mobile-safe-area-top; phones use env().
	-->
	<div
		class="pointer-events-none fixed inset-x-0 top-0 z-30 bg-m-screen"
		style:background-color={artifactTheme}
		style:height="max(6px, var(--mobile-safe-area-top, env(safe-area-inset-top, 0px)))"
		aria-hidden="true"
		data-testid="mobile-top-safe-area"
	></div>
	<div class:brimi-frame={brimi} class:brimi-keyboard={brimiKeyboard}>
		<div
			class:brimi-content={brimi}
			class={fullscreen
				? ''
				: brainStrip && section !== 'brain'
					? 'pb-[calc(156px+env(safe-area-inset-bottom))]'
					: 'pb-[calc(76px+env(safe-area-inset-bottom))]'}
			style:padding-left="env(safe-area-inset-left)"
			style:padding-right="env(safe-area-inset-right)"
		>
			{#if !fullscreen}
				<div class:brimi-chrome={brimi}><SettingsBanner /></div>
			{/if}
			{@render children()}
		</div>
		{#if !fullscreen}
			<div class:brimi-chrome={brimi}>
				{#if section !== 'brain'}<MBrainStrip />{/if}
				<MTabBar
					current={section}
					terminalCount={dashboard.sessions.length}
					brainEnabled={Boolean(brain.status?.enabled)}
					{brainRunning}
				/>
			</div>
		{/if}
	</div>
	<MHostSheet />
	{#if dashboard.toastMessage}
		<div
			role="status"
			class="pointer-events-none fixed inset-x-4 z-50 mx-auto w-fit max-w-[calc(100vw-32px)] animate-[m-fade-up_200ms_ease-out] rounded-full bg-m-ink px-4 py-2 text-center text-[15px] font-medium text-m-screen shadow-lg"
			style:top="calc(env(safe-area-inset-top) + 56px)"
			data-testid="mobile-toast"
		>
			{dashboard.toastMessage}
		</div>
	{/if}
</div>

<style>
	/* Start out locked: WebKit can pan on focus before it reports a keyboard resize. */
	:global(html:has(.brimi-frame)),
	:global(html:has(.brimi-frame) body) {
		overflow: hidden;
		overscroll-behavior: none;
	}

	:global(html:has(.brimi-frame) body) {
		position: fixed;
		inset: 0;
	}

	.brimi-frame {
		position: fixed;
		inset: 0 0 auto;
		display: flex;
		flex-direction: column;
		height: var(--visual-viewport-height, 100dvh);
		overflow: clip;
		/* Keep the tabs and activity strip in the same containing block as the chat. */
		transform: translateY(var(--visual-viewport-top, 0px));
	}

	.brimi-content {
		display: flex;
		min-height: 0;
		flex: 1;
		flex-direction: column;
	}

	.brimi-frame:is(.brimi-keyboard, :has(:global([data-brimi-composer] textarea:focus)))
		.brimi-chrome {
		display: none;
	}

	/* Keep the pre-keyboard geometry on focus. Release this space when the viewport shrinks. */
	.brimi-keyboard .brimi-content {
		padding-bottom: 0;
		--brimi-composer-safe-bottom: 0px;
	}
</style>
