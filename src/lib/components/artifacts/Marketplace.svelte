<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { fade, fly } from 'svelte/transition';
	import type { SubmitFunction } from '@sveltejs/kit';
	import {
		Check,
		Download,
		ExternalLink,
		GitFork,
		Globe,
		FileCode2,
		LogIn,
		LogOut,
		RefreshCw,
		Settings,
		Store,
		X
	} from 'lucide-svelte';
	import { btn, iconBtn, input, label, primary } from '$lib/artifactUi';
	import {
		lineage,
		OAUTH_NOTICE,
		remixSlug,
		variantDepth,
		type MarketplaceFamilyView,
		type MarketplaceLink,
		heldVersion,
		type LibraryCopyView,
		type MarketplaceListingView,
		type MarketplaceStatusView
	} from '$lib/artifactMarketplace';

	interface Props {
		listing: {
			families: MarketplaceFamilyView[];
			scanned: number;
			skipped: number;
			checked: string;
			error?: string;
		} | null;
		market: MarketplaceStatusView;
		apps: (LibraryCopyView & { origin?: MarketplaceLink; marketplace?: MarketplaceLink })[];
		query: string;
		pending: boolean;
		submit: SubmitFunction;
		message?: string;
	}

	let { listing, market, apps, query, pending, submit, message }: Props = $props();
	const library = resolve('/apps/devharbour/artifacts');
	// Resolved library links, built like the card links of the library page.
	const links = {
		rescan: `${library}?view=marketplace&rescan=1`,
		app: (item?: { id: string; kind?: 'page' }) =>
			`${library}?${item?.kind === 'page' ? 'page' : 'app'}=${item?.id ?? ''}`
	};
	let sourceDialog = $state<HTMLDialogElement>();
	/** Return the source dialog fields of a saved source, or the defaults. */
	const fieldsOf = (saved = market.source) => ({
		host: saved?.host ?? 'gitlab.com',
		browseRoot: saved?.browseRoot ?? '',
		publishTo: saved?.publishTo ?? '',
		topic: saved?.topic ?? 'devharbour-artifact',
		oauthClientId: saved?.oauthClientId ?? ''
	});
	// Typed values stay in state, so a failed save or connect keeps them. A newly saved source
	// replaces them. The host also drives the link to the GitLab application settings.
	let fields = $state(untrack(() => fieldsOf()));
	$effect(() => {
		const saved = fieldsOf(market.source);
		untrack(() => (fields = saved));
	});
	const oauth = $derived(market.auth?.method === 'oauth' ? market.auth : undefined);
	const notice = $derived(OAUTH_NOTICE[page.url.searchParams.get('gitlab') ?? '']);

	/**
	 * Submit the source form and close the dialog once the server accepts it. Connect returns the
	 * GitLab authorization URL; the browser then leaves DevHarbour for GitLab.
	 */
	const saveSource: SubmitFunction = (input) => {
		const after = submit(input);
		return async (options) => {
			const data = options.result.type === 'success' ? options.result.data : undefined;
			if (typeof data?.authorize === 'string' && data.authorize.startsWith('https://')) {
				window.location.assign(data.authorize);
				return;
			}
			if (options.result.type === 'redirect') sourceDialog?.close();
			if (typeof after === 'function') await after(options);
			else await options.update();
		};
	};
	let open = $state<{ family: number; variant: number } | null>(null);

	const families = $derived.by(() => {
		const needle = query.trim().toLowerCase();
		return (listing?.families ?? []).filter((family) =>
			family.variants.some((variant) =>
				`${family.name} ${variant.description ?? ''} ${variant.owner} ${variant.path}`
					.toLowerCase()
					.includes(needle)
			)
		);
	});
	const family = $derived(listing?.families.find((item) => item.id === open?.family));
	const variant = $derived(family?.variants.find((item) => item.projectId === open?.variant));
	const ordered = $derived(family ? lineage(family) : []);
	const publishTo = $derived(market.source?.publishTo ?? '');
	let forkProject = $state<number>();
	let forkCommit = $state('');
	let forkTag = $state('');
	let forkName = $state('');
	let forkPath = $state('');
	let forkNamespace = $state('');

	/** Start a fork with an editable name, path and destination. */
	function openFork(item: MarketplaceListingView) {
		forkName = `${item.name.slice(0, 73)} (fork)`;
		const base =
			`${(item.path.split('/').at(-1) ?? 'artifact').replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 50)}-fork`.toLowerCase();
		const taken = (listing?.families ?? [])
			.flatMap((family) => family.variants)
			.filter((entry) => entry.path.startsWith(`${publishTo}/`))
			.map((entry) => entry.path.split('/').at(-1) ?? '');
		forkPath = remixSlug(base, taken);
		forkNamespace = publishTo;
		forkCommit = item.commit;
		forkTag = item.tag;
		forkProject = item.projectId;
	}

	/** Return the library app that is this listing, installed or published by this operator. */
	function localApp(projectId: number) {
		return apps.find((app) => (app.marketplace?.projectId ?? app.origin?.projectId) === projectId);
	}

	/** Return the listed versions, newest first. An older cache lists only the newest. */
	const versionsOf = (item: MarketplaceListingView) =>
		item.versions?.length
			? item.versions
			: [{ tag: item.tag, commit: item.commit, updated: item.updated }];

	/** Return the Library copy that holds one version of a listing, if any. */
	const copyOf = (projectId: number, tag: string) =>
		apps.find((app) => heldVersion(app, projectId) === tag);

	/** Return true when the operator's own namespace holds the listing. */
	const mine = (item: MarketplaceListingView) => item.path.startsWith(`${publishTo}/`);

	/** Format an ISO date as a short local date. */
	const day = (value: string) =>
		value ? new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
