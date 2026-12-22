import type { PublishedRelease } from '$lib/artifactRelease';
import { installsVariant } from '$lib/artifactMarketplace';
import { error, fail, redirect } from '@sveltejs/kit';
import { pageLibrary } from '$lib/server/artifacts/pages';
import { saveArtifactSecret } from '$lib/server/artifacts/secrets';
import { MarketplaceError, marketplace } from '$lib/server/artifacts/marketplace';
import { callbackUrl } from '$lib/server/artifacts/marketplaceOAuth';
import {
	applyAppChange,
	appReview,
	appServiceTargets,
	appSummary,
	backupWebApp,
	createWebApp,
	deleteWebApp,
	editWebApp,
	deleteWebAppBranch,
	saveWebAppBranch,
	pauseWebAppEdit,
	reviewWebAppDraft,
	reviewAppConnections,
	saveWebAppDraft,
	findWebApp,
	installWebApp,
	listWebApps,
	prepareAppImport,
	prepareAppChange,
	startWebApp,
	runWebAppVersion,
	stopWebApp,
	stopWebAppVersion,
	connectWebAppNetwork,
	describeWebApp,
	replaceWebAppPreview,
	prepareMarketplaceInstall,
	prepareMarketplaceFork,
	webAppVersion,
	disconnectWebAppNetwork,
	webAppNetworks,
	setWebAppInternetNetwork,
	webAppWorking,
	discardWebAppChanges,
	webAppPublishedTag
} from '$lib/server/artifacts/webapps';
import type { AppBinding } from '$lib/server/artifacts/bindings';
import type { Actions, PageServerLoad } from './$types';
import { artifactEditable, type EditableArtifact } from '$lib/server/artifacts/ownership';

const ID = /^[a-f0-9]{64}$/;

