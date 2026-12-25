import { artifactLaunchPath, parseArtifactLaunch } from '$lib/artifactLaunch';
import { pageLibrary } from '$lib/server/artifacts/pages';
import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Pages retain their sandboxed frame. Old web-app viewer links open the exact runner. */
export const load: PageServerLoad = async ({ url }) => {
	const id = url.searchParams.get('id') ?? '';
	const kind = url.searchParams.get('kind');
	if (!/^[a-f0-9]{64}$/.test(id)) error(404, 'Artifact not found.');
	if (kind === 'page') {
		const page = (await pageLibrary.list()).find((item) => item.id === id);
		if (!page) error(404, 'Page not found.');
		return { id, title: page.name };
	}
	const launch = kind && parseArtifactLaunch(kind, url.searchParams.get('ref'));
	if (!launch) error(404, 'Runner not found.');
	redirect(303, artifactLaunchPath(id, launch));
};
