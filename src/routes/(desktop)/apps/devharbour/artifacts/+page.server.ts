import { error } from '@sveltejs/kit';
import { pageLibrary } from '$lib/server/artifacts/pages';
import type { PageServerLoad } from './$types';

/** Return either the library list or one immutable Page revision. */
export const load: PageServerLoad = async ({ url, setHeaders }) => {
	setHeaders({ 'cache-control': 'no-store' });
	const id = url.searchParams.get('page');
	if (id) {
		const preview = await pageLibrary.preview(id, url.searchParams.get('version') ?? undefined);
		if (!preview) error(404, 'Page or version not found.');
		const entry = (await pageLibrary.list()).find((page) => page.id === id);
		if (!entry) error(404, 'Page not found.');
		return { detail: { ...entry, ...preview }, pages: [] };
	}
	await pageLibrary.discover();
	return { detail: null, pages: await pageLibrary.list() };
};
