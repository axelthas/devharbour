<script lang="ts">
	import { resolve } from '$app/paths';
	import { deserialize, enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { captureElement, fileToPreview } from '$lib/previewImage';
	import { page } from '$app/state';
	import { fade, fly } from 'svelte/transition';
	import BrainAccessDialog from '$lib/components/BrainAccessDialog.svelte';
	import ArtifactAgent from '$lib/components/artifacts/ArtifactAgent.svelte';
	import ReleaseLane from '$lib/components/artifacts/ReleaseLane.svelte';
	import PublishedSummary from '$lib/components/artifacts/PublishedSummary.svelte';
	import { publishedRelease } from '$lib/artifactRelease';
	import ArtifactThumb from '$lib/components/artifacts/ArtifactThumb.svelte';
	import Marketplace from '$lib/components/artifacts/Marketplace.svelte';
	import MarketplaceProjectFields from '$lib/components/artifacts/MarketplaceProjectFields.svelte';
	import { useBrainAccess } from '$lib/brainAccess.svelte';
	import { btn, iconBtn, input, label, primary, segment, segments } from '$lib/artifactUi';
	import {
		ArrowLeft,
		Bot,
		Cable,
		FileCode2,
		GitBranch,
		GitFork,
		Lock,
		Info,
		ImagePlus,
		Camera,
		Sparkles,
		ExternalLink,
		Globe,
		KeyRound,
		Layers,
		Network,
		Pencil,
		Play,
		Plus,
		Search,
		Square,
		Store,
		Trash2,
		X
	} from 'lucide-svelte';
	import Timestamp from '$lib/components/artifacts/Timestamp.svelte';
	import NetworksPanel from '$lib/components/artifacts/NetworksPanel.svelte';
	import { withArtifactCsp } from '$lib/agentArtifactPreview';
	import { groupArtifactIds } from '$lib/artifactFamilies';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let pending = $state(false);
	const access = useBrainAccess();
	let grantOpen = $state(false);
	let panelOpen = $state(false);
	let activityChoice = $state<{ id: string; open: boolean }>();
	let brimiBusy = $state<Record<string, boolean>>({});
	const editingId = $derived(data.app?.id ?? data.detail?.id);
	const activityOpen = $derived(
		activityChoice?.id === editingId ? activityChoice?.open !== false : Boolean(editingId)
	);
	let networksOpen = $state(false);
	let selectedVariants = $state<Record<string, string>>({});
	let drawerId = $state<string | null>(null);
	let previewRevision = $state(0);
	let appFrame = $state<HTMLIFrameElement>();
	let pageFrame = $state<HTMLIFrameElement>();
	let imageMessage = $state('');

	/** Store a prepared card image through the preview action and refresh every card image. */
	async function savePreview(kind: 'webapp' | 'page', id: string, image: Blob) {
		const body = new FormData();
		body.set('id', id);
		body.set('kind', kind);
		body.set('image', new File([image], 'preview.png', { type: 'image/png' }));
		const response = await fetch('?/preview', {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		});
		const result = deserialize(await response.text());
		if (result.type !== 'success') {
			const text =
				result.type === 'failure'
					? (result.data as { message?: string } | undefined)?.message
					: undefined;
			throw new Error(text ?? 'Could not save the card image.');
		}
		previewRevision++;
		// A web app card image is a working-copy change. Show it where it is reviewed and committed.
		if (kind === 'webapp' && data.app?.id === id && page.url.searchParams.get('working') !== '1')
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- library comes from resolve()
			await goto(`${library}?app=${id}&working=1`);
		else await invalidateAll();
	}

	/** Run one card image action and report its result next to the control. */
	async function imageAction(work: () => Promise<void>, done: string) {
		imageMessage = 'Working…';
		try {
			await work();
			imageMessage = done;
		} catch (cause) {
			imageMessage =
				cause instanceof Error && cause.name !== 'NotAllowedError'
					? cause.message
					: 'Capture cancelled.';
		}
	}

	/** Copy an image request for Brimi; the Agent sets it with artifact_set_preview. */
	async function askBrimi(card: {
		kind: 'webapp' | 'page';
		id: string;
		name: string;
		description?: string;
	}) {
		const text = `Create a 1280×800 PNG card image for the DevHarbour ${card.kind === 'page' ? 'Page' : 'web app'} "${card.name}" (artifact id ${card.id}).${card.description ? ` It is for: ${card.description}` : ''} Keep it under 700 KB and set it with artifact_set_preview.`;
		await navigator.clipboard.writeText(text).catch(() => {});
		imageMessage = 'Image request copied. Paste it to Brimi in the Agent.';
	}
	/** A live grant is access, not necessarily a running command. */
	function artifactGrant(id: string) {
		return access?.status?.grants.find((grant) => grant.artifactId === id);
	}
	let filter = $state<'all' | 'webapp' | 'page' | 'progress'>('all');
	let forkDialog = $state<HTMLDialogElement>();
	let discardDialog = $state<HTMLDialogElement>();
	let discard = $state<{ id: string; kind: 'page' | 'webapp'; revision: string }>();
	let query = $state('');
	let createMode = $state<'template' | 'git'>('template');
	let createDialog = $state<HTMLDialogElement>();
	let secretDialog = $state<HTMLDialogElement>();
	let deleteDialog = $state<HTMLDialogElement>();
	let deleteTarget = $state<{ id: string; kind: 'webapp' | 'page'; name: string } | null>(null);
	let describeDialog = $state<HTMLDialogElement>();
	let describeTarget = $state<{
		id: string;
		kind: 'webapp' | 'page';
		name: string;
		description?: string;
	} | null>(null);
	const view = $derived(
		page.url.searchParams.get('view') === 'marketplace' ? 'marketplace' : 'library'
	);

	/** Open the description editor for one web app or Page. */
	function askDescribe(target: NonNullable<typeof describeTarget>) {
		describeTarget = target;
		describeDialog?.showModal();
	}

	/** Ask the operator to confirm before an artifact and all its versions are removed. */
	function askDelete(target: { id: string; kind: 'webapp' | 'page'; name: string }) {
		deleteTarget = target;
		deleteDialog?.showModal();
	}
	const draft = $derived(
		page.url.searchParams.get('working') === '1' || page.url.searchParams.get('draft') === '1'
	);
	const library = resolve('/apps/devharbour/artifacts');

	type Status = 'running' | 'draft' | 'stopped';
	type Card = {
		kind: 'webapp' | 'page';
		id: string;
		name: string;
		href: string;
		meta: string;
		date: string;
		created: string;
		updated: string;
		search: string;
		description?: string;
		status?: Status;
		live: boolean;
		app?: (typeof data.apps)[number];
		page?: (typeof data.pages)[number];
		family?: string;
		variants?: Card[];
	};

	const STATUS: Record<Status, { text: string; dot: string }> = {
		running: { text: 'Running', dot: 'bg-[#a3be8c]' },
		draft: { text: 'Working copy open', dot: 'bg-[#ebcb8b]' },
		stopped: { text: 'Stopped', dot: 'bg-[#4c566a]/40 dark:bg-[#d8dee9]/40' }
	};

	// One sorted list of web apps and Pages, filtered by kind and search text.
	const counts = $derived<Record<string, number>>({
		all: data.apps.length + data.pages.length,
		webapp: data.apps.length,
		page: data.pages.length,
		progress:
			data.pages.filter((item) => item.workingUpdated).length +
			data.apps.filter((item) => artifactGrant(item.id) || item.draft?.reviewNeeded).length
	});
	const cards = $derived.by((): Card[] => {
		const needle = query.trim().toLowerCase();
		const apps = data.apps.map(
			(app): Card => ({
				kind: 'webapp',
				id: app.id,
				name: app.name,
				href: `${library}?app=${app.id}`,
				meta: app.commit.slice(0, 8),
				date: app.updatedAt,
				created: app.createdAt,
				updated: app.updatedAt,
				search: `${app.name} ${app.description ?? ''} ${app.source?.remote ?? ''}`,
				description: app.description,
				status: app.started ? 'running' : app.draft?.active ? 'draft' : 'stopped',
				live: Boolean(app.started),
				app
			})
		);
		const pages = data.pages.map(
			(item): Card => ({
				kind: 'page',
				id: item.id,
				name: item.name,
				href: `${library}${queryFor(item.id)}`,
				meta: item.updated.slice(0, 10),
				date: item.updated,
				created: item.created,
				updated: item.updated,
				search: `${item.name} ${item.description ?? ''} ${item.session ?? ''}`,
				description: item.description,
				live: true,
				page: item
			})
		);
		const grouped = [...groupArtifactIds(data.apps)].map(([family, ids]) => {
			const variants = ids.flatMap((id) => apps.find((card) => card.id === id) ?? []);
			variants.sort(
				(a, b) =>
					Number(Boolean(a.app?.marketplace?.forkOf ?? a.app?.origin?.forkOf)) -
					Number(Boolean(b.app?.marketplace?.forkOf ?? b.app?.origin?.forkOf))
			);
			return { ...variants[0], family: `app:${family}`, variants };
		});
		const groupedPages = [...groupArtifactIds(data.pages)].map(([family, ids]) => {
			const variants = ids.flatMap((id) => pages.find((card) => card.id === id) ?? []);
			variants.sort(
				(a, b) =>
					Number(Boolean(a.page?.marketplace?.forkOf ?? a.page?.origin?.forkOf)) -
					Number(Boolean(b.page?.marketplace?.forkOf ?? b.page?.origin?.forkOf))
			);
			return { ...variants[0], family: `page:${family}`, variants };
		});
		return [...grouped, ...groupedPages]
			.filter(
				(card) =>
					filter === 'all' ||
					card.kind === filter ||
					(filter === 'progress' && (card.variants ?? [card]).some(inProgress))
			)
			.filter((card) =>
				(card.variants ?? [card]).some((variant) => variant.search.toLowerCase().includes(needle))
			)
			.sort((a, b) => b.date.localeCompare(a.date));
	});

	function inProgress(card: Card) {
		return Boolean(
			card.page?.workingUpdated ||
			(card.app && (artifactGrant(card.id) || card.app.draft?.reviewNeeded))
		);
	}

	/** Describe a variant by its recorded project and runtime state. */
	function variantLabel(card: Card) {
		const link =
			card.app?.marketplace ?? card.app?.origin ?? card.page?.marketplace ?? card.page?.origin;
		const owner = link?.path.split('/').slice(-2, -1)[0];
		const name = link?.forkOf ? link.path.split('/').at(-1) : 'Original';
		const tag = card.app?.installedRelease?.tag ?? card.page?.installedRelease?.tag;
		return `${name ?? card.name}${tag ? ` ${tag}` : ''}${owner ? ` · ${owner}` : ''} · ${card.status ? STATUS[card.status].text : 'Page'}`;
	}
	type BackupCard = Pick<Card, 'id' | 'name' | 'kind' | 'app' | 'page'>;
	let backupId = $state<string>();
	let backupDialog = $state<HTMLDialogElement>();
	const backupCard = $derived.by(() => {
		const detail = data.detail;
		if (detail && detail.id === backupId)
			return { id: detail.id, kind: 'page' as const, name: detail.name, page: detail };
		const app = data.app;
		if (app && app.id === backupId)
			return { id: app.id, kind: 'webapp' as const, name: app.name, app } satisfies BackupCard;
		return cards.flatMap((card) => card.variants ?? [card]).find((card) => card.id === backupId);
	});

	/** Review what will leave this install before creating or pushing to a GitLab project. */
	function askBackup(card: BackupCard) {
		backupId = card.id;
		backupDialog?.showModal();
	}

	function sourceLink(card: BackupCard) {
		return card.app?.sourceLink ?? card.page?.sourceLink;
	}

	/** Return the origin of an editable install that has no source link yet. */
	function ownedOrigin(card: BackupCard) {
		if (sourceLink(card) || !data.editable) return undefined;
		const open = card.kind === 'page' ? data.detail?.id : data.app?.id;
		return open === card.id ? (card.app?.origin ?? card.page?.origin) : undefined;
	}

	function sourceState(card: BackupCard) {
		const link = sourceLink(card);
		if (!link && (card.app?.installedRelease || card.page?.installedRelease)) return 'Installed';
		if (ownedOrigin(card)) return 'Not connected';
		if (!link && (card.app?.origin || card.page?.origin || card.app?.source)) return 'Installed';
		const commit = card.app?.draft?.saved ?? card.app?.commit ?? card.page?.commit;
		if (!link?.pushed) return 'Local only';
		return commit === link.pushed ? 'Synced' : 'Unpushed changes';
	}

	function askDiscard(id: string, kind: 'page' | 'webapp', revision: string) {
		discard = { id, kind, revision };
		discardDialog?.showModal();
	}

	/** Display the recorded saved and published tags independently. */
	function release(card: BackupCard) {
		const versions = Object.entries(sourceLink(card)?.versions ?? {}).sort(
			([a], [b]) => Number(b.slice(1)) - Number(a.slice(1))
		);
		return {
			saved: versions[0]?.[0],
			latest: versions[0]?.[1],
			published: versions.find(([, value]) => value.published)?.[0]
		};
	}

	/** Follow Brimi to the working preview when the turn finishes. */
	async function reviewBrimi(id: string, kind: 'page' | 'webapp') {
		if (editingId !== id) return;
		const search = new URLSearchParams({ [kind === 'page' ? 'page' : 'app']: id, working: '1' });
		if (page.url.search === `?${search}`) await invalidateAll();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- query parameters append to a resolved route
		else await goto(`${library}?${search}`);
	}

	const drawer = $derived.by(() =>
		cards.flatMap((card) => card.variants ?? [card]).find((card) => card.id === drawerId)
	);
	const drawerGroup = $derived(
		cards.find((card) => (card.variants ?? [card]).some((entry) => entry.id === drawerId))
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

	/** Submit a dialog form and close the dialog once the action succeeds. */
	function closing(dialog: () => HTMLDialogElement | undefined): Parameters<typeof enhance>[1] {
		return () => {
			pending = true;
			return async ({ result, update }) => {
				try {
					if (result.type === 'redirect' || result.type === 'success') dialog()?.close();
					await update({ reset: false });
				} finally {
					pending = false;
				}
			};
		};
	}

	/** Build a link to a Page or one version of it. */
	function queryFor(id: string, version?: string) {
		return `?${new URLSearchParams({ page: id, ...(version ? { version } : {}) })}`;
	}

	/** Open the New artifact dialog on one of its two tabs. */
	function openCreate(mode: 'template' | 'git') {
		createMode = mode;
		createDialog?.showModal();
	}
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- query links append search parameters to resolved paths -->

{#snippet connectSource(card: BackupCard)}
	{@const origin = ownedOrigin(card)}
	{#if origin}
		<form
			method="POST"
			action={`?/backupSource&${new URLSearchParams({ [card.kind === 'page' ? 'page' : 'app']: card.id, ...(page.url.searchParams.get('working') === '1' ? { working: '1' } : {}) })}`}
			use:enhance={submit}
		>
			<input type="hidden" name="id" value={card.id} /><input
				type="hidden"
				name="kind"
				value={card.kind}
			/><input type="hidden" name="slug" value={origin.path.split('/').at(-1)} />
			<button
				class={primary}
				disabled={pending}
				title={`Save versions of this artifact in ${origin.path}`}
				><GitBranch size={14} /> Connect to GitLab</button
			>
		</form>
	{/if}
{/snippet}

{#snippet nextRelease(card: BackupCard, locked: boolean)}
	{@const status = release(card)}
	{@const commit = card.app?.draft?.saved ?? card.app?.commit ?? card.page?.commit}
	{@const linked = sourceLink(card)}
	{@const installed = card.app?.installedRelease ?? card.page?.installedRelease}
	{@const origin = card.app?.origin ?? card.page?.origin}
	{@const savedCurrent =
		status.latest && (status.latest.workingCommit ?? status.latest.commit) === commit}
	{@const versioned =
		savedCurrent ||
		(linked?.projectId === origin?.projectId && installed?.commit === commit && Boolean(installed))}
	{@const tag =
		savedCurrent && status.latest && !status.latest.published ? status.saved : undefined}
	{#if !locked && ownedOrigin(card)}{@render connectSource(
			card
		)}{:else if !locked && sourceLink(card) && (tag || !versioned)}
		<form
			method="POST"
			action={`?/artifactVersion&${new URLSearchParams({ [card.kind === 'page' ? 'page' : 'app']: card.id, ...(card.kind === 'webapp' ? { working: '1' } : {}) })}`}
			use:enhance={submit}
		>
			<input type="hidden" name="id" value={card.id} /><input
				type="hidden"
				name="kind"
				value={card.kind}
			/>
			{#if tag}<input type="hidden" name="tag" value={tag} />{/if}
			<button class={primary} disabled={pending}
				>{#if tag}<Store size={14} /> Publish {tag}{:else}<Plus size={14} /> Save version{/if}</button
			>
		</form>
	{/if}
{/snippet}

{#snippet stopRunners(id: string, back: 'app' | 'working' | 'library', button = btn)}
	<form method="POST" action={`?/stop&app=${id}`} use:enhance={submit}>
		<input type="hidden" name="id" value={id} /><input type="hidden" name="return" value={back} />
		<button
			class={button}
			disabled={pending}
			title="Stop the published app and the working copy. Working-copy files stay."
			><Square size={14} /> Stop</button
		>
	</form>
{/snippet}

{#snippet readOnly()}
	<span class="inline-flex shrink-0 items-center gap-1 text-xs"><Lock size={13} /> Read only</span>
	{#if data.forkCandidate}<button
			class={primary}
			type="button"
			onclick={() => forkDialog?.showModal()}><GitFork size={14} /> Fork to edit</button
		>
	{:else}<a class={btn} href={`${resolve('/apps/devharbour/artifacts')}?view=marketplace`}
			>Find source in Marketplace</a
		>{/if}
{/snippet}

{#snippet status(value: Status)}
	<span class="inline-flex shrink-0 items-center gap-1.5 text-xs opacity-80"
		><span class="size-2 rounded-full {STATUS[value].dot}"></span>{STATUS[value].text}</span
	>
{/snippet}

{#snippet back()}
	<a href={library} class={iconBtn} aria-label="Back to Artifacts" title="Back to Artifacts"
		><ArrowLeft size={16} /></a
	>
{/snippet}

{#if form?.message}
	<p role="alert" class="border-b border-[#bf616a]/35 bg-[#bf616a]/10 px-4 py-2 text-sm">
		{form.message}
	</p>
{/if}
{#if page.url.searchParams.get('published')}
	<p role="status" class="border-b border-[#a3be8c]/35 bg-[#a3be8c]/10 px-4 py-2 text-sm">
		Published {page.url.searchParams.get('published')}{#if page.url.searchParams.get('projectName')}
			to <strong>{page.url.searchParams.get('projectName')}</strong>{/if}.
	</p>
{/if}
{#if data.app}
	{@const app = data.app}
	{@const appEditable = data.editable}
	{@const appRelease = release({ id: app.id, name: app.name, kind: 'webapp', app })}
	{@const publishable = Boolean(app.draft?.saved && app.draft.saved !== app.commit)}
	<section class="flex h-full min-h-0 flex-col" aria-label="Web app">
		<header
			class="flex h-12 shrink-0 items-center gap-2 border-b border-[#d8dee9] px-2 dark:border-[#434c5e]"
		>
			{@render back()}
			<Globe size={16} class="shrink-0 opacity-60" />
			<h2 class="min-w-0 truncate text-sm font-semibold">{app.name}</h2>
			{#if !appEditable}{@render readOnly()}{/if}
			{@render status(app.started ? 'running' : app.draft?.active ? 'draft' : 'stopped')}
			<nav class="{segments} ml-2" aria-label="Version">
				<a
					class={segment}
					aria-current={!draft ? 'page' : undefined}
					href={`${library}?app=${app.id}`}>Published</a
				>
				{#if appEditable}
					<a
						class={segment}
						aria-current={draft ? 'page' : undefined}
						href={`${library}?app=${app.id}&working=1`}>Working copy</a
					>
				{/if}
			</nav>
			<div class="flex-1"></div>
			{#if draft}
				{#if app.draft?.active}
					<span class="hidden truncate text-xs opacity-60 xl:inline"
						>Working copy · edit in <code>/app</code>{app.draft.saved
							? ` · saved ${app.draft.saved.slice(0, 8)}`
							: ''}</span
					>
				{/if}
				{#if app.draft?.id && access}
					<button
						type="button"
						class={iconBtn}
						aria-label="Agent access"
						title="Review access to the working copy"
						onclick={() => (grantOpen = true)}><Bot size={16} /></button
					>
				{/if}

				{#if app.work?.files.length && appEditable}<button
						type="button"
						class={btn}
						disabled={pending || brimiBusy[app.id] || Boolean(artifactGrant(app.id))}
						onclick={() => app.work && askDiscard(app.id, 'webapp', app.work.tree)}>Discard</button
					>{/if}
				{@render nextRelease(
					{ id: app.id, name: app.name, kind: 'webapp', app },
					!appEditable ||
						Boolean(brimiBusy[app.id]) ||
						Boolean(app.draft && (!app.work || app.work.files.length))
				)}
				{#if app.work?.files.length && appEditable}
					<form method="POST" action={`?/save&app=${app.id}&working=1`} use:enhance={submit}>
						<input type="hidden" name="id" value={app.id} />
						<input type="hidden" name="tree" value={app.work.tree} />
						<button
							class={publishable ? btn : primary}
							disabled={pending ||
								brimiBusy[app.id] ||
								Boolean(artifactGrant(app.id)?.runningExecutions)}>Commit changes</button
						>
					</form>
				{/if}
				{#if (app.started || app.draft?.active) && !brimiBusy[app.id]}{@render stopRunners(
						app.id,
						'working'
					)}{/if}
			{:else}
				{#if !app.draft && !brimiBusy[app.id]}{@render connectSource({
						id: app.id,
						name: app.name,
						kind: 'webapp',
						app
					})}{/if}
				{#if app.started || app.draft?.active}{@render stopRunners(app.id, 'app')}{/if}
				{#if !app.started}
					<form method="POST" action={`?/start&app=${app.id}`} use:enhance={submit}>
						<input type="hidden" name="id" value={app.id} />
						<button class={primary} disabled={pending}><Play size={14} /> Start</button>
					</form>
				{/if}
			{/if}
			<span class="mx-1 h-5 w-px bg-[#d8dee9] dark:bg-[#434c5e]" aria-hidden="true"></span>
			{#if app.manifest.needs.length}
				<form method="POST" action={`?/connections&app=${app.id}`} use:enhance={submit}>
					<input type="hidden" name="id" value={app.id} />
					<button
						class={iconBtn}
						aria-label="Connections"
						title="Review service connections"
						disabled={pending}><Cable size={16} /></button
					>
				</form>
			{/if}
			<button
				type="button"
				class="{iconBtn} hover:text-[#bf616a]"
				aria-label="Delete web app"
				title="Delete web app"
				onclick={() => askDelete({ id: app.id, kind: 'webapp', name: app.name })}
				><Trash2 size={16} /></button
			>
			{#if data.editable && (draft ? app.draft?.active : app.started)}<button
					type="button"
					class={iconBtn}
					aria-label="Capture card image"
					title="Capture card image from this view. It becomes a working-copy change."
					onclick={() =>
						appFrame &&
						imageAction(
							async () => savePreview('webapp', app.id, await captureElement(appFrame!)),
							'Card image added to the working copy. Commit it to keep it.'
						)}><Camera size={16} /></button
				>{/if}
			<button
				type="button"
				class={iconBtn}
				aria-label="Networks"
				title="Networks"
				aria-pressed={networksOpen}
				onclick={() => {
					networksOpen = !networksOpen;
					panelOpen = false;
				}}><Network size={16} /></button
			>
			{#if access}
				<button
					type="button"
					class={iconBtn}
					aria-label="Artifact agent"
					title="Artifact agent"
					aria-pressed={activityOpen}
					onclick={() => (activityChoice = { id: app.id, open: !activityOpen })}
					><Bot size={16} /></button
				>
			{/if}
			<button
				type="button"
				class={iconBtn}
				aria-label="Versions and sharing"
				title="Versions and sharing"
				aria-pressed={panelOpen}
				onclick={() => {
					panelOpen = !panelOpen;
					networksOpen = false;
				}}><GitBranch size={16} /></button
			>
		</header>
		{#if draft}
			<ReleaseLane
				working={brimiBusy[app.id] || artifactGrant(app.id)?.runningExecutions
					? 'editing'
					: app.work
						? app.work.files.length
							? 'changed'
							: 'clean'
						: app.draft
							? 'unknown'
							: 'clean'}
				versions={app.sourceLink?.versions}
				editable={appEditable}
				connected={Boolean(app.sourceLink)}
				installed={app.installedRelease}
				changes={brimiBusy[app.id] || artifactGrant(app.id)?.runningExecutions
					? 'Agent editing'
					: app.work
						? `${app.work.files.length} changed files`
						: app.draft
							? 'Check working copy'
							: 'No changes'}
				commit={app.draft?.saved ?? app.commit}
				{...appRelease}
				onVersions={() => (panelOpen = true)}
			/>
		{:else}
			<PublishedSummary
				release={publishedRelease({
					commit: app.commit,
					versions: app.sourceLink?.versions,
					installed: app.installedRelease,
					listedTag: app.sourceLink ? undefined : app.publishedTag
				})}
				commit={app.commit}
				onVersions={() => (panelOpen = true)}
			/>
		{/if}
		{#if draft && app.draft?.active}
			<div
				class="flex items-center gap-2 border-b border-[#d8dee9] px-3 py-1.5 text-xs dark:border-[#434c5e]"
			>
				{#if app.work?.files.length}<details class="min-w-0 flex-1">
						<summary
							>{app.work.files.length} uncommitted {app.work.files.length === 1
								? 'file'
								: 'files'}</summary
						>
						<ul>
							{#each app.work.files as file (file)}<li class="font-mono break-all">
									{file}
								</li>{/each}
						</ul>
					</details>{:else}<p class="flex-1">
						{app.work
							? 'Working copy matches the commit.'
							: 'Changes not checked. Refresh when the agent is idle.'}
					</p>{/if}
				<button type="button" class={btn} onclick={() => void invalidateAll()}
					>Refresh changes</button
				>
			</div>
		{/if}

		{#if imageMessage || page.url.searchParams.get('capture') === '1'}<p
				class="border-b border-[#d8dee9] bg-[#88c0d0]/15 px-4 py-2 text-sm dark:border-[#434c5e]"
				role="status"
			>
				{imageMessage ||
					'Press the camera button, then share this tab. DevHarbour saves the visible app as the card image.'}
			</p>{/if}
		{#if grantOpen && app.draft?.id && access}<BrainAccessDialog
				{access}
				container={{ id: app.draft.id, projectName: app.draft.name }}
				grant={access.grantFor(app.draft.id)}
				onClose={() => (grantOpen = false)}
			/>{/if}
		<div class="relative flex min-h-0 flex-1 flex-row">
			{#if activityOpen && (appEditable || artifactGrant(app.id))}
				{#key app.id}<ArtifactAgent
						id={app.id}
						kind="webapp"
						name={app.name}
						editable={appEditable}
						initialActivity={page.url.searchParams.get('activity') === '1'}
						onClose={() => (activityChoice = { id: app.id, open: false })}
						onSettled={() => void reviewBrimi(app.id, 'webapp')}
						onBusy={(busy) => {
							brimiBusy[app.id] = busy;
						}}
					/>{/key}
			{/if}
			<div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
				{#if draft ? app.draft?.active : app.started}
					<iframe
						bind:this={appFrame}
						class="min-h-0 w-full flex-1 border-0 bg-white"
						title={draft ? `Working copy: ${app.name}` : app.name}
						src={`${resolve('/api/artifacts/[id]/frame', { id: app.id })}${draft ? '?draft=1' : ''}`}
					></iframe>
				{:else}
					<div class="grid flex-1 place-content-center justify-items-center gap-3 p-8 text-center">
						<span
							class="grid size-12 place-items-center rounded-xl bg-[#e5e9f0] dark:bg-[#3b4252]"
							aria-hidden="true"><Globe size={22} /></span
						>
						<p class="font-medium">{draft ? 'Working preview stopped' : 'Web app stopped'}</p>
						<p class="max-w-sm text-sm opacity-70">
							{draft
								? 'Ask Brimi to make a change, or open the working preview. The selected release does not change.'
								: 'Start builds the selected revision offline and opens it on its own origin.'}
						</p>
						<form
							method="POST"
							action={draft ? `?/edit&app=${app.id}&draft=1` : `?/start&app=${app.id}`}
							use:enhance={submit}
						>
							<input type="hidden" name="id" value={app.id} />
							<button class={primary} disabled={pending}
								><Play size={14} />
								{pending ? 'Working…' : draft ? 'Open working preview' : 'Start'}</button
							>
						</form>
					</div>
				{/if}
			</div>
			{#if networksOpen && 'networks' in data && data.networks}
				<NetworksPanel
					appId={app.id}
					{draft}
					networks={data.networks}
					{pending}
					{submit}
					onclose={() => (networksOpen = false)}
				/>
			{/if}
			{#if panelOpen}
				<button
					type="button"
					transition:fade={{ duration: 180 }}
					class="absolute inset-0 z-10 cursor-default bg-[#2e3440]/55"
					aria-label="Close details"
					onclick={() => (panelOpen = false)}
				></button>
				<aside
					transition:fly={{ x: 50, duration: 220 }}
					class="absolute inset-y-0 right-0 z-20 flex w-80 max-w-full flex-col border-l border-[#d8dee9] bg-[#eceff4] shadow-[-12px_0_32px_-16px_rgb(46_52_64/0.35)] dark:border-[#434c5e] dark:bg-[#2e3440]"
					aria-label="Versions and sharing"
				>
					<div
						class="flex h-11 shrink-0 items-center justify-between border-b border-[#d8dee9] pr-2 pl-4 dark:border-[#434c5e]"
					>
						<h3 class="text-sm font-semibold">Versions and sharing</h3>
						<button
							type="button"
							class={iconBtn}
							aria-label="Close"
							onclick={() => (panelOpen = false)}><X size={16} /></button
						>
					</div>
					<div class="min-h-0 flex-1 space-y-6 overflow-auto p-4">
						<dl class="grid grid-cols-2 gap-3 text-xs">
							<div>
								<dt class="opacity-60">Created</dt>
								<dd class="tabular-nums"><Timestamp value={app.createdAt} /></dd>
							</div>
							<div>
								<dt class="opacity-60">Updated</dt>
								<dd class="tabular-nums"><Timestamp value={app.updatedAt} /></dd>
							</div>
						</dl>
						<p class="text-xs opacity-70">
							Running revision <code title={app.commit}>{app.commit.slice(0, 12)}</code>
						</p>
						<section class="space-y-1.5">
							<div class="flex items-center justify-between">
								<h4 class="text-xs font-semibold tracking-wide uppercase opacity-60">
									Description
								</h4>
								<button
									type="button"
									class={iconBtn}
									aria-label="Edit description"
									title="Edit description"
									onclick={() =>
										askDescribe({
											id: app.id,
											kind: 'webapp',
											name: app.name,
											description: app.description
										})}><Pencil size={14} /></button
								>
							</div>
							<p class="text-sm {app.description ? '' : 'italic opacity-60'}">
								{app.description ?? 'No description yet. Publishing needs one.'}
							</p>
						</section>
						<section class="space-y-2" aria-label="Source storage">
							<h4 class="text-xs font-semibold tracking-wide uppercase opacity-60">
								Source storage
							</h4>
							{@render storage({ id: app.id, kind: 'webapp', name: app.name, app })}
						</section>
						{@render versionControls({ id: app.id, name: app.name, kind: 'webapp', app })}

						{#if app.source}
							<form
								method="POST"
								action={`?/update&app=${app.id}`}
								use:enhance={submit}
								class="space-y-2"
							>
								<h4 class="text-xs font-semibold tracking-wide uppercase opacity-60">Updates</h4>
								<input type="hidden" name="id" value={app.id} />
								<label class={label}
									>Source ref<input
										name="ref"
										class={input}
										value={app.source.ref}
										required
									/></label
								>
								<button class="{btn} w-full justify-center" disabled={pending}
									>Check for updates</button
								>
							</form>
						{/if}
						{#if app.versions.length}
							<form
								method="POST"
								action={`?/update&app=${app.id}`}
								use:enhance={submit}
								class="space-y-2"
							>
								<h4 class="text-xs font-semibold tracking-wide uppercase opacity-60">Roll back</h4>
								<input type="hidden" name="id" value={app.id} />
								<input type="hidden" name="rollback" value="1" />
								<label class={label}
									>Earlier revision<select name="ref" class="{input} font-mono"
										>{#each app.versions as commit (commit)}<option value={commit}
												>{commit.slice(0, 12)}</option
											>{/each}</select
									></label
								>
								<button class="{btn} w-full justify-center" disabled={pending}
									>Review rollback</button
								>
							</form>
						{/if}
					</div>
				</aside>
			{/if}
		</div>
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
				<button class={primary} disabled={pending}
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
	{@const pageEditable = data.editable}
	{@const pageCard = { id: detail.id, name: detail.name, kind: 'page' as const, page: detail }}
	{@const workingPage = page.url.searchParams.get('working') === '1' && detail.work}
	<section class="flex h-full min-h-0 flex-col" aria-label="Page preview">
		<header
			class="flex h-12 shrink-0 items-center gap-2 border-b border-[#d8dee9] px-2 dark:border-[#434c5e]"
		>
			{@render back()}
			<FileCode2 size={16} class="shrink-0 opacity-60" />
			<h2 class="min-w-0 flex-1 truncate text-sm font-semibold">{detail.name}</h2>
			{#if !pageEditable}{@render readOnly()}{/if}
			{@render nextRelease(
				pageCard,
				!pageEditable || Boolean(detail.workingUpdated || brimiBusy[detail.id])
			)}
			<span class="hidden text-xs whitespace-nowrap tabular-nums opacity-60 lg:inline"
				>Created <Timestamp value={detail.created} /> · Updated <Timestamp
					value={detail.updated}
				/></span
			>
			{#if detail.workingUpdated}
				<nav class={segments} aria-label="Page revision">
					<a
						class={segment}
						aria-current={!workingPage ? 'page' : undefined}
						href={`${library}${queryFor(detail.id)}`}>Committed</a
					>
					<a
						class={segment}
						aria-current={workingPage ? 'page' : undefined}
						href={`${library}${queryFor(detail.id)}&working=1`}>Working copy</a
					>
				</nav>
			{/if}
			<button
				type="button"
				class={iconBtn}
				aria-label="Artifact agent"
				aria-pressed={activityOpen}
				onclick={() => (activityChoice = { id: detail.id, open: !activityOpen })}
				><Bot size={16} /></button
			>
			{#if detail.session}<a
					class={btn}
					href={`${resolve('/apps/devharbour/agent')}?${new URLSearchParams({ session: detail.session })}`}
					><Bot size={14} /> Continue in Agent</a
				>{/if}
			<details class="relative">
				<summary class="{btn} cursor-pointer list-none [&::-webkit-details-marker]:hidden"
					>Versions <span class="tabular-nums opacity-60">{detail.versions.length}</span></summary
				>
				<ul
					class="absolute right-0 z-20 mt-1 max-h-72 w-64 overflow-auto rounded-lg border border-[#d8dee9] bg-white p-1 shadow-lg dark:border-[#434c5e] dark:bg-[#3b4252]"
				>
					{#each detail.versions as version (version.commit)}
						<li>
							<a
								aria-current={version.commit === detail.selected ? 'page' : undefined}
								class="flex justify-between gap-3 rounded-md px-3 py-1.5 text-sm hover:bg-[#e5e9f0] aria-[current=page]:font-semibold dark:hover:bg-[#434c5e]"
								href={`${library}${queryFor(detail.id, version.commit)}`}
								><span class="font-mono">{version.commit.slice(0, 8)}</span><span class="opacity-60"
									>{version.date.slice(0, 10)}</span
								></a
							>
						</li>
					{/each}
				</ul>
			</details>
			<button
				type="button"
				class={iconBtn}
				aria-label="Capture card image"
				title="Capture card image from this view"
				onclick={() =>
					pageFrame &&
					imageAction(
						async () => savePreview('page', detail.id, await captureElement(pageFrame!)),
						'Card image saved from the Page.'
					)}><Camera size={16} /></button
			>
			<button
				type="button"
				class={iconBtn}
				aria-label="Edit description"
				title="Edit description"
				onclick={() =>
					askDescribe({
						id: detail.id,
						kind: 'page',
						name: detail.name,
						description: detail.description
					})}><Pencil size={16} /></button
			>
			<button
				type="button"
				class="{iconBtn} hover:text-[#bf616a]"
				aria-label="Delete Page"
				title="Delete Page"
				onclick={() => askDelete({ id: detail.id, kind: 'page', name: detail.name })}
				><Trash2 size={16} /></button
			>
		</header>
		<ReleaseLane
			working={brimiBusy[detail.id] ? 'editing' : detail.workingUpdated ? 'changed' : 'clean'}
			versions={detail.sourceLink?.versions}
			installed={detail.installedRelease}
			editable={pageEditable}
			connected={Boolean(detail.sourceLink)}
			changes={brimiBusy[detail.id]
				? 'Brimi editing'
				: detail.workingUpdated
					? '1 uncommitted file'
					: 'No changes'}
			commit={detail.commit}
			{...release(pageCard)}
			onVersions={() => (panelOpen = !panelOpen)}
		/>
		{#if imageMessage || page.url.searchParams.get('capture') === '1'}<p
				class="border-b border-[#d8dee9] bg-[#88c0d0]/15 px-4 py-2 text-sm dark:border-[#434c5e]"
				role="status"
			>
				{imageMessage ||
					'Press the camera button, then share this tab. DevHarbour saves the visible Page as the card image.'}
			</p>{/if}
		{#if workingPage}
			<div
				class="flex flex-wrap items-center gap-2 border-b border-[#ebcb8b]/50 bg-[#ebcb8b]/15 px-4 py-2 text-sm"
			>
				<span class="min-w-0 flex-1 break-words"
					>Uncommitted · <code>index.html</code> · {workingPage.message}</span
				>
				<button class={btn} type="button" onclick={() => void invalidateAll()}>Refresh</button>
				<button
					type="button"
					class={btn}
					disabled={pending || brimiBusy[detail.id]}
					onclick={() => askDiscard(detail.id, 'page', workingPage.revision)}>Discard</button
				>
				<form
					method="POST"
					action={`?/commitPage&${new URLSearchParams({ page: detail.id, working: '1' })}`}
					use:enhance={submit}
				>
					<input type="hidden" name="id" value={detail.id} />
					<input type="hidden" name="revision" value={workingPage.revision} />
					<button class={primary} disabled={pending || brimiBusy[detail.id]}>Commit changes</button>
				</form>
			</div>
		{:else if detail.workingUpdated}
			<p class="border-b border-[#ebcb8b]/50 bg-[#ebcb8b]/15 px-4 py-2 text-sm">
				Uncommitted changes are available. Select Working copy to review them.
			</p>
		{/if}
		<div class="relative flex min-h-0 flex-1">
			{#if activityOpen && pageEditable}{#key detail.id}<ArtifactAgent
						id={detail.id}
						kind="page"
						name={detail.name}
						editable={pageEditable}
						pageAgent={detail.workingAgent}
						initialActivity={Boolean(detail.workingAgent && workingPage)}
						onClose={() => (activityChoice = { id: detail.id, open: false })}
						onSettled={() => void reviewBrimi(detail.id, 'page')}
						onBusy={(busy) => {
							brimiBusy[detail.id] = busy;
						}}
					/>{/key}{/if}
			<iframe
				bind:this={pageFrame}
				class="min-h-0 min-w-0 flex-1 border-0 bg-white"
				title={detail.name}
				sandbox="allow-scripts"
				referrerpolicy="no-referrer"
				srcdoc={withArtifactCsp(workingPage ? workingPage.html : detail.html)}
			></iframe>
			{#if panelOpen}<aside
					class="w-80 shrink-0 overflow-auto border-l border-[#d8dee9] dark:border-[#434c5e]"
					aria-label="Versions and Marketplace"
				>
					<button
						type="button"
						class={`${iconBtn} m-2`}
						aria-label="Close versions"
						onclick={() => (panelOpen = false)}><X size={16} /></button
					>{@render storage(pageCard)}{@render versionControls(pageCard)}
				</aside>{/if}
		</div>
	</section>
{:else}
	<section class="relative flex h-full min-h-0 flex-col" aria-label="Artifacts library">
		<header
			class="flex h-12 shrink-0 items-center gap-3 border-b border-[#d8dee9] px-4 dark:border-[#434c5e]"
		>
			<nav class={segments} aria-label="Artifact source">
				<a
					class="{segment} inline-flex items-center gap-1.5"
					href={library}
					aria-current={view === 'library' ? 'page' : undefined}><Layers size={13} /> Library</a
				>
				<a
					class="{segment} inline-flex items-center gap-1.5"
					href={`${library}?view=marketplace`}
					data-sveltekit-preload-data="off"
					aria-current={view === 'marketplace' ? 'page' : undefined}
					><Store size={13} /> Marketplace</a
				>
			</nav>
			<div
				class="{segments} {view === 'marketplace' ? 'hidden' : ''}"
				role="group"
				aria-label="Show"
			>
				{#each [['all', 'All'], ['webapp', 'Web apps'], ['page', 'Pages'], ['progress', 'In progress']] as [value, text] (value)}
					<button
						type="button"
						class={segment}
						aria-pressed={filter === value}
						onclick={() => (filter = value as typeof filter)}
						>{text}<span class="ml-1.5 tabular-nums opacity-60">{counts[value]}</span></button
					>
				{/each}
			</div>
			<div class="flex-1"></div>
			<label
				class="hidden h-8 w-56 items-center gap-2 rounded-md border border-[#d8dee9] bg-white px-2.5 focus-within:border-[#5e81ac] sm:flex dark:border-[#4c566a] dark:bg-[#2e3440]"
			>
				<Search size={14} class="opacity-60" /><input
					type="search"
					class="min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-sm shadow-none ring-0 outline-none focus:ring-0 focus:outline-none"
					placeholder="Search"
					aria-label="Search artifacts"
					bind:value={query}
				/>
			</label>
			<button
				type="button"
				class={iconBtn}
				aria-label="App secrets"
				title="App secrets"
				onclick={() => secretDialog?.showModal()}><KeyRound size={16} /></button
			>
			<button type="button" class={primary} onclick={() => openCreate('template')}
				><Plus size={16} /> New</button
			>
		</header>
		{#if page.url.searchParams.get('secretSaved') === '1'}<p
				class="border-b border-[#a3be8c]/40 bg-[#a3be8c]/15 px-4 py-2 text-sm"
				role="status"
			>
				App secret saved. No running app was changed.
			</p>{/if}
		{#if view === 'library' && counts.progress}
			<div
				class="flex items-center gap-3 border-b border-[#ebcb8b]/50 bg-[#ebcb8b]/15 px-4 py-2 text-sm"
			>
				<Bot size={15} />{counts.progress}
				{counts.progress === 1 ? 'artifact has' : 'artifacts have'} work to review.<button
					type="button"
					class={btn}
					onclick={() => (filter = 'progress')}>Review work</button
				>
			</div>
		{/if}
		{#if view === 'marketplace'}
			<Marketplace
				listing={data.listing}
				market={data.market}
				apps={[...data.apps, ...data.pages]}
				{query}
				{pending}
				{submit}
				message={form?.message}
			/>
		{:else}
			<div class="min-h-0 flex-1 overflow-auto p-4">
				{#if cards.length}
					<ul class="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-5">
						{#each cards as card (card.family ?? card.kind + card.id)}
							{@const variant =
								card.variants?.find((item) => item.id === selectedVariants[card.family ?? '']) ??
								(filter === 'progress' ? card.variants?.find(inProgress) : undefined) ??
								card.variants?.[0] ??
								card}
							<li
								class="relative flex flex-col overflow-hidden rounded-xl border border-[#d8dee9] bg-white shadow-sm dark:border-[#434c5e] dark:bg-[#3b4252]"
							>
								<a
									href={variant.href}
									data-sveltekit-preload-data="off"
									class="block hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[#5e81ac]"
									aria-label={`Open ${variant.name} in DevHarbour`}
								>
									<ArtifactThumb
										kind={variant.kind}
										id={variant.id}
										name={variant.name}
										cacheKey={previewRevision}
									/>
									<div class="flex items-center gap-2 px-3 pt-2.5">
										{#if variant.kind === 'webapp'}<Globe
												size={14}
												class="shrink-0 opacity-60"
											/>{:else}<FileCode2 size={14} class="shrink-0 opacity-60" />{/if}
										<h3 class="min-w-0 flex-1 truncate text-sm font-medium">{variant.name}</h3>
										{#if variant.status}{@render status(variant.status)}{/if}
									</div>
								</a>
								{#if card.variants && card.variants.length > 1}
									<label class="mx-3 mt-2 block text-xs opacity-80"
										>Variant to run
										<select
											class="{input} mt-1 w-full"
											value={variant.id}
											onchange={(event) =>
												(selectedVariants = {
													...selectedVariants,
													[card.family!]: event.currentTarget.value
												})}
											aria-label={`Variant to run for ${card.name}`}
										>
											{#each card.variants as entry (entry.id)}<option value={entry.id}
													>{variantLabel(entry)}</option
												>{/each}
										</select>
									</label>
								{/if}
								<p
									class="line-clamp-2 min-h-8 px-3 pt-2 text-xs leading-4 {variant.description
										? 'opacity-80'
										: 'italic opacity-60'}"
								>
									{variant.description ?? 'No description yet.'}
								</p>
								{#if variant.kind === 'webapp' && artifactGrant(variant.id)}
									{@const grant = artifactGrant(variant.id)!}
									<a
										class="mx-3 mt-2 flex items-center gap-2 rounded-md bg-[#ebcb8b]/20 px-2 py-1.5 text-xs hover:bg-[#ebcb8b]/30"
										href={`${library}?app=${variant.id}&working=1&activity=1`}
									>
										<Bot size={14} />{grant.runningExecutions
											? `${grant.artifactAgentName ?? grant.artifactAgent ?? 'Agent'} running · ${grant.runningExecutions} command${grant.runningExecutions === 1 ? '' : 's'}`
											: 'Agent access active · no command running'}
									</a>
								{/if}
								{#if variant.app?.draft?.reviewNeeded && !artifactGrant(variant.id)}
									<a
										class="mx-3 mt-2 flex items-center gap-2 rounded-md bg-[#ebcb8b]/20 px-2 py-1.5 text-xs hover:bg-[#ebcb8b]/30"
										href={`${library}?app=${variant.id}&working=1&activity=1`}
										><Pencil size={14} /> Review working copy</a
									>
								{/if}
								{#if variant.page?.workingUpdated}
									<a
										class="mx-3 mt-2 flex items-center gap-2 rounded-md bg-[#ebcb8b]/20 px-2 py-1.5 text-xs hover:bg-[#ebcb8b]/30"
										href={`${variant.href}&working=1`}
									>
										<Pencil size={14} /> Review uncommitted Page changes
									</a>
								{/if}
								{@render storage(variant)}
								<div
									class="mt-auto flex items-center gap-2 border-t border-[#d8dee9] px-2 py-2 dark:border-[#434c5e]"
								>
									<button
										type="button"
										class={iconBtn}
										aria-label={`Details for ${variant.name}`}
										title="Details"
										onclick={() => (drawerId = variant.id)}><Info size={16} /></button
									>
									{#if variant.app?.publishedTag}<span class="px-2 text-xs opacity-75"
											>Published {variant.app.publishedTag}</span
										>{/if}
									<span class="flex-1"></span>
									{#if variant.kind === 'webapp' && (variant.live || variant.app?.draft?.active)}{@render stopRunners(
											variant.id,
											'library'
										)}{/if}
									{#if variant.kind === 'webapp' && !variant.live}
										<form method="POST" action="?/start" use:enhance={submit}>
											<input type="hidden" name="id" value={variant.id} /><button
												class={primary}
												disabled={pending}><Play size={14} /> Start</button
											>
										</form>
									{:else}
										<a
											class={primary}
											href={variant.kind === 'webapp'
												? resolve('/api/artifacts/[id]/frame', { id: variant.id })
												: resolve('/api/artifacts/pages/[id]/open', { id: variant.id })}
											target="_blank"
											rel="noopener noreferrer"><ExternalLink size={14} /> Open</a
										>
									{/if}
								</div>
							</li>
						{/each}
					</ul>
				{:else}
					<div class="grid h-full place-content-center justify-items-center gap-3 text-center">
						<span
							class="grid size-12 place-items-center rounded-xl bg-[#e5e9f0] dark:bg-[#3b4252]"
							aria-hidden="true"><Layers size={22} /></span
						>
						<p class="font-medium">
							{query ? 'No artifacts match your search.' : 'No artifacts yet'}
						</p>
						{#if !query}
							<p class="max-w-sm text-sm opacity-70">
								Create a web app from the template, install one from Git, or ask the Agent for a
								Page.
							</p>
							<div class="mt-1 flex gap-2">
								<button type="button" class={primary} onclick={() => openCreate('template')}
									><Plus size={16} /> New web app</button
								>
								<a class={btn} href={resolve('/apps/devharbour/agent')}
									><Bot size={16} /> Open Agent</a
								>
							</div>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
		{#if drawer}
			<button
				type="button"
				transition:fade={{ duration: 180 }}
				class="absolute inset-0 z-20 cursor-default bg-[#2e3440]/55"
				aria-label="Close details"
				onclick={() => (drawerId = null)}
			></button>
			<aside
				transition:fly={{ x: 50, duration: 220 }}
				class="absolute inset-y-0 right-0 z-30 flex w-[30rem] max-w-full flex-col border-l border-[#d8dee9] bg-[#eceff4] shadow-2xl dark:border-[#434c5e] dark:bg-[#2e3440]"
				aria-label={`${drawer.name} details`}
			>
				<div
					class="flex h-12 shrink-0 items-center gap-2 border-b border-[#d8dee9] px-4 dark:border-[#434c5e]"
				>
					<Globe size={16} />
					<h3 class="min-w-0 flex-1 truncate font-semibold">{drawer.name}</h3>
					{#if drawer.status}{@render status(drawer.status)}{/if}<button
						type="button"
						class={iconBtn}
						aria-label="Close details"
						onclick={() => (drawerId = null)}><X size={16} /></button
					>
				</div>
				<div class="min-h-0 flex-1 overflow-auto">
					<ArtifactThumb
						kind={drawer.kind}
						id={drawer.id}
						name={drawer.name}
						cacheKey={previewRevision}
					/>
					<section
						class="space-y-2 border-b border-[#d8dee9] p-3 text-xs dark:border-[#434c5e]"
						aria-label="Card image"
					>
						<div class="flex flex-wrap gap-2">
							<label class="{btn} h-8 cursor-pointer text-xs"
								><ImagePlus size={14} /> Upload image<input
									type="file"
									accept="image/*"
									class="sr-only"
									onchange={(event) => {
										const file = event.currentTarget.files?.[0];
										event.currentTarget.value = '';
										if (file && drawer) {
											const target = drawer;
											void imageAction(
												async () => savePreview(target.kind, target.id, await fileToPreview(file)),
												target.kind === 'webapp'
													? 'Card image added to the working copy. Open it and commit the change.'
													: 'Card image saved.'
											);
										}
									}}
								/></label
							>
							{#if drawer.kind === 'webapp' ? drawer.live : true}<a
									class="{btn} h-8 text-xs"
									href={`${drawer.href}&capture=1`}
									><Camera size={14} /> Capture from {drawer.kind === 'page'
										? 'Page'
										: 'running app'}</a
								>{/if}
							<button type="button" class="{btn} h-8 text-xs" onclick={() => askBrimi(drawer!)}
								><Sparkles size={14} /> Ask Brimi</button
							>
						</div>
						<p class="opacity-70" role="status">
							{imageMessage ||
								'Any image file works. DevHarbour crops it to 16:10 and stores a PNG.'}
						</p>
					</section>
					{#if drawerGroup?.variants && drawerGroup.variants.length > 1}
						<section class="space-y-2 border-b border-[#d8dee9] p-4 dark:border-[#434c5e]">
							<label class={label}
								>Installed variant<select
									class={input}
									value={drawer.id}
									onchange={(event) => {
										drawerId = event.currentTarget.value;
										selectedVariants = { ...selectedVariants, [drawerGroup!.family!]: drawerId };
									}}
								>
									{#each drawerGroup.variants as entry (entry.id)}<option value={entry.id}
											>{variantLabel(entry)}</option
										>{/each}
								</select></label
							>
							<p class="text-xs opacity-70">
								Each variant has its own bindings and can run independently.
							</p>
						</section>
					{/if}
					<section class="space-y-2 border-b border-[#d8dee9] p-4 dark:border-[#434c5e]">
						<div class="flex items-center justify-between">
							<h4 class="text-xs font-semibold tracking-wide uppercase opacity-60">Description</h4>
							<button
								type="button"
								class={iconBtn}
								aria-label="Edit description"
								onclick={() => askDescribe(drawer!)}><Pencil size={14} /></button
							>
						</div>
						<p class="text-sm {drawer.description ? '' : 'italic opacity-60'}">
							{drawer.description ?? 'Add a description before publishing.'}
						</p>
					</section>
					<section class="space-y-2 border-b border-[#d8dee9] p-4 dark:border-[#434c5e]">
						<h4 class="text-xs font-semibold tracking-wide uppercase opacity-60">Source storage</h4>
						{@render storage(drawer)}
					</section>
					{@render versionControls(drawer)}
					<section class="space-y-2 p-4">
						<h4 class="text-xs font-semibold tracking-wide uppercase opacity-60">Versions</h4>
						<p class="text-xs">Selected revision <code>{drawer.meta}</code></p>
						<p class="text-xs opacity-70">
							Created <Timestamp value={drawer.created} /> · Updated <Timestamp
								value={drawer.updated}
							/>
						</p>
						<a href={drawer.href} class={btn}>Open details and versions</a>
					</section>
				</div>
				<div
					class="flex shrink-0 items-center justify-end gap-2 border-t border-[#d8dee9] p-3 dark:border-[#434c5e]"
				>
					{#if drawer.kind === 'webapp' && (drawer.live || drawer.app?.draft?.active)}<form
							method="POST"
							action="?/stop"
							use:enhance={submit}
						>
							<input type="hidden" name="id" value={drawer.id} /><input
								type="hidden"
								name="return"
								value="library"
							/><button class={btn} disabled={pending}><Square size={14} /> Stop</button>
						</form>{/if}
					{#if drawer.kind === 'webapp' && !drawer.live}<form
							method="POST"
							action="?/start"
							use:enhance={submit}
						>
							<input type="hidden" name="id" value={drawer.id} /><button
								class={primary}
								disabled={pending}><Play size={14} /> Start</button
							>
						</form>
					{:else}<a
							class={primary}
							href={drawer.kind === 'webapp'
								? resolve('/api/artifacts/[id]/frame', { id: drawer.id })
								: resolve('/api/artifacts/pages/[id]/open', { id: drawer.id })}
							target="_blank"
							rel="noopener noreferrer"><ExternalLink size={14} /> Open in new tab</a
						>{/if}
				</div>
			</aside>
		{/if}
	</section>
{/if}

<dialog
	bind:this={discardDialog}
	class="absolute inset-0 m-auto w-full max-w-md rounded-xl bg-white p-4 text-[#2e3440] backdrop:bg-black/40 dark:bg-[#3b4252] dark:text-[#eceff4]"
>
	{@render dialogHeader('discard-working-title', 'Discard uncommitted changes?')}
	{#if discard}
		<form
			method="POST"
			action={`?/discardWorking&${new URLSearchParams({ [discard.kind === 'page' ? 'page' : 'app']: discard.id, working: '1' })}`}
			use:enhance={closing(() => discardDialog)}
			class="grid gap-3 pt-3"
		>
			<p class="text-sm">
				The working copy returns to the latest commit. Saved versions and Marketplace do not change.
			</p>
			<input type="hidden" name="id" value={discard.id} /><input
				type="hidden"
				name="kind"
				value={discard.kind}
			/><input type="hidden" name="revision" value={discard.revision} />
			{#if form?.message}<p role="alert" class="text-sm text-[#bf616a]">{form.message}</p>{/if}
			<div class="flex gap-2">
				<button class={btn} type="button" onclick={() => discardDialog?.close()}>Cancel</button
				><button class={primary} disabled={pending}>Discard changes</button>
			</div>
		</form>
	{/if}
</dialog>

{#if data.forkCandidate}
	{@const candidate = data.forkCandidate}
	<dialog
		bind:this={forkDialog}
		class="absolute inset-0 m-auto w-full max-w-md rounded-xl bg-white p-4 text-[#2e3440] backdrop:bg-black/40 dark:bg-[#3b4252] dark:text-[#eceff4]"
	>
		{@render dialogHeader('fork-to-edit-title', 'Fork to edit')}
		<form
			method="POST"
			action={`?/marketplaceFork&${new URLSearchParams({ [candidate.kind === 'page' ? 'page' : 'app']: editingId ?? '' })}`}
			use:enhance={closing(() => forkDialog)}
			class="grid gap-3 pt-3"
		>
			<p class="text-sm">
				Fork {candidate.name} at {candidate.tag}. The installed copy and its source do not change.
			</p>
			<input type="hidden" name="project" value={candidate.projectId} />
			<input type="hidden" name="commit" value={candidate.commit} />
			<label class={label}
				>Name<input
					class={input}
					name="name"
					value={`${candidate.name.slice(0, 73)} (fork)`}
					required
				/></label
			>
			<label class={label}
				>Namespace<input
					class={input}
					name="namespace"
					value={data.market.source?.publishTo ?? ''}
					required
				/></label
			>
			<label class={label}
				>Project path<input
					class={input}
					name="slug"
					value={`${candidate.path.split('/').at(-1)?.slice(0, 50)}-fork`}
					required
				/></label
			>
			{#if form?.message}<p role="alert" class="text-sm text-[#bf616a]">{form.message}</p>{/if}
			<button class={primary} disabled={pending}><GitFork size={14} /> Create fork</button>
		</form>
	</dialog>
{/if}

{#snippet dialogHeader(id: string, title: string)}
	<div
		class="flex items-center justify-between border-b border-[#d8dee9] py-2 pr-2 pl-4 dark:border-[#434c5e]"
	>
		<h2 {id} class="text-sm font-semibold">{title}</h2>
		<form method="dialog"><button class={iconBtn} aria-label="Close"><X size={16} /></button></form>
	</div>
	{#if form?.message}<p role="alert" class="bg-[#bf616a]/10 px-4 py-2 text-sm">
			{form.message}
		</p>{/if}
{/snippet}

<dialog
	bind:this={describeDialog}
	aria-labelledby="artifact-describe-title"
	class="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-xl border border-[#d8dee9] bg-[#eceff4] p-0 text-[#2e3440] shadow-2xl backdrop:bg-[#2e3440]/40 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]"
>
	{@render dialogHeader('artifact-describe-title', `Describe ${describeTarget?.name ?? ''}`)}
	{#if describeTarget}
		<form
			method="POST"
			action="?/describe"
			use:enhance={closing(() => describeDialog)}
			class="space-y-3 p-4"
		>
			<input type="hidden" name="id" value={describeTarget.id} />
			<input type="hidden" name="kind" value={describeTarget.kind} />
			<label class={label}
				>What is it for?<textarea
					name="description"
					rows="3"
					maxlength="280"
					class="{input} h-auto py-1.5 leading-normal"
					placeholder="What it shows or does, and when someone would use it."
					value={describeTarget.description ?? ''}
				></textarea></label
			>
			<p class="text-xs opacity-70">
				Shown on the card. Publishing copies it to the GitLab project.
			</p>
			<div class="flex justify-end gap-2">
				<button type="button" class={btn} onclick={() => describeDialog?.close()}>Cancel</button>
				<button class={primary} disabled={pending}>Save</button>
			</div>
		</form>
	{/if}
</dialog>

<dialog
	bind:this={createDialog}
	aria-labelledby="artifact-create-title"
	class="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-xl border border-[#d8dee9] bg-[#eceff4] p-0 text-[#2e3440] shadow-2xl backdrop:bg-[#2e3440]/40 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]"
>
	{@render dialogHeader('artifact-create-title', 'New artifact')}
	<div class="space-y-4 p-4">
		<div class="{segments} flex w-full" role="group" aria-label="Source">
			<button
				type="button"
				class="{segment} flex-1"
				aria-pressed={createMode === 'template'}
				onclick={() => (createMode = 'template')}>Web app from template</button
			>
			<button
				type="button"
				class="{segment} flex-1"
				aria-pressed={createMode === 'git'}
				onclick={() => (createMode = 'git')}>Install from Git</button
			>
		</div>
		{#if createMode === 'template'}
			<form
				method="POST"
				action="?/create"
				use:enhance={closing(() => createDialog)}
				class="space-y-3"
			>
				<label class={label}
					>Name<input
						class={input}
						name="name"
						maxlength="80"
						placeholder="Flight plan inspector"
						required
					/></label
				>
				<p class="text-xs opacity-70">
					Creates a SvelteKit app from the DevHarbour template. It starts stopped, and you or the
					Agent edit it in a draft.
				</p>
				<div class="flex justify-end">
					<button class={primary} disabled={pending}
						>{pending ? 'Creating…' : 'Create web app'}</button
					>
				</div>
			</form>
		{:else}
			<form
				method="POST"
				action="?/prepare"
				use:enhance={closing(() => createDialog)}
				class="space-y-3"
			>
				<label class={label}
					>Repository URL<input
						class={input}
						name="remote"
						placeholder="https://gitlab.example/team/app.git"
						required
					/></label
				>
				<label class={label}
					>Tag, branch or commit<input class={input} name="ref" placeholder="v1" required /></label
				>
				<p class="text-xs opacity-70">
					DevHarbour checks the manifest first. Nothing runs until you review its service access.
				</p>
				<div class="flex justify-end">
					<button class={primary} disabled={pending}
						>{pending ? 'Checking…' : 'Review install'}</button
					>
				</div>
			</form>
		{/if}
		<p class="border-t border-[#d8dee9] pt-3 text-xs opacity-70 dark:border-[#434c5e]">
			Pages come from Agent sessions. <a class="underline" href={resolve('/apps/devharbour/agent')}
				>Open Agent</a
			>
		</p>
	</div>
</dialog>

<dialog
	bind:this={secretDialog}
	aria-labelledby="artifact-secret-title"
	class="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-[#d8dee9] bg-[#eceff4] p-0 text-[#2e3440] shadow-2xl backdrop:bg-[#2e3440]/40 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]"
>
	{@render dialogHeader('artifact-secret-title', 'App secrets')}
	<form
		method="POST"
		action="?/secret"
		use:enhance={closing(() => secretDialog)}
		autocomplete="off"
		class="space-y-3 p-4"
	>
		<p class="text-xs opacity-70">
			Values stay on this DevHarbour. Only a published app with an approved binding that names the
			secret can read it. Restart a running app after you rotate a secret.
		</p>
		<label class={label}
			>Name<input
				class={input}
				name="name"
				placeholder="flight_data_reader"
				maxlength="64"
				required
			/></label
		>
		<label class={label}
			>Value<input
				class={input}
				name="secret"
				type="password"
				autocomplete="new-password"
				required
			/></label
		>
		<div class="flex justify-end">
			<button class={primary} disabled={pending}>Save secret</button>
		</div>
	</form>
</dialog>

<dialog
	bind:this={deleteDialog}
	class="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-[#d8dee9] bg-[#eceff4] p-0 text-[#2e3440] shadow-2xl backdrop:bg-[#2e3440]/40 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]"
	aria-labelledby="artifact-delete-title"
	onclose={() => (deleteTarget = null)}
>
	{#if deleteTarget}
		<form
			method="POST"
			action="?/delete"
			use:enhance={closing(() => deleteDialog)}
			class="space-y-4 p-5"
		>
			<input type="hidden" name="id" value={deleteTarget.id} />
			<input type="hidden" name="kind" value={deleteTarget.kind} />
			<h2 id="artifact-delete-title" class="text-sm font-semibold">Delete {deleteTarget.name}?</h2>
			<p class="text-sm opacity-80">
				{deleteTarget.kind === 'webapp'
					? 'DevHarbour stops the app and its draft, and removes every saved version. Copies that you pushed to Git stay in the remote.'
					: 'DevHarbour removes every version of this Page. The Agent does not import it again.'}
			</p>
			{#if form?.message}<p role="alert" class="text-sm text-[#bf616a]">{form.message}</p>{/if}
			<div class="flex justify-end gap-2">
				<button type="button" class={btn} onclick={() => deleteDialog?.close()}>Cancel</button>
				<button
					class="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#bf616a] px-3 text-sm font-medium text-white hover:bg-[#a5535b] active:scale-[.98] disabled:opacity-50"
					disabled={pending}><Trash2 size={14} /> {pending ? 'Deleting…' : 'Delete'}</button
				>
			</div>
		</form>
	{/if}
</dialog>

<!-- eslint-enable svelte/no-navigation-without-resolve -->

{#snippet storage(card: BackupCard)}
	{@const installed = card.app?.installedRelease ?? card.page?.installedRelease}
	{@const state = sourceState(card)}
	{@const link = sourceLink(card)}
	<div class="flex min-w-0 items-center gap-2 px-3 py-2 text-xs">
		<span
			class="shrink-0 font-medium {state === 'Local only' || state === 'Unpushed changes'
				? 'text-[#8b5b10] dark:text-[#ebcb8b]'
				: 'opacity-80'}"
			>{state === 'Installed' && installed ? `Installed from ${installed.tag}` : state}</span
		>
		{#if ownedOrigin(card)}{@const origin = ownedOrigin(card)!}<a
				class="min-w-0 flex-1 truncate underline opacity-80"
				href={`https://${data.market.source?.host}/${origin.path}`}
				target="_blank"
				rel="noreferrer"
				title={origin.path}>{origin.path}</a
			>{/if}
		{#if link}<a
				class="min-w-0 flex-1 truncate underline opacity-80"
				href={`https://${link.host}/${link.path}`}
				target="_blank"
				rel="noreferrer"
				title={link.branch ? `${link.path} · ${link.branch}` : link.path}
				>{link.path}{link.branch ? ` · ${link.branch}` : ''}</a
			>{/if}
		{#if state !== 'Installed' && state !== 'Synced' && state !== 'Not connected'}
			<button type="button" class="{btn} ml-auto shrink-0" onclick={() => askBackup(card)}
				>{link ? 'Push to GitLab' : 'Back up'}</button
			>
		{/if}
	</div>
{/snippet}

<dialog
	bind:this={backupDialog}
	aria-labelledby="artifact-source-title"
	class="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl border border-[#d8dee9] bg-[#eceff4] p-0 text-[#2e3440] shadow-2xl backdrop:bg-[#2e3440]/40 dark:border-[#434c5e] dark:bg-[#2e3440] dark:text-[#d8dee9]"
>
	{@render dialogHeader('artifact-source-title', 'Back up to GitLab')}
	{#if backupCard}
		{#if data.market.source && data.market.hasToken}
			<form
				method="POST"
				action={`?/backupSource${data.app ? `&app=${backupCard.id}` : ''}`}
				use:enhance={closing(() => backupDialog)}
				class="space-y-4 p-4"
			>
				<input type="hidden" name="id" value={backupCard.id} />
				<input type="hidden" name="kind" value={backupCard.kind} />
				<p class="text-sm">
					Push the saved history of <strong>{backupCard.name}</strong>. This does not list the
					artifact in the Marketplace. Runtime bindings, stored credentials and unsaved edits are
					not sent. Review your Git history for committed secrets before pushing.
				</p>
				{#if sourceLink(backupCard)}
					<input type="hidden" name="slug" value="" />
					<p class="text-sm break-all">
						Destination: <code
							>{sourceLink(backupCard)?.path}:{sourceLink(backupCard)?.branch ?? 'main'}</code
						>
					</p>
				{:else}
					{#key backupCard.id}<MarketplaceProjectFields
							title={backupCard.name}
							namespace={data.market.source.publishTo}
						/>{/key}
					<label class={label}
						>Repository visibility<select name="visibility" class={input}
							><option value="private">Only members I add</option><option value="internal"
								>Eligible users on this GitLab instance</option
							></select
						></label
					>
				{/if}
				<p class="text-xs opacity-80">Artifact topic: <code>{data.market.source.topic}</code></p>
				{#if form?.sourceBackupId === backupCard.id}<p role="alert" class="text-sm text-[#bf616a]">
						{form.message}
					</p>{/if}
				<button class={primary} disabled={pending}
					>{pending ? 'Pushing…' : 'Push saved history'}</button
				>
			</form>
		{:else}
			<p class="p-4 text-sm">
				Your work is still on this install. Close this dialog and connect to GitLab in Marketplace
				before backing up.
			</p>
		{/if}
	{/if}
</dialog>

{#snippet versionControls(card: BackupCard)}
	{@const installed = card.app?.installedRelease ?? card.page?.installedRelease}
	{@const link = sourceLink(card)}
	<section
		class="space-y-2 border-b border-[#d8dee9] p-4 dark:border-[#434c5e]"
		aria-label="GitLab versions"
	>
		<h4 class="text-xs font-semibold tracking-wide uppercase opacity-60">GitLab versions</h4>
		{#if installed}<p class="text-xs opacity-80">
				Installed from <code>{installed.tag}</code> in Marketplace.
			</p>{/if}
		{#if link}
			{#if link.forkOf}
				{@const upstream = card.app?.origin ?? card.page?.origin}
				{#if upstream}<p class="text-xs break-all opacity-80">Fork of {upstream.path}</p>{/if}
				{#if data.canContribute}
					<a
						class={btn}
						href={`https://${link.host}/${link.path}/-/merge_requests/new?${new URLSearchParams({ 'merge_request[source_branch]': link.branch ?? 'main', 'merge_request[target_project_id]': String(link.forkOf) })}`}
						target="_blank"
						rel="noreferrer">Request merge upstream</a
					>
				{/if}
			{/if}
			<p class="text-xs opacity-80">
				Save version captures the latest committed revision and its card image. Only versions you
				publish appear in Marketplace.
			</p>
			<form
				method="POST"
				action={`?/artifactVersion${card.app && data.app ? `&app=${card.id}${draft ? '&working=1' : ''}` : card.page && data.detail ? `&page=${card.id}${page.url.searchParams.get('working') === '1' ? '&working=1' : ''}` : ''}`}
				use:enhance={submit}
			>
				<input type="hidden" name="id" value={card.id} /><input
					type="hidden"
					name="kind"
					value={card.kind}
				/>
				<button class={btn} disabled={pending}>Save version</button>
			</form>
			{#each Object.entries(link.versions ?? {}).sort(([a], [b]) => Number(b.slice(1)) - Number(a.slice(1))) as [tag, version] (tag)}
				<div class="flex items-center gap-2 text-xs">
					<code>{tag}</code><code title={version.commit}>{version.commit.slice(0, 8)}</code>
					{#if version.published}<span>Published</span>{:else}
						<form
							method="POST"
							action={`?/artifactVersion${card.app && data.app ? `&app=${card.id}${draft ? '&working=1' : ''}` : card.page && data.detail ? `&page=${card.id}${page.url.searchParams.get('working') === '1' ? '&working=1' : ''}` : ''}`}
							use:enhance={submit}
						>
							<input type="hidden" name="id" value={card.id} /><input
								type="hidden"
								name="kind"
								value={card.kind}
							/><input type="hidden" name="tag" value={tag} />
							<button class={btn} disabled={pending}><Store size={13} /> Publish {tag}</button>
						</form>
					{/if}
				</div>
			{/each}
			{#if form?.versionArtifactId === card.id}
				{#if form.versionNotice}<p role="status" class="text-xs">
						{form.versionNotice}
					</p>{:else if form.message}<p role="alert" class="text-xs text-[#bf616a]">
						{form.message}
					</p>{/if}
			{/if}
		{:else if ownedOrigin(card)}<p class="text-xs opacity-80">
				This install comes from your GitLab project {ownedOrigin(card)?.path}. Connect to GitLab to
				save and publish new versions there.
			</p>
		{:else if sourceState(card) === 'Installed'}<p class="text-xs opacity-80">
				Fork this artifact in Marketplace to save and publish your own versions.
			</p>
		{:else}<p class="text-xs opacity-80">Back up to GitLab before saving a version.</p>{/if}
	</section>
{/snippet}
