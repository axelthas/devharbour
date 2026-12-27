import { artifactRunners } from '$lib/runningArtifacts';
import { pageLibrary } from '$lib/server/artifacts/pages';
import { findWebApp, listWebApps } from '$lib/server/artifacts/webapps';
import type { PageServerLoad } from './$types';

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
					versions: Object.entries({
						...(app.installedRelease
							? { [app.installedRelease.tag]: app.installedRelease.commit }
							: {}),
						...app.installedVersions
					})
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
