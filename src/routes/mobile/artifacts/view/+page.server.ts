import { error, fail } from '@sveltejs/kit';
import { pageLibrary } from '$lib/server/artifacts/pages';
import {
	findWebApp,
	listWebAppSummaries,
	pauseWebAppEdit,
	stopWebAppVersion,
	webAppThemeColor
} from '$lib/server/artifacts/webapps';
import { runningArtifacts } from '$lib/runningArtifacts';
import type { Actions, PageServerLoad } from './$types';

/** Resolve a Page or a single live runner without starting anything on navigation. */
export const load: PageServerLoad = async ({ url }) => {
	const id = url.searchParams.get('id') ?? '';
	const kind = url.searchParams.get('kind');
	const ref = url.searchParams.get('ref');
	if (!/^[a-f0-9]{64}$/.test(id)) error(404, 'Artifact not found.');
	if (kind === 'page') {
		const page = (await pageLibrary.list()).find((item) => item.id === id);
		if (!page) error(404, 'Page not found.');
		return { id, title: page.name, runner: null, isPage: true, running: [] };
	}
	if (kind !== 'version' && kind !== 'branch') error(404, 'Runner not found.');
	const running = runningArtifacts(await listWebAppSummaries());
	const app = running.find((entry) => entry.id === id);
	const runner = app?.runners.find((entry) => entry.kind === kind && entry.ref === ref);
	const branch = runner?.kind === 'branch' ? await findWebApp(id, runner.ref) : undefined;
	const revision =
		runner?.kind === 'version' ? runner.ref : (branch?.draft?.saved ?? branch?.draft?.base);
	const artifactThemeColor = revision ? await webAppThemeColor(id, revision) : undefined;
	return {
		id,
		title: app?.name ?? 'Web app',
		runner: runner ?? null,
		isPage: false,
		running,
		artifactThemeColor
	};
};

export const actions: Actions = {
	/** Only stop the submitted runner, never the artifact or its other runners. */
	stop: async ({ request }) => {
		const form = await request.formData();
		const id = form.get('id');
		const kind = form.get('kind');
		const ref = form.get('ref');
		if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || typeof ref !== 'string')
			return fail(400, { message: 'Choose a runner to stop.' });
		try {
			if (kind === 'version' && /^[a-f0-9]{40}$/.test(ref)) await stopWebAppVersion(id, ref);
			else if (kind === 'branch' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(ref))
				await pauseWebAppEdit(id, ref);
			else return fail(400, { message: 'Choose a runner to stop.' });
		} catch {
			return fail(409, { message: 'Could not stop this runner. Refresh and try again.' });
		}
		return { stopped: true };
	}
};
