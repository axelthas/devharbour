<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { Download, GitFork, RefreshCw, Store } from 'lucide-svelte';
	import type { SubmitFunction } from '$app/forms';
	import MArtifactTabs from '$lib/components/mobile/MArtifactTabs.svelte';
	import MNavBar from '$lib/components/mobile/MNavBar.svelte';
	import MSearch from '$lib/components/mobile/MSearch.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let query = $state('');
	let busy = $state('');
	const needle = $derived(query.trim().toLowerCase());
	const store = resolve('/mobile/artifacts/marketplace');
	const families = $derived(
		data.state === 'catalog'
			? data.families.filter((family) =>
					family.variants.some((variant) =>
						`${family.name} ${variant.name} ${variant.owner} ${variant.path} ${variant.description ?? ''}`
							.toLowerCase()
							.includes(needle)
					)
				)
			: []
	);

	/** Keep the current form in place while the server verifies or installs the chosen variant. */
	const submit: SubmitFunction = ({ formData, cancel }) => {
		if (busy) {
			cancel();
			return;
		}
		busy = String(formData.get('project') ?? 'review');
		return async ({ update }) => {
			try {
				await update({ reset: false });
			} finally {
				busy = '';
			}
		};
	};
</script>

{#if data.state === 'review'}
	<MNavBar back={{ href: store, label: 'Marketplace' }} />
{:else}
	<MNavBar title="Artifacts" />
	<MArtifactTabs current="marketplace" />
{/if}

{#if form?.message}
	<p role="alert" class="mx-4 mb-4 rounded-xl bg-m-stop/15 px-4 py-3 text-m-stop">{form.message}</p>
{/if}

{#if data.state === 'catalog'}
	<MSearch bind:value={query} placeholder="Search Marketplace" />
	<div class="mx-4 mb-3 flex items-center justify-between gap-3">
		<p class="text-sm text-m-dim">
			{families.length}
			{families.length === 1 ? 'artifact' : 'artifacts'}
		</p>
		<a
			href={resolve('/mobile/artifacts/marketplace?rescan=1')}
			data-sveltekit-preload-data="false"
			class="flex min-h-11 items-center gap-2 px-3 text-sm font-semibold text-m-frost"
			><RefreshCw size={16} />Rescan</a
		>
	</div>
	{#each families as family (family.id)}
		{@const cover = family.variants[0]}
		<section aria-label={family.name} class="mx-4 mb-4 overflow-hidden rounded-[14px] bg-m-surface">
			{#if cover}
				<img
					src={resolve('/api/artifacts/marketplace/[project]/preview', {
						project: String(cover.id)
					})}
					loading="lazy"
					alt=""
					class="aspect-[2/1] w-full bg-m-raised object-cover"
				/>
			{/if}
			<h2 class="px-4 pt-3 pb-1 text-xl font-semibold [overflow-wrap:anywhere]">{family.name}</h2>
			{#each family.variants as variant (variant.id)}
				<div class="flex items-start gap-3 border-t border-m-edge/60 px-4 py-3">
					<div class="min-w-0 flex-1 [overflow-wrap:anywhere]">
						<h3 class="flex items-center gap-1.5 font-semibold">
							{#if variant.fork}<GitFork
									size={15}
									class="shrink-0 text-m-frost"
								/>{/if}{variant.name}
						</h3>
						<p class="mt-0.5 text-sm text-m-dim">
							{variant.owner} · {variant.tag} · {variant.kind === 'page' ? 'Page' : 'Web app'}
						</p>
						{#if variant.description}<p class="mt-1 text-sm text-m-dim">
								{variant.description}
							</p>{/if}
					</div>
					{#if variant.installedId}
						<a
							href={resolve(
								variant.kind === 'page'
									? `/mobile/artifacts/view?id=${variant.installedId}&kind=page`
									: '/mobile/artifacts'
							)}
							class="grid min-h-11 shrink-0 place-items-center rounded-full bg-m-raised px-3 text-sm font-semibold text-m-frost"
							aria-label={`Open installed ${variant.name}`}>In Library</a
						>
					{:else}
						<form method="POST" action="?/install" {@attach enhance(submit)} class="shrink-0">
							<input type="hidden" name="project" value={variant.id} />
							<button
								disabled={Boolean(busy)}
								aria-label={`Install ${variant.name} by ${variant.owner}`}
								class="flex min-h-11 items-center gap-1.5 rounded-full bg-m-frost px-3 text-sm font-semibold text-m-on-frost disabled:opacity-60"
								><Download size={15} />{busy === String(variant.id)
									? 'Checking…'
									: 'Install'}</button
							>
						</form>
					{/if}
				</div>
			{/each}
		</section>
	{:else}
		<p class="px-8 py-8 text-center text-m-dim">
			{needle
				? 'No Marketplace artifacts match your search.'
				: 'No published artifacts were found in this Marketplace.'}
		</p>
	{/each}
{:else if data.state === 'review' && data.review}
	{@const review = data.review}
	<div class="mx-4 space-y-4">
		<h1 class="text-2xl font-semibold">Install {review.name}</h1>
		<p class="text-sm [overflow-wrap:anywhere] text-m-dim">
			{review.source} · {review.tag} · <span class="font-mono">{review.commit.slice(0, 12)}</span>
		</p>
		<p class="rounded-xl bg-m-warn/15 p-3 text-sm text-m-warn">
			A runner can also reach other peers on the selected network. Use test networks and read-only
			credentials where possible.
		</p>
		<form
			method="POST"
			action={`?/approve&review=${review.id}`}
			{@attach enhance(submit)}
			class="space-y-4"
		>
			<input name="id" type="hidden" value={review.id} />
			{#each review.needs as need (need.key)}
				<fieldset class="min-w-0 space-y-3 rounded-xl border border-m-edge bg-m-surface px-4 pb-4">
					<legend class="px-1 text-sm font-semibold"
						>{need.key} · {need.protocol} · {need.access} · {need.optional
							? 'Optional'
							: 'Required'}</legend
					>
					{#if need.matchHint}<p class="text-sm text-m-dim">
							Suggested service: {need.matchHint}
						</p>{/if}
					{#if need.secret}<p class="text-sm text-m-dim">
							Requests stored secret: {need.secret}
						</p>{/if}
					<label class="grid gap-1 text-sm"
						>Service and network
						<select
							name={`${need.key}_target`}
							required={!need.optional}
							class="min-h-11 w-full min-w-0 rounded-lg border border-m-edge bg-m-screen px-3 text-base"
						>
							<option value="">{need.optional ? 'Leave unbound' : 'Choose service'}</option>
							{#each data.targets as target (target.id)}
								{#each target.networks as network (network.id)}<option
										value={`${target.id}:${network.id}`}>{target.name} · {network.name}</option
									>{/each}
							{/each}
						</select>
					</label>
					<label class="grid gap-1 text-sm"
						>Internal port
						<input
							name={`${need.key}_port`}
							type="number"
							min="1"
							max="65535"
							inputmode="numeric"
							required={!need.optional}
							class="min-h-11 min-w-0 rounded-lg border border-m-edge bg-m-screen px-3 text-base"
						/>
					</label>
				</fieldset>
			{/each}
			<button
				type="submit"
				disabled={Boolean(busy)}
				class="min-h-11 w-full rounded-xl bg-m-frost px-4 font-semibold text-m-on-frost disabled:opacity-60"
				>{busy ? 'Installing…' : 'Install stopped'}</button
			>
		</form>
	</div>
{:else}
	<section class="mx-4 rounded-[14px] bg-m-surface px-5 py-6 text-center">
		<Store size={28} class="mx-auto mb-3 text-m-frost" />
		{#if data.state === 'disconnected'}
			<h1 class="text-xl font-semibold">Connect Marketplace</h1>
			<p class="mt-2 text-m-dim">
				Set up the GitLab source in Artifacts → Marketplace in the desktop layout. The same
				connection works here.
			</p>
			<a
				href={resolve('/interface?use=desktop')}
				class="mt-3 grid min-h-11 place-items-center font-semibold text-m-frost"
				>Switch to desktop layout</a
			>
		{:else if data.state === 'unavailable'}
			<h1 class="text-xl font-semibold">Marketplace is unavailable</h1>
			<p class="mt-2 text-m-dim">Check the source connection or try rescanning.</p>
			<a
				href={resolve('/mobile/artifacts/marketplace?rescan=1')}
				data-sveltekit-preload-data="false"
				class="mt-3 grid min-h-11 place-items-center font-semibold text-m-frost">Rescan</a
			>
		{:else}
			<h1 class="text-xl font-semibold">Install review expired</h1>
			<a href={store} class="mt-3 grid min-h-11 place-items-center font-semibold text-m-frost"
				>Back to Marketplace</a
			>
		{/if}
	</section>
{/if}
