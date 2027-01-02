<script lang="ts">
	import { artifactLaunchQuery, type ArtifactLaunch } from '$lib/artifactLaunch';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import CopyAppLink from '$lib/components/artifacts/CopyAppLink.svelte';
	import MArtifactTabs from '$lib/components/mobile/MArtifactTabs.svelte';
	import { AppWindow, ChevronDown, FileText } from 'lucide-svelte';
	import MDot from '$lib/components/mobile/MDot.svelte';
	import MGroup from '$lib/components/mobile/MGroup.svelte';
	import MNavBar from '$lib/components/mobile/MNavBar.svelte';
	import MRow from '$lib/components/mobile/MRow.svelte';
	import MSearch from '$lib/components/mobile/MSearch.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let query = $state('');
	const needle = $derived(query.trim().toLowerCase());
	const apps = $derived(data.apps.filter((app) => app.name.toLowerCase().includes(needle)));
	const pages = $derived(data.pages.filter((item) => item.name.toLowerCase().includes(needle)));
	const viewer = resolve('/mobile/artifacts/view');
	const installed = $derived(
		[...data.apps, ...data.pages].find((item) => item.id === page.url.searchParams.get('installed'))
	);
	/** Resolve the route ID, retaining the trailing slash and selected runner. */
	function launchHref(id: string, launch: ArtifactLaunch): string {
		const query = artifactLaunchQuery(launch);
		return `${resolve('/artifact-app/[id]', { id })}/${query ? `?${query}` : ''}`;
	}
</script>

<MNavBar title="Artifacts" />
<MArtifactTabs current="library" />
{#if installed}<p role="status" class="mx-4 mb-3 rounded-xl bg-m-run/15 px-4 py-3 text-m-run">
		Installed {installed.name}.
	</p>{/if}
<MSearch bind:value={query} placeholder="Search artifacts" />
{#if apps.some((app) => app.runners.length)}
	<section class="mb-6" aria-label="Running">
		<h2 class="mx-8 mb-2 text-[13px] font-semibold tracking-wide text-m-dim uppercase">Running</h2>
		<div class="flex snap-x gap-3 overflow-x-auto px-4 pb-2">
			{#each apps as app (app.id)}
				{#each app.runners as runner (`${runner.kind}:${runner.ref}`)}
					<a
						href={launchHref(app.id, runner)}
						data-sveltekit-reload
						data-sveltekit-preload-data="false"
						class="block w-40 shrink-0 snap-center overflow-hidden rounded-[14px] bg-m-surface"
					>
						<img
							src={resolve('/api/artifacts/apps/[id]/preview', { id: app.id })}
							alt=""
							loading="lazy"
							class="aspect-video w-full bg-m-raised object-cover"
						/>
						<span class="block truncate px-3 pt-2 font-semibold">{app.name}</span>
						<span class="flex items-center gap-1.5 px-3 pb-2 text-sm text-m-dim"
							><MDot state="running" /><span class="truncate font-mono">{runner.label}</span></span
						>
					</a>
				{/each}
			{/each}
		</div>
	</section>
{/if}

{#snippet openRunner(id: string, name: string, launch: ArtifactLaunch, primary = false)}
	<a
		href={launchHref(id, launch)}
		data-sveltekit-reload
		data-sveltekit-preload-data="false"
		aria-label={`Open ${name}`}
		class={primary
			? 'grid min-h-11 shrink-0 place-items-center rounded-full bg-m-frost px-4 text-sm font-semibold text-m-on-frost'
			: 'grid min-h-11 place-items-center px-3 text-sm font-semibold text-m-frost'}>Open</a
	>
{/snippet}

{#if apps.length}
	<MGroup title="Web apps">
		{#each apps as app (app.id)}
			{@const current = app.runners.find((runner) => runner.viewed)}
			<div>
				<div class="flex items-center pr-3">
					<MRow title={app.name} subtitle={`${app.label} · ${current ? 'Running' : 'Stopped'}`}>
						{#snippet icon()}<AppWindow size={17} />{/snippet}
					</MRow>
					{@render openRunner(app.id, app.name, { kind: 'release' }, true)}
				</div>
				<details class="mx-4 mb-2">
					<summary
						class="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold text-m-frost"
						><ChevronDown size={16} />Details<span class="sr-only"> for {app.name}</span></summary
					>
					<CopyAppLink
						id={app.id}
						name={app.name}
						buttonClass="inline-flex min-h-11 items-center text-sm font-semibold text-m-frost"
					/>
					{#if app.description}<p class="pb-3 text-sm text-m-dim">{app.description}</p>{/if}
					{#if app.versions.length || app.branches.length}
						<h3 class="mb-1 text-sm font-semibold">Versions and branches</h3>
						{#each app.versions as version (version.tag)}
							<div class="flex items-center justify-between gap-2 border-t border-m-edge py-1">
								<span class="font-mono text-sm">{version.tag}</span>
								{@render openRunner(app.id, version.tag, { kind: 'version', ref: version.commit })}
							</div>
						{/each}
						{#each app.branches as branch (branch.name)}
							<div class="border-t border-m-edge py-1">
								<div class="flex items-center justify-between gap-2">
									<span class="min-w-0 font-mono text-sm [overflow-wrap:anywhere]"
										>{branch.name}</span
									>
									{@render openRunner(app.id, branch.name, { kind: 'branch', ref: branch.name })}
								</div>
								<CopyAppLink
									id={app.id}
									name={app.name}
									launch={{ kind: 'branch', ref: branch.name }}
									buttonClass="inline-flex min-h-11 items-center text-sm font-semibold text-m-frost"
								/>
							</div>
						{/each}
					{/if}
					{#if app.needs.length}
						<h3 class="mt-3 mb-1 text-sm font-semibold">Service requirements</h3>
						<ul class="space-y-1 pb-2 text-sm text-m-dim">
							{#each app.needs as need (need.key)}<li>
									{need.key} · {need.protocol} · {need.access}{need.optional ? ' · Optional' : ''} · {need.configured
										? 'Configured'
										: 'Not configured'}
								</li>{/each}
						</ul>
					{/if}
				</details>
			</div>
		{/each}
	</MGroup>
{/if}
{#if pages.length}
	<MGroup title="Pages">
		{#each pages as item (item.id)}
			<MRow
				title={item.name}
				href={`${viewer}?${new URLSearchParams({ id: item.id, kind: 'page' })}`}
			>
				{#snippet icon()}<FileText size={17} />{/snippet}
			</MRow>
		{/each}
	</MGroup>
{/if}
{#if !apps.length && !pages.length}
	<p class="px-8 py-8 text-center text-m-dim">
		{needle ? 'No artifacts match the search.' : 'No artifacts on this host yet.'}
	</p>
{/if}