/** Return the library list or a review, app or immutable Page detail. */
export const load: PageServerLoad = async ({ url, setHeaders }) => {
	setHeaders({ 'cache-control': 'no-store' });
	const market = { ...(await marketplace.status()), callback: publicCallback(url) };
	const none = {
		market,
		listing: null,
		forkCandidate: null,
		canContribute: false,
		editable: false
	};
	// Decide editability on the server. An install from an owned GitLab project stays editable.
	const editingSource = async (item: EditableArtifact, kind: 'page' | 'webapp') => {
		const editable = await artifactEditable(item, kind);
		const { origin } = item;
		const source = item.sourceLink as { forkOf?: number; host: string } | undefined;
		if (!market.source || !market.hasToken) return { editable };
		if (source?.forkOf)
			return {
				editable,
				canContribute: await marketplace.canContribute(source.forkOf, source.host)
			};
		if (!editable && !source && origin) {
			const host = URL.parse(origin.webUrl)?.hostname;
			if (host !== market.source.host) return { editable };
			return {
				editable,
				forkCandidate: await marketplace.find(origin.projectId).catch(() => null)
			};
		}
		return { editable };
	};
	const pageId = url.searchParams.get('page');
	const appId = url.searchParams.get('app');
	const reviewId = url.searchParams.get('review');
	if (pageId) {
		const preview = await pageLibrary.preview(pageId, url.searchParams.get('version') ?? undefined);
		if (!preview) error(404, 'Page or version not found.');
		const entry = (await pageLibrary.list()).find((page) => page.id === pageId);
		if (!entry) error(404, 'Page not found.');
		return {
			detail: {
				...entry,
				...preview,
				work:
					url.searchParams.get('working') === '1' ? await pageLibrary.working(pageId) : undefined
			},
			pages: [],
			apps: [],
			app: null,
			review: null,
			targets: [],
			...none,
			...(await editingSource(entry, 'page'))
		};
	}
	if (appId) {
		const app = ID.test(appId)
			? await findWebApp(appId, branchName(url.searchParams.get('branch')))
			: undefined;
		if (!app) error(404, 'Web app not found.');
		// Merge local tags with the verified Marketplace listing, without hiding local versions
		// when GitLab is unreachable. An install records its exact historical tag/commit pairs.
		const versionRows = new Map<
			string,
			{ tag: string; commit: string; updated?: string; listed: boolean; installed?: boolean }
		>();
		for (const [tag, commit] of Object.entries(app.installedVersions ?? {}))
			versionRows.set(tag, { tag, commit, listed: false, installed: true });
		const initialRelease = appSummary(app).installedRelease;
		if (initialRelease)
			versionRows.set(initialRelease.tag, {
				tag: initialRelease.tag,
				commit: initialRelease.commit,
				listed: false,
				installed: true
			});
		for (const [tag, value] of Object.entries(app.sourceLink?.versions ?? {}))
			versionRows.set(tag, {
				tag,
				commit: value.workingCommit ?? value.commit,
				listed: Boolean(value.published),
				installed: Boolean(
					versionRows.get(tag)?.installed ||
					(value.workingCommit ?? value.commit) === app.commit ||
					app.versions?.includes(value.workingCommit ?? value.commit)
				)
			});
		const project = app.sourceLink?.projectId ?? app.origin?.projectId;
		const host =
			app.sourceLink?.host ?? (app.origin ? URL.parse(app.origin.webUrl)?.hostname : undefined);
		let versionLookupFailed = false;
		if (project && host && host === market.source?.host && market.hasToken) {
			try {
				if (url.searchParams.get('refreshVersions') === '1') await marketplace.list(true);
				const listing = await marketplace.find(project);
				for (const item of listing.versions ?? []) {
					const existing = versionRows.get(item.tag);
					versionRows.set(item.tag, {
						tag: item.tag,
						commit: existing?.commit ?? item.commit,
						updated: item.updated,
						listed: existing?.commit && existing.commit !== item.commit ? existing.listed : true,
						installed: existing?.installed
					});
				}
			} catch {
				versionLookupFailed = true;
			}
		} else if (project) versionLookupFailed = true;
		const live = new Set(appSummary(app).runningCommits);
		const availableVersions = [...versionRows.values()]
			.sort((a, b) => Number(b.tag.slice(1)) - Number(a.tag.slice(1)))
			.map((version) => ({ ...version, running: live.has(version.commit) }));
		const current = availableVersions.find((version) => version.commit === app.commit);
		const saved = current && app.sourceLink?.versions?.[current.tag];
		const isSaved = saved && (saved.workingCommit ?? saved.commit) === app.commit;
		const legacyTag = !current && !app.sourceLink ? await webAppPublishedTag(app) : undefined;
		const release: PublishedRelease = current
			? {
					tag: current.tag,
					marketplace: current.listed
						? 'listed'
						: current.installed && !isSaved
							? 'installed'
							: 'saved'
				}
			: legacyTag
				? { tag: legacyTag, marketplace: 'listed' }
				: { marketplace: 'none' };

		return {
			detail: null,
			pages: [],
			apps: [],
			networks: await webAppNetworks(appId).catch(() => null),
			app: {
				...appSummary(app),
				availableVersions,
				versionLookupFailed,
				publishedTag: release.marketplace === 'listed' ? release.tag : undefined,
				release,
				work:
					url.searchParams.get('working') === '1' || url.searchParams.get('draft') === '1'
						? await webAppWorking(appId, app.branch).catch(() => undefined)
						: undefined
			},
			review: null,
			targets: [],
			...none,
			...(await editingSource(app, 'webapp'))
		};
	}
	if (reviewId) {
		const review = ID.test(reviewId) ? await appReview(reviewId) : undefined;
		if (!review) error(404, 'Review expired. Check the repository again.');
		const targets =
			review.manifest.needs.length && (!review.change || review.change.requiresBindings)
				? await appServiceTargets()
				: [];
		return { detail: null, pages: [], apps: [], app: null, review, targets, ...none };
	}
	await pageLibrary.discover();
	const [pages, apps] = await Promise.all([pageLibrary.list(), listWebApps()]);
	// Scan the forge only when the operator opens the Marketplace view.
	const listing =
		url.searchParams.get('view') === 'marketplace' && market.source && market.hasToken
			? await marketplace
					.list(url.searchParams.get('rescan') === '1')
					.then((result) => ({ ...result, error: undefined }))
					.catch((cause: unknown) => ({
						families: [],
						scanned: 0,
						skipped: 0,
						checked: new Date().toISOString(),
						error:
							cause instanceof MarketplaceError ? cause.message : 'Could not read the marketplace.'
					}))
			: null;
	return { ...none, detail: null, pages, apps, app: null, review: null, targets: [], listing };
};

