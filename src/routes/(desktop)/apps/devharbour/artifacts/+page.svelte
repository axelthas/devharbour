<script lang="ts">
	import { resolve } from '$app/paths';
	import { deserialize, enhance } from '$app/forms';
	import { afterNavigate, goto, invalidateAll } from '$app/navigation';
	import { captureElement, fileToPreview } from '$lib/previewImage';
	import { page } from '$app/state';
	import { tick } from 'svelte';
	import ArtifactInspector, {
		type InspectorSection
	} from '$lib/components/artifacts/ArtifactInspector.svelte';
	import BrainAccessDialog from '$lib/components/BrainAccessDialog.svelte';
	import ArtifactAgent from '$lib/components/artifacts/ArtifactAgent.svelte';
	import ReleaseLane from '$lib/components/artifacts/ReleaseLane.svelte';
	import PublishedSummary from '$lib/components/artifacts/PublishedSummary.svelte';
	import { publishedRelease } from '$lib/artifactRelease';
	import CopyAppLink from '$lib/components/artifacts/CopyAppLink.svelte';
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
		ChevronDown,
		ImagePlus,
		Camera,
		Sparkles,
		ExternalLink,
		Eye,
		Globe,
		KeyRound,
		Layers,
		PanelRight,
		Pencil,
		Play,
		Plus,
		RefreshCw,
		Search,
		Square,
		Store,
		Trash2,
		X,
		GitMerge,
		Pause,
		Tag
	} from 'lucide-svelte';
	import Timestamp from '$lib/components/artifacts/Timestamp.svelte';
	import ArtifactOpenWith from '$lib/components/artifacts/ArtifactOpenWith.svelte';
	import NetworksPanel from '$lib/components/artifacts/NetworksPanel.svelte';
	import { withArtifactCsp } from '$lib/agentArtifactPreview';
	import { groupArtifactIds, versionMenuRows } from '$lib/artifactFamilies';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let pending = $state(false);
	const access = useBrainAccess();
	let grantOpen = $state(false);
	const editingId = $derived(data.app?.id ?? data.detail?.id);
	let inspectorChoice = $state<{ id: string; section: InspectorSection; tag?: string }>();
	let inspectorButton = $state<HTMLButtonElement>();
	const inspector = $derived(inspectorChoice?.id === editingId ? inspectorChoice : undefined);

	afterNavigate(({ from, to }) => {
		const id = to?.url.searchParams.get('app') ?? to?.url.searchParams.get('page');
		const previousId = from?.url.searchParams.get('app') ?? from?.url.searchParams.get('page');
		if (id !== previousId) {
			inspectorChoice = undefined;
			grantOpen = false;
		}
		const section = to?.url.searchParams.get('inspector');
		if (id && (section === 'details' || section === 'versions')) inspectorChoice = { id, section };
	});

	/** Open one Inspector section, optionally focused on a version tag. */
	async function openInspector(id: string, section: InspectorSection, tag?: string) {
		inspectorChoice = { id, section, tag };
		if (!tag) return;
		await tick();
		if (inspectorChoice?.id === id && inspectorChoice.tag === tag)
			document
				.querySelector('#artifact-inspector [data-current-version]')
				?.scrollIntoView({ block: 'nearest' });
	}

	/** Close the docked Inspector and return focus to its toolbar button. */
	function closeInspector() {
		inspectorChoice = undefined;
		inspectorButton?.focus();
	}

	let activityChoice = $state<{ id: string; open: boolean }>();
	let brimiBusy = $state<Record<string, boolean>>({});
	const activityOpen = $derived(
		activityChoice?.id === editingId ? activityChoice?.open !== false : Boolean(editingId)
	);
	let selectedVariants = $state<Record<string, string>>({});
	let previewRevision = $state(0);
	let pageFrame = $state<HTMLIFrameElement>();
	let imageResult = $state<{ id: string; text: string; busy: boolean }>();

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

	/** Run one card image action and keep its result scoped to the artifact. */
	async function imageAction(id: string, work: () => Promise<void>, done: string) {
		if (imageResult?.busy) return;
		imageResult = { id, text: 'Working…', busy: true };
		let text = done;
		try {
			await work();
		} catch (cause) {
			text =
				cause instanceof Error && cause.name !== 'NotAllowedError'
					? cause.message
					: 'Image action cancelled.';
		}
		imageResult = { id, text, busy: false };
	}

	/** Copy a card image request for the artifact's Brimi conversation. */
	function askBrimi(card: {
		kind: 'webapp' | 'page';
		id: string;
		name: string;
		description?: string;
	}) {
		const text = `Create a 1280×800 PNG card image for the DevHarbour ${card.kind === 'page' ? 'Page' : 'web app'} "${card.name}" (artifact id ${card.id}).${card.description ? ` It is for: ${card.description}` : ''} Keep it under 480 KB and set it with artifact_set_preview.`;
		void imageAction(
			card.id,
			async () => {
				try {
					await navigator.clipboard.writeText(text);
				} catch {
					throw new Error('Could not copy the image request. Ask Brimi in chat instead.');
				}
				activityChoice = { id: card.id, open: true };
			},
			'Image request copied. Paste it into the Brimi chat.'
		);
	}
	/** A live grant is access, not necessarily a running command. */
	function artifactGrant(id: string) {
		return access?.status?.grants.find((grant) => grant.artifactId === id);
	}
	let filter = $state<'all' | 'webapp' | 'page' | 'progress'>('all');
	let forkDialog = $state<HTMLDialogElement>();
	let discardDialog = $state<HTMLDialogElement>();
	let discard = $state<{
		id: string;
		kind: 'page' | 'webapp';
		revision: string;
		branch?: string;
	}>();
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
	const library = resolve('/(desktop)/apps/devharbour/artifacts');
	const stripTab =
		'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-t-md border-t-2 border-transparent px-3 opacity-75 hover:bg-[#d8dee9]/70 hover:opacity-100 dark:hover:bg-[#434c5e]/60';
	const stripTabOn = 'border-t-[#5e81ac]! bg-[#eceff4] opacity-100! dark:bg-[#2e3440]';
	/** The branch that the working view shows. The server selects the only branch when none is named. */
	const branchName = $derived(page.url.searchParams.get('branch') ?? data.app?.branch);
	/** The version that a new branch starts from, while its form is open. */
	let newBranch = $state<string>();
	/** The branch that waits for a second click before it is deleted. */
	let deletingBranch = $state<string>();

	type AppBranch = NonNullable<typeof data.app>['branches'][number];

	/** The release card of the open web app. */
	function appCard(app: NonNullable<typeof data.app>): BackupCard {
		return { id: app.id, name: app.name, kind: 'webapp', app };
	}

	/** The link to the working view of one branch. */
	function branchHref(id: string, branch: string) {
		return `${library}?${new URLSearchParams({ app: id, working: '1', branch })}`;
	}

	/** The commit that the release lane tracks for the viewed branch: its head, or the version that merged it. */
	function laneCommit(app: NonNullable<typeof data.app>) {
		const entry = app.branches.find((item) => item.name === branchName);
		const merged =
			entry?.merged && entry.saved === entry.merged.commit
				? app.sourceLink?.versions?.[entry.merged.tag]
				: undefined;
		if (merged) return merged.workingCommit ?? merged.commit;
		return app.draft?.saved ?? app.draft?.base ?? app.commit;
	}

	type Status = 'running' | 'draft' | 'stopped';
	type Card = {
		kind: 'webapp' | 'page';
		id: string;
		name: string;
		href: string;
		date: string;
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
				date: app.updatedAt,
				updated: app.updatedAt,
				search: `${app.name} ${app.description ?? ''} ${app.source?.remote ?? ''}`,
				description: app.description,
				status: app.started
					? 'running'
					: app.branches.some((entry) => entry.active)
						? 'draft'
						: 'stopped',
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
				date: item.updated,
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
	/** Local versions of one web app install, newest first, with the state of each runner. */
	function cardVersions(card: Card) {
		const app = card.app;
		if (!app) return [];
		const rows: Record<string, string> = { ...app.installedVersions };
		if (app.installedRelease) rows[app.installedRelease.tag] = app.installedRelease.commit;
		for (const [tag, value] of Object.entries(app.sourceLink?.versions ?? {}))
			rows[tag] = value.workingCommit ?? value.commit;
		return Object.entries(rows)
			.map(([tag, commit]) => ({
				tag,
				commit,
				viewed: commit === app.commit,
				running: app.runningCommits.includes(commit)
			}))
			.sort((a, b) => Number(b.tag.slice(1)) - Number(a.tag.slice(1)));
	}

	/** One card menu row per project and version. Installs of one project share their rows. */
	function versionMenu(card: Card, selected: Card) {
		return versionMenuRows(
			(card.variants ?? [card]).map((entry) => {
				const fallback = variantLabel(entry);
				const parts = fallback.split(' · ');
				return {
					entry,
					name: parts[0].replace(/ v\d+$/, ''),
					owner: parts.length > 2 ? parts[1] : undefined,
					fallback,
					versions: cardVersions(entry)
				};
			}),
			selected.id
		);
	}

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
		if (link?.pushedBranches && card.app) {
			const pending = card.app.branches.some(
				({ name, saved, base }) =>
					link.pushedBranches?.[name === 'main' ? 'devharbour/main' : name] !== (saved ?? base)
			);
			return pending ? 'Unpushed changes' : 'Synced';
		}
		const commit =
			card.app?.draft?.saved ?? card.app?.draft?.base ?? card.app?.commit ?? card.page?.commit;
		if (!link?.pushed) return 'Local only';
		return commit === link.pushed ? 'Synced' : 'Unpushed changes';
	}

	function askDiscard(id: string, kind: 'page' | 'webapp', revision: string, branch?: string) {
		discard = { id, kind, revision, branch };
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

	/** Preserve the workflow's commit and agent guards for release actions in the Inspector. */
	function releaseActionsReady(card: BackupCard) {
		const app = data.app;
		return (
			!brimiBusy[card.id] &&
			!artifactGrant(card.id)?.runningExecutions &&
			!data.detail?.workingUpdated &&
			(!app?.draft || (draft && Boolean(app.work) && !app.work?.files.length))
		);
	}

	/** Offer a tag only for a committed revision not already saved as a version. */
	function nextVersionAllowed(card: BackupCard) {
		if (!releaseActionsReady(card)) return false;
		const commit =
			data.app?.draft?.saved ?? data.app?.draft?.base ?? data.app?.commit ?? data.detail?.commit;
		return !Object.values(sourceLink(card)?.versions ?? {}).some(
			(version) => (version.workingCommit ?? version.commit) === commit
		);
	}

	/** Follow Brimi to the working preview when the turn finishes. */
	async function reviewBrimi(id: string, kind: 'page' | 'webapp') {
		if (editingId !== id) return;
		const search = new URLSearchParams({ [kind === 'page' ? 'page' : 'app']: id, working: '1' });
		if (page.url.search === `?${search}`) await invalidateAll();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- query parameters append to a resolved route
		else await goto(`${library}?${search}`);
	}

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

	/** One loaded preview per running version, so a switch shows its page at once, with its state. */
	let versionFrames = $state<Record<string, HTMLIFrameElement | null>>({});
	/** One loaded preview per running branch, so a switch between branches shows its page at once. */
	let branchFrames = $state<Record<string, HTMLIFrameElement | null>>({});
	/** The version that a pending View shows before the server confirms it. */
	let pendingView = $state<string>();
	const shownCommit = $derived(pendingView ?? data.app?.commit ?? '');
	const appFrame = $derived(
		page.url.searchParams.get('working') === '1'
			? (branchFrames[branchName ?? ''] ?? undefined)
			: (versionFrames[shownCommit] ?? undefined)
	);

	/** Show a running version at once, then let the server record it as the viewed version. */
	function viewing(commit: string): Parameters<typeof enhance>[1] {
		return () => {
			pending = true;
			if (data.app?.runningCommits.includes(commit)) pendingView = commit;
			return async ({ update }) => {
				try {
					await update({ reset: false });
				} finally {
					pending = false;
					pendingView = undefined;
				}
			};
		};
	}

	/** Submit the new-branch form and close it when the branch opens. */
	const creating: Parameters<typeof enhance>[1] = () => {
		pending = true;
		return async ({ result, update }) => {
			try {
				if (result.type === 'redirect') newBranch = undefined;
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
	{@const commit =
		card.app?.draft?.saved ?? card.app?.draft?.base ?? card.app?.commit ?? card.page?.commit}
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

{#snippet branchSave(app: NonNullable<typeof data.app>, locked: boolean)}
	{@const entry = app.branches.find((item) => item.name === branchName)}
	{@const card = appCard(app)}
	{@const head = entry?.saved ?? entry?.base}
	{@const target = app.sourceLink?.branch ?? 'main'}
	{#if entry && !locked}
		{#if ownedOrigin(card)}{@render connectSource(card)}{:else if sourceLink(card)}
			{#if head !== entry.base && head !== entry.merged?.commit}
				<form
					method="POST"
					action={`?/saveBranch&${new URLSearchParams({ app: app.id, working: '1', branch: entry.name })}`}
					use:enhance={submit}
				>
					<input type="hidden" name="id" value={app.id} /><input
						type="hidden"
						name="branch"
						value={entry.name}
					/>
					<button
						class={primary}
						disabled={pending}
						title={`Merge ${entry.name} into ${target} and tag the next version`}
						><GitMerge size={14} /> Save version</button
					>
				</form>
			{:else if entry.merged && head === entry.merged.commit}
				{@const tag = entry.merged.tag}
				{#if app.availableVersions.some((version) => version.tag === tag && !version.listed) && releaseActionsReady(card)}
					<form
						method="POST"
						action={`?/artifactVersion&${new URLSearchParams({ app: app.id, working: '1', branch: entry.name })}`}
						use:enhance={submit}
					>
						<input type="hidden" name="id" value={app.id} /><input
							type="hidden"
							name="kind"
							value="webapp"
						/><input type="hidden" name="tag" value={tag} />
						<button class={primary} disabled={pending}><Store size={14} /> Publish {tag}</button>
					</form>
				{/if}
			{/if}
		{/if}
	{/if}
{/snippet}

{#snippet stopRunners(id: string, back: 'app' | 'working' | 'library', button = btn)}
	<form method="POST" action={`?/stop&app=${id}`} use:enhance={submit}>
		<input type="hidden" name="id" value={id} /><input type="hidden" name="return" value={back} />
		<button
			class={button}
			disabled={pending}
			title="Stop the runner of this version. Branches keep running."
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
	{:else}<a class={btn} href={`${resolve('/(desktop)/apps/devharbour/artifacts')}?view=marketplace`}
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
		{#if form.versionConnectionsReview}
			<a class="ml-2 underline" href={`${library}?review=${form.versionConnectionsReview}`}
				>Review service connections</a
			>
		{/if}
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
			class="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-[#d8dee9] px-2 py-1 dark:border-[#434c5e]"
		>
			{@render back()}
			<Globe size={16} class="shrink-0 opacity-60" />
			<h2 class="min-w-0 truncate text-sm font-semibold">{app.name}</h2>
			{#if !appEditable}{@render readOnly()}{/if}
			{@render status(
				app.started ? 'running' : app.branches.some((entry) => entry.active) ? 'draft' : 'stopped'
			)}
			<div class="flex-1"></div>
			{#if draft}
				{#if app.draft?.active}
					<span class="hidden truncate text-xs opacity-60 xl:inline"
						>Branch <code>{branchName}</code> · edit in <code>/app</code>{app.draft.saved
							? ` · saved ${app.draft.saved.slice(0, 8)}`
							: ''}</span
					>
				{/if}
				{#if app.checkoutMissing}
					<span class="text-xs opacity-70"
						>Host checkout missing. Restore only recovers pushed commits.</span
					>
					{#if appEditable && branchName && app.sourceLink?.pushedBranches?.[branchName === 'main' ? 'devharbour/main' : branchName]}
						<form
							method="POST"
							action={`?/restoreCheckout&${new URLSearchParams({ app: app.id, working: '1', branch: branchName })}`}
							use:enhance={submit}
						>
							<input type="hidden" name="id" value={app.id} />
							<input type="hidden" name="branch" value={branchName} />
							<button class={btn} disabled={pending}>Restore checkout from GitLab</button>
						</form>
					{/if}
				{:else if app.draft?.active && app.draft.id && appEditable && app.draft.devcontainer}
					<ArtifactOpenWith
						runner={app.draft.id}
						runnerName={app.draft.name}
						checkout={app.draft.checkout}
						branch={branchName}
						vscodeSshHost={data.vscodeSshHost}
						disabled={pending}
					/>
				{:else if app.draft?.active && appEditable && !app.draft.devcontainer}
					<span class="text-xs opacity-60">Pause and resume to open this branch in an editor.</span>
				{/if}

				{#if app.work?.files.length && appEditable && !app.draft?.checkout}<button
						type="button"
						class={btn}
						disabled={pending || brimiBusy[app.id] || Boolean(artifactGrant(app.id))}
						onclick={() => app.work && askDiscard(app.id, 'webapp', app.work.tree, branchName)}
						>Discard</button
					>{/if}
				{@render branchSave(
					app,
					!appEditable ||
						Boolean(brimiBusy[app.id]) ||
						Boolean(app.draft && (!app.work || app.work.files.length))
				)}
				{#if app.work?.files.length && appEditable}
					<form method="POST" action={`?/save&app=${app.id}&working=1`} use:enhance={submit}>
						<input type="hidden" name="id" value={app.id} />
						<input type="hidden" name="tree" value={app.work.tree} /><input
							type="hidden"
							name="branch"
							value={branchName ?? ''}
						/>
						<button
							class={publishable ? btn : primary}
							disabled={pending ||
								brimiBusy[app.id] ||
								Boolean(artifactGrant(app.id)?.runningExecutions)}>Commit changes</button
						>
					</form>
				{/if}
				{#if app.draft?.active && !brimiBusy[app.id]}
					<form method="POST" action={`?/pause&app=${app.id}`} use:enhance={submit}>
						<input type="hidden" name="id" value={app.id} /><input
							type="hidden"
							name="branch"
							value={branchName ?? ''}
						/>
						<button
							class={btn}
							disabled={pending}
							title="Stop the container of this branch. Its files and commits stay."
							><Pause size={14} /> Pause</button
						>
					</form>
				{/if}
			{:else}
				{#if !app.draft && !brimiBusy[app.id]}{@render connectSource({
						id: app.id,
						name: app.name,
						kind: 'webapp',
						app
					})}{/if}
				{#if app.started}{@render stopRunners(app.id, 'app')}{/if}
				{#if !app.started}
					<form method="POST" action={`?/start&app=${app.id}`} use:enhance={submit}>
						<input type="hidden" name="id" value={app.id} />
						<button class={primary} disabled={pending}><Play size={14} /> Start</button>
					</form>
				{/if}
			{/if}
			<span class="mx-1 h-5 w-px bg-[#d8dee9] dark:bg-[#434c5e]" aria-hidden="true"></span>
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
			{@render inspectorToggle(app.id)}
		</header>
		{#if 'networks' in data && data.networks?.missing.length}
			<div role="status" class="flex shrink-0 items-center gap-2 bg-[#ebcb8b]/20 px-4 py-2 text-sm">
				<p class="flex-1">
					Previously connected Docker {data.networks.missing.length === 1
						? 'network is'
						: 'networks are'}
					no longer available: {data.networks.missing.map(({ name }) => name).join(', ')}. The app
					can run without them, but some data or services may be unavailable.
				</p>
				<button type="button" class={btn} onclick={() => void openInspector(app.id, 'networks')}>
					Manage networks
				</button>
			</div>
		{/if}
		<nav
			class="flex min-h-10 shrink-0 items-end gap-1 overflow-x-auto border-b border-[#d8dee9] bg-[#e5e9f0] px-2 pt-1.5 text-xs dark:border-[#434c5e] dark:bg-[#2b303b]"
			aria-label="Versions and branches"
		>
			{#each app.availableVersions.filter((version) => version.running || version.commit === app.commit) as version (version.tag)}
				{@const shown = !draft && version.commit === shownCommit}
				<form
					method="POST"
					action={`?/selectVersion&app=${app.id}`}
					use:enhance={viewing(version.commit)}
					class="flex"
				>
					<input type="hidden" name="id" value={app.id} /><input
						type="hidden"
						name="tag"
						value={version.tag}
					/><input type="hidden" name="from" value="switcher" />
					<button class={[stripTab, shown && stripTabOn]} aria-pressed={shown} disabled={pending}>
						<Tag size={12} class="opacity-60" /><code class="font-semibold">{version.tag}</code>
						<span
							class="size-1.5 rounded-full {version.running
								? 'bg-[#4c7a3d] dark:bg-[#a3be8c]'
								: 'bg-current opacity-40'}"
						></span>
					</button>
				</form>
			{/each}
			{#if !app.availableVersions.some((version) => version.commit === app.commit)}
				<a
					class={[stripTab, !draft && stripTabOn]}
					aria-current={!draft ? 'page' : undefined}
					href={`${library}?app=${app.id}`}
					><Tag size={12} class="opacity-60" /><code
						>{app.release.tag ??
							(app.initialScaffold ? 'Initial scaffold' : app.commit.slice(0, 8))}</code
					></a
				>
			{/if}
			{#each app.branches as entry (entry.name)}
				{@const shown = draft && entry.name === branchName}
				<a
					class={[stripTab, shown && stripTabOn]}
					aria-current={shown ? 'page' : undefined}
					data-branch-tab={entry.name}
					href={branchHref(app.id, entry.name)}
				>
					<GitBranch size={12} class="text-[#9a6b12] dark:text-[#ebcb8b]" /><code
						class="font-semibold">{entry.name}</code
					>
					{#if entry.baseTag}<span class="opacity-65">from {entry.baseTag}</span>{/if}
					<span
						class="size-1.5 rounded-full {entry.active
							? 'bg-[#4c7a3d] dark:bg-[#a3be8c]'
							: 'bg-current opacity-40'}"
					></span>
				</a>
			{/each}
			{#if appEditable}
				<button
					type="button"
					class="mb-1 ml-1 inline-flex shrink-0 items-center gap-1.5 self-center rounded-md px-2.5 py-1 opacity-80 hover:bg-[#d8dee9] hover:opacity-100 dark:hover:bg-[#434c5e]"
					onclick={() => (newBranch = app.release.tag ?? app.availableVersions[0]?.tag ?? '')}
					><Plus size={13} /> New branch</button
				>
			{/if}
		</nav>
		{#if newBranch !== undefined && appEditable}
			<form
				method="POST"
				action={`?/edit&app=${app.id}`}
				use:enhance={creating}
				class="flex shrink-0 flex-wrap items-end gap-3 border-b border-[#d8dee9] bg-[#eceff4] px-3 py-3 text-xs dark:border-[#434c5e] dark:bg-[#353d4b]"
				aria-label="New branch"
			>
				<input type="hidden" name="id" value={app.id} />
				{#if app.availableVersions.length}
					<label class="grid gap-1"
						><span class="font-semibold tracking-wide uppercase opacity-70">From version</span>
						<select
							name="from"
							bind:value={newBranch}
							class="h-8 rounded-md border border-[#d8dee9] bg-transparent px-2 font-mono text-sm dark:border-[#4c566a]"
						>
							{#each app.availableVersions as version (version.tag)}<option value={version.tag}
									>{version.tag}</option
								>{/each}
						</select></label
					>
				{/if}
				<label class="grid min-w-40 flex-1 gap-1"
					><span class="font-semibold tracking-wide uppercase opacity-70">Branch name</span>
					<input
						name="branch"
						required
						maxlength="40"
						pattern={'[a-z0-9][a-z0-9\\-]{0,39}'}
						placeholder="for example dark-mode"
						class="h-8 rounded-md border border-[#d8dee9] bg-transparent px-2.5 font-mono text-sm dark:border-[#4c566a]"
					/></label
				>
				<button class={primary} disabled={pending}><GitBranch size={14} /> Create branch</button>
				<button type="button" class={btn} onclick={() => (newBranch = undefined)}>Cancel</button>
				<p class="basis-full opacity-75">
					{app.availableVersions.length
						? 'The branch is a working copy of that version in its own container. The version does not change.'
						: 'This app has no version. The branch starts from its current revision.'}
				</p>
			</form>
		{/if}
		{#if form?.branchNotice}
			<p role="status" class="border-b border-[#a3be8c]/35 bg-[#a3be8c]/10 px-4 py-2 text-sm">
				{form.branchNotice}
				{#if form.mergeRequest}<a
						class="ml-2 underline"
						href={form.mergeRequest}
						target="_blank"
						rel="external noreferrer">Open the merge request</a
					>{/if}
			</p>
		{/if}
		{#if draft && form?.branchConflict && form.branchConflict.branch === branchName}
			{@const conflict = form.branchConflict}
			{@const target = app.sourceLink?.branch ?? 'main'}
			<div
				role="alert"
				class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-[#ebcb8b]/60 bg-[#ebcb8b]/15 px-3 py-3 text-xs"
			>
				<div class="min-w-64 flex-1">
					<p class="text-sm font-medium">
						<code>{target}</code> changed {conflict.files.length}
						{conflict.files.length === 1 ? 'file' : 'files'} that <code>{conflict.branch}</code> also
						changed
					</p>
					<p class="mt-0.5 font-mono opacity-80">{conflict.files.join(' · ')}</p>
					<p class="mt-1 opacity-75">
						The version is not saved. The branch and {target} do not change until you select an option.
					</p>
				</div>
				{#each [{ mode: 'overwrite', label: `Overwrite ${target}`, hint: `Keep the files of the branch. The history of ${target} stays.` }, { mode: 'gitlab', label: 'Resolve on GitLab', hint: 'Push the branch and open a merge request.' }] as choice (choice.mode)}
					<form
						method="POST"
						action={`?/saveBranch&${new URLSearchParams({ app: app.id, working: '1', branch: conflict.branch })}`}
						use:enhance={submit}
					>
						<input type="hidden" name="id" value={app.id} /><input
							type="hidden"
							name="branch"
							value={conflict.branch}
						/><input type="hidden" name="mode" value={choice.mode} />
						<button class={btn} disabled={pending} title={choice.hint}>{choice.label}</button>
					</form>
				{/each}
				<a class={btn} href={branchHref(app.id, conflict.branch)}>Cancel</a>
			</div>
		{/if}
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
				commit={laneCommit(app)}
				{...appRelease}
				onVersions={(tag) => void openInspector(app.id, 'versions', tag)}
			/>
		{:else}
			<PublishedSummary
				release={app.release}
				commit={app.commit}
				onVersions={(tag) => void openInspector(app.id, 'versions', tag)}
			>
				{#if appEditable}
					<button
						type="button"
						class="{btn} ml-auto"
						title="Create a working copy of this version in its own container"
						onclick={() => (newBranch = app.release.tag ?? '')}
						><GitBranch size={14} /> Branch from {app.release.tag ?? 'this revision'}</button
					>
				{/if}
			</PublishedSummary>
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
							? 'The branch matches its last commit.'
							: 'Changes not checked. Refresh when the agent is idle.'}
					</p>{/if}
				<button type="button" class={btn} onclick={() => void invalidateAll()}
					>Refresh changes</button
				>
			</div>
		{/if}

		{#if grantOpen && app.draft?.id && access}<BrainAccessDialog
				{access}
				container={{ id: app.draft.id, projectName: app.draft.name }}
				grant={access.grantFor(app.draft.id)}
				onClose={() => (grantOpen = false)}
			/>{/if}
		<div class="@container/artifact-editor min-h-0 flex-1 overflow-auto">
			<div
				class="flex min-h-full flex-col @3xl/artifact-editor:h-full @3xl/artifact-editor:flex-row"
			>
				{#if activityOpen && appEditable && !(draft && app.draft)}
					<aside
						class="flex w-full shrink-0 flex-col items-start gap-3 border-b border-[#d8dee9] p-4 text-sm @3xl/artifact-editor:w-80 @3xl/artifact-editor:border-r @3xl/artifact-editor:border-b-0 dark:border-[#434c5e]"
						aria-label="Brimi"
					>
						<p class="font-medium">Brimi works on a branch</p>
						<p class="opacity-75">
							A version does not change. Create a branch from a version, or select a branch in the
							strip. Each branch has its own conversation.
						</p>
						<button
							type="button"
							class={primary}
							onclick={() => (newBranch = app.release.tag ?? app.availableVersions[0]?.tag ?? '')}
							><GitBranch size={14} /> New branch</button
						>
					</aside>
				{:else if activityOpen && draft && (appEditable || artifactGrant(app.id))}
					{#key `${app.id}:${branchName ?? ''}`}<ArtifactAgent
							id={app.id}
							branch={branchName}
							runner={app.branches.find((entry) => entry.name === branchName)?.runner}
							kind="webapp"
							name={app.name}
							editable={appEditable}
							initialActivity={page.url.searchParams.get('activity') === '1'}
							onAccess={draft && app.draft?.id && access ? () => (grantOpen = true) : undefined}
							onClose={() => (activityChoice = { id: app.id, open: false })}
							onSettled={() => void reviewBrimi(app.id, 'webapp')}
							onBusy={(busy) => {
								brimiBusy[app.id] = busy;
							}}
						/>{/key}
				{/if}
				<div class="relative flex min-h-72 min-w-0 flex-1 flex-col @3xl/artifact-editor:min-h-0">
					<!-- Fixed order: the browser reloads a frame that moves in the document. -->
					{#each app.runningCommits
						.filter((commit) => commit !== app.commit || app.started)
						.sort() as commit (commit)}
						{@const shown = !draft && commit === shownCommit}
						<iframe
							bind:this={versionFrames[commit]}
							data-version-frame={commit}
							class="min-h-0 w-full flex-1 border-0 bg-white"
							class:hidden={!shown}
							title={shown ? app.name : `${app.name} ${commit.slice(0, 8)}`}
							src={`${resolve('/api/artifacts/[id]/frame', { id: app.id })}?commit=${commit}`}
						></iframe>
					{/each}
					{#each app.branches
						.filter((entry) => entry.active)
						.sort((a, b) => a.name.localeCompare(b.name)) as entry (entry.name)}
						{@const shown = draft && entry.name === branchName}
						<iframe
							bind:this={branchFrames[entry.name]}
							data-branch-frame={entry.name}
							class="min-h-0 w-full flex-1 border-0 bg-white"
							class:hidden={!shown}
							title={`Branch ${entry.name}: ${app.name}`}
							src={`${resolve('/api/artifacts/[id]/frame', { id: app.id })}?${new URLSearchParams({ draft: '1', branch: entry.name })}`}
						></iframe>
					{/each}
					{#if draft ? app.draft?.active : shownCommit === app.commit ? app.started : app.runningCommits.includes(shownCommit)}{:else}
						<div
							class="grid flex-1 place-content-center justify-items-center gap-3 p-8 text-center"
						>
							<span
								class="grid size-12 place-items-center rounded-xl bg-[#e5e9f0] dark:bg-[#3b4252]"
								aria-hidden="true"><Globe size={22} /></span
							>
							<p class="font-medium">
								{draft ? (app.draft ? 'Branch paused' : 'No branch selected') : 'Web app stopped'}
							</p>
							<p class="max-w-sm text-sm opacity-70">
								{draft
									? app.draft
										? 'Start the container of this branch to see its preview. Its files and commits are kept.'
										: 'Select a branch in the strip, or create a branch from a version.'
									: 'Start builds the selected revision offline and opens it on its own origin.'}
							</p>
							{#if !draft || app.draft}
								<form
									method="POST"
									action={draft ? `?/edit&app=${app.id}&draft=1` : `?/start&app=${app.id}`}
									use:enhance={submit}
								>
									<input type="hidden" name="id" value={app.id} />
									{#if draft && branchName}<input
											type="hidden"
											name="branch"
											value={branchName}
										/>{/if}
									<button class={primary} disabled={pending}
										><Play size={14} />
										{pending ? 'Working…' : draft ? 'Start branch' : 'Start'}</button
									>
								</form>
							{/if}
						</div>
					{/if}
				</div>
				{#if inspector}
					<ArtifactInspector
						section={inspector.section}
						onSection={(section) => void openInspector(app.id, section)}
						onClose={closeInspector}
					>
						{#snippet details()}
							{@render inspectorDetails(
								{ id: app.id, kind: 'webapp', name: app.name, app },
								appFrame,
								Boolean(draft ? app.draft?.active : app.started)
							)}
							<div class="px-4 pb-4">
								<CopyAppLink id={app.id} name={app.name} buttonClass={btn} />
							</div>
						{/snippet}
						{#snippet versions()}
							{@render versionControls({ id: app.id, kind: 'webapp', name: app.name, app })}
						{/snippet}
						{#snippet networks()}
							{#if 'networks' in data && data.networks}
								<NetworksPanel
									appId={app.id}
									{draft}
									branch={branchName}
									networks={data.networks}
									{pending}
									{submit}
								/>
							{:else}
								<p class="p-4 text-sm" role="status">Could not load networks.</p>
							{/if}
							<div class="space-y-2 border-t border-[#d8dee9] p-4 dark:border-[#434c5e]">
								<h4 class="text-xs font-semibold uppercase opacity-70">Service connections</h4>
								{#if app.manifest.needs.length}
									<form method="POST" action={`?/connections&app=${app.id}`} use:enhance={submit}>
										<input type="hidden" name="id" value={app.id} />
										<button class={btn} title="Review service connections" disabled={pending}
											><Cable size={16} /></button
										>
									</form>
								{:else}<p class="text-sm opacity-75">This app requests no services.</p>{/if}
							</div>
						{/snippet}
					</ArtifactInspector>
				{/if}
			</div>
		</div>
	</section>
{:else if data.review}
	{@const item = data.review}
	<section class="h-full overflow-auto p-6" aria-label="Review Git install">
		<div class="mx-auto max-w-3xl space-y-4">
			<a
				href={resolve('/(desktop)/apps/devharbour/artifacts')}
				class="inline-flex items-center gap-1 text-sm underline"><ArrowLeft size={16} /> Library</a
			>
			<h2 class="text-2xl font-semibold">
				{item.change
					? item.change.runVersion
						? `Run ${item.change.versionTag} for`
						: item.change.rebind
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
							? item.change.runVersion
								? `Run ${item.change.versionTag}`
								: item.change.rebind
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
			class="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-[#d8dee9] px-2 py-1 dark:border-[#434c5e]"
		>
			{@render back()}
			<FileCode2 size={16} class="shrink-0 opacity-60" />
			<h2 class="min-w-0 flex-1 truncate text-sm font-semibold">{detail.name}</h2>
			{#if !pageEditable}{@render readOnly()}{/if}
			{@render nextRelease(
				pageCard,
				!pageEditable || Boolean(detail.workingUpdated || brimiBusy[detail.id])
			)}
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
					href={`${resolve('/(desktop)/apps/devharbour/agent')}?${new URLSearchParams({ session: detail.session })}`}
					><Bot size={14} /> Continue in Agent</a
				>{/if}
			{@render inspectorToggle(detail.id)}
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
			onVersions={(tag) => void openInspector(detail.id, 'versions', tag)}
		/>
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
		<div class="@container/artifact-editor min-h-0 flex-1 overflow-auto">
			<div
				class="flex min-h-full flex-col @3xl/artifact-editor:h-full @3xl/artifact-editor:flex-row"
			>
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
					class="min-h-72 min-w-0 flex-1 border-0 bg-white @3xl/artifact-editor:min-h-0"
					title={detail.name}
					sandbox="allow-scripts"
					referrerpolicy="no-referrer"
					srcdoc={withArtifactCsp(workingPage ? workingPage.html : detail.html)}
				></iframe>
				{#if inspector}
					<ArtifactInspector
						section={inspector.section}
						onSection={(section) => void openInspector(detail.id, section)}
						onClose={closeInspector}
					>
						{#snippet details()}
							{@render inspectorDetails(pageCard, pageFrame, true)}
						{/snippet}
						{#snippet versions()}
							{@render versionControls(pageCard)}
						{/snippet}
					</ArtifactInspector>
				{/if}
			</div>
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
					data-sveltekit-preload-data="false"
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
								class="relative flex flex-col rounded-xl border border-[#d8dee9] bg-white shadow-sm has-[details[open]]:z-10 dark:border-[#434c5e] dark:bg-[#3b4252]"
							>
								<a
									href={variant.href}
									data-sveltekit-preload-data="false"
									class="block overflow-hidden rounded-t-xl hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[#5e81ac]"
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
								<div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
									{@render cardMetadata(variant)}
									{#if versionMenu(card, variant).length > 1}
										{@const menu = versionMenu(card, variant)}
										{@const shown = menu.find((row) => row.current)?.label ?? variantLabel(variant)}
										{@const others = (variant.app?.runningCommits ?? []).filter(
											(commit) => commit !== variant.app?.commit
										).length}
										<details class="relative ml-auto shrink-0">
											<summary
												class="flex cursor-pointer list-none items-center gap-1 rounded border border-[#d8dee9] px-1.5 py-0.5 text-xs hover:bg-[#e5e9f0] dark:border-[#4c566a] dark:hover:bg-[#434c5e] [&::-webkit-details-marker]:hidden"
												title={shown}
											>
												<span class="max-w-36 truncate">{shown.split(' · ')[0]}</span>
												{#if others}<span
														class="size-1.5 shrink-0 rounded-full bg-[#a3be8c]"
														title={`${others} other ${others === 1 ? 'version runs' : 'versions run'}`}
													></span>{/if}
												<ChevronDown size={12} />
												<span class="sr-only">. {menu.length} versions. Selected: {shown}</span>
											</summary>
											<ul
												data-version-menu
												class="absolute right-0 bottom-full z-20 mb-1 grid w-60 max-w-[calc(100vw-2rem)] gap-0.5 rounded-md border border-[#d8dee9] bg-white p-1 shadow-lg dark:border-[#4c566a] dark:bg-[#3b4252]"
											>
												{#each menu as row (row.key)}
													<li>
														<form method="POST" action="?/selectVersion" use:enhance={submit}>
															<input type="hidden" name="id" value={row.entry.id} />
															<input type="hidden" name="tag" value={row.tag} />
															<input type="hidden" name="from" value="library" />
															<button
																type={row.post ? 'submit' : 'button'}
																class="w-full rounded px-2 py-1.5 text-left text-xs hover:bg-[#e5e9f0] aria-pressed:font-semibold dark:hover:bg-[#434c5e]"
																aria-pressed={row.current}
																disabled={row.post && pending}
																onclick={(event) => {
																	if (card.family)
																		selectedVariants = {
																			...selectedVariants,
																			[card.family]: row.entry.id
																		};
																	const list = event.currentTarget.closest('details');
																	if (list) list.open = false;
																	list?.querySelector('summary')?.focus();
																}}>{row.current ? '✓ ' : ''}{row.label}</button
															>
														</form>
													</li>
												{/each}
											</ul>
										</details>
									{/if}
								</div>
								<div
									class="mt-auto flex items-center gap-2 border-t border-[#d8dee9] px-3 py-2 dark:border-[#434c5e]"
								>
									<span
										class="min-w-0 flex-1 truncate text-xs opacity-75"
										title={`Updated ${variant.updated}`}
										>Updated <Timestamp value={variant.updated} dateOnly /></span
									>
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
								<a class={btn} href={resolve('/(desktop)/apps/devharbour/agent')}
									><Bot size={16} /> Open Agent</a
								>
							</div>
						{/if}
					</div>
				{/if}
			</div>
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
			action={`?/discardWorking&${new URLSearchParams({ [discard.kind === 'page' ? 'page' : 'app']: discard.id, working: '1', ...(discard.branch ? { branch: discard.branch } : {}) })}`}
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
			{#if discard.branch}<input type="hidden" name="branch" value={discard.branch} />{/if}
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
			Pages come from Agent sessions. <a
				class="underline"
				href={resolve('/(desktop)/apps/devharbour/agent')}>Open Agent</a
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

{#snippet inspectorToggle(id: string)}
	<button
		bind:this={inspectorButton}
		type="button"
		class={iconBtn}
		aria-label="Artifact Inspector"
		title="Artifact Inspector"
		aria-expanded={Boolean(inspector)}
		aria-controls={inspector ? 'artifact-inspector' : undefined}
		onclick={() => (inspector ? closeInspector() : void openInspector(id, 'details'))}
	>
		<PanelRight size={16} />
	</button>
{/snippet}

{#snippet cardMetadata(card: Card)}
	{@const app = card.app}
	{@const item = card.page}
	{@const current = publishedRelease({
		commit: app?.commit ?? item?.commit ?? '',
		versions: sourceLink(card)?.versions,
		installed: app?.installedRelease ?? item?.installedRelease,
		installedVersions: app?.installedVersions,
		listedTag: sourceLink(card) ? undefined : app?.publishedTag
	})}
	{@const state = sourceState(card)}
	<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
		{#if current.tag}<code class="rounded bg-[#88c0d0]/20 px-1.5 py-0.5">{current.tag}</code>{/if}
		{#if current.marketplace === 'listed'}
			<span
				class="inline-flex items-center gap-1 text-[#4c7a3d] dark:text-[#a3be8c]"
				title="Listed in Marketplace"><Store size={12} /> Listed</span
			>
		{:else if current.marketplace === 'installed'}
			<span class="inline-flex items-center gap-1 opacity-75" title="Installed from Marketplace"
				><Store size={12} /> Marketplace</span
			>
		{:else}
			<span class="opacity-75">Not listed</span>
		{/if}
		<a
			href={`${library}?${new URLSearchParams({ [card.kind === 'page' ? 'page' : 'app']: card.id, inspector: 'details' })}`}
			class="underline decoration-current/40 underline-offset-2 hover:decoration-current"
			title={sourceLink(card)?.path ?? 'Open source details'}>{state}</a
		>
	</div>
{/snippet}

{#snippet inspectorDetails(
	card: BackupCard,
	frame: HTMLIFrameElement | undefined,
	canCapture: boolean
)}
	{@const target = {
		id: card.id,
		kind: card.kind,
		name: card.name,
		description: card.app?.description ?? card.page?.description
	}}
	{@const imageDone =
		card.kind === 'webapp'
			? 'Card image added to the working copy. Commit the change to keep it.'
			: 'Card image saved.'}
	{@const busy = pending || Boolean(imageResult?.busy) || Boolean(brimiBusy[card.id])}
	<div class="divide-y divide-[#d8dee9] dark:divide-[#434c5e]">
		<section class="space-y-2 p-4" aria-label="Card image">
			<h4 class="text-xs font-semibold uppercase opacity-70">Card image</h4>
			<div class="overflow-hidden rounded-lg border border-[#d8dee9] dark:border-[#434c5e]">
				<ArtifactThumb kind={card.kind} id={card.id} name={card.name} cacheKey={previewRevision} />
			</div>
			{#if data.editable}
				<div class="flex flex-wrap gap-2">
					<label
						class={`${btn} cursor-pointer text-xs focus-within:ring-2 focus-within:ring-[#5e81ac]`}
					>
						<ImagePlus size={13} /> Upload image
						<input
							type="file"
							accept="image/*"
							class="sr-only"
							disabled={busy}
							onchange={(event) => {
								const file = event.currentTarget.files?.[0];
								event.currentTarget.value = '';
								if (file)
									void imageAction(
										card.id,
										async () => savePreview(card.kind, card.id, await fileToPreview(file)),
										imageDone
									);
							}}
						/>
					</label>
					<button
						type="button"
						class={`${btn} text-xs`}
						disabled={!canCapture || !frame || busy}
						onclick={() => {
							if (frame)
								void imageAction(
									card.id,
									async () => savePreview(card.kind, card.id, await captureElement(frame)),
									imageDone
								);
						}}><Camera size={13} /> Capture preview</button
					>
					<button
						type="button"
						class={`${btn} text-xs`}
						disabled={busy}
						onclick={() => askBrimi(target)}><Sparkles size={13} /> Ask Brimi</button
					>
				</div>
				<p class="text-xs opacity-75">
					{canCapture
						? 'To capture the preview, share this tab when prompted.'
						: 'Start the app or open the working preview to capture it.'}
				</p>
			{/if}
			<p class="text-xs" role="status">{imageResult?.id === card.id ? imageResult.text : ''}</p>
		</section>
		<section class="space-y-2 p-4" aria-label="Description">
			<div class="flex items-center justify-between gap-2">
				<h4 class="text-xs font-semibold uppercase opacity-70">Description</h4>
				{#if data.editable}<button
						type="button"
						class={iconBtn}
						aria-label="Edit description"
						onclick={() => askDescribe(target)}><Pencil size={14} /></button
					>{/if}
			</div>
			<p class="text-sm">{target.description ?? 'No description yet.'}</p>
		</section>
		<section class="space-y-2 p-4" aria-label="Source">
			<h4 class="text-xs font-semibold uppercase opacity-70">Source</h4>
			{@render storage(card)}
			<dl class="grid grid-cols-2 gap-3 text-xs">
				<div>
					<dt class="opacity-70">Created</dt>
					<dd><Timestamp value={card.app?.createdAt ?? card.page?.created} /></dd>
				</div>
				<div>
					<dt class="opacity-70">Updated</dt>
					<dd><Timestamp value={card.app?.updatedAt ?? card.page?.updated} /></dd>
				</div>
			</dl>
		</section>
		<div class="p-4">
			<button
				type="button"
				class={`${btn} text-[#a14953] dark:text-[#e8949d]`}
				onclick={() => askDelete(target)}
				><Trash2 size={14} /> Delete {card.kind === 'webapp' ? 'web app' : 'Page'}</button
			>
		</div>
	</div>
{/snippet}

{#snippet storage(card: BackupCard)}
	{@const installed = card.app?.installedRelease ?? card.page?.installedRelease}
	{@const state = sourceState(card)}
	{@const link = sourceLink(card)}
	<div class="flex min-w-0 flex-wrap items-center gap-2 py-2 text-xs">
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

{#snippet branchRow(id: string, entry: AppBranch)}
	{@const viewed = draft && entry.name === branchName}
	<div
		data-branch-row={entry.name}
		class="mt-2 flex min-h-8 flex-wrap items-center justify-end gap-x-2 gap-y-1 rounded border-l-2 py-1 pr-1 pl-2.5 {viewed
			? 'border-[#d08770] bg-[#ebcb8b]/25'
			: 'border-[#ebcb8b] bg-[#ebcb8b]/10'}"
	>
		<a
			class="flex min-w-24 flex-1 items-center gap-1.5 hover:underline"
			href={branchHref(id, entry.name)}
			aria-current={viewed ? 'page' : undefined}
		>
			<GitBranch size={12} class="shrink-0 text-[#9a6b12] dark:text-[#ebcb8b]" /><code
				class="truncate font-semibold">{entry.name}</code
			>
		</a>
		<span class="whitespace-nowrap opacity-70"
			>{entry.active ? 'Running' : 'Paused'}{entry.merged
				? ` · saved as ${entry.merged.tag}`
				: ''}</span
		>
		{#if entry.mergeRequest}<a
				class="whitespace-nowrap underline"
				href={entry.mergeRequest}
				target="_blank"
				rel="external noreferrer">Merge request</a
			>{/if}
		{#if data.editable}
			{#if deletingBranch === entry.name}
				<form
					method="POST"
					action={`?/deleteBranch&app=${id}`}
					use:enhance={submit}
					class="flex gap-1"
				>
					<input type="hidden" name="id" value={id} /><input
						type="hidden"
						name="branch"
						value={entry.name}
					/>
					<button
						class="{btn} text-[#bf616a]"
						disabled={pending}
						title="Remove the branch, its container and its commits that are not in a version"
						>Delete</button
					><button type="button" class={btn} onclick={() => (deletingBranch = undefined)}
						>Keep</button
					>
				</form>
			{:else}
				<button
					type="button"
					class={iconBtn}
					aria-label={`Delete branch ${entry.name}`}
					title={`Delete branch ${entry.name}`}
					onclick={() => (deletingBranch = entry.name)}><Trash2 size={13} /></button
				>
			{/if}
		{/if}
	</div>
{/snippet}

{#snippet versionControls(card: BackupCard)}
	{@const link = sourceLink(card)}
	<section
		class="space-y-3 border-b border-[#d8dee9] p-4 dark:border-[#434c5e]"
		aria-label="Versions"
	>
		<div class="flex items-center justify-between gap-2">
			<h4 class="text-xs font-semibold tracking-wide uppercase opacity-60">
				{card.app ? 'Versions and branches' : 'Versions'}
			</h4>
			{#if card.app && data.app && data.market.source && data.market.hasToken}
				<a
					class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs opacity-80 hover:bg-[#e5e9f0] hover:opacity-100 dark:hover:bg-[#434c5e]"
					aria-label="Refresh versions"
					data-sveltekit-preload-data="false"
					href={`${library}?${new URLSearchParams({ app: card.id, inspector: 'versions', refreshVersions: '1', ...(draft ? { working: '1' } : {}) })}`}
					><RefreshCw size={12} /> Refresh</a
				>
			{/if}
		</div>
		{#if card.app && data.app}
			{#if data.app.versionLookupFailed}<p class="text-xs opacity-75">
					Marketplace versions could not be loaded. Local versions are still available.
				</p>{/if}
			{#if data.app.availableVersions.length}
				<ul class="grid gap-1.5">
					{#each data.app.availableVersions as version (version.tag)}
						{@const viewed = version.commit === data.app.commit}
						<li
							data-current-version={inspector?.tag === version.tag ? '' : undefined}
							aria-current={viewed ? 'true' : undefined}
							class="rounded-md border px-3 py-2.5 text-xs {viewed
								? 'border-[#5e81ac] bg-[#5e81ac]/10 dark:border-[#88c0d0]/70 dark:bg-[#88c0d0]/10'
								: 'border-[#d8dee9] dark:border-[#434c5e]'}"
						>
							<div class="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
								<code class="text-sm font-semibold">{version.tag}</code>
								<span
									class="inline-flex items-center gap-1 whitespace-nowrap {version.running
										? 'text-[#4c7a3d] dark:text-[#a3be8c]'
										: 'opacity-60'}"
									><span class="size-1.5 rounded-full bg-current"></span><span
										>{version.running ? 'Running' : 'Stopped'}</span
									></span
								>
								{#if viewed}<span
										class="rounded bg-[#5e81ac]/20 px-1.5 py-0.5 text-[11px] font-medium dark:bg-[#88c0d0]/20"
										>Viewing</span
									>{/if}
								<div class="ml-auto flex items-center gap-1 whitespace-nowrap">
									{#if data.editable}<button
											type="button"
											class={iconBtn}
											aria-label={`Branch from ${version.tag}`}
											title={`Branch from ${version.tag}`}
											onclick={() => (newBranch = version.tag)}><GitBranch size={13} /></button
										>{/if}
									{#if !version.running || !viewed}
										<form
											method="POST"
											action={`?/${version.running ? 'selectVersion' : 'runVersion'}&app=${card.id}`}
											use:enhance={version.running ? viewing(version.commit) : submit}
										>
											<input type="hidden" name="id" value={card.id} /><input
												type="hidden"
												name="tag"
												value={version.tag}
											/>
											{#if version.running}<button
													class={btn}
													disabled={pending}
													aria-label={`View ${version.tag}`}><Eye size={13} /> View</button
												>{:else}<button
													class={btn}
													disabled={pending}
													aria-label={`Run ${version.tag}`}><Play size={13} /> Run</button
												>{/if}
										</form>
									{/if}
									{#if version.running}
										<form
											method="POST"
											action={`?/stopVersion&app=${card.id}`}
											use:enhance={submit}
										>
											<input type="hidden" name="id" value={card.id} /><input
												type="hidden"
												name="commit"
												value={version.commit}
											/>
											<button
												class={viewed ? btn : iconBtn}
												disabled={pending}
												aria-label={`Stop ${version.tag}`}
												title={`Stop ${version.tag}`}
												><Square size={13} />{#if viewed}<span>Stop</span>{/if}</button
											>
										</form>
									{/if}
								</div>
							</div>
							<p class="mt-1 flex items-center gap-1.5 whitespace-nowrap opacity-65">
								<code title={version.commit}>{version.commit.slice(0, 8)}</code>
								{#if version.updated}<span aria-hidden="true">·</span><Timestamp
										value={version.updated}
										dateOnly
									/>{/if}
								<span aria-hidden="true">·</span>
								<span>{version.listed ? 'Listed' : version.installed ? 'Installed' : 'Saved'}</span>
							</p>
							{#if !version.listed && card.app.sourceLink?.versions?.[version.tag] && data.editable && releaseActionsReady(card)}
								<form
									method="POST"
									action={`?/artifactVersion&app=${card.id}${draft ? '&working=1' : ''}`}
									use:enhance={submit}
									class="mt-2"
								>
									<input type="hidden" name="id" value={card.id} /><input
										type="hidden"
										name="kind"
										value="webapp"
									/><input type="hidden" name="tag" value={version.tag} />
									<button class={btn} disabled={pending}
										><Store size={13} /> Publish {version.tag}</button
									>
								</form>
							{/if}
							{#each data.app.branches.filter((entry) => entry.baseTag === version.tag) as entry (entry.name)}
								{@render branchRow(card.id, entry)}
							{/each}
						</li>
					{/each}
				</ul>
			{:else}<p class="text-xs opacity-75">No saved versions available.</p>{/if}
			{@const tags = data.app.availableVersions.map((version) => version.tag)}
			{@const loose = data.app.branches.filter(
				(entry) => !entry.baseTag || !tags.includes(entry.baseTag)
			)}
			{#if loose.length}
				<div class="text-xs">
					<p class="opacity-65">Branches without a listed version</p>
					{#each loose as entry (entry.name)}{@render branchRow(card.id, entry)}{/each}
				</div>
			{/if}
		{:else if card.page && data.detail && link}
			<ul
				class="divide-y divide-[#d8dee9] rounded-md border border-[#d8dee9] dark:divide-[#434c5e] dark:border-[#434c5e]"
			>
				{#each Object.entries(link.versions ?? {}).sort(([a], [b]) => Number(b.slice(1)) - Number(a.slice(1))) as [tag, version] (tag)}
					<li
						data-current-version={inspector?.tag === tag ? '' : undefined}
						class="flex items-center gap-2 p-2 text-xs"
					>
						<a
							class="font-semibold underline"
							href={`${library}${queryFor(card.id, version.workingCommit ?? version.commit)}`}
							>{tag}</a
						>
						<code>{version.commit.slice(0, 8)}</code>
						{#if version.published}<span class="ml-auto text-[#4c7a3d] dark:text-[#a3be8c]"
								>Listed</span
							>
						{:else if data.editable && releaseActionsReady(card)}
							<form
								method="POST"
								action={`?/artifactVersion&page=${card.id}${page.url.searchParams.get('working') === '1' ? '&working=1' : ''}`}
								use:enhance={submit}
								class="ml-auto"
							>
								<input type="hidden" name="id" value={card.id} /><input
									type="hidden"
									name="kind"
									value="page"
								/><input type="hidden" name="tag" value={tag} />
								<button class={btn} disabled={pending}>Publish {tag}</button>
							</form>{/if}
					</li>
				{/each}
			</ul>
		{/if}
		{#if link}
			<div class="flex flex-wrap items-center gap-2 empty:hidden">
				{#if data.editable && nextVersionAllowed(card)}<form
						method="POST"
						action={`?/artifactVersion${card.app && data.app ? `&app=${card.id}${draft ? '&working=1' : ''}` : card.page && data.detail ? `&page=${card.id}${page.url.searchParams.get('working') === '1' ? '&working=1' : ''}` : ''}`}
						use:enhance={submit}
					>
						<input type="hidden" name="id" value={card.id} /><input
							type="hidden"
							name="kind"
							value={card.kind}
						/>
						<button class={btn} disabled={pending}><Plus size={13} /> Save version</button>
					</form>{/if}
				{#if link.forkOf && data.canContribute}
					<a
						class={btn}
						href={`https://${link.host}/${link.path}/-/merge_requests/new?${new URLSearchParams({ 'merge_request[source_branch]': link.branch ?? 'main', 'merge_request[target_project_id]': String(link.forkOf) })}`}
						target="_blank"
						rel="noreferrer">Request merge upstream</a
					>
				{/if}
			</div>
			{#if form?.versionArtifactId === card.id}
				{#if form.versionNotice}<p role="status" class="text-xs">
						{form.versionNotice}
					</p>{:else if form.message}<p role="alert" class="text-xs text-[#bf616a]">
						{form.message}
					</p>{/if}
			{/if}
		{/if}
	</section>
{/snippet}
