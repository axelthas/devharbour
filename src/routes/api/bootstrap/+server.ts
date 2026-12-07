import { json } from '@sveltejs/kit';
import { existsSync } from 'node:fs';
import { getActiveProvider, loadBootstrapProviders, expandHome } from '$lib/server/bootstrap';
import { readGitHead, readCurrentTag, gitDescribe } from '$lib/server/git';
import type { RequestHandler } from './$types';
import type { BootstrapToolInfo } from '$lib/types';

/**
 * Installation state of a bootstrap provider: its checkout path, version and current ref.
 * The branch and tag lists come from /api/bootstrap/branches when the ref menu opens.
 */
export const GET: RequestHandler = async ({ url }) => {
	const providerId = url.searchParams.get('provider');

	const providers = await loadBootstrapProviders();
	const provider = providerId
		? providers.find((p) => p.id === providerId)
		: await getActiveProvider();

	if (!provider) {
		const info: BootstrapToolInfo = { installed: false, repoPath: '' };
		return json(info);
	}

	const repoPath = expandHome(provider.repoPath);
	if (!existsSync(repoPath)) {
		const info: BootstrapToolInfo = { installed: false, repoPath };
		return json(info);
	}

	const [currentBranch, version] = await Promise.all([
		readGitHead(repoPath),
		gitDescribe(repoPath)
	]);
	const currentTag = !currentBranch ? await readCurrentTag(repoPath) : undefined;

	const info: BootstrapToolInfo = { installed: true, currentBranch, currentTag, version, repoPath };
	return json(info);
};
