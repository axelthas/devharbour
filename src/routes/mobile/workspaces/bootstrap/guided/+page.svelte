<script lang="ts">
	/**
	 * Guided setup of a new workspace, or one guided run with `?run=<id>`. The page reads
	 * guided setup support first: the setup needs the catalog of the installed Dev Bootstrap.
	 */
	import { TriangleAlert } from 'lucide-svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { errorMessage, requestJson } from '$lib/requests';
	import { useMobileDashboard } from '$lib/mobile/dashboard.svelte';
	import type { GuidedStatus } from '$lib/guidedBootstrap';
	import MBanner from '$lib/components/mobile/MBanner.svelte';
	import MGuidedSetup from '$lib/components/mobile/MGuidedSetup.svelte';
	import MNavBar from '$lib/components/mobile/MNavBar.svelte';

	const dashboard = useMobileDashboard();
	const backHref = resolve('/mobile/workspaces/bootstrap');
	/** The run in the address when the page opened. */
	const runId = page.url.searchParams.get('run') ?? undefined;

	let status = $state<GuidedStatus | null>(null);
	let error = $state('');

	async function load() {
		error = '';
		try {
			status = await requestJson<GuidedStatus>('/api/bootstrap/guided');
		} catch (cause) {
			error = errorMessage(cause);
		}
	}
	$effect(() => {
		void load();
	});

	/** Keep the run in the address, so a reload opens the run again. */
	function onRun(id: string | undefined) {
		if (id === (page.url.searchParams.get('run') ?? undefined)) return;
		const base = resolve('/mobile/workspaces/bootstrap/guided');
		const href = id ? `${base}?run=${encodeURIComponent(id)}` : base;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() output plus a query
		void goto(href, { replaceState: true, keepFocus: true, noScroll: true });
	}

	/** Leave the setup. A finished run goes to the workspace list, which has the new folder. */
	function onClose(readyFolder?: string) {
		if (!readyFolder) return void goto(backHref);
		dashboard.toast(`${readyFolder} is ready`);
		void dashboard.refreshWorkspaces().catch(() => {});
		void goto(resolve('/mobile/workspaces'));
	}
</script>

{#if status?.available && status.catalog}
	<MGuidedSetup
		catalog={status.catalog}
		workspaceRoot={status.workspaceRoot}
		{runId}
		{backHref}
		{onClose}
		{onRun}
	/>
{:else}
	<MNavBar back={{ href: backHref, label: 'Dev Bootstrap' }} />
	<div class="px-5 pb-5">
		<h2 class="text-[26px] leading-tight font-bold">New workspace</h2>
	</div>
	{#if error}
		<MBanner
			icon={TriangleAlert}
			tone="bg-m-stop/15 text-m-stop"
			title="Guided setup is not available"
			detail={error}
			action="Retry"
			onAction={() => void load()}
		/>
	{:else if status}
		<MBanner
			icon={TriangleAlert}
			tone="bg-m-warn/15 text-m-warn"
			title="Guided setup is not available"
			detail={status.message ?? 'The installed Dev Bootstrap has no machine interface.'}
			testid="guided-unavailable"
		/>
	{:else}
		<p role="status" class="px-5 py-6 text-[15px] text-m-dim">Reading Dev Bootstrap…</p>
	{/if}
{/if}