/** Read a required text field from the dashboard form. */
function field(form: FormData, name: string) {
	const value = form.get(name);
	if (typeof value !== 'string') throw new Error('Complete the required fields.');
	return value;
}

/** Return expected operator errors without leaking Docker or Git internals. */
function failure(cause: unknown, fallback: string, marketplacePublishId?: string) {
	const message =
		cause instanceof MarketplaceError || (cause instanceof Error && cause.constructor === Error)
			? cause.message
			: fallback;
	// IO and child-process errors carry implementation details in their messages.
	return fail(400, {
		...(marketplacePublishId ? { marketplacePublishId } : {}),
		message:
			cause && typeof cause === 'object' && ('code' in cause || 'statusCode' in cause)
				? fallback
				: message
	});
}

/** Return the OAuth redirect URI of this DevHarbour. ORIGIN wins, as in the origin check. */
function publicCallback(url: URL) {
	return callbackUrl(process.env.ORIGIN || url.origin);
}

/** Save the marketplace source fields of the source dialog. */
async function saveSource(form: FormData) {
	const clientId = form.get('oauthClientId');
	await marketplace.configure(
		{
			host: field(form, 'host'),
			browseRoot: field(form, 'browseRoot'),
			publishTo: field(form, 'publishTo'),
			topic: field(form, 'topic'),
			oauthClientId: typeof clientId === 'string' ? clientId : ''
		},
		String(form.get('token') ?? '')
	);
}

/** Read a marketplace project ID from the form. */
function projectId(form: FormData) {
	const value = Number(field(form, 'project'));
	if (!Number.isSafeInteger(value) || value < 1) throw new Error('Choose a listed artifact.');
	return value;
}

/** Read an optional branch name from a form field or a query parameter. */
function branchName(value: unknown) {
	const text = typeof value === 'string' ? value : '';
	return /^[a-z0-9][a-z0-9-]{0,39}$/.test(text) ? text : undefined;
}

/** The query of the working view of one branch. */
function workingQuery(id: string, branch?: string) {
	return `app=${id}&working=1${branch ? `&branch=${branch}` : ''}`;
}

/** Return to the same working branch or to the published app after a network change. */
function networkReturnUrl(url: URL, id: string) {
	const working = url.searchParams.get('working') === '1' || url.searchParams.get('draft') === '1';
	const query = working
		? workingQuery(id, branchName(url.searchParams.get('branch')))
		: `app=${id}`;
	return `${url.pathname}?${query}`;
}

