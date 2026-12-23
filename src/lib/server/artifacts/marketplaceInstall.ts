import { installsVariant } from '$lib/artifactMarketplace';
import { MarketplaceError, marketplace } from './marketplace';
import { pageLibrary } from './pages';
import { installWebApp, listWebApps, prepareMarketplaceInstall } from './webapps';
import type { AppBinding } from './bindings';
import type { AppNeed } from './manifest';

const ID = /^[a-f0-9]{64}$/;

/** Install one verified project at its current listed tag. Apps that request services wait for review. */
export async function installMarketplaceVariant(project: number) {
	let id: string;
	let view: 'page' | 'app' | 'review';
	// Install the variant, not a version. The install holds the repository of the project and
	// opens at its newest verified version. The Versions tab runs the other versions. A
	// requested tag from an older page is ignored.
	const listed = await marketplace.find(project);
	// One Library install per variant. A second copy of the same variant is a fork.
	const copies = [...(await listWebApps()), ...(await pageLibrary.list())];
	if (copies.some((copy) => installsVariant(copy, project)))
		throw new MarketplaceError(
			`${listed.name} is already in your Library. Open it there, or fork it.`
		);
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
	return { id, view };
}

/** Parse the same service selectors on desktop and mobile. The runtime validates actual endpoints. */
export function marketplaceReviewBindings(form: FormData, needs: readonly AppNeed[]) {
	const bindings: AppBinding[] = [];
	for (const need of needs) {
		const target = form.get(`${need.key}_target`);
		if (typeof target !== 'string') throw new Error('Complete the service review.');
		if (!target) continue;
		const [containerId, networkId, extra] = target.split(':');
		const value = form.get(`${need.key}_port`);
		const port = Number(value);
		if (
			!ID.test(containerId) ||
			!ID.test(networkId ?? '') ||
			extra !== undefined ||
			typeof value !== 'string' ||
			!Number.isInteger(port) ||
			port < 1 ||
			port > 65535
		)
			throw new Error('Choose a valid service and internal port.');
		bindings.push({ need: need.key, containerId, networkId, port });
	}
	return bindings;
}
