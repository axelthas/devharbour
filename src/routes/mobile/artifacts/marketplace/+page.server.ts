import { resolve } from '$app/paths';
import { installsVariant } from '$lib/artifactMarketplace';
import { MarketplaceError, marketplace } from '$lib/server/artifacts/marketplace';
import {
	installMarketplaceVariant,
	marketplaceReviewBindings
} from '$lib/server/artifacts/marketplaceInstall';
import { pageLibrary } from '$lib/server/artifacts/pages';
import {
	appReview,
	appServiceTargets,
	installWebApp,
	listWebAppSummaries
} from '$lib/server/artifacts/webapps';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

const ID = /^[a-f0-9]{64}$/;
const STORE = '/mobile/artifacts/marketplace';

/** Accept only staged Marketplace installs, not edits, updates or arbitrary imports. */
async function installReview(id: unknown) {
	if (typeof id !== 'string' || !ID.test(id)) return;
	const review = await appReview(id);
	if (!review?.change && review?.origin && review.installedRelease) return review;
}

/** Load either the reviewed revision or the listing, never both on one request. */
export const load: PageServerLoad = async ({ url, setHeaders }) => {
	setHeaders({ 'cache-control': 'no-store' });
	const reviewId = url.searchParams.get('review');
	if (reviewId !== null) {
		const review = await installReview(reviewId);
		return {
			state: 'review' as const,
			review: review
				? {
						id: review.id,
						name: review.name,
						tag: review.installedRelease?.tag,
						commit: review.commit,
						source: review.origin?.path,
						needs: review.manifest.needs
					}
				: null,
			targets: review?.manifest.needs.length ? await appServiceTargets() : []
		};
	}
	const status = await marketplace.status();
	if (!status.source || !status.hasToken) return { state: 'disconnected' as const };
	try {
		const [listing, apps, pages] = await Promise.all([
			marketplace.list(url.searchParams.get('rescan') === '1'),
			listWebAppSummaries(),
			pageLibrary.list()
		]);
		const copies = [...apps, ...pages.map((page) => ({ ...page, kind: 'page' as const }))];
		return {
			state: 'catalog' as const,
			families: listing.families.map(({ id, name, variants }) => ({
				id,
				name,
				variants: variants.map((variant) => {
					const installed = copies.find((copy) => installsVariant(copy, variant.projectId));
					return {
						id: variant.projectId,
						name: variant.name,
						path: variant.path,
						tag: variant.tag,
						owner: variant.owner,
						description: variant.description,
						kind: variant.kind ?? 'webapp',
						fork: Boolean(variant.forkOf),
						installedId: installed?.id
					};
				})
			}))
		};
	} catch {
		return { state: 'unavailable' as const };
	}
};

export const actions: Actions = {
	/** Choose a project variant, not an arbitrary commit or repository URL. */
	install: async ({ request }) => {
		const value = (await request.formData()).get('project');
		const project = Number(value);
		if (
			typeof value !== 'string' ||
			!Number.isSafeInteger(project) ||
			project < 1 ||
			String(project) !== value
		)
			return fail(400, { message: 'Choose a listed artifact.' });
		let result: Awaited<ReturnType<typeof installMarketplaceVariant>>;
		try {
			result = await installMarketplaceVariant(project);
		} catch (cause) {
			return fail(400, {
				message:
					cause instanceof MarketplaceError
						? cause.message
						: 'Could not install this artifact. Refresh Marketplace and try again.'
			});
		}
		if (result.view === 'review') redirect(303, `${resolve(STORE)}?review=${result.id}`);
		redirect(303, `${resolve('/mobile/artifacts')}?installed=${result.id}`);
	},
	/** Apply the same validated bindings as desktop. Installation never starts a runner. */
	approve: async ({ request }) => {
		const form = await request.formData();
		const review = await installReview(form.get('id'));
		if (!review)
			return fail(409, {
				message: 'This review expired. Open Marketplace and start the install again.'
			});
		try {
			await installWebApp(review.id, marketplaceReviewBindings(form, review.manifest.needs));
		} catch {
			return fail(400, {
				message:
					'Could not install this app. Check the service, network and internal port for each required connection.'
			});
		}
		redirect(303, `${resolve('/mobile/artifacts')}?installed=${review.id}`);
	}
};