export const actions: Actions = {
	discardWorking: async ({ request, url }) => {
		let search: URLSearchParams;
		try {
			const form = await request.formData();
			const id = field(form, 'id');
			const revision = field(form, 'revision');
			const kind = field(form, 'kind');
			if (kind === 'page') await pageLibrary.discardWorking(id, revision);
			else if (kind === 'webapp' && /^[a-f0-9]{40}$/.test(revision))
				await discardWebAppChanges(id, revision, branchName(form.get('branch')));
			else throw new Error('Choose a reviewed working copy.');
			const branch = branchName(form.get('branch'));
			search = new URLSearchParams({
				[kind === 'page' ? 'page' : 'app']: id,
				working: '1',
				...(branch ? { branch } : {})
			});
		} catch (cause) {
			return failure(cause, 'Could not discard the working copy.');
		}
		redirect(303, `${url.pathname}?${search}`);
	},
	commitPage: async ({ request, url }) => {
		let id: string;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			await pageLibrary.commitWorking(id, field(form, 'revision'));
		} catch (cause) {
			return failure(cause, 'Could not commit the Page working copy.');
		}
		redirect(303, `${url.pathname}?page=${id}`);
	},
	backupSource: async ({ request }) => {
		let id: string | undefined;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			const kind = field(form, 'kind');
			const options = {
				slug: field(form, 'slug'),
				projectName: String(form.get('projectName') ?? '').trim() || undefined,
				visibility:
					form.get('visibility') === 'internal' ? ('internal' as const) : ('private' as const)
			};
			if (kind === 'page') await pageLibrary.backup(id, options);
			else if (kind === 'webapp') await backupWebApp(id, options);
			else throw new Error('Choose a Page or web app.');
			return { sourceBackedUp: true };
		} catch (cause) {
			return fail(400, {
				sourceBackupId: id,
				message:
					cause instanceof MarketplaceError ||
					(cause instanceof Error && cause.constructor === Error && !('code' in cause))
						? cause.message
						: 'Could not back up the artifact.'
			});
		}
	},
	describe: async ({ request }) => {
		try {
			const form = await request.formData();
			const id = field(form, 'id');
			const text = field(form, 'description');
			if (field(form, 'kind') === 'page') await pageLibrary.describe(id, text);
			else await describeWebApp(id, text);
		} catch (cause) {
			return failure(cause, 'Could not save the description.');
		}
		return { described: true };
	},
	preview: async ({ request }) => {
		try {
			const length = Number(request.headers.get('content-length') ?? 0);
			if (length > 2 * 1024 * 1024 + 65536) throw new Error('Preview must be under 2 MB.');
			const form = await request.formData();
			const id = field(form, 'id');
			const image = form.get('image');
			if (!(image instanceof File) || image.size > 2 * 1024 * 1024)
				throw new Error('Select a PNG preview under 2 MB.');
			if (field(form, 'kind') === 'page')
				await pageLibrary.replacePreview(id, Buffer.from(await image.arrayBuffer()));
			else await replaceWebAppPreview(id, Buffer.from(await image.arrayBuffer()));
		} catch (cause) {
			return failure(cause, 'Could not save the preview.');
		}
		return { previewSaved: true };
	},
	marketplaceSource: async ({ request, url }) => {
		try {
			await saveSource(await request.formData());
		} catch (cause) {
			return failure(cause, 'Could not save the marketplace source.');
		}
		redirect(303, `${url.pathname}?view=marketplace&rescan=1`);
	},
	// Save the source, then return the GitLab authorization URL for the browser to open.
	marketplaceConnect: async ({ request, url }) => {
		try {
			await saveSource(await request.formData());
			return { authorize: await marketplace.beginOAuth(publicCallback(url)) };
		} catch (cause) {
			return failure(cause, 'Could not start the GitLab sign-in.');
		}
	},
	marketplaceDisconnect: async ({ url }) => {
		try {
			await marketplace.disconnect();
		} catch (cause) {
			return failure(cause, 'Could not disconnect from GitLab.');
		}
		redirect(303, `${url.pathname}?view=marketplace`);
	},
	artifactVersion: async ({ request }) => {
		let id: string | undefined;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			const kind = field(form, 'kind');
			const tag = String(form.get('tag') ?? '').trim() || undefined;
			const result =
				kind === 'page'
					? await pageLibrary.version(id, tag)
					: kind === 'webapp'
						? await webAppVersion(id, tag)
						: null;
			if (!result) throw new Error('Choose a Page or web app.');
			return {
				versionArtifactId: id,
				versionNotice: tag
					? `Published ${result.tag} to Marketplace.`
					: `Saved ${result.tag}. It is not listed until published.`
			};
		} catch (cause) {
			return fail(400, {
				versionArtifactId: id,
				message:
					cause instanceof MarketplaceError ||
					(cause instanceof Error && cause.constructor === Error && !('code' in cause))
						? cause.message
						: 'Could not save or publish the version.'
			});
		}
	},
	marketplaceInstall: async ({ request, url }) => {
		let id: string;
		let view: 'page' | 'app' | 'review';
		try {
			const form = await request.formData();
			const project = projectId(form);
			// Install the variant, not a version. The install holds the repository of the project and
			// opens at its newest verified version. The Versions tab runs the other versions. A
			// requested tag from an older page is ignored.
			const listed = await marketplace.find(project);
			// One Library install per variant. A second copy of the same variant is a fork.
			const copies = [...(await listWebApps()), ...(await pageLibrary.list())];
			if (copies.some((copy) => installsVariant(copy, project)))
				throw new Error(`${listed.name} is already in your Library. Open it there, or fork it.`);
			if (listed.kind === 'page') {
				view = 'page';
				const { listed: installed, html } = await marketplace.pageContent(project);
				const origin = {
					projectId: project,
					path: installed.path,
					webUrl: installed.webUrl,
					forkOf: installed.forkOf
				};
				({ id } = await pageLibrary.install(installed.name, html, installed.description, origin, {
					tag: installed.tag,
					sourceCommit: installed.commit
				}));
				const image = await marketplace.preview(project, installed.tag);
				await pageLibrary.replacePreview(id, image);
			} else {
				const staged = await prepareMarketplaceInstall(project);
				id = staged.id;
				view = 'review';
				if (staged.manifest.needs.length === 0) {
					await installWebApp(id, []);
					view = 'app';
				}
			}
		} catch (cause) {
			return failure(cause, 'Could not install the listed artifact.');
		}
		redirect(303, `${url.pathname}?${view}=${id}`);
	},
	marketplaceFork: async ({ request, url }) => {
		let id: string;
		let view: 'page' | 'app' | 'review';
		try {
			const form = await request.formData();
			const project = projectId(form);
			const listed = await marketplace.find(project);
			const input = {
				name: field(form, 'name'),
				slug: field(form, 'slug'),
				namespace: field(form, 'namespace'),
				commit: field(form, 'commit')
			};
			if (listed.kind === 'page') {
				view = 'page';
				const { html } = await marketplace.pageContent(project);
				const image = await marketplace.preview(project);
				const { fork, branch, name } = await marketplace.fork(project, input);
				const origin = {
					projectId: project,
					path: listed.path,
					webUrl: listed.webUrl,
					forkOf: listed.forkOf
				};
				const own = { projectId: fork.id, path: fork.path, webUrl: fork.webUrl, forkOf: project };
				const remote = await marketplace.checkedRemote(fork.httpUrl, fork.path);
				({ id } = await pageLibrary.installFork({
					name,
					html,
					description: listed.description,
					origin,
					fork: own,
					remote,
					link: {
						projectId: fork.id,
						path: fork.path,
						host: new URL(remote).hostname,
						branch,
						forkOf: project
					},
					expectedCommit: input.commit,
					preview: image
				}));
			} else {
				const staged = await prepareMarketplaceFork(project, input);
				id = staged.id;
				view = 'review';
				if (staged.manifest.needs.length === 0) {
					await installWebApp(id, []);
					view = 'app';
				}
			}
		} catch (cause) {
			return failure(cause, 'Could not fork the listed artifact.');
		}
		redirect(303, `${url.pathname}?${view}=${id}`);
	},
	secret: async ({ request, url }) => {
		try {
			const form = await request.formData();
			await saveArtifactSecret(field(form, 'name').trim(), field(form, 'secret'));
		} catch (cause) {
			return failure(cause, 'Could not save the app secret.');
		}
		redirect(303, `${url.pathname}?secretSaved=1`);
	},
	prepare: async ({ request, url }) => {
		let id: string;
		try {
			const form = await request.formData();
			({ id } = await prepareAppImport(field(form, 'remote').trim(), field(form, 'ref').trim()));
		} catch (cause) {
			return failure(cause, 'Could not review the repository.');
		}
		redirect(303, `${url.pathname}?review=${id}`);
	},
	install: async ({ request, url }) => {
		let id: string;
		let versionRun: boolean;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			const review = await appReview(id);
			if (!review) throw new Error('Review expired. Check the repository again.');
			const bindings: AppBinding[] = [];
			const needs = !review.change || review.change.requiresBindings ? review.manifest.needs : [];
			for (const need of needs) {
				const target = field(form, `${need.key}_target`);
				if (!target) continue;
				const [containerId, networkId, extra] = target.split(':');
				if (!ID.test(containerId) || !ID.test(networkId ?? '') || extra !== undefined)
					throw new Error('Choose a valid service.');
				const port = Number(field(form, `${need.key}_port`));
				bindings.push({ need: need.key, containerId, networkId, port });
			}
			versionRun = Boolean(review.change?.runVersion);
			if (review.change) id = await applyAppChange(id, bindings);
			else await installWebApp(id, bindings);
		} catch (cause) {
			return failure(cause, 'Could not install the app.');
		}
		redirect(303, `${url.pathname}?app=${id}${versionRun ? '&inspector=versions' : ''}`);
	},
	connections: async ({ request, url }) => {
		let review: string;
		try {
			({ id: review } = await reviewAppConnections(field(await request.formData(), 'id')));
		} catch (cause) {
			return failure(cause, 'Could not review connections.');
		}
		redirect(303, `${url.pathname}?review=${review}`);
	},
	update: async ({ request, url }) => {
		let review: string;
		try {
			const form = await request.formData();
			({ id: review } = await prepareAppChange(
				field(form, 'id'),
				field(form, 'ref'),
				form.get('rollback') === '1'
			));
		} catch (cause) {
			return failure(cause, 'Could not review the change.');
		}
		redirect(303, `${url.pathname}?review=${review}`);
	},
	runVersion: async ({ request, url }) => {
		let id: string;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			const tag = field(form, 'tag');
			const result = await runWebAppVersion(id, tag);
			if ('review' in result && result.review)
				return fail(409, {
					message: `${tag} needs different service connections. The app has not switched versions.`,
					versionConnectionsReview: result.review
				});
		} catch (cause) {
			return failure(cause, 'Could not run the version.');
		}
		redirect(303, `${url.pathname}?app=${id}&inspector=versions`);
	},
	/** View another version without starting it. A live runner of that version is reused. */
	selectVersion: async ({ request, url }) => {
		let id: string;
		let from: FormDataEntryValue | null;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			from = form.get('from');
			const tag = field(form, 'tag');
			const result = await runWebAppVersion(id, tag, false);
			if ('review' in result && result.review)
				return fail(409, {
					message: `${tag} needs different service connections. The app has not switched versions.`,
					versionConnectionsReview: result.review
				});
		} catch (cause) {
			return failure(cause, 'Could not select the version.');
		}
		redirect(
			303,
			from === 'library'
				? url.pathname
				: `${url.pathname}?app=${id}${from === 'switcher' ? '' : '&inspector=versions'}`
		);
	},
	/** Stop the runner of one version. The runners of the other versions keep running. */
	stopVersion: async ({ request, url }) => {
		let id: string;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			const commit = field(form, 'commit');
			if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Choose a valid version.');
			await stopWebAppVersion(id, commit);
		} catch (cause) {
			return failure(cause, 'Could not stop the version.');
		}
		redirect(303, `${url.pathname}?app=${id}&inspector=versions`);
	},
	create: async ({ request, url }) => {
		let id: string;
		try {
			({ id } = await createWebApp(field(await request.formData(), 'name')));
		} catch (cause) {
			return failure(cause, 'Could not create the web app.');
		}
		redirect(303, `${url.pathname}?app=${id}`);
	},
	saveBranch: async ({ request }) => {
		try {
			const form = await request.formData();
			const id = field(form, 'id');
			const branch = branchName(form.get('branch'));
			const mode = String(form.get('mode') ?? 'merge');
			if (!branch || (mode !== 'merge' && mode !== 'overwrite' && mode !== 'gitlab'))
				throw new Error('Choose a branch.');
			const result = await saveWebAppBranch(id, branch, mode);
			if ('conflict' in result) return { branchConflict: { branch, files: result.conflict } };
			if ('mergeRequest' in result)
				return {
					branchNotice:
						'The merge request is open on GitLab. Merge it there, then save the version again.',
					mergeRequest: result.mergeRequest
				};
			return {
				branchNotice: `Saved ${result.tag} from ${branch}. It is not listed until published.`
			};
		} catch (cause) {
			return failure(cause, 'Could not save the version.');
		}
	},
	deleteBranch: async ({ request, url }) => {
		let id: string;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			const branch = branchName(form.get('branch'));
			if (!branch) throw new Error('Choose a branch.');
			await deleteWebAppBranch(id, branch);
		} catch (cause) {
			return failure(cause, 'Could not delete the branch.');
		}
		redirect(303, `${url.pathname}?app=${id}&inspector=versions`);
	},
	edit: async ({ request, url }) => {
		let id: string;
		let branch: string | undefined;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			const named = String(form.get('branch') ?? '').trim();
			branch = branchName(named);
			if (named && !branch)
				throw new Error('Use a branch name of lowercase letters, digits and hyphens.');
			await editWebApp(id, branch, String(form.get('from') ?? '').trim() || undefined);
		} catch (cause) {
			return failure(cause, 'Could not open the branch.');
		}
		redirect(303, `${url.pathname}?${workingQuery(id, branch)}`);
	},
	pause: async ({ request, url }) => {
		let id: string;
		let branch: string | undefined;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			branch = branchName(form.get('branch'));
			await pauseWebAppEdit(id, branch);
		} catch (cause) {
			return failure(cause, 'Could not pause the branch.');
		}
		redirect(303, `${url.pathname}?${workingQuery(id, branch)}`);
	},
	save: async ({ request, url }) => {
		let id: string;
		let branch: string | undefined;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			branch = branchName(form.get('branch'));
			const tree = field(form, 'tree');
			if (!/^[a-f0-9]{40}$/.test(tree)) throw new Error('Review the working copy first.');
			await saveWebAppDraft(id, undefined, undefined, tree, branch);
		} catch (cause) {
			return failure(cause, 'Could not commit the changes.');
		}
		redirect(303, `${url.pathname}?${workingQuery(id, branch)}`);
	},
	publish: async ({ request, url }) => {
		let review: string;
		try {
			({ id: review } = await reviewWebAppDraft(field(await request.formData(), 'id')));
		} catch (cause) {
			return failure(cause, 'Could not review the saved draft.');
		}
		redirect(303, `${url.pathname}?review=${review}`);
	},
	start: async ({ request, url }) => {
		let id: string;
		try {
			id = field(await request.formData(), 'id');
			await startWebApp(id);
		} catch (cause) {
			return failure(cause, 'Could not start the web app.');
		}
		redirect(303, `${url.pathname}?app=${id}`);
	},
	connectNetwork: async ({ request, url }) => {
		let id: string;
		try {
			const data = await request.formData();
			id = field(data, 'id');
			await connectWebAppNetwork(id, field(data, 'network'));
		} catch (cause) {
			return failure(cause, 'Could not connect the network.');
		}
		redirect(303, networkReturnUrl(url, id));
	},
	setInternetNetwork: async ({ request, url }) => {
		let id: string;
		try {
			const data = await request.formData();
			id = field(data, 'id');
			const connected = field(data, 'connected');
			if (connected !== 'true' && connected !== 'false')
				throw new Error('Invalid network setting.');
			await setWebAppInternetNetwork(id, connected === 'true');
		} catch (cause) {
			return failure(cause, 'Could not change the internet network.');
		}
		redirect(303, networkReturnUrl(url, id));
	},
	disconnectNetwork: async ({ request, url }) => {
		let id: string;
		try {
			const data = await request.formData();
			id = field(data, 'id');
			await disconnectWebAppNetwork(id, field(data, 'network'));
		} catch (cause) {
			return failure(cause, 'Could not disconnect the network.');
		}
		redirect(303, networkReturnUrl(url, id));
	},
	stop: async ({ request, url }) => {
		let id: string;
		let library: boolean;
		let working: boolean;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			library = form.get('return') === 'library';
			working = form.get('return') === 'working';
			await stopWebApp(id);
		} catch (cause) {
			return failure(cause, 'Could not stop the web app.');
		}
		redirect(
			303,
			library ? url.pathname : `${url.pathname}?app=${id}${working ? '&working=1' : ''}`
		);
	},
	delete: async ({ request, url }) => {
		try {
			const form = await request.formData();
			const id = field(form, 'id');
			if (!ID.test(id)) throw new Error('Unknown artifact.');
			if (field(form, 'kind') === 'webapp') await deleteWebApp(id);
			else await pageLibrary.remove(id);
		} catch (cause) {
			return failure(cause, 'Could not delete the artifact.');
		}
		redirect(303, url.pathname);
	}
};