</script>

<div
	class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[#d8dee9] px-4 py-2 text-xs dark:border-[#434c5e]"
>
	{#if market.source}
		<span class="font-mono">{market.source.host}/{market.source.browseRoot}</span>
		<span class="opacity-70">topic <code class="font-mono">{market.source.topic}</code></span>
		{#if oauth}<span class="opacity-70">signed in as <b>@{oauth.account}</b></span>{/if}
		{#if listing && !listing.error}<span class="tabular-nums opacity-70"
				>{listing.families.length} artifacts from {listing.scanned} projects{listing.skipped
					? `, ${listing.skipped} without a valid manifest at a version tag`
					: ''}</span
			>{/if}
	{:else}
		<span class="opacity-70">No marketplace source yet.</span>
	{/if}
	<span class="flex-1"></span>
	{#if market.source && market.hasToken}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the library path comes from resolve() -->
		<a class="{btn} h-7 text-xs" href={links.rescan} data-sveltekit-preload-data="off"
			><RefreshCw size={13} /> Rescan</a
		>
	{/if}
	<button type="button" class="{btn} h-7 text-xs" onclick={() => sourceDialog?.showModal()}
		><Settings size={13} /> Source</button
	>
</div>
{#if message}<p role="alert" class="border-b border-[#bf616a]/40 bg-[#bf616a]/10 px-4 py-2 text-sm">
		{message}
	</p>{:else if notice}<p
		role={notice.ok ? 'status' : 'alert'}
		class="border-b px-4 py-2 text-sm {notice.ok
			? 'border-[#a3be8c]/40 bg-[#a3be8c]/15'
			: 'border-[#bf616a]/40 bg-[#bf616a]/10'}"
	>
		{notice.text}{#if notice.ok && oauth}
			Signed in as <b>@{oauth.account}</b>.{/if}
	</p>{/if}

<div class="relative min-h-0 flex-1 overflow-auto p-4">
	{#if !market.source || !market.hasToken}
		{@render empty(
			'Connect a marketplace',
			'DevHarbour lists published versions from GitLab projects with the artifact topic. Backing up or saving a version does not list it.'
		)}
	{:else if listing?.error}
		{@render empty('Could not read the marketplace', listing.error)}
	{:else if !families.length}
		{@render empty(
			query ? 'No artifacts match your search.' : 'Nothing published yet',
			query
				? 'Search covers names, descriptions and owners.'
				: 'Publish a web app from its library card.'
		)}
	{:else}
		<ul class="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-5">
			{#each families as item (item.id)}
				{@const original = item.variants[0]}
				<li>
					<button
						type="button"
						class="group block w-full overflow-hidden rounded-xl border border-[#d8dee9] bg-white text-left shadow-[0_1px_2px_rgb(46_52_64/0.06)] transition hover:-translate-y-0.5 hover:border-[#81a1c1] hover:shadow-[0_8px_24px_-8px_rgb(46_52_64/0.25)] focus-visible:ring-2 focus-visible:ring-[#5e81ac] focus-visible:outline-none dark:border-[#434c5e] dark:bg-[#3b4252]"
						onclick={() => (open = { family: item.id, variant: original.projectId })}
					>
						<img
							src={resolve('/api/artifacts/marketplace/[project]/preview', {
								project: String(original.projectId)
							})}
							alt={`Preview of ${item.name}`}
							loading="lazy"
							class="aspect-[16/10] w-full object-cover"
						/>
						<div class="flex items-center gap-2 px-3 pt-3">
							{#if original.kind === 'page'}<FileCode2
									size={14}
									class="shrink-0 opacity-60"
								/>{:else}<Globe size={14} class="shrink-0 opacity-60" />{/if}
							<h3 class="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</h3>
							{#if item.variants.some(mine)}<span
									class="rounded bg-[#5e81ac]/15 px-1.5 py-0.5 text-xs font-medium text-[#5e81ac] dark:text-[#88c0d0]"
									>Yours</span
								>
							{:else if item.variants.some((entry) => localApp(entry.projectId))}<span
									class="inline-flex items-center gap-1 rounded bg-[#a3be8c]/20 px-1.5 py-0.5 text-xs font-medium"
									><Check size={11} /> Installed</span
								>{/if}
						</div>
						<p class="line-clamp-2 h-8 px-3 pt-1 text-xs leading-4 opacity-80">
							{original.description ?? 'No description.'}
						</p>
						<div
							class="mt-3 flex items-center gap-2 border-t border-[#d8dee9] px-3 py-2 text-xs dark:border-[#434c5e]"
						>
							<span class="min-w-0 flex-1 truncate"
								>{original.owner} <span class="font-mono opacity-70">· {original.tag}</span></span
							>
							{#if item.variants.length > 1}<span class="inline-flex items-center gap-1 opacity-80"
									><GitFork size={12} /> {item.variants.length} variants</span
								>{/if}
						</div>
					</button>
				</li>
			{/each}
		</ul>
	{/if}

	{#if family && variant}
		<button
			type="button"
			transition:fade={{ duration: 180 }}
			class="fixed inset-x-0 top-14 bottom-0 z-10 cursor-default bg-[#2e3440]/55"
			aria-label="Close details"
			onclick={() => (open = null)}
		></button>
		<aside
			transition:fly={{ x: 40, duration: 220 }}
			class="fixed top-14 right-0 bottom-0 z-20 flex w-[34rem] max-w-full flex-col border-l border-[#d8dee9] bg-[#eceff4] shadow-[-12px_0_32px_-16px_rgb(46_52_64/0.35)] dark:border-[#434c5e] dark:bg-[#2e3440]"
			aria-label={`${family.name} details`}
		>
			<div
				class="flex h-12 shrink-0 items-center gap-2 border-b border-[#d8dee9] pr-2 pl-4 dark:border-[#434c5e]"
			>
				<Store size={16} class="opacity-70" />
				<h3 class="min-w-0 flex-1 truncate text-sm font-semibold">{family.name}</h3>
				<button type="button" class={iconBtn} aria-label="Close" onclick={() => (open = null)}
					><X size={16} /></button
				>
			</div>
			<div class="min-h-0 flex-1 space-y-5 overflow-auto p-4">
				<img
					src={resolve('/api/artifacts/marketplace/[project]/preview', {
						project: String(variant.projectId)
					})}
					alt={`Preview of ${variant.name}`}
					class="aspect-[16/10] w-full rounded-lg object-cover"
				/>
				{#if ordered.length > 1}
					<section aria-label="Variants">
						<h4 class="mb-2 text-xs font-semibold tracking-wide uppercase opacity-60">Variants</h4>
						<ol class="space-y-1">
							{#each ordered as entry (entry.projectId)}
								{@const depth = variantDepth(family, entry)}
								<li>
									<button
										type="button"
										class="flex w-full items-center gap-2.5 rounded-lg py-2 pr-2 text-left transition hover:bg-[#e5e9f0] aria-pressed:bg-white aria-pressed:ring-1 aria-pressed:ring-[#5e81ac]/50 dark:hover:bg-[#3b4252] dark:aria-pressed:bg-[#3b4252]"
										style:padding-left={`${8 + depth * 20}px`}
										aria-pressed={entry.projectId === variant.projectId}
										onclick={() => (open = { family: family.id, variant: entry.projectId })}
									>
										{#if depth}<GitFork size={13} class="shrink-0 opacity-60" />{:else}<span
												class="size-2.5 shrink-0 rounded-full bg-[#5e81ac]"
											></span>{/if}
										<span class="min-w-0 flex-1">
											<span class="block truncate text-sm font-medium"
												>{depth ? entry.owner : `Original · ${entry.owner}`}</span
											>
											<span class="block truncate font-mono text-xs opacity-60">{entry.path}</span>
										</span>
										<span
											class="shrink-0 rounded bg-[#d8dee9] px-1.5 font-mono text-xs dark:bg-[#434c5e]"
											>{entry.tag}</span
										>
									</button>
								</li>
							{/each}
						</ol>
					</section>
				{/if}
				<p class="text-sm leading-relaxed">{variant.description ?? 'No description.'}</p>
				<section>
					<h4 class="mb-1.5 text-xs font-semibold tracking-wide uppercase opacity-60">Needs</h4>
					{#if variant.needs.length}
						<ul class="flex flex-wrap gap-1.5">
							{#each variant.needs as need (need.key)}
								<li
									class="rounded-md border border-[#d8dee9] px-1.5 py-0.5 font-mono text-xs dark:border-[#4c566a]"
								>
									{need.protocol}
									{need.key}{need.access === 'read-write' ? ' rw' : ''}{need.optional
										? ' optional'
										: ''}
								</li>
							{/each}
						</ul>
					{:else}<p class="text-sm opacity-70">None.</p>{/if}
				</section>
				<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
					<dt class="opacity-60">Owner</dt>
					<dd>{variant.owner}</dd>
					<dt class="opacity-60">Repository</dt>
					<dd class="truncate font-mono">{variant.path}</dd>
				</dl>
				<section aria-labelledby="marketplace-versions">
					<h3
						id="marketplace-versions"
						class="mb-2 text-xs font-semibold tracking-wide uppercase opacity-70"
					>
						Versions
					</h3>
					<ul
						class="divide-y divide-[#d8dee9] rounded-md border border-[#d8dee9] dark:divide-[#434c5e] dark:border-[#434c5e]"
					>
						{#each versionsOf(variant) as version, index (version.tag)}
							{@const copy = copyOf(variant.projectId, version.tag)}
							<li class="flex items-center gap-3 px-3 py-2 text-xs">
								<span class="w-10 font-mono text-sm font-semibold">{version.tag}</span>
								<span class="min-w-0 flex-1 truncate opacity-70"
									><span class="font-mono">{version.commit.slice(0, 8)}</span>{version.updated
										? ` · ${day(version.updated)}`
										: ''}</span
								>
								{#if index === 0}<span
										class="rounded bg-[#5e81ac]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#3b5f83] dark:text-[#88c0d0]"
										>Latest</span
									>{/if}
								{#if copy}
									<!-- eslint-disable svelte/no-navigation-without-resolve -- the library path comes from resolve() -->
									<a
										class="inline-flex w-24 items-center justify-center gap-1 rounded-md px-2 py-1 text-[#4f7a43] hover:bg-[#a3be8c]/15 dark:text-[#a3be8c]"
										href={links.app(copy)}
										aria-label={`Open ${version.tag} in the Library`}
										><Check size={13} /> In Library</a
									>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								{:else}
									<form method="POST" action="?/marketplaceInstall" use:enhance={submit}>
										<input type="hidden" name="project" value={variant.projectId} />
										<input type="hidden" name="tag" value={version.tag} />
										<button
											class="inline-flex w-24 items-center justify-center gap-1 rounded-md border border-[#d8dee9] px-2 py-1 hover:bg-[#e5e9f0] active:scale-[0.98] disabled:opacity-50 dark:border-[#4c566a] dark:hover:bg-[#3b4252]"
											disabled={pending}
											aria-label={`Install ${version.tag}`}><Download size={13} /> Install</button
										>
									</form>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			</div>
			{#if forkProject === variant.projectId}
				<form
					method="POST"
					action="?/marketplaceFork"
					use:enhance={submit}
					class="min-h-0 space-y-3 overflow-auto border-t border-[#d8dee9] p-4 dark:border-[#434c5e]"
				>
					<input type="hidden" name="project" value={variant.projectId} />
					<input type="hidden" name="commit" value={forkCommit} />
					<p class="text-sm">
						Fork {variant.name} at <b>{forkTag}</b> into a new GitLab project. The original is unchanged.
					</p>
					{#if message}<p role="alert" class="text-sm text-[#bf616a]">{message}</p>{/if}
					<label class={label}
						>Fork name<input
							class={input}
							name="name"
							bind:value={forkName}
							maxlength="80"
							required
						/></label
					>
					<label class={label}
						>GitLab namespace<input
							class={input}
							name="namespace"
							bind:value={forkNamespace}
							required
						/></label
					>
					<label class={label}
						>Project path<input class={input} name="slug" bind:value={forkPath} required /></label
					>
					<div class="flex flex-wrap gap-2">
						<button class={primary} disabled={pending}
							><GitFork size={14} /> {pending ? 'Forking…' : 'Create fork'}</button
						>
						<button
							type="button"
							class={btn}
							disabled={pending}
							onclick={() => (forkProject = undefined)}>Cancel</button
						>
					</div>
				</form>
			{/if}
			<div
				class="flex shrink-0 flex-wrap items-center gap-2 border-t border-[#d8dee9] p-3 dark:border-[#434c5e]"
			>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external GitLab page -->
				<a class={btn} href={variant.webUrl} target="_blank" rel="noopener noreferrer"
					><ExternalLink size={14} /> GitLab</a
				>
				<span class="flex-1"></span>
				<button type="button" class={btn} disabled={pending} onclick={() => openFork(variant!)}
					><GitFork size={14} /> Fork</button
				>
				{#each [versionsOf(variant)[0]] as latest (latest.tag)}
					{@const latestCopy = copyOf(variant.projectId, latest.tag)}
					{#if latestCopy}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the library path comes from resolve() -->
						<a class={primary} href={links.app(latestCopy)}><Check size={14} /> Open {latest.tag}</a
						>
					{:else}
						<form method="POST" action="?/marketplaceInstall" use:enhance={submit}>
							<input type="hidden" name="project" value={variant.projectId} />
							<input type="hidden" name="tag" value={latest.tag} />
							<button class={primary} disabled={pending}
								><Download size={14} /> Install {latest.tag}</button
							>
						</form>
					{/if}
				{/each}
			</div>
		</aside>
	{/if}
</div>

{#snippet empty(title: string, text: string)}
	<div class="grid h-full place-content-center justify-items-center gap-3 text-center">
		<span
			class="grid size-12 place-items-center rounded-xl bg-[#e5e9f0] dark:bg-[#3b4252]"
			aria-hidden="true"><Store size={22} /></span
		>
		<p class="font-medium">{title}</p>
		<p class="max-w-sm text-sm opacity-70">{text}</p>
		{#if !market.source || !market.hasToken}
			<button type="button" class={primary} onclick={() => sourceDialog?.showModal()}
				><Settings size={16} /> Set up the source</button
			>
		{/if}
	</div>
{/snippet}

<dialog
	bind:this={sourceDialog}
	aria-labelledby="marketplace-source-title"
	class="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl border border-[#d8dee9] bg-[#eceff4] p-0 text-[#2e3440] shadow-2xl backdrop:bg-[#2e3440]/40 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]"
>
	<div
		class="flex items-center justify-between border-b border-[#d8dee9] py-2 pr-2 pl-4 dark:border-[#434c5e]"
	>
		<h2 id="marketplace-source-title" class="text-sm font-semibold">Marketplace source</h2>
		<form method="dialog"><button class={iconBtn} aria-label="Close"><X size={16} /></button></form>
	</div>
	<form method="POST" action="?/marketplaceSource" use:enhance={saveSource} class="space-y-3 p-4">
		{#if message}<p role="alert" class="rounded-md bg-[#bf616a]/10 px-2 py-1.5 text-sm">
				{message}
			</p>{/if}
		<p class="text-xs opacity-75">
			DevHarbour lists projects below <b>Browse from</b> that have the artifact topic and a matching
			<code>vN</code>
			and <code>marketplace/vN</code> tag. It backs up artifacts and creates forks in
			<b>Publish to</b>.
		</p>
		<label class={label}
			>GitLab host<input name="host" class={input} bind:value={fields.host} required /></label
		>
		<label class={label}
			>Browse from<input
				name="browseRoot"
				class="{input} font-mono"
				bind:value={fields.browseRoot}
				placeholder="TernDev/sandbox"
				required
			/></label
		>
		<label class={label}
			>Publish to<input
				name="publishTo"
				class="{input} font-mono"
				bind:value={fields.publishTo}
				placeholder="TernDev/sandbox/your-name"
				required
			/></label
		>
		<label class={label}
			>Artifact topic<input
				name="topic"
				class="{input} font-mono"
				bind:value={fields.topic}
			/></label
		>
		<fieldset class="space-y-2 rounded-lg border border-[#d8dee9] p-3 dark:border-[#434c5e]">
			<legend class="px-1 text-xs font-semibold">GitLab sign-in</legend>
			{#if oauth}
				<input type="hidden" name="oauthClientId" value={market.source?.oauthClientId ?? ''} />
				<div class="flex items-center justify-between gap-2">
					<p class="flex items-center gap-1.5 text-sm">
						<Check size={14} class="text-[#a3be8c]" /> Connected as <b>@{oauth.account}</b>
					</p>
					<button
						class="{btn} h-7 text-xs"
						formaction="?/marketplaceDisconnect"
						formnovalidate
						disabled={pending}><LogOut size={13} /> Disconnect</button
					>
				</div>
			{:else}
				<label class={label}
					>OAuth application ID<input
						name="oauthClientId"
						class="{input} font-mono"
						autocomplete="off"
						bind:value={fields.oauthClientId}
					/></label
				>
				<details class="text-xs" open={!market.source?.oauthClientId}>
					<summary class="cursor-pointer opacity-80">Create the application in GitLab once</summary>
					<ol class="mt-1.5 list-decimal space-y-1 pl-5 opacity-80">
						<li>
							Open
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external GitLab page -->
							<a
								class="underline"
								href="https://{fields.host.trim() || 'gitlab.com'}/-/user_settings/applications"
								target="_blank"
								rel="noreferrer">Applications</a
							> in your GitLab user settings and add a new application.
						</li>
						<li>
							Set the redirect URI to <code class="font-mono break-all select-all"
								>{market.callback}</code
							>.
						</li>
						<li>Clear <b>Confidential</b>. Select the <code>api</code> scope.</li>
						<li>Save the application and paste its application ID above.</li>
					</ol>
				</details>
				<button
					class="{primary} w-full justify-center"
					formaction="?/marketplaceConnect"
					disabled={pending}><LogIn size={14} /> Connect to GitLab</button
				>
			{/if}
		</fieldset>
		<details class="text-xs" open={market.auth?.method === 'token'}>
			<summary class="cursor-pointer opacity-80">Use an access token instead</summary>
			<label class="{label} mt-2"
				>Access token<input
					name="token"
					type="password"
					autocomplete="off"
					class={input}
					placeholder={market.auth?.method === 'token' || (oauth && market.hasToken)
						? 'Saved. Leave empty to keep it.'
						: 'Personal access token with api scope'}
				/></label
			>
			<p class="mt-1 opacity-70">
				For GitLab instances without an OAuth application. A GitLab sign-in replaces it.
			</p>
		</details>
		<p class="text-xs opacity-70">
			Sign-in tokens stay on this install. DevHarbour sends them only to this host, for the API and
			for Git over HTTPS.
		</p>
		<div class="flex justify-end gap-2 pt-1">
			<button type="button" class={btn} onclick={() => sourceDialog?.close()}>Cancel</button>
			<button class={primary} disabled={pending}>Save and scan</button>
		</div>
	</form>
</dialog>
