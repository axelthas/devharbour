<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import BrainAccessDialog from '$lib/components/BrainAccessDialog.svelte';
	import { useBrainAccess } from '$lib/brainAccess.svelte';
	import { ArrowLeft, FileCode2, Globe, Layers, Search } from 'lucide-svelte';
	import { withArtifactCsp } from '$lib/agentArtifactPreview';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let pending = $state(false);
	const access = useBrainAccess();
	let grantOpen = $state(false);
	const draft = $derived(page.url.searchParams.get('draft') === '1');
	const button =
		'rounded-lg border border-[#81a1c1]/50 px-3 py-2 text-sm font-medium hover:bg-[#88c0d0]/15 disabled:opacity-50';
	const input = 'min-w-0 rounded-lg border border-[#81a1c1]/50 bg-transparent px-3 py-2 text-sm';
	let query = $state('');
	const visible = $derived(
		data.pages.filter(({ name, session }) =>
			`${name} ${session ?? ''}`.toLowerCase().includes(query.trim().toLowerCase())
		)
	);

	const visibleApps = $derived(
		data.apps.filter(({ name, source }) =>
			`${name} ${source?.remote ?? ''}`.toLowerCase().includes(query.trim().toLowerCase())
		)
	);

	/** Prevent sending a second action while this one is pending. */
	const submit: Parameters<typeof enhance>[1] = () => {
		pending = true;
		return async ({ update }) => {
			try {
				await update({ reset: false });
			} finally {
				pending = false;
			}
		};
	};

	/** Build a link to a Page or one version of it. */
	function queryFor(id: string, version?: string) {
		return `?${new URLSearchParams({ page: id, ...(version ? { version } : {}) })}`;
	}
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- query links append search parameters to resolved paths -->
{#if form?.message}
	<p role="alert" class="border-b border-[#bf616a]/35 bg-[#bf616a]/10 px-4 py-3 text-sm">
		{form.message}
	</p>
{/if}
{#if data.app}
	{@const app = data.app}
	<section class="flex h-full min-h-0 flex-col" aria-label="Web app">
		<header class="flex flex-wrap items-center gap-3 border-b border-[#81a1c1]/30 p-3">
			<a
				href={resolve('/apps/devharbour/artifacts')}
				class="flex items-center gap-1 rounded px-2 py-1 hover:bg-[#88c0d0]/15"
				><ArrowLeft size={16} /> Library</a
			>
			<Globe size={18} />
			<h2 class="min-w-0 flex-1 truncate font-semibold">{app.name}</h2>
			<span class="font-mono text-xs opacity-75" title={app.commit}>{app.commit.slice(0, 8)}</span>
			<form
				method="POST"
				action={`?/${app.started ? 'stop' : 'start'}&app=${app.id}`}
				use:enhance={submit}
			>
				<input type="hidden" name="id" value={app.id} />
				<button class={button} disabled={pending}
					>{pending ? 'Working…' : app.started ? 'Stop' : 'Start'}</button
				>
			</form>
			{#if app.manifest.needs.length}
				<form method="POST" action={`?/connections&app=${app.id}`} use:enhance={submit}>
					<input type="hidden" name="id" value={app.id} /><button class={button} disabled={pending}
						>Connections</button
					>
				</form>
			{/if}
		</header>
		<nav
			class="flex flex-wrap items-center gap-3 border-b border-[#81a1c1]/30 px-4 py-2"
			aria-label="App preview"
		>
			<a
				class="rounded px-2 py-1 text-sm hover:bg-[#88c0d0]/15"
				aria-current={!draft ? 'page' : undefined}
				href={`${resolve('/apps/devharbour/artifacts')}?app=${app.id}`}>Published</a
			>
			<a
				class="rounded px-2 py-1 text-sm hover:bg-[#88c0d0]/15"
				aria-current={draft ? 'page' : undefined}
				href={`${resolve('/apps/devharbour/artifacts')}?app=${app.id}&draft=1`}>Draft</a
			>
			{#if draft}
				<form
					method="POST"
					action={`?/${app.draft?.active ? 'pause' : 'edit'}&app=${app.id}&draft=1`}
					use:enhance={submit}
				>
					<input type="hidden" name="id" value={app.id} />
					<button class={button} disabled={pending}
						>{app.draft?.active ? 'Pause draft' : 'Start draft'}</button
					>
				</form>
				{#if app.draft?.id && access}
					<button type="button" class={button} onclick={() => (grantOpen = true)}
						>Review Agent access</button
					>
					{#if grantOpen}<BrainAccessDialog
							{access}
							container={{ id: app.draft.id, projectName: app.draft.name }}
							grant={access.grantFor(app.draft.id)}
							onClose={() => (grantOpen = false)}
						/>{/if}
				{/if}
				{#if app.draft?.active}
					<form method="POST" action={`?/save&app=${app.id}&draft=1`} use:enhance={submit}>
						<input type="hidden" name="id" value={app.id} /><button
							class={button}
							disabled={pending}>Save draft</button
						>
					</form>
				{/if}
				{#if app.draft?.saved && app.draft.saved !== app.commit}
					<form method="POST" action={`?/publish&app=${app.id}&draft=1`} use:enhance={submit}>
						<input type="hidden" name="id" value={app.id} /><button
							class={button}
							disabled={pending}>Review publish</button
						>
					</form>
				{/if}
			{/if}
		</nav>
		<details class="shrink-0 border-b border-[#81a1c1]/30 px-4 py-2">
			<summary class="cursor-pointer text-sm font-medium">Git and versions</summary>
			<div class="flex flex-wrap gap-5 py-3">
				<form
					method="POST"
					action={`?/share&app=${app.id}`}
					use:enhance={submit}
					class="flex flex-wrap items-end gap-2"
				>
					<input type="hidden" name="id" value={app.id} />
					<label class="grid gap-1 text-sm"
						>Share to Git<input
							name="remote"
							class={input}
							value={app.share?.remote ?? ''}
							placeholder="git@gitlab.example:team/app.git"
							required
						/></label
					>
					<label class="grid gap-1 text-sm"
						>Tag<input
							name="tag"
							class={input}
							placeholder="v1"
							pattern={'v[1-9][0-9]{0,8}'}
							required
						/></label
					>
					<button class={button} disabled={pending}>Push selected revision</button>
				</form>
				{#if app.source}
					<form
						method="POST"
						action={`?/update&app=${app.id}`}
						use:enhance={submit}
						class="flex flex-wrap items-end gap-2"
					>
						<input type="hidden" name="id" value={app.id} />
						<label class="grid gap-1 text-sm"
							>Check source ref<input
								name="ref"
								class={input}
								value={app.source.ref}
								required
							/></label
						>
						<button class={button} disabled={pending}>Check for updates</button>
					</form>
				{/if}
				{#if app.versions.length}
					<form
						method="POST"
						action={`?/update&app=${app.id}`}
						use:enhance={submit}
						class="flex flex-wrap items-end gap-2"
					>
						<input type="hidden" name="id" value={app.id} />
						<input type="hidden" name="rollback" value="1" />
						<label class="grid gap-1 text-sm"
							>Earlier revision<select name="ref" class={input}
								>{#each app.versions as commit (commit)}<option value={commit}
										>{commit.slice(0, 12)}</option
									>{/each}</select
							></label
						>
						<button class={button} disabled={pending}>Review rollback</button>
					</form>
				{/if}
			</div>
			{#if app.share}<p class="pb-2 text-sm break-all">
					Shared at <code>{app.share.remote}</code>, tag <code>{app.share.tag}</code>.
				</p>{/if}
		</details>
		{#if draft}
			{#if app.draft?.active}
				<div class="border-b border-[#81a1c1]/30 px-4 py-2 text-xs">
					Networkless draft · target <code>{app.draft.name}</code> · edit in <code>/app</code>{app
						.draft.saved
						? ` · saved ${app.draft.saved.slice(0, 8)}`
						: ''}
				</div>
				<iframe
					class="min-h-0 w-full flex-1 border-0 bg-white"
					title={`Draft: ${app.name}`}
					src={`${resolve('/api/artifacts/[id]/frame', { id: app.id })}?draft=1`}
				></iframe>
			{:else}
				<div class="grid flex-1 place-content-center justify-items-center gap-3 p-8 text-center">
					<Globe size={26} />
					<p class="font-medium">Draft paused</p>
					<p class="text-sm opacity-75">
						Start a separate networkless preview. The published version will not change.
					</p>
				</div>
			{/if}
		{:else if app.started}
			<iframe
				class="min-h-0 w-full flex-1 border-0 bg-white"
				title={app.name}
				src={resolve('/api/artifacts/[id]/frame', { id: app.id })}
			></iframe>
		{:else}
			<div class="grid flex-1 place-content-center justify-items-center gap-3 p-8 text-center">
				<Globe size={26} />
				<p class="font-medium">Web app stopped</p>
				<p class="text-sm opacity-75">
					Start builds the selected revision offline and opens it on its own origin.
				</p>
			</div>
		{/if}
	</section>
{:else if data.review}
	{@const item = data.review}
	<section class="h-full overflow-auto p-6" aria-label="Review Git install">
		<div class="mx-auto max-w-3xl space-y-4">
			<a
				href={resolve('/apps/devharbour/artifacts')}
				class="inline-flex items-center gap-1 text-sm underline"><ArrowLeft size={16} /> Library</a
			>
			<h2 class="text-2xl font-semibold">
				{item.change
					? item.change.rebind
						? 'Change connections for'
						: item.change.publish
							? 'Publish'
							: item.change.rollback
								? 'Roll back'
								: 'Update'
					: 'Install'}
				{item.name}
			</h2>
			<p class="text-sm break-all opacity-80">{item.source?.remote} · {item.source?.ref}</p>
			<p class="font-mono text-xs" title={item.commit}>
				Reviewed revision: {item.commit.slice(0, 12)}
			</p>
			{#if item.manifest.needs.length && (!item.change || item.change.requiresBindings)}
				<p class="rounded-lg border border-[#d08770]/50 p-3 text-sm">
					A runner can reach other peers on the selected network, not just the service you choose.
					Use test networks and read-only credentials where possible.
				</p>
			{/if}
			<form
				method="POST"
				action={`?/install&review=${item.id}`}
				use:enhance={submit}
				class="space-y-4"
			>
				<input type="hidden" name="id" value={item.id} />
				{#each item.change && !item.change.requiresBindings ? [] : item.manifest.needs as need (need.key)}
					<fieldset class="space-y-3 rounded-lg border border-[#81a1c1]/45 px-4 pb-4">
						<legend class="px-1 font-semibold"
							>{need.key} · {need.protocol} · {need.access}{need.optional
								? ' · Optional'
								: ' · Required'}</legend
						>
						{#if need.matchHint}<p class="text-sm opacity-75">
								Suggested service: {need.matchHint}
							</p>{/if}
						{#if need.secret}<p class="text-sm font-medium">Requests secret: {need.secret}</p>{/if}
						<div class="flex flex-wrap gap-3">
							<label class="grid gap-1 text-sm"
								>Service and network
								<select class={input} name={`${need.key}_target`} required={!need.optional}>
									<option value="">{need.optional ? 'Leave unbound' : 'Choose service'}</option>
									{#each data.targets as target (target.id)}
										{#each target.networks as network (network.id)}
											<option value={`${target.id}:${network.id}`}
												>{target.name} · {network.name}</option
											>
										{/each}
									{/each}
								</select>
							</label>
							<label class="grid gap-1 text-sm"
								>Internal port<input
									class={input}
									name={`${need.key}_port`}
									inputmode="numeric"
									type="number"
									min="1"
									max="65535"
									required={!need.optional}
								/></label
							>
						</div>
					</fieldset>
				{:else}
					<p class="text-sm opacity-75">
						{item.change && !item.change.requiresBindings
							? 'The service requirements are unchanged. Current approved bindings will be reused.'
							: 'This app does not request any sibling services.'}
					</p>
				{/each}
				<button class={button} disabled={pending}
					>{pending
						? 'Working…'
						: item.change
							? item.change.rebind
								? 'Apply bindings and restart if running'
								: item.change.publish
									? 'Publish saved draft'
									: item.change.rollback
										? 'Apply rollback'
										: 'Apply update'
							: 'Install stopped'}</button
				>
			</form>
		</div>
	</section>
{:else if data.detail}
	{@const detail = data.detail}
	<section class="flex h-full flex-col" aria-label="Page preview">
		<header class="flex flex-wrap items-center gap-3 border-b border-[#81a1c1]/30 p-3">
			<a
				href={resolve('/apps/devharbour/artifacts')}
				class="flex items-center gap-1 rounded px-2 py-1 hover:bg-[#88c0d0]/15"
				><ArrowLeft size={16} /> Library</a
			>
			<h2 class="min-w-0 flex-1 truncate font-semibold">{detail.name}</h2>
			{#if detail.session}<a
					class="rounded px-2 py-1 text-sm hover:bg-[#88c0d0]/15"
					href={`${resolve('/apps/devharbour/agent')}?${new URLSearchParams({ session: detail.session })}`}
					>Continue in Agent</a
				>{/if}
			<details class="relative z-10 text-sm">
				<summary class="cursor-pointer rounded px-2 py-1 hover:bg-[#88c0d0]/15">Versions</summary>
				<ul
					class="absolute right-0 max-h-72 w-max overflow-auto rounded-lg border border-[#81a1c1]/50 bg-[#eceff4] p-1 dark:bg-[#3b4252]"
				>
					{#each detail.versions as version (version.commit)}
						<li>
							<a
								aria-current={version.commit === detail.selected ? 'page' : undefined}
								class="block rounded px-3 py-2 font-mono hover:bg-[#88c0d0]/15 aria-[current=page]:font-bold"
								href={`${resolve('/apps/devharbour/artifacts')}${queryFor(detail.id, version.commit)}`}
								>{version.commit.slice(0, 8)} · {version.date.slice(0, 10)}</a
							>
						</li>
					{/each}
				</ul>
			</details>
		</header>
		<iframe
			class="min-h-0 w-full flex-1 border-0 bg-white"
			title={detail.name}
			sandbox="allow-scripts"
			referrerpolicy="no-referrer"
			srcdoc={withArtifactCsp(detail.html)}
		></iframe>
	</section>
{:else}
	<section class="h-full overflow-auto p-6" aria-label="Artifacts library">
		<div class="mx-auto max-w-6xl">
			<div class="mb-6 flex flex-wrap items-end justify-between gap-4">
				<div>
					<h2 class="text-2xl font-semibold">Library</h2>
					<p class="mt-1 text-sm opacity-75">Web apps and Pages saved across Agent sessions.</p>
				</div>
				<label class="flex items-center gap-2 rounded-lg border border-[#81a1c1]/50 px-3 py-2">
					<Search size={16} /><input
						type="search"
						class="bg-transparent text-sm outline-none"
						placeholder="Search artifacts"
						aria-label="Search artifacts"
						bind:value={query}
					/>
				</label>
			</div>
			<div class="mb-6 flex flex-wrap gap-4 rounded-xl border border-[#81a1c1]/40 p-4">
				<details class="flex-1">
					<summary class="cursor-pointer text-sm font-medium">New web app</summary>
					<form
						method="POST"
						action="?/create"
						use:enhance={submit}
						class="mt-3 flex flex-wrap items-end gap-2"
					>
						<label class="grid gap-1 text-sm"
							>App name<input class={input} name="name" maxlength="80" required /></label
						>
						<button class={button} disabled={pending}>Create from template</button>
					</form>
				</details>
				<details class="flex-1">
					<summary class="cursor-pointer text-sm font-medium">Install from Git</summary>
					<form
						method="POST"
						action="?/prepare"
						use:enhance={submit}
						class="mt-3 flex flex-wrap items-end gap-2"
					>
						<label class="grid gap-1 text-sm"
							>Repository URL<input
								class={input}
								name="remote"
								placeholder="https://gitlab.example/team/app.git"
								required
							/></label
						>
						<label class="grid gap-1 text-sm"
							>Tag, branch or commit<input
								class={input}
								name="ref"
								placeholder="v1"
								required
							/></label
						>
						<button class={button} disabled={pending}>{pending ? 'Checking…' : 'Review'}</button>
					</form>
				</details>
			</div>
			<details class="mb-6 rounded-xl border border-[#81a1c1]/40 p-4">
				<summary class="cursor-pointer text-sm font-medium">App secrets</summary>
				<p class="mt-2 text-sm opacity-75">
					Values stay on this DevHarbour. A name is available only to a published app that requests
					it through an approved binding. Restart a running app after rotating its secret.
				</p>
				<form
					method="POST"
					action="?/secret"
					use:enhance
					class="mt-3 flex flex-wrap items-end gap-2"
					autocomplete="off"
				>
					<label class="grid gap-1 text-sm"
						>Secret name<input
							class={input}
							name="name"
							placeholder="flight_data_reader"
							maxlength="64"
							required
						/></label
					>
					<label class="grid gap-1 text-sm"
						>Secret value<input
							class={input}
							name="secret"
							type="password"
							autocomplete="new-password"
							required
						/></label
					>
					<button class={button}>Save secret</button>
				</form>
			</details>
			{#if page.url.searchParams.get('secretSaved') === '1'}<p class="mb-4 text-sm" role="status">
					App secret saved. No running app was changed.
				</p>{/if}

			{#if visible.length || visibleApps.length}
				<ul class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
					{#each visibleApps as app (app.id)}
						<li>
							<a
								class="block rounded-xl border border-[#81a1c1]/40 p-4 hover:border-[#81a1c1] hover:bg-[#88c0d0]/10"
								href={`${resolve('/apps/devharbour/artifacts')}?app=${app.id}`}
								data-sveltekit-preload-data="off"
							>
								<div class="flex items-center gap-2 text-xs font-medium">
									<Globe size={16} /> Web app
								</div>
								<h3 class="mt-3 truncate font-semibold">{app.name}</h3>
								<p class="mt-1 font-mono text-xs opacity-75">
									{app.commit.slice(0, 8)} · {app.started ? 'Started' : 'Stopped'}
								</p>
							</a>
						</li>
					{/each}
					{#each visible as item (item.id)}
						<li>
							<a
								class="block rounded-xl border border-[#81a1c1]/40 p-4 hover:border-[#81a1c1] hover:bg-[#88c0d0]/10"
								href={`${resolve('/apps/devharbour/artifacts')}${queryFor(item.id)}`}
								data-sveltekit-preload-data="off"
							>
								<div class="flex items-center gap-2 text-xs font-medium">
									<FileCode2 size={16} /> Page
								</div>
								<h3 class="mt-3 truncate font-semibold">{item.name}</h3>
								<p class="mt-1 font-mono text-xs opacity-75">
									{item.commit.slice(0, 8)} · {item.updated.slice(0, 10)}
								</p>
							</a>
						</li>
					{/each}
				</ul>
			{:else}
				<div
					class="grid justify-items-center gap-3 rounded-xl border border-dashed border-[#81a1c1]/50 p-12 text-center"
				>
					<Layers size={24} />
					<p>{query ? 'No artifacts match your search.' : 'No artifacts yet.'}</p>
					{#if !query}<a class="text-sm underline" href={resolve('/apps/devharbour/agent')}
							>Open Agent to create a Page</a
						>{/if}
				</div>
			{/if}
		</div>
	</section>
{/if}

<!-- eslint-enable svelte/no-navigation-without-resolve -->
