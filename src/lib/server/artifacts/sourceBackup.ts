/** Push a saved artifact revision to its dedicated GitLab source project. Never force a push. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { marketplace, MarketplaceError } from './marketplace.js';

const git = promisify(execFile);

export interface SourceLink {
	projectId: number;
	path: string;
	host: string;
	pushed?: string;
}

export interface BackupOptions {
	slug: string;
	projectName?: string;
	visibility: 'internal' | 'private';
}

/** Persist the project identity before pushing so a failed push can safely reuse that project. */
export async function backupSource(input: {
	name: string;
	commit: string;
	repo: string;
	link?: SourceLink;
	options: BackupOptions;
	save: (link: SourceLink) => Promise<void>;
}) {
	if (!/^[a-f0-9]{40}$/.test(input.commit))
		throw new Error('Save the artifact before backing it up.');
	const { source, hasToken } = await marketplace.status();
	if (!source || !hasToken)
		throw new MarketplaceError('Connect GitLab in Artifacts before backing up.');
	const project = input.link
		? await marketplace.sourceProject(input.link)
		: await marketplace.ensureProject({
				name: `${input.name} Source`,
				slug: input.options.slug,
				projectName: input.options.projectName,
				description: 'DevHarbour artifact source history. Not a Marketplace release.',
				visibility: input.options.visibility,
				source: true
			});
	const remote = await marketplace.checkedRemote(project.httpUrl, project.path);
	const link = input.link ?? { projectId: project.id, path: project.path, host: source.host };
	if (new URL(remote).hostname !== link.host)
		throw new MarketplaceError('The GitLab host changed. Try again.');
	if (!input.link) await input.save(link);
	const auth = await marketplace.gitEnv(remote);
	try {
		await git(
			'git',
			[
				`--git-dir=${input.repo}`,
				'-c',
				'core.hooksPath=/dev/null',
				'-c',
				'http.followRedirects=false',
				'push',
				'--',
				remote,
				`${input.commit}:refs/heads/main`
			],
			{
				timeout: 45_000,
				env: {
					PATH: process.env.PATH,
					GIT_CONFIG_NOSYSTEM: '1',
					GIT_CONFIG_GLOBAL: '/dev/null',
					GIT_TERMINAL_PROMPT: '0',
					GIT_ALLOW_PROTOCOL: 'https',
					...auth
				}
			}
		);
	} catch {
		throw new MarketplaceError(
			`Could not push to ${link.path}. Check write access and whether main has diverged. Your saved work is still on this install.`
		);
	}
	await input.save({ ...link, pushed: input.commit });
}
