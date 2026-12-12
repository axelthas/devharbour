import { error, fail, redirect } from '@sveltejs/kit';
import { pageLibrary } from '$lib/server/artifacts/pages';
import { saveArtifactSecret } from '$lib/server/artifacts/secrets';
import {
	applyAppChange,
	appReview,
	appServiceTargets,
	appSummary,
	createWebApp,
	deleteWebApp,
	editWebApp,
	pauseWebAppEdit,
	reviewWebAppDraft,
	reviewAppConnections,
	saveWebAppDraft,
	findWebApp,
	installWebApp,
	listWebApps,
	prepareAppImport,
	prepareAppChange,
	shareWebApp,
	startWebApp,
	stopWebApp,
	connectWebAppNetwork,
	disconnectWebAppNetwork,
	webAppNetworks
} from '$lib/server/artifacts/webapps';
import type { AppBinding } from '$lib/server/artifacts/bindings';
import type { Actions, PageServerLoad } from './$types';

const ID = /^[a-f0-9]{64}$/;

/** Return the library list or a review, app or immutable Page detail. */
export const load: PageServerLoad = async ({ url, setHeaders }) => {
	setHeaders({ 'cache-control': 'no-store' });
	const pageId = url.searchParams.get('page');
	const appId = url.searchParams.get('app');
	const reviewId = url.searchParams.get('review');
	if (pageId) {
		const preview = await pageLibrary.preview(pageId, url.searchParams.get('version') ?? undefined);
		if (!preview) error(404, 'Page or version not found.');
		const entry = (await pageLibrary.list()).find((page) => page.id === pageId);
		if (!entry) error(404, 'Page not found.');
		return {
			detail: { ...entry, ...preview },
			pages: [],
			apps: [],
			app: null,
			review: null,
			targets: []
		};
	}
	if (appId) {
		const app = ID.test(appId) ? await findWebApp(appId) : undefined;
		if (!app) error(404, 'Web app not found.');
		return {
			detail: null,
			pages: [],
			apps: [],
			networks: await webAppNetworks(appId).catch(() => null),
			app: appSummary(app),
			review: null,
			targets: []
		};
	}
	if (reviewId) {
		const review = ID.test(reviewId) ? await appReview(reviewId) : undefined;
		if (!review) error(404, 'Review expired. Check the repository again.');
		const targets =
			review.manifest.needs.length && (!review.change || review.change.requiresBindings)
				? await appServiceTargets()
				: [];
		return { detail: null, pages: [], apps: [], app: null, review, targets };
	}
	await pageLibrary.discover();
	const [pages, apps] = await Promise.all([pageLibrary.list(), listWebApps()]);
	return { detail: null, pages, apps, app: null, review: null, targets: [] };
};

/** Read a required text field from the dashboard form. */
function field(form: FormData, name: string) {
	const value = form.get(name);
	if (typeof value !== 'string') throw new Error('Complete the required fields.');
	return value;
}

/** Return expected operator errors without leaking Docker or Git internals. */
function failure(cause: unknown, fallback: string) {
	const message = cause instanceof Error && cause.constructor === Error ? cause.message : fallback;
	// IO and child-process errors carry implementation details in their messages.
	return fail(400, {
		message:
			cause && typeof cause === 'object' && ('code' in cause || 'statusCode' in cause)
				? fallback
				: message
	});
}

export const actions: Actions = {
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
			if (review.change) id = await applyAppChange(id, bindings);
			else await installWebApp(id, bindings);
		} catch (cause) {
			return failure(cause, 'Could not install the app.');
		}
		redirect(303, `${url.pathname}?app=${id}`);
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
	share: async ({ request, url }) => {
		let id: string;
		try {
			const form = await request.formData();
			id = field(form, 'id');
			await shareWebApp(id, field(form, 'remote').trim(), field(form, 'tag').trim());
		} catch (cause) {
			return failure(cause, 'Could not share the revision.');
		}
		redirect(303, `${url.pathname}?app=${id}`);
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
	edit: async ({ request, url }) => {
		let id: string;
		try {
			id = field(await request.formData(), 'id');
			await editWebApp(id);
		} catch (cause) {
			return failure(cause, 'Could not open the draft.');
		}
		redirect(303, `${url.pathname}?app=${id}&draft=1`);
	},
	pause: async ({ request, url }) => {
		let id: string;
		try {
			id = field(await request.formData(), 'id');
			await pauseWebAppEdit(id);
		} catch (cause) {
			return failure(cause, 'Could not pause the draft.');
		}
		redirect(303, `${url.pathname}?app=${id}&draft=1`);
	},
	save: async ({ request, url }) => {
		let id: string;
		try {
			id = field(await request.formData(), 'id');
			await saveWebAppDraft(id);
		} catch (cause) {
			return failure(cause, 'Could not save the draft.');
		}
		redirect(303, `${url.pathname}?app=${id}&draft=1`);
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
		redirect(
			303,
			`${url.pathname}?app=${id}${url.searchParams.get('draft') === '1' ? '&draft=1' : ''}`
		);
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
		redirect(
			303,
			`${url.pathname}?app=${id}${url.searchParams.get('draft') === '1' ? '&draft=1' : ''}`
		);
	},
	stop: async ({ request, url }) => {
		let id: string;
		try {
			id = field(await request.formData(), 'id');
			await stopWebApp(id);
		} catch (cause) {
			return failure(cause, 'Could not stop the web app.');
		}
		redirect(303, `${url.pathname}?app=${id}`);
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
