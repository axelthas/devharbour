<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { artifactLaunchPath } from '$lib/artifactLaunch';
	import MArtifactTabs from '$lib/components/mobile/MArtifactTabs.svelte';
	import { AppWindow, ChevronDown, FileText, Play } from 'lucide-svelte';
	import MDot from '$lib/components/mobile/MDot.svelte';
	import MGroup from '$lib/components/mobile/MGroup.svelte';
	import MNavBar from '$lib/components/mobile/MNavBar.svelte';
	import MRow from '$lib/components/mobile/MRow.svelte';
	import MSearch from '$lib/components/mobile/MSearch.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let query = $state('');
	let starting = $state<string>();
	const needle = $derived(query.trim().toLowerCase());
	const apps = $derived(data.apps.filter((app) => app.name.toLowerCase().includes(needle)));
	const pages = $derived(data.pages.filter((item) => item.name.toLowerCase().includes(needle)));
	const viewer = resolve('/mobile/artifacts/view');
	const installed = $derived(
		[...data.apps, ...data.pages].find((item) => item.id === page.url.searchParams.get('installed'))
	);
</script>

<MNavBar title="Artifacts" />
<MArtifactTabs current="library" />
{#if installed}<p role="status" class="mx-4 mb-3 rounded-xl bg-m-run/15 px-4 py-3 text-m-run">
		Installed {installed.name}.
	</p>{/if}
<MSearch bind:value={query} placeholder="Search artifacts" />
{#if form?.message}<p
		role="alert"
		class="mx-4 mb-4 rounded-[14px] bg-m-stop/15 px-4 py-3 text-m-stop"
	>
		{form.message}
	</p>{/if}
{#if apps.some((app) => app.runners.length)}
	<section class="mb-6" aria-label="Running">
		<h2 class="mx-8 mb-2 text-[13px] font-semibold tracking-wide text-m-dim uppercase">Running</h2>
		<div class="flex snap-x gap-3 overflow-x-auto px-4 pb-2">
			{#each apps as app (app.id)}
				{#each app.runners as runner (`${runner.kind}:${runner.ref}`)}
					<a
						href={resolve(
							`/mobile/artifacts/view?${new URLSearchParams({ id: app.id, kind: runner.kind, ref: runner.ref })}`
						)}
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

{#snippet runButton(id: string, name: string, kind: 'branch' | 'version', ref: string, tag = '')}
	<form
		method="POST"
		action="?/run"
		class="shrink-0"
		use:enhance={() => {
			starting = `${id}:${kind}:${ref}`;
			return async ({ update }) => {
				try {
					await update();
				} finally {
					starting = undefined;
				}
			};
		}}
	>
		<input type="hidden" name="id" value={id} />
		<input type="hidden" name="kind" value={kind} />
		<input type="hidden" name="ref" value={ref} />
		<input type="hidden" name="tag" value={tag} />
		<button
			disabled={starting !== undefined}
			aria-label={`Run ${name}`}
			class="flex min-h-11 items-center gap-1 rounded-full bg-m-raised px-4 text-sm font-semibold text-m-frost disabled:opacity-60"
		>
			<Play size={14} />{starting === `${id}:${kind}:${ref}` ? 'Starting…' : 'Run'}
		</button>
	</form>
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
					{#if current}
						<a
							href={resolve(
								`/mobile/artifacts/view?${new URLSearchParams({ id: app.id, kind: current.kind, ref: current.ref })}`
							)}
							aria-label={`Open ${app.name}`}
							class="grid min-h-11 shrink-0 place-items-center rounded-full bg-m-frost px-4 text-sm font-semibold text-m-on-frost"
							>Open</a
						>
					{:else}
						{@render runButton(app.id, app.name, 'version', app.commit)}
					{/if}
				</div>
				<details class="mx-4 mb-2">
					<summary
						class="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold text-m-frost"
						><ChevronDown size={16} />Details<span class="sr-only"> for {app.name}</span></summary
					>
					<a
						href={resolve(`${artifactLaunchPath(app.id)}?install=1`)}
						data-sveltekit-reload
						class="inline-flex min-h-11 items-center text-sm font-semibold text-m-frost"
						>Add to Home Screen<span class="sr-only"> for {app.name}</span></a
					>
					{#if app.description}<p class="pb-3 text-sm text-m-dim">{app.description}</p>{/if}
					{#if app.versions.length || app.branches.length}
						<h3 class="mb-1 text-sm font-semibold">Versions and branches</h3>
						{#each app.versions as version (version.tag)}
							{@const live = app.runners.find(
								(runner) => runner.kind === 'version' && runner.ref === version.commit
							)}
							<div class="flex items-center justify-between gap-2 border-t border-m-edge py-1">
								<span class="font-mono text-sm">{version.tag}</span>
								{#if live}<a
										href={resolve(
											`/mobile/artifacts/view?${new URLSearchParams({ id: app.id, kind: live.kind, ref: live.ref })}`
										)}
										aria-label={`Open ${version.tag}`}
										class="grid min-h-11 place-items-center px-4 text-sm font-semibold text-m-frost"
										>Open</a
									>
								{:else}{@render runButton(
										app.id,
										`${app.name} ${version.tag}`,
										'version',
										version.commit,
										version.tag
									)}{/if}
							</div>
						{/each}
						{#each app.branches as branch (branch.name)}
							<div class="flex items-center justify-between gap-2 border-t border-m-edge py-1">
								<span class="min-w-0 font-mono text-sm [overflow-wrap:anywhere]">{branch.name}</span
								>
								{#if branch.active}<a
										href={resolve(
											`/mobile/artifacts/view?${new URLSearchParams({ id: app.id, kind: 'branch', ref: branch.name })}`
										)}
										aria-label={`Open ${branch.name}`}
										class="grid min-h-11 place-items-center px-4 text-sm font-semibold text-m-frost"
										>Open</a
									>
								{:else}{@render runButton(
										app.id,
										`${app.name} ${branch.name}`,
										'branch',
										branch.name
									)}{/if}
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
