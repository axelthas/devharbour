import { resolve } from '$app/paths';
import { fail, redirect } from '@sveltejs/kit';
import { artifactRunners } from '$lib/runningArtifacts';
import { pageLibrary } from '$lib/server/artifacts/pages';
import {
	resumeWebAppBranch,
	findWebApp,
	listWebApps,
	runWebAppVersion,
	startWebApp
} from '$lib/server/artifacts/webapps';
import type { Actions, PageServerLoad } from './$types';

/** Send only the library fields the phone displays. */
export const load: PageServerLoad = async () => {
	const [apps, pages] = await Promise.all([listWebApps(), pageLibrary.list()]);
	return {
		apps: await Promise.all(
			apps.map(async (app) => {
				const configured = new Set((await findWebApp(app.id))?.bindings.map(({ need }) => need));
				return {
					id: app.id,
					name: app.name,
					commit: app.commit,
					label: app.installedRelease?.tag ?? app.publishedTag ?? app.commit.slice(0, 8),
					description: app.description ?? app.manifest.description,
					needs: app.manifest.needs.map(({ key, protocol, access, optional }) => ({
						key,
						protocol,
						access,
						optional,
						configured: configured.has(key)
					})),
					versions: Object.entries(app.installedVersions)
						.filter(
							([tag, commit]) => /^v[1-9][0-9]{0,8}$/.test(tag) && /^[a-f0-9]{40}$/.test(commit)
						)
						.sort(([a], [b]) => Number(b.slice(1)) - Number(a.slice(1)))
						.map(([tag, commit]) => ({ tag, commit })),
					branches: app.branches.map(({ name, active }) => ({ name, active })),
					runners: artifactRunners(app)
				};
			})
		),
		pages: pages.map(({ id, name }) => ({ id, name }))
	};
};

export const actions: Actions = {
	/** Start the approved revision, a known installed tag or an existing branch. */
	run: async ({ request }) => {
		const form = await request.formData();
		const id = form.get('id');
		const ref = form.get('ref');
		const tag = form.get('tag');
		const kind = form.get('kind');
		if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || typeof ref !== 'string')
			return fail(400, { message: 'Choose an installed web app.' });
		try {
			if (kind === 'branch' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(ref)) {
				await resumeWebAppBranch(id, ref);
			} else if (kind === 'version' && /^[a-f0-9]{40}$/.test(ref)) {
				if (typeof tag === 'string' && tag) {
					const result = await runWebAppVersion(id, tag, true, ref);
					if ('review' in result && result.review)
						return fail(409, {
							message:
								'This version needs a service connection review. Open Artifacts on desktop to review and start it.'
						});
				} else await startWebApp(id, ref);
			} else return fail(400, { message: 'Choose a valid runner.' });
		} catch {
			return fail(409, {
				message:
					'Could not start this runner. Refresh the library or check its service connections on desktop.'
			});
		}
		redirect(303, `${resolve('/mobile/artifacts/view')}?${new URLSearchParams({ id, kind, ref })}`);
	}
};
