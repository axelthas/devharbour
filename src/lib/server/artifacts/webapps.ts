import type { ArtifactLaunch } from '../../artifactLaunch.js';
import type { InstalledRelease } from '../../artifactRelease.js';
import { artifactCommitMessage } from './commitMessage.js';
import { execFile } from 'node:child_process';
import { mergeBranch } from './branchMerge.js';
import {
	artifactBranch,
	artifactVersion,
	backupSource,
	branchMergeRequest,
	defaultBranchTip,
	webAppOriginLink,
	type BackupOptions,
	type SourceLink
} from './sourceBackup.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
	cp,
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rename,
	rm,
	stat,
	writeFile
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import docker from '../docker.js';
import { revokeGrant } from '../brain/access.js';
import { brainState } from '../brain/state.js';
import { saveDraftTree } from './draftSnapshot.js';
import {
	checkoutLocation,
	createHostCheckout,
	importHostRelease,
	syncHostCheckout,
	verifyCheckoutPath,
	withHostRepository
} from './hostCheckout.js';
import { ownedFileTar } from '../editor/runtime.js';
import { artifactSecrets } from './secrets.js';
import { artifactBridgeActivity, closeArtifactBridge, openArtifactBridge } from './bridge.js';
import { planBindings, type AppBinding, type ServiceEndpoint } from './bindings.js';
import { artifactRemote, newestAppTag, reviewAppCommit } from './gitCandidate.js';
import { artifactDescription, needsUpdateReview, type AppManifest } from './manifest.js';
import { marketplace } from './marketplace.js';
import { requireEditable } from './ownership.js';
import { APP_ICON_LIMIT, validAppIcon } from './appIcon.js';
import { defaultPreview, PREVIEW_LIMIT, validPreview } from './preview.js';
import {
	buildApp,
	DEFAULT_RUNNER_IMAGE,
	removeAppBuild,
	startPublishedApp,
	startDraftApp,
	snapshotLegacyVolume,
	inspectDraftApp,
	removeDraftWorkspace,
	stopDraftApp,
	type DraftBuild,
	type AppBuild,
	APPS_NETWORK,
	appNetwork,
	appsNetwork,
	savedAppNetworks
} from './runner.js';

import { INITIAL_SCAFFOLD_REF } from './scaffoldRef.js';

const exec = promisify(execFile);
const ID = /^[a-f0-9]{64}$/;
const REF = /^(?:refs\/(?:heads|tags)\/)?[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/;
const MAX_ARCHIVE = 16 * 1024 * 1024;
const root = process.env.DASHBOARD_ARTIFACT_ROOT ?? '/dashboard-ai/artifacts';
const templateDir = process.env.DEVHARBOUR_APP_TEMPLATE ?? '/opt/devharbour/artifact-template';
const runnerImage = process.env.DEVHARBOUR_APP_RUNNER_IMAGE ?? DEFAULT_RUNNER_IMAGE;
const reviewMs = 15 * 60_000;
const draftIdleMs = 30 * 60_000;
const shared = globalThis as typeof globalThis & {
	__devharbourArtifactMutations?: Set<string>;
	__devharbourDraftSweep?: ReturnType<typeof setInterval>;
};
const busy = (shared.__devharbourArtifactMutations ??= new Set());
const draftActivity = new Map<string, number>();

interface AppSource {
	remote: string;
	ref: string;
}
/** A marketplace project that this app came from or publishes to. */
interface ForgeLink {
	projectId: number;
	path: string;
	webUrl: string;
	forkOf?: number;
}

/** Optional metadata for a staged import. */
interface ImportOrigin {
	installedTag?: string;
	expectedCommit?: string;
	sourceLink?: SourceLink;
	name?: string;
	description?: string;
	/** The listed project the operator installed. */
	origin?: ForgeLink;
	/** The operator's own fork, which publishing updates. */
	marketplace?: ForgeLink;
}

interface Review {
	installedRelease?: InstalledRelease;
	sourceLink?: SourceLink;
	id: string;
	name: string;
	commit: string;
	manifest: AppManifest;
	created: number;
	source?: AppSource;
	/** What the app is for. Local state; publishing copies it to the forge project. */
	description?: string;
	origin?: ForgeLink;
	marketplace?: ForgeLink;
	change?: {
		appId: string;
		from: string;
		requiresBindings: boolean;
		rollback: boolean;
		publish?: boolean;
		rebind?: boolean;
		versionTag?: string;
		runVersion?: boolean;
	};
}
/** One working copy of a web app. It starts from a version and keeps its own commits. */
type Draft = DraftBuild & {
	active: boolean;
	saved?: string;
	/** This branch uses its host Git ref, not the older Library draft ref. */
	hostAuthoritative?: boolean;
	base: string;
	reviewNeeded?: boolean;
	/** The version that this branch started from. */
	baseTag?: string;
	/** The last version saved from this branch, with the branch commit that it merged. */
	merged?: { tag: string; commit: string };
	/** The GitLab merge request that resolves a conflict with the default branch. */
	mergeRequest?: string;
};
/** The name of a working copy that was created before branches had names. */
const UNNAMED_BRANCH = 'working-copy';
const BRANCH = /^[a-z0-9][a-z0-9-]{0,39}$/;

interface WebApp extends Review {
	bindings: AppBinding[];
	versions?: string[];
	/** Previously installed tags and exact commits, not arbitrary fetched revisions. */
	installedVersions?: Record<string, string>;
	/** A view of one branch: the branch named by `branch`. It is never stored. */
	draft?: Draft;
	/** The name of the branch that `draft` shows. It is never stored. */
	branch?: string;
	/** Working copies by branch name. Each branch has its own container and workspace volume. */
	branches?: Record<string, Draft>;
	createdAt?: string;
	/** Docker network IDs that both runners join, besides the managed internet network. */
	networks?: string[];
	/** Last known names for saved network IDs, for warnings after Docker removes a network. */
	networkNames?: Record<string, string>;
	/** Defaults to true for apps created before the managed bridge was optional. */
	internetConnected?: boolean;
	updatedAt?: string;
	share?: { remote: string; tag: string };
	running?: { id: string; build: AppBuild };
	/** Runners of other versions that keep running, by exact commit. `running` is the viewed version. */
	runners?: Record<string, { id: string; build: AppBuild }>;
}

/** Validate the opaque identifier before resolving a stored path. */
function pathOf(id: string, staged = false) {
	if (!ID.test(id)) throw new Error('Invalid web app ID.');
	return join(staged ? join(root, '.reviews') : root, id);
}

/** Let only one lifecycle operation mutate an app at a time within this instance. */
async function exclusive<T>(id: string, action: () => Promise<T>): Promise<T> {
	if (busy.has(id)) throw new Error('Another action is running for this app.');
	busy.add(id);
	try {
		return await action();
	} finally {
		busy.delete(id);
	}
}

/** Do not let repository-controlled config, hooks, transports or submodules run on the dashboard. */
async function git(cwd: string, ...args: string[]) {
	// Only an HTTPS remote on the configured marketplace host receives the forge token.
	const remote = args.find((arg) => arg.startsWith('https://'));
	const auth = remote ? await marketplace.gitEnv(remote) : {};
	const { stdout } = await exec(
		'git',
		[
			'-c',
			'core.hooksPath=/dev/null',
			'-c',
			'protocol.file.allow=never',
			'-c',
			'http.followRedirects=false',
			...args
		],
		{
			cwd,
			encoding: 'buffer',
			maxBuffer: MAX_ARCHIVE,
			timeout: 45_000,
			env: {
				PATH: process.env.PATH,
				HOME: process.env.HOME,
				SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
				GIT_CONFIG_GLOBAL: '/dev/null',
				GIT_CONFIG_NOSYSTEM: '1',
				GIT_TERMINAL_PROMPT: '0',
				GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes',
				GIT_ALLOW_PROTOCOL: 'https:ssh',
				GIT_AUTHOR_NAME: 'DevHarbour',
				GIT_AUTHOR_EMAIL: 'devharbour@localhost',
				GIT_COMMITTER_NAME: 'DevHarbour',
				GIT_COMMITTER_EMAIL: 'devharbour@localhost',
				...auth
			}
		}
	);
	return stdout;
}

/** Load the exact package files distributed with this DevHarbour release. */
async function template() {
	const [packageJson, packageLock] = await Promise.all([
		readFile(join(templateDir, 'package.json')),
		readFile(join(templateDir, 'package-lock.json'))
	]);
	return { packageJson, packageLock };
}

/** Write a private state file atomically. Its contents never travel with Git. */
async function state(path: string, name: string, value: Review | WebApp) {
	if (name === 'webapp.json') value = await stamp(path, foldBranch(value as WebApp));
	const tmp = join(path, `.write-${randomUUID()}`);
	await writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
	await rename(tmp, join(path, name));
}

/** Reject a branch name that is not a short lowercase slug. */
function requireBranchName(branch: string) {
	if (!BRANCH.test(branch))
		throw new Error('Use a branch name of lowercase letters, digits and hyphens.');
}

/** Show one branch of a stored app as `draft`. Without a name, show the only branch if there is one. */
function viewBranch(stored: WebApp, branch?: string): WebApp {
	const { draft: unnamed, ...rest } = stored;
	const branches = stored.branches ?? (unnamed ? { [UNNAMED_BRANCH]: unnamed } : {});
	const names = Object.keys(branches);
	const name = branch ?? (names.length === 1 ? names[0] : undefined);
	return {
		...rest,
		branches,
		branch: name,
		draft: name && Object.prototype.hasOwnProperty.call(branches, name) ? branches[name] : undefined
	};
}

/** Write the viewed branch back into the stored branches. A view without a draft removes its branch. */
function foldBranch(app: WebApp): WebApp {
	const { draft, branch, ...rest } = app;
	const branches = { ...app.branches };
	const name = branch ?? (draft ? UNNAMED_BRANCH : undefined);
	if (name && draft) branches[name] = draft;
	else if (name) delete branches[name];
	return { ...rest, branches };
}

/** The container name part of one branch. An unnamed working copy keeps the earlier name. */
function branchSlug(id: string, branch?: string) {
	if (!branch || branch === UNNAMED_BRANCH) return id.slice(0, 20);
	return id.slice(0, 12) + createHash('sha256').update(branch).digest('hex').slice(0, 8);
}

/** The saved commits of all branches, to detect a change of code. */
function savedCommits(app?: WebApp) {
	return Object.entries(app?.branches ?? {})
		.map(([name, value]) => `${name}:${value.saved ?? ''}`)
		.sort()
		.join();
}

/** Keep the creation time and move the update time only when the code revision changes. */
async function stamp(path: string, value: WebApp): Promise<WebApp> {
	const previous = await readFile(join(path, 'webapp.json'), 'utf8')
		.then((data) => JSON.parse(data) as WebApp)
		.catch(() => undefined);
	const now = new Date().toISOString();
	const createdAt = previous?.createdAt ?? value.createdAt ?? now;
	const changed =
		!previous || previous.commit !== value.commit || savedCommits(previous) !== savedCommits(value);
	const updatedAt = changed ? now : (previous?.updatedAt ?? value.updatedAt ?? createdAt);
	return { ...value, createdAt, updatedAt };
}

/** Allocate a stopped app or create a staged repository, without checking out remote code. */
async function stage(name: string, source?: AppSource, extra: ImportOrigin = {}): Promise<Review> {
	const id = randomBytes(32).toString('hex');
	const path = pathOf(id, true);
	await mkdir(path, { recursive: true, mode: 0o700 });
	try {
		let commit: string;
		if (source) {
			await git(path, 'init', '--bare', '--template=', '--object-format=sha1', 'repo.git');
			await git(
				path,
				'--git-dir=repo.git',
				'fetch',
				'--no-tags',
				...(extra.sourceLink ? [] : ['--depth=1']),
				'--',
				source.remote,
				source.ref
			).catch(() => {
				throw new Error('Could not fetch that ref. Check the URL, ref and Git credentials.');
			});
			commit = (
				await git(path, '--git-dir=repo.git', 'rev-parse', '--verify', 'FETCH_HEAD^{commit}')
			)
				.toString('utf8')
				.trim();
		} else {
			await cp(templateDir, join(path, 'draft'), { recursive: true, errorOnExist: true });
			const draft = join(path, 'draft');
			await git(
				draft,
				'init',
				'--template=',
				'--initial-branch=main',
				'--object-format=sha1',
				'--separate-git-dir=../repo.git'
			);
			await git(draft, 'add', '-A');
			await git(draft, 'commit', '--no-gpg-sign', '-m', 'Create DevHarbour web app');
			commit = (await git(draft, 'rev-parse', 'HEAD')).toString('utf8').trim();
			// Use explicit work-tree arguments when editing; do not keep a stale linked path across rename.
			await rm(join(draft, '.git'));
			await git(path, '--git-dir=repo.git', 'config', 'core.bare', 'true');
			await git(
				path,
				'--git-dir=repo.git',
				'update-ref',
				INITIAL_SCAFFOLD_REF,
				commit,
				'0'.repeat(40)
			);
		}
		if (extra.expectedCommit && commit !== extra.expectedCommit) {
			throw new Error('The fetched Git revision does not match the selected Marketplace version.');
		}
		const checked = await reviewAppCommit(join(path, 'repo.git'), commit, await template());
		await git(path, '--git-dir=repo.git', 'update-ref', 'refs/devharbour/selected', checked.commit);
		const description = extra.description ?? checked.manifest.description;
		const review: Review = {
			id,
			name: extra.name?.trim().slice(0, 80) || name,
			created: Date.now(),
			source,
			...checked,
			...(extra.installedTag ? { installedRelease: { tag: extra.installedTag, commit } } : {}),
			...(description ? { description } : {}),
			...(extra.origin ? { origin: extra.origin } : {}),
			...(extra.marketplace ? { marketplace: extra.marketplace } : {}),
			...(extra.sourceLink ? { sourceLink: { ...extra.sourceLink, pushed: checked.commit } } : {})
		};
		await state(path, 'review.json', review);
		return review;
	} catch (cause) {
		await rm(path, { force: true, recursive: true });
		throw cause;
	}
}

/** Reject ref expressions and unsafe argument or ref syntax. */
function requireRef(ref: string) {
	if (
		!REF.test(ref) ||
		ref.includes('..') ||
		ref.includes('//') ||
		ref.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock')) ||
		ref.endsWith('/') ||
		ref.endsWith('.')
	) {
		throw new Error('Use a branch, tag or exact commit.');
	}
}

/** Stage a user-selected Git revision. This does not install, build or start it. */
export async function prepareAppImport(url: string, ref: string, extra: ImportOrigin = {}) {
	const remote = artifactRemote(url);
	requireRef(ref);
	return stage(basename(new URL(remote).pathname).replace(/\.git$/, ''), { remote, ref }, extra);
}

/**
 * Stage a listed Marketplace variant for the normal install review. The install records the
 * project as its origin and starts at the newest verified version. Other versions are fetched by
 * verified tag from the same project when the operator runs them.
 */
export async function prepareMarketplaceInstall(projectId: number) {
	const listed = await marketplace.find(projectId);
	const origin = { projectId, path: listed.path, webUrl: listed.webUrl, forkOf: listed.forkOf };
	return prepareAppImport(
		await marketplace.checkedRemote(listed.httpUrl, listed.path),
		`refs/tags/${listed.tag}`,
		{
			expectedCommit: listed.commit,
			installedTag: listed.tag,
			name: listed.name,
			description: listed.description,
			origin
		}
	);
}

/** Stage a native fork at the selected Marketplace version. */
export async function prepareMarketplaceFork(
	projectId: number,
	input: Parameters<typeof marketplace.fork>[1]
) {
	const { fork, listed, branch, name } = await marketplace.fork(projectId, input);
	const link = { projectId: fork.id, path: fork.path, webUrl: fork.webUrl, forkOf: projectId };
	const remote = await marketplace.checkedRemote(fork.httpUrl, fork.path);
	return prepareAppImport(remote, `refs/heads/${branch}`, {
		expectedCommit: listed.commit,
		name,
		description: listed.description,
		origin: { projectId, path: listed.path, webUrl: listed.webUrl, forkOf: listed.forkOf },
		marketplace: link,
		sourceLink: {
			projectId: fork.id,
			path: fork.path,
			host: new URL(remote).hostname,
			branch,
			forkOf: projectId
		}
	});
}

/** Read only the reviewed Git revision and only within the operator's review window. */
export async function appReview(id: string): Promise<Review | undefined> {
	const review = await readFile(join(pathOf(id, true), 'review.json'), 'utf8')
		.then((data) => JSON.parse(data) as Review)
		.catch(() => undefined);
	if (review && review.created + reviewMs > Date.now()) return review;
}

/** Validate service IDs, network IDs and internal ports against Docker at review and again at start. */
async function endpoints(
	manifest: AppManifest,
	bindings: AppBinding[]
): Promise<ServiceEndpoint[]> {
	return Promise.all(
		bindings.map(async (binding) => {
			const need = manifest.needs.find(({ key }) => key === binding.need);
			if (!need || !ID.test(binding.containerId) || !ID.test(binding.networkId))
				throw new Error('Invalid service or network.');
			const container = await docker
				.getContainer(binding.containerId)
				.inspect()
				.catch(() => null);
			const observed = Object.values(container?.NetworkSettings.Networks ?? {}).find(
				({ NetworkID }) => NetworkID === binding.networkId
			);
			if (
				!container?.State.Running ||
				container.Id !== binding.containerId ||
				!observed ||
				container.Config.Labels?.['devharbour.artifact.role']
			) {
				throw new Error(`Recheck the service binding for ${need.key}.`);
			}
			return {
				containerId: container.Id,
				networkId: observed.NetworkID,
				address: observed.IPAddress || observed.GlobalIPv6Address,
				port: binding.port,
				protocol: need.protocol
			};
		})
	);
}

/** Save a reviewed app stopped. Service bindings never enter the app Git repository. */
export async function installWebApp(id: string, bindings: AppBinding[]) {
	return exclusive(id, async () => {
		const review = await appReview(id);
		if (!review || review.change) throw new Error('Review expired. Check the repository again.');
		planBindings(review.manifest, bindings, await endpoints(review.manifest, bindings));
		const app: WebApp = {
			...review,
			bindings,
			installedVersions: review.installedRelease
				? { [review.installedRelease.tag]: review.commit }
				: {}
		};
		const source = pathOf(id, true);
		await state(source, 'webapp.json', app);
		await rename(source, pathOf(id));
		return app;
	});
}

/** Create a web app from the fixed template. It does not start until the operator asks. */
export async function createWebApp(name: string) {
	const label = name.trim();
	if (!label || label.length > 80) throw new Error('Use an app name of 1 to 80 characters.');
	return installWebApp((await stage(label)).id, []);
}

/** Read stored app metadata without Git or Docker work. */
export async function findWebApp(id: string, branch?: string): Promise<WebApp | undefined> {
	return readFile(join(pathOf(id), 'webapp.json'), 'utf8')
		.then((data) => JSON.parse(data) as WebApp)
		.then(datedApp)
		.then((app) => viewBranch(app, branch))
		.catch((cause: NodeJS.ErrnoException) => {
			if (cause.code !== 'ENOENT') throw cause;
			return undefined;
		});
}

/** Give records from before timestamps existed a creation and update time from the folder. */
async function datedApp(app: WebApp): Promise<WebApp> {
	if (app.createdAt && app.updatedAt) return app;
	const folder = await stat(pathOf(app.id)).catch(() => undefined);
	const record = await stat(join(pathOf(app.id), 'webapp.json')).catch(() => undefined);
	const createdAt =
		app.createdAt ?? new Date(folder?.birthtimeMs || folder?.ctimeMs || Date.now()).toISOString();
	const updatedAt = app.updatedAt ?? (record ? record.mtime.toISOString() : createdAt);
	return { ...app, createdAt, updatedAt };
}

/** Stop both runners, remove the draft workspace and grants, then delete the app folder. */
export async function deleteWebApp(id: string) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		await stop(app);
		for (const recorded of Object.values(app.runners ?? {})) await removeRunner(app, recorded);
		const current = await requireWebApp(id);
		for (const name of Object.keys(current.branches ?? {})) await removeBranch(id, name);
		await rm(pathOf(id), { recursive: true, force: true });
		return { id, name: current.name };
	});
}

/** Stop one branch, end its agent access and remove its workspace. The caller holds the app lock. */
async function removeBranch(id: string, branch: string) {
	const app = await requireWebApp(id, branch);
	const draft = app.draft;
	if (!draft) throw new Error('Branch not found.');
	if (draft.active) await pauseDraft(app);
	for (const grant of [...brainState.grants.values()]) {
		if (grant.containerId === draft.container) revokeGrant(grant.id, 'app-deleted');
	}
	// Keep host checkouts (and any legacy backup) so deleting the library branch cannot lose Git history.
	if (!draft.checkout) {
		await removeDraftWorkspace(docker, id, draft.workspace).catch((cause) => {
			if (cause?.statusCode !== 404) throw cause;
		});
	}
	await state(pathOf(id), 'webapp.json', {
		...(await requireWebApp(id, branch)),
		draft: undefined
	});
}

/** Delete one branch with its container and files. Versions that it produced stay. */
export async function deleteWebAppBranch(id: string, branch: string) {
	requireBranchName(branch);
	return exclusive(id, () => removeBranch(id, branch));
}

/** Return the name of the branch that owns a working-copy container. */
export async function webAppBranchOf(id: string, container: string) {
	const app = await findWebApp(id);
	return Object.entries(app?.branches ?? {}).find(
		([, value]) => value.container === container
	)?.[0];
}

/** Return the current runner only if it still belongs to this app and this build. */
async function ownedRunner(app: WebApp, recorded = app.running) {
	if (!recorded || !ID.test(recorded.id)) return;
	const container = docker.getContainer(recorded.id);
	const info = await container.inspect().catch((cause) => {
		if (cause.statusCode !== 404) throw cause;
	});
	if (!info) return;
	if (
		info.Config.Labels?.['devharbour.artifact.id'] !== app.id ||
		info.Config.Labels['devharbour.artifact.role'] !== 'published' ||
		info.Config.Labels['devharbour.artifact.build'] !== recorded.build.output
	) {
		throw new Error('The runner does not belong to this app.');
	}
	return { container, running: info.State.Running };
}

/** Name one runner per app and version, so versions of one app can run at the same time. */
function runnerSlug(id: string, commit: string) {
	return `${id.slice(0, 20)}-${commit.slice(0, 8)}`;
}

/** Remove one version runner and its build volumes, only while Docker reports this app as owner. */
async function removeRunner(app: WebApp, recorded: { id: string; build: AppBuild }) {
	await closeArtifactBridge(recorded.id);
	const owned = await ownedRunner(app, recorded).catch(() => undefined);
	await owned?.container.remove({ force: true }).catch(() => {
		console.error('[artifacts] Could not remove a version runner.');
	});
	await removeAppBuild(docker, recorded.build).catch(() => {});
}

/** Return the stored runner map, or nothing when it is empty. */
function runnerMap(runners: Record<string, { id: string; build: AppBuild }>) {
	return Object.keys(runners).length ? runners : undefined;
}

/** Verify and build the exact approved revision, without touching its running version. */
async function buildSelected(app: WebApp) {
	const path = pathOf(app.id);
	const review = await reviewAppCommit(join(path, 'repo.git'), app.commit, await template());
	const plan = planBindings(
		review.manifest,
		app.bindings,
		await endpoints(review.manifest, app.bindings)
	);
	const secrets = await artifactSecrets(plan.secretNames);
	const archive = await git(path, '--git-dir=repo.git', 'archive', '--format=tar', review.commit);
	return { build: await buildApp(docker, app.id, archive, runnerImage), plan, secrets };
}

/** Observe only the selected installed runner without starting it or opening a bridge. */
export async function selectedWebAppRunKey(app: WebApp): Promise<string | null> {
	const runner = await ownedRunner(app);
	return runner?.running
		? createHash('sha256').update(runner.container.id).digest('hex').slice(0, 16)
		: null;
}

/** Start the exact approved commit and record its container and build for later stop and reopen. */
export async function startWebApp(id: string, expectedCommit?: string) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		if (expectedCommit && app.commit !== expectedCommit)
			throw new Error('The selected version changed. Refresh versions.');
		const current = await ownedRunner(app);
		if (current?.running) return app;
		if (app.running) await stop(app);
		const { build, plan, secrets } = await buildSelected(app);
		try {
			const runner = await startPublishedApp(
				docker,
				build,
				runnerSlug(id, app.commit),
				plan,
				secrets,
				app.networks ?? [],
				app.internetConnected
			);
			try {
				const next = { ...app, running: { id: runner.id, build } };
				await state(pathOf(id), 'webapp.json', next);
				return next;
			} catch (cause) {
				await runner.remove({ force: true });
				throw cause;
			}
		} catch (cause) {
			await removeAppBuild(docker, build).catch(() => {});
			throw cause;
		}
	});
}

/** Require an existing installed app. */
async function requireWebApp(id: string, branch?: string) {
	const app = await findWebApp(id, branch);
	if (!app) throw new Error('Web app not found.');
	return app;
}

/** Fetch or select a candidate without changing the running app or its current commit. */
export async function prepareAppChange(
	id: string,
	ref: string,
	rollback = false,
	version?: { tag: string; expected: string; local?: boolean; remote?: string; project?: number }
) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		const path = pathOf(id);
		let source = app.source;
		if (version?.remote) {
			const project = app.sourceLink?.projectId ?? app.origin?.projectId;
			if (project !== version.project || (!app.sourceLink && source?.remote !== version.remote))
				throw new Error('The artifact source changed. Reopen the artifact.');
			source = { remote: version.remote, ref: source?.ref ?? ref };
		}
		let commit = ref;
		if (!version && app.draft && (app.draft.active || app.draft.saved !== app.commit))
			throw new Error('Finish the local draft before changing Git revisions.');
		if (version?.local) {
			const saved = app.sourceLink?.versions?.[version.tag];
			if (!saved || (saved.workingCommit ?? saved.commit) !== ref || ref !== version.expected)
				throw new Error('The selected version changed. Refresh versions.');
		} else if (rollback) {
			if (!app.versions?.includes(ref)) throw new Error('Choose a previous app version.');
		} else {
			if (!source) throw new Error('This app has no Git update source.');
			let next = ref.trim();
			if (!next && /^(?:refs\/tags\/)?v[1-9][0-9]{0,8}$/.test(source.ref)) {
				const tags = await git(
					path,
					'--git-dir=repo.git',
					'ls-remote',
					'--tags',
					'--refs',
					'--',
					source.remote
				).catch(() => {
					throw new Error('Could not read release tags from the Git remote.');
				});
				next = newestAppTag(tags.toString('utf8'), source.ref) ?? '';
				if (!next) throw new Error('No newer DevHarbour version tags were found.');
			}
			if (!next && /^[a-f0-9]{40}$/.test(source.ref))
				throw new Error('This app is pinned. Enter another tag, branch or commit.');
			next ||= source.ref;
			requireRef(next);
			await git(
				path,
				'--git-dir=repo.git',
				'fetch',
				'--no-tags',
				'--depth=1',
				'--',
				source.remote,
				next
			).catch(() => {
				throw new Error('Could not fetch the Git revision. Check the ref and Git credentials.');
			});
			commit = (
				await git(path, '--git-dir=repo.git', 'rev-parse', '--verify', 'FETCH_HEAD^{commit}')
			)
				.toString('utf8')
				.trim();
			source = { ...source, ref: next };
		}
		if (version && commit !== version.expected)
			throw new Error('The selected version changed. Rescan Marketplace.');
		if (commit === app.commit) throw new Error('This revision is already installed.');
		const checked = await reviewAppCommit(join(path, 'repo.git'), commit, await template());
		const reviewId = randomBytes(32).toString('hex');
		await git(
			path,
			'--git-dir=repo.git',
			'update-ref',
			`refs/devharbour/versions/${commit}`,
			commit
		);
		const review: Review = {
			id: reviewId,
			name: app.name,
			created: Date.now(),
			source,
			...checked,
			change: {
				appId: id,
				from: app.commit,
				requiresBindings: needsUpdateReview(app.manifest, checked.manifest),
				rollback,
				versionTag: version?.tag,
				runVersion: Boolean(version)
			}
		};
		await mkdir(pathOf(reviewId, true), { recursive: true, mode: 0o700 });
		await state(pathOf(reviewId, true), 'review.json', review);
		return review;
	});
}

/** Apply the validated candidate immediately unless it needs new service bindings. */
async function runPreparedVersion(review: Review) {
	if (review.change?.requiresBindings) return { review: review.id };
	await applyAppChange(review.id, []);
	return { switched: true as const };
}

/** Run a saved or verified listed version without a second click for unchanged access. */
export async function runWebAppVersion(
	id: string,
	tag: string,
	start = true,
	expectedInstalledCommit?: string
) {
	if (!/^v[1-9][0-9]{0,8}$/.test(tag)) throw new Error('Choose a valid version.');
	const choice = await exclusive(id, async () => {
		const app = await requireWebApp(id);
		if (expectedInstalledCommit && app.installedVersions?.[tag] !== expectedInstalledCommit)
			throw new Error('The installed version changed. Refresh versions.');
		const saved = app.sourceLink?.versions?.[tag];
		const original = marketplaceInstallRelease(app);
		const savedCommit = saved?.workingCommit ?? saved?.commit;
		const installed =
			app.installedVersions?.[tag] ??
			(original?.tag === tag ? original.commit : undefined) ??
			(savedCommit && (savedCommit === app.commit || app.versions?.includes(savedCommit))
				? savedCommit
				: undefined);
		const localCommit = installed ?? savedCommit;
		if (installed && (installed === app.commit || app.versions?.includes(installed))) {
			if (installed === app.commit) return { current: true as const, commit: app.commit };
			const checked = await reviewAppCommit(
				join(pathOf(id), 'repo.git'),
				installed,
				await template()
			);
			// Historical bindings are not stored. Reuse only the current, still-approved bindings.
			if (!needsUpdateReview(app.manifest, checked.manifest)) {
				const next: WebApp = {
					...app,
					...checked,
					installedRelease: !app.sourceLink ? { tag, commit: installed } : app.installedRelease,
					installedVersions: {
						...app.installedVersions,
						...(original ? { [original.tag]: original.commit } : {}),
						[tag]: installed
					},
					versions: [...new Set([app.commit, ...(app.versions ?? [])])].filter(
						(value) => value !== installed
					)
				};
				await git(
					pathOf(id),
					'--git-dir=repo.git',
					'update-ref',
					`refs/devharbour/versions/${app.commit}`,
					app.commit
				);
				await switchRevision(app, next, start, true);
				return { switched: true as const };
			}
			// Different access requirements need a fresh binding review, even for old installs.
			return { ref: installed, expected: installed, tag, rollback: true };
		}
		if (expectedInstalledCommit) throw new Error('The version is no longer installed.');
		if (localCommit && saved) return { ref: localCommit, expected: localCommit, tag, local: true };
		return { tag, remote: true as const };
	});
	if ('switched' in choice) return { switched: true as const };
	if ('current' in choice) {
		if (start) await startWebApp(id, choice.commit);
		return { switched: true as const };
	}
	if ('remote' in choice) {
		const app = await requireWebApp(id);
		const project = app.sourceLink?.projectId ?? app.origin?.projectId;
		const host =
			app.sourceLink?.host ?? (app.origin ? URL.parse(app.origin.webUrl)?.hostname : undefined);
		const configured = (await marketplace.status()).source;
		if (!project || !configured || configured.host !== host)
			throw new Error('Connect to the artifact source in Marketplace to load versions.');
		const listed = await marketplace.find(project, tag);
		const remote = await marketplace.checkedRemote(listed.httpUrl, listed.path);
		if (!app.sourceLink && remote !== app.source?.remote)
			throw new Error('The artifact source changed. Reopen the artifact.');
		if (listed.commit === app.commit) {
			await startWebApp(id, listed.commit);
			return { switched: true as const };
		}
		const review = await prepareAppChange(id, `refs/tags/${tag}`, false, {
			tag,
			expected: listed.commit,
			remote,
			project
		});
		return runPreparedVersion(review);
	}
	const review = await prepareAppChange(id, choice.ref, choice.rollback ?? false, {
		tag,
		expected: choice.expected,
		local: choice.local
	});
	return runPreparedVersion(review);
}

/** Start an isolated draft preview from the approved revision or its existing draft volume. */
export async function editWebApp(id: string, branch?: string, from?: string) {
	monitorDrafts();
	if (branch !== undefined) requireBranchName(branch);
	return exclusive(id, async () => {
		const app = await requireWebApp(id, branch);
		if (app.draft) return openDraft(app);
		if (branch === 'main' && !app.source && !app.origin)
			throw new Error('Choose another name. Main is reserved for the web app scaffold.');
		// A view without a name shows no branch when there are several. Do not replace one of them.
		if (branch === undefined) {
			if (Object.keys(app.branches ?? {}).length) throw new Error('Select a branch.');
			return openDraft(app);
		}
		const versioned =
			Object.keys(app.installedVersions ?? {}).length +
			Object.keys(app.sourceLink?.versions ?? {}).length;
		// An app without a version has one revision. Its first branch starts from that revision.
		if (!from && !versioned) return openDraft(app);
		if (!from) throw new Error('Select the version that this branch starts from.');
		return openDraft(app, { tag: from, commit: await versionStart(app, from) });
	});
}

/** Resume only an existing branch. Unlike Edit, this cannot create a working copy. */
export async function resumeWebAppBranch(id: string, branch: string) {
	monitorDrafts();
	requireBranchName(branch);
	return exclusive(id, async () => {
		const app = await requireWebApp(id, branch);
		if (!app.draft) throw new Error('Branch not found.');
		return openDraft(app);
	});
}

/** A missing checkout is recoverable. An existing directory is never replaced. */
export async function webAppCheckoutMissing(app: WebApp) {
	const host = hostDraft(app);
	if (!host) return false;
	return lstat(host.path)
		.then(() => false)
		.catch((cause: NodeJS.ErrnoException) => {
			if (cause.code === 'ENOENT') return true;
			throw cause;
		});
}

/** Recreate only a missing checkout from the recorded GitLab branch. */
export async function restoreWebAppCheckout(id: string, branch: string) {
	requireBranchName(branch);
	return exclusive(id, async () => {
		const app = await requireWebApp(id, branch);
		await requireEditableApp(app);
		const host = hostDraft(app);
		const draft = app.draft;
		if (!host || !draft || !(await webAppCheckoutMissing(app)))
			throw new Error('Restore is only available for a missing host checkout.');
		if ([...brainState.grants.values()].some((grant) => grant.containerId === draft.container))
			throw new Error('End agent access before restoring the checkout.');
		const link = app.sourceLink;
		const remoteBranch = branch === 'main' ? 'devharbour/main' : branch;
		if (!link?.pushedBranches?.[remoteBranch])
			throw new Error('This branch does not have a recorded GitLab backup.');
		const project = await marketplace.sourceProject(link);
		const remote = await marketplace.checkedRemote(project.httpUrl, project.path);
		const scratch = await mkdtemp(join(pathOf(id), '.restore-'));
		try {
			await git(scratch, 'init', '--bare', '--template=', '--object-format=sha1');
			await git(
				scratch,
				'fetch',
				'--no-tags',
				'--no-recurse-submodules',
				'--',
				remote,
				`refs/heads/${remoteBranch}`
			);
			const commit = (await git(scratch, 'rev-parse', 'FETCH_HEAD^{commit}'))
				.toString('utf8')
				.trim();
			const expected = draft.saved ?? draft.base;
			await git(scratch, 'merge-base', '--is-ancestor', expected, commit).catch(() => {
				throw new Error(
					'GitLab does not contain the last recorded local commit. Restore the original checkout from a host backup instead.'
				);
			});
			await reviewAppCommit(scratch, commit, await template());
			await createHostCheckout({
				...host,
				repo: scratch,
				commit,
				scaffold: await webAppScaffold(app)
			});
			if (draft.active) await pauseDraft(app);
			const restored = {
				...app,
				draft: {
					...draft,
					active: false,
					saved: commit,
					hostAuthoritative: true,
					reviewNeeded: false
				}
			};
			await state(pathOf(id), 'webapp.json', restored);
		} finally {
			await rm(scratch, { recursive: true, force: true });
		}
	});
}

/** Return the local commit of a version that a branch can start from. */
async function versionStart(app: WebApp, tag: string) {
	const saved = app.sourceLink?.versions?.[tag];
	const commit = app.installedVersions?.[tag] ?? saved?.workingCommit ?? saved?.commit;
	const local =
		commit && /^[a-f0-9]{40}$/.test(commit)
			? await git(pathOf(app.id), '--git-dir=repo.git', 'cat-file', '-e', `${commit}^{commit}`)
					.then(() => true)
					.catch(() => false)
			: false;
	if (!commit || !local) throw new Error(`Run ${tag} one time before you branch from it.`);
	return commit;
}

/** Read the permanent scaffold tag, or main for native apps created before the tag existed. */
async function webAppScaffold(app: WebApp) {
	if (app.source || app.origin) return;
	const resolveRef = (ref: string) =>
		git(pathOf(app.id), '--git-dir=repo.git', 'rev-parse', '--verify', `${ref}^{commit}`);
	return (await resolveRef(INITIAL_SCAFFOLD_REF).catch(() => resolveRef('refs/heads/main')))
		.toString('utf8')
		.trim();
}

/** Identify the native scaffold without treating it as a saved version. */
export async function isWebAppScaffold(app: WebApp) {
	return (await webAppScaffold(app).catch(() => undefined)) === app.commit;
}

/** Fast-forward a legacy checkout once, then leave the host branch in charge. */
async function syncDraftCheckout(app: WebApp) {
	const draft = app.draft;
	const host = hostDraft(app);
	if (!host || !draft) return;
	const repo = join(pathOf(app.id), 'repo.git');
	const commit = draft.saved ?? draft.base;
	const scaffold = await webAppScaffold(app);
	if (!draft.hostAuthoritative || scaffold)
		await syncHostCheckout({ ...host, repo, commit, scaffold, refsOnly: draft.hostAuthoritative });
	if (draft.hostAuthoritative) return;
	await withHostRepository([host], repo, async (view, [head]) => {
		await git(
			pathOf(app.id),
			`--git-dir=${view}`,
			'merge-base',
			'--is-ancestor',
			commit,
			head
		).catch(() => {
			throw new Error(
				'The checkout does not contain the older saved history. Keep both histories and reconcile the branch before saving.'
			);
		});
	});
}

/** Start the working copy after its caller has locked the app. A running copy is kept. */
async function openDraft(app: WebApp, start?: { tag: string; commit: string }) {
	const id = app.id;
	await requireEditableApp(app);
	const path = pathOf(id);
	let old = app.draft;
	if (await webAppCheckoutMissing(app))
		throw new Error('The host checkout is missing. Restore it from the GitLab backup.');
	await syncDraftCheckout(app);
	const inspected = old ? await inspectDraftApp(docker, id, old) : undefined;
	if (old && inspected?.running) {
		if (old.checkout && !old.hostAuthoritative)
			await state(path, 'webapp.json', { ...app, draft: { ...old, hostAuthoritative: true } });
		return;
	}
	if (old) await stopDraftApp(docker, id, old);
	const root = process.env.WORKSPACE_ROOT;
	const branch = app.branch ?? UNNAMED_BRANCH;
	let checkout = old?.checkout;
	const useHost = Boolean(root && process.getuid?.() === 1000 && process.getgid?.() === 1000);
	if (checkout && !useHost)
		throw new Error('The checkout requires the configured UID/GID 1000 workspace.');
	if (root && useHost && !checkout) {
		const target = checkoutLocation(root, id, app.name, branch);
		const legacyWorkspace = old?.workspace;
		await createHostCheckout({
			root,
			path: target,
			branch,
			repo: join(path, 'repo.git'),
			commit: old?.saved ?? old?.base ?? start?.commit ?? app.commit,
			scaffold: await webAppScaffold(app),
			...(legacyWorkspace
				? {
						populate: (directory: string) =>
							snapshotLegacyVolume(docker, id, legacyWorkspace, runnerImage, directory)
					}
				: {})
		});
		checkout = target;
		// Record the prepared checkout before launching so a failed start can be retried.
		old = {
			...old,
			container: old?.container ?? '0'.repeat(64),
			workspace: old?.workspace ?? `devharbour-artifact-draft-${randomUUID()}`,
			checkout,
			active: false,
			base: old?.base ?? start?.commit ?? app.commit,
			baseTag: old?.baseTag ?? start?.tag
		};
		await state(path, 'webapp.json', { ...app, draft: old });
	}
	if (checkout && root) {
		const checkoutBranch = basename(join(checkout, '..'));
		const checkoutArtifact = basename(join(checkout, '../..'));
		if (checkoutBranch !== branch || !checkoutArtifact.endsWith(`-${id.slice(0, 12)}`))
			throw new Error('Checkout does not belong to this artifact branch.');
		await verifyCheckoutPath(root, checkout);
	}
	const source =
		old || checkout
			? undefined
			: await git(
					path,
					'--git-dir=repo.git',
					'archive',
					'--format=tar',
					start?.commit ?? app.commit
				);
	const draftHost = process.env.ORIGIN ? new URL(process.env.ORIGIN).hostname : undefined;
	const launched = await startDraftApp(
		docker,
		id,
		branchSlug(id, app.branch),
		source,
		runnerImage,
		old?.workspace,
		draftHost,
		app.networks ?? [],
		app.internetConnected,
		checkout
	);
	try {
		await state(path, 'webapp.json', {
			...app,
			draft: {
				...old,
				...launched,
				hostAuthoritative: checkout ? true : undefined,
				active: true,
				base: old?.base ?? start?.commit ?? app.commit,
				baseTag: old?.baseTag ?? start?.tag
			}
		});
	} catch (cause) {
		await stopDraftApp(docker, id, launched).catch(() => {});
		throw cause;
	}
}

/** Stop the draft but leave its editable volume. This does not stop the published runner. */
export async function pauseWebAppEdit(id: string, branch?: string) {
	return exclusive(id, async () => pauseDraft(await requireWebApp(id, branch)));
}

/** Stop a draft after its caller has locked the corresponding app. */
async function pauseDraft(app: WebApp) {
	if (!app.draft) return;
	await closeArtifactBridge(app.draft.container);
	await stopDraftApp(docker, app.id, app.draft);
	draftActivity.delete(app.draft.container);
	await state(pathOf(app.id), 'webapp.json', { ...app, draft: { ...app.draft, active: false } });
}

/** Reconcile temporary runners when this dashboard uses the library. */
function monitorDrafts() {
	if (shared.__devharbourDraftSweep) return;
	shared.__devharbourDraftSweep = setInterval(() => void sweepDrafts().catch(() => {}), 60_000);
	shared.__devharbourDraftSweep.unref();
}

/** Keep a preview stream or a live Agent exec active; remove only the matching idle draft. */
async function sweepDrafts(now = Date.now()) {
	for (const app of await listWebApps()) {
		for (const branch of app.branches) {
			if (!branch.active || busy.has(app.id)) continue;
			await exclusive(app.id, async () => {
				const current = await requireWebApp(app.id, branch.name);
				const draft = current.draft;
				if (!draft?.active) return;
				const inspected = await inspectDraftApp(docker, app.id, draft);
				if (!inspected?.running) return pauseDraft(current);
				const preview = artifactBridgeActivity(draft.container);
				if (preview?.busy || inspected.commands) draftActivity.set(draft.container, now);
				const lastActivity = Math.max(
					Date.parse(inspected.startedAt),
					preview?.last ?? 0,
					draftActivity.get(draft.container) ?? 0
				);
				if (now - lastActivity >= draftIdleMs) await pauseDraft(current);
			}).catch(() => {});
		}
	}
}

/** Reject uncontrolled source imports and edits to installs from projects the operator does not own. */
async function requireEditableApp(app: WebApp) {
	await requireEditable(app, 'webapp');
}

/** Recover older Marketplace installs from the tag ref when the installed commit hasn't changed. */
function marketplaceInstallRelease(
	app: Pick<WebApp, 'origin' | 'source' | 'versions' | 'commit' | 'installedRelease'>
): InstalledRelease | undefined {
	if (app.installedRelease) return app.installedRelease;
	const tag =
		app.origin && !app.versions?.length
			? /^refs\/tags\/(v[1-9][0-9]{0,8})$/.exec(app.source?.ref ?? '')?.[1]
			: undefined;
	return tag ? { tag, commit: app.commit } : undefined;
}

/** Link an owned install to its origin project before the first push. */
async function connectOrigin(app: WebApp): Promise<WebApp> {
	if (app.sourceLink || !app.origin) return app;
	const installed = marketplaceInstallRelease(app);
	const origin = app.origin;
	const sourceLink = await withDraftRepository(app, (repo, commit) =>
		webAppOriginLink({
			origin,
			repo,
			id: app.id,
			commit,
			installed
		})
	);
	const linked = { ...app, sourceLink };
	await state(pathOf(app.id), 'webapp.json', linked);
	return linked;
}

/** Prevent starts of new commands while a working-copy mutation holds the same app lock. */
export async function withArtifactCommand<T>(
	id: string,
	action: () => Promise<T>,
	branch?: string
) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id, branch);
		if (app.draft?.active && !app.draft.reviewNeeded)
			await state(pathOf(id), 'webapp.json', {
				...app,
				draft: { ...app.draft, reviewNeeded: true }
			});
		return action();
	});
}

/** Resolve the host repo for a draft. Releases and older volume-only drafts use the Library. */
function hostDraft(app: WebApp, draft = app.draft, branch = app.branch ?? UNNAMED_BRANCH) {
	if (!draft?.checkout) return;
	const root = process.env.WORKSPACE_ROOT;
	const path = draft.checkout;
	if (
		!root ||
		basename(join(path, '..')) !== branch ||
		!basename(join(path, '../..')).endsWith(`-${app.id.slice(0, 12)}`)
	)
		throw new Error('Checkout does not belong to this artifact branch.');
	return { root, path, branch };
}

async function withDraftRepository<T>(
	app: WebApp,
	use: (repo: string, head: string) => Promise<T>
) {
	const host = hostDraft(app);
	const library = join(pathOf(app.id), 'repo.git');
	if (!host) return use(library, app.draft?.saved ?? app.draft?.base ?? app.commit);
	return withHostRepository([host], library, async (repo, [head]) => {
		const draft = app.draft;
		if (draft && !draft.hostAuthoritative)
			await git(
				pathOf(app.id),
				`--git-dir=${repo}`,
				'merge-base',
				'--is-ancestor',
				draft.saved ?? draft.base,
				head
			).catch(() => {
				throw new Error('Resume this branch to reconcile its older saved history.');
			});
		return use(repo, head);
	});
}

/** Keep releases on the existing immutable Library commit path. */
async function pinDraftRelease(app: WebApp, expected?: string) {
	return withDraftRepository(app, async (repo, head) => {
		if (expected && expected !== head) throw new Error('The host branch changed. Review it again.');
		const library = join(pathOf(app.id), 'repo.git');
		const checked = await reviewAppCommit(repo, head, await template());
		if (repo !== library) await importHostRelease(library, repo, head);
		return checked;
	});
}

/** Collect a verified tree while no managed editing command is running. */
async function currentAppTree(
	app: WebApp,
	repo?: string,
	parent?: string
): Promise<{ tree: string; files: string[]; parent: string } | undefined> {
	if (!repo || !parent)
		return withDraftRepository(app, (repo, head) => currentAppTree(app, repo, head));
	const draft = app.draft;
	if (!draft?.active) return;
	const own = await inspectDraftApp(docker, app.id, draft);
	if (!own?.running) return;
	const active = () =>
		[...brainState.executions.values()].some(
			(run) =>
				run.containerId === draft.container &&
				['running', 'stopping', 'stop_unconfirmed'].includes(run.status)
		);
	if (active()) throw new Error('Wait for the agent command to finish before reviewing changes.');
	const path = pathOf(app.id);
	const scratch = await mkdtemp(join(path, '.snapshot-'));
	try {
		await saveDraftTree(own.container.id, scratch);
		const args = [`--git-dir=${repo}`, `--work-tree=${scratch}`];
		await git(path, ...args, 'read-tree', '--empty');
		await git(path, ...args, 'add', '--force', '--all', '--', '.');
		const tree = (await git(path, ...args, 'write-tree')).toString('utf8').trim();
		const files = (await git(path, ...args, 'diff', '--name-only', '-z', parent, tree, '--'))
			.toString('utf8')
			.split('\0')
			.filter(Boolean);
		if (active())
			throw new Error('The agent began another command. Review the working copy again.');
		return { tree, files, parent };
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

/** Read a compare-and-commit token and the changed paths without committing. */
export async function webAppWorking(id: string, branch?: string) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id, branch);
		const result = await currentAppTree(app);
		if (
			app.draft &&
			result &&
			!result.files.length &&
			(app.draft.reviewNeeded ||
				(app.draft.checkout && result.parent !== (app.draft.saved ?? app.draft.base)))
		)
			await state(pathOf(id), 'webapp.json', {
				...app,
				draft: {
					...app.draft,
					saved: app.draft.checkout ? result.parent : app.draft.saved,
					reviewNeeded: false
				}
			});
		return result;
	});
}

/** Capture verified files, then save an immutable draft commit without changing the published revision. */
export async function saveWebAppDraft(
	id: string,
	requireAccess?: (containerId: string) => Promise<void>,
	message?: unknown,
	expectedTree?: string,
	branch?: string
) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id, branch);
		await requireEditableApp(app);
		const draft = app.draft;
		if (!draft?.active) throw new Error('Open the working copy before committing.');
		await requireAccess?.(draft.container);
		await syncDraftCheckout(app);
		return withDraftRepository(app, async (repo, head) => {
			const snapshot = await currentAppTree(app, repo, head);
			if (!snapshot || (expectedTree && snapshot.tree !== expectedTree))
				throw new Error('The working copy changed. Review it again before committing.');
			const path = pathOf(id);
			if (!snapshot.files.length) {
				if (draft.reviewNeeded || (hostDraft(app) && head !== (draft.saved ?? draft.base)))
					await state(path, 'webapp.json', {
						...app,
						draft: {
							...draft,
							saved: head,
							hostAuthoritative: Boolean(hostDraft(app)),
							reviewNeeded: false
						}
					});
				return;
			}
			const args = [`--git-dir=${repo}`];
			const commit = (
				await git(
					path,
					...args,
					'commit-tree',
					snapshot.tree,
					'-p',
					head,
					'-m',
					artifactCommitMessage(message, 'Update web app')
				)
			)
				.toString('utf8')
				.trim();
			await reviewAppCommit(repo, commit, await template());
			const host = hostDraft(app);
			if (host) {
				const applied = await syncHostCheckout({ ...host, repo, commit, expectedParent: head });
				if (!applied)
					throw new Error(
						'The host checkout has staged changes or is busy. Finish your Git changes in VS Code, then retry.'
					);
			} else {
				await git(path, ...args, 'update-ref', `refs/devharbour/versions/${commit}`, commit);
			}
			await state(path, 'webapp.json', {
				...app,
				draft: { ...draft, saved: commit, hostAuthoritative: Boolean(host), reviewNeeded: false }
			});
		});
	});
}

/** Replace the exact reviewed uncommitted tree, keeping the latest commit and live release. */
export async function discardWebAppChanges(id: string, expectedTree: string, branch?: string) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id, branch);
		await requireEditableApp(app);
		const previous = app.draft;
		if (previous?.checkout)
			throw new Error(
				'Use Git on the host checkout to discard changes. DevHarbour will not reset it.'
			);
		const reviewed = await currentAppTree(app);
		if (!previous || !reviewed?.files.length || reviewed.tree !== expectedTree)
			throw new Error('The working copy changed. Review it again before discarding.');
		if ([...brainState.grants.values()].some((grant) => grant.containerId === previous.container))
			throw new Error('End agent access before discarding the working copy.');
		const path = pathOf(id);
		const source = await git(
			path,
			'--git-dir=repo.git',
			'archive',
			'--format=tar',
			reviewed.parent
		);
		await pauseDraft(app);
		const draft = await startDraftApp(
			docker,
			id,
			branchSlug(id, app.branch),
			source,
			runnerImage,
			undefined,
			process.env.ORIGIN ? new URL(process.env.ORIGIN).hostname : undefined,
			app.networks ?? [],
			app.internetConnected
		);
		try {
			await state(path, 'webapp.json', {
				...app,
				draft: { ...previous, ...draft, active: true, reviewNeeded: false }
			});
		} catch (cause) {
			await stopDraftApp(docker, id, draft).catch(() => undefined);
			await removeDraftWorkspace(docker, id, draft.workspace).catch(() => undefined);
			throw cause;
		}
		await removeDraftWorkspace(docker, id, previous.workspace).catch(() => {
			console.error('[artifacts] Could not remove a discarded working copy volume.');
		});
	});
}

/** Pin the latest saved draft for a separate operator review before publishing. */
export async function reviewWebAppDraft(
	id: string,
	requireAccess?: (containerId: string) => Promise<void>
) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		if (!app.draft) throw new Error('Save an edited draft before publishing.');
		if (requireAccess) {
			if (!app.draft.active) throw new Error('Open the draft before requesting publication.');
			await requireAccess(app.draft.container);
		}
		const checked = await pinDraftRelease(app);
		if (checked.commit === app.commit) throw new Error('Save an edited draft before publishing.');
		const reviewId = randomBytes(32).toString('hex');
		const review: Review = {
			id: reviewId,
			name: app.name,
			created: Date.now(),
			source: app.source,
			...checked,
			change: {
				appId: id,
				from: app.commit,
				requiresBindings: needsUpdateReview(app.manifest, checked.manifest),
				rollback: false,
				publish: true
			}
		};
		await mkdir(pathOf(reviewId, true), { recursive: true, mode: 0o700 });
		await state(pathOf(reviewId, true), 'review.json', review);
		return review;
	});
}

/** Review a new mapping without changing the selected code or live service access. */
export async function reviewAppConnections(id: string) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		const checked = await reviewAppCommit(
			join(pathOf(id), 'repo.git'),
			app.commit,
			await template()
		);
		const reviewId = randomBytes(32).toString('hex');
		const review: Review = {
			id: reviewId,
			name: app.name,
			created: Date.now(),
			source: app.source,
			...checked,
			change: { appId: id, from: app.commit, requiresBindings: true, rollback: false, rebind: true }
		};
		await mkdir(pathOf(reviewId, true), { recursive: true, mode: 0o700 });
		await state(pathOf(reviewId, true), 'review.json', review);
		return review;
	});
}

/**
 * Switch the viewed revision. A version run keeps the other version runners: it parks the viewed
 * runner under its commit and reuses a live runner of the target version, with its state.
 * Every other change builds a replacement and removes the viewed runner after the switch succeeds.
 */
async function switchRevision(current: WebApp, next: WebApp, start = false, keep = false) {
	const path = pathOf(current.id);
	const parked = { ...current.runners };
	const waiting = parked[next.commit];
	delete parked[next.commit];
	// New bindings apply to every runner. A runner with the old service access must not survive.
	const rebound = next.bindings !== current.bindings;
	if (keep && next.commit !== current.commit) {
		const viewed =
			current.running && (await ownedRunner(current))?.running ? current.running : undefined;
		const reuse =
			!rebound && waiting && (await ownedRunner(current, waiting).catch(() => undefined))?.running
				? waiting
				: undefined;
		if (waiting && !reuse) await removeRunner(current, waiting);
		let started = reuse;
		if (!started && start) {
			const { build, plan, secrets } = await buildSelected(next);
			try {
				const runner = await startPublishedApp(
					docker,
					build,
					runnerSlug(next.id, next.commit),
					plan,
					secrets,
					current.networks ?? [],
					current.internetConnected
				);
				started = { id: runner.id, build };
			} catch (cause) {
				await removeAppBuild(docker, build).catch(() => {});
				throw cause;
			}
		}
		try {
			await state(path, 'webapp.json', {
				...next,
				running: started,
				runners: rebound
					? undefined
					: runnerMap({ ...parked, ...(viewed ? { [current.commit]: viewed } : {}) })
			});
		} catch (cause) {
			if (started && started !== reuse) await removeRunner(next, started);
			throw cause;
		}
		if (current.running) await closeArtifactBridge(current.running.id);
		if (current.running && !viewed) await removeRunner(current, current.running);
		if (rebound)
			for (const old of [...Object.values(parked), ...(viewed ? [viewed] : [])])
				await removeRunner(current, old);
		return;
	}
	const { build, plan, secrets } = await buildSelected(next);
	const stableName = `devharbour-app-${runnerSlug(current.id, current.commit)}`;
	let previous: Awaited<ReturnType<typeof ownedRunner>>;
	let replacement: Awaited<ReturnType<typeof startPublishedApp>> | undefined;
	let renamed = false;
	try {
		if (waiting) await removeRunner(current, waiting);
		previous = await ownedRunner(current);
		if (previous) {
			await previous.container.rename({ name: `${stableName}-previous-${randomUUID()}` });
			renamed = true;
		}
		if (previous?.running || start) {
			replacement = await startPublishedApp(
				docker,
				build,
				runnerSlug(next.id, next.commit),
				plan,
				secrets,
				current.networks ?? [],
				current.internetConnected
			);
		}
		await state(path, 'webapp.json', {
			...next,
			running: replacement ? { id: replacement.id, build } : undefined,
			runners: rebound ? undefined : runnerMap(parked)
		});
	} catch (cause) {
		await replacement?.remove({ force: true }).catch(() => {});
		if (renamed)
			await previous?.container.rename({ name: stableName }).catch(() => {
				console.error('[artifacts] Could not restore the previous runner name.');
			});
		await removeAppBuild(docker, build).catch(() => {});
		throw cause;
	}
	if (current.running) {
		await closeArtifactBridge(current.running.id);
		await previous?.container.remove({ force: true }).catch(() => {
			console.error('[artifacts] Could not remove the superseded runner.');
		});
		await removeAppBuild(docker, current.running.build).catch(() => {});
	}
	if (!replacement) await removeAppBuild(docker, build).catch(() => {});
	if (rebound) for (const old of Object.values(parked)) await removeRunner(current, old);
}

/** Apply only the exact candidate and binding requirements that are still current. */
export async function applyAppChange(reviewId: string, bindings: AppBinding[]) {
	const initial = await appReview(reviewId);
	if (!initial?.change) throw new Error('Review expired. Check the revision again.');
	const { appId } = initial.change;
	return exclusive(appId, async () => {
		const review = await appReview(reviewId);
		const current = await requireWebApp(appId);
		if (!review?.change || review.change.from !== current.commit)
			throw new Error('The app changed. Review the revision again.');
		const checked = await reviewAppCommit(
			join(pathOf(appId), 'repo.git'),
			review.commit,
			await template()
		);
		if (
			review.change.publish &&
			(await withDraftRepository(current, async (_repo, head) => head)) !== review.commit
		)
			throw new Error('The saved draft changed. Review it again.');
		if (
			!review.change.publish &&
			!review.change.rebind &&
			!review.change.runVersion &&
			current.draft &&
			(current.draft.active || current.draft.saved !== current.commit)
		)
			throw new Error('Finish the local draft before changing Git revisions.');
		const mustRebind =
			Boolean(review.change.rebind) || needsUpdateReview(current.manifest, checked.manifest);
		if (mustRebind !== review.change.requiresBindings)
			throw new Error('The binding review changed. Review the revision again.');
		const priorInstalled = marketplaceInstallRelease(current);
		const next: WebApp = {
			...current,
			installedRelease: priorInstalled,
			...checked,
			description:
				!current.description || current.description === current.manifest.description
					? (checked.manifest.description ?? current.description)
					: current.description,
			source: review.source,
			bindings: mustRebind ? bindings : current.bindings,
			installedVersions: {
				...current.installedVersions,
				...(priorInstalled ? { [priorInstalled.tag]: priorInstalled.commit } : {}),
				...(review.change.versionTag ? { [review.change.versionTag]: review.commit } : {})
			},
			...(review.change.versionTag && !current.sourceLink
				? { installedRelease: { tag: review.change.versionTag, commit: review.commit } }
				: {}),
			versions: [...new Set([current.commit, ...(current.versions ?? [])])].filter(
				(value) => value !== review.commit
			)
		};
		await git(
			pathOf(appId),
			'--git-dir=repo.git',
			'update-ref',
			`refs/devharbour/versions/${current.commit}`,
			current.commit
		);
		await switchRevision(
			current,
			next,
			review.change.runVersion,
			Boolean(review.change.runVersion)
		);
		if (review.change.publish && next.draft) {
			const draft = next.draft;
			const published = await requireWebApp(appId);
			await closeArtifactBridge(draft.container);
			await stopDraftApp(docker, appId, draft)
				.then(() =>
					state(pathOf(appId), 'webapp.json', {
						...published,
						draft: { ...draft, active: false, base: review.commit }
					})
				)
				.catch(() => {
					console.error('[artifacts] Published the new version, but could not pause the draft.');
				});
		}
		await rm(pathOf(reviewId, true), { recursive: true, force: true }).catch(() => {});
		return appId;
	});
}

/** Push one immutable tag to the operator-supplied remote. Never push local state or force a tag. */
export async function shareWebApp(id: string, remoteValue: string, tag: string) {
	const remote = artifactRemote(remoteValue);
	if (!/^v[1-9][0-9]{0,8}$/.test(tag)) throw new Error('Use a version tag such as v1 or v2.');
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		const path = pathOf(id);
		await reviewAppCommit(join(path, 'repo.git'), app.commit, await template());
		const ref = `refs/tags/${tag}`;
		const local = (
			await git(path, '--git-dir=repo.git', 'rev-parse', '--verify', ref).catch(() =>
				Buffer.alloc(0)
			)
		)
			.toString('utf8')
			.trim();
		if (local && local !== app.commit)
			throw new Error('This tag already names a different revision.');
		await git(path, '--git-dir=repo.git', 'push', '--', remote, `${app.commit}:${ref}`).catch(
			() => {
				throw new Error(
					'Could not push the tag. Check the Git credentials and whether the tag already exists.'
				);
			}
		);
		await git(path, '--git-dir=repo.git', 'update-ref', ref, app.commit);
		await state(path, 'webapp.json', { ...app, share: { remote, tag } });
	});
}

/** Back up the latest saved draft, or the installed revision if there is no saved draft. */
export async function backupWebApp(id: string, options: BackupOptions) {
	return exclusive(id, async () => {
		const found = await requireWebApp(id);
		if (!found.sourceLink && !found.origin && found.source)
			throw new Error('An installed app is not an editable source project.');
		const app = await connectOrigin(found);
		const path = pathOf(id);
		const library = join(path, 'repo.git');
		const scaffold = await webAppScaffold(app);
		const drafts = scaffold
			? Object.entries(app.branches ?? {})
			: app.draft
				? [[app.branch ?? UNNAMED_BRANCH, app.draft] as const]
				: [];
		const hosts = drafts.flatMap(([name, draft]) => {
			const host = hostDraft(app, draft, name);
			return host ? [{ name, host }] : [];
		});
		for (const { name } of hosts) await syncDraftCheckout(viewBranch(app, name));
		const backup = async (repo: string, heads: string[]) => {
			const tips = new Map(hosts.map(({ name }, index) => [name, heads[index]]));
			const commit =
				tips.get(app.branch ?? UNNAMED_BRANCH) ?? app.draft?.saved ?? app.draft?.base ?? app.commit;
			const branches = Object.fromEntries(
				drafts.map(([name, draft]) => [
					name === 'main' ? 'devharbour/main' : name,
					tips.get(name) ?? draft.saved ?? draft.base
				])
			);
			if (
				scaffold &&
				!Object.keys(branches).length &&
				!app.sourceLink?.pushedBranches?.[UNNAMED_BRANCH]
			)
				branches[UNNAMED_BRANCH] = scaffold;
			const limits = await template();
			for (const head of new Set(scaffold ? [scaffold, ...Object.values(branches)] : [commit]))
				await reviewAppCommit(repo, head, limits);
			const updated = { ...foldBranch(app) };
			for (const [name, head] of tips) {
				const draft = updated.branches?.[name];
				if (draft) {
					if (head !== (draft.saved ?? draft.base)) draft.saved = head;
					draft.hostAuthoritative = true;
				}
			}
			await backupSource({
				name: app.name,
				commit,
				repo,
				...(scaffold ? { history: { scaffold, branches } } : {}),
				link: app.sourceLink,
				options,
				save: (sourceLink) => state(path, 'webapp.json', { ...updated, sourceLink })
			});
		};
		if (hosts.length)
			await withHostRepository(
				hosts.map(({ host }) => host),
				library,
				backup
			);
		else await backup(library, []);
	});
}

/** Save what the app is for. The next publish copies it to the forge project. */
export async function describeWebApp(id: string, text: string) {
	const description = artifactDescription(text);
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		const next: WebApp = { ...app, description };
		if (!description) delete next.description;
		await state(pathOf(id), 'webapp.json', next);
	});
}

/**
 * Put a reviewed PNG card image in the working copy as /app/preview.png.
 * It is an uncommitted change like any other file: Commit keeps it, Discard removes it,
 * and the next version publishes it. The published revision does not change.
 */
export async function replaceWebAppPreview(id: string, image: Buffer) {
	if (image.length > PREVIEW_LIMIT || !validPreview(image))
		throw new Error('Use a PNG preview under 2 MB and at most 4096 × 4096 pixels.');
	monitorDrafts();
	return exclusive(id, async () => {
		let app = await requireWebApp(id);
		await requireEditableApp(app);
		const open = app.draft?.active && (await inspectDraftApp(docker, id, app.draft));
		if (!open || !open.running) {
			await openDraft(app);
			app = await requireWebApp(id);
		}
		const draft = app.draft;
		const own = draft?.active ? await inspectDraftApp(docker, id, draft) : undefined;
		if (!draft || !own?.running)
			throw new Error('Open the working copy before setting the card image.');
		const busyAgent = [...brainState.executions.values()].some(
			(run) =>
				run.containerId === draft.container &&
				['running', 'stopping', 'stop_unconfirmed'].includes(run.status)
		);
		if (busyAgent)
			throw new Error('Wait for the agent command to finish before setting the card image.');
		// The runner user (node, 1000:1000) owns /app, so later edits can replace the image.
		await own.container.putArchive(ownedFileTar('preview.png', image, 0o644, 1000, 1000), {
			path: '/app',
			copyUIDGID: '1'
		});
		const path = pathOf(id);
		// Retire the older local override. It was outside Git and hid committed card images.
		await rm(join(path, 'preview.png'), { force: true });
		await state(path, 'webapp.json', { ...app, draft: { ...draft, reviewNeeded: true } });
	});
}

/** Read the exact metadata and ref used by a marketplace publication. */
async function publicationInput(app: WebApp, description: string) {
	const path = pathOf(app.id);
	const manifestBuffer = await git(
		path,
		'--git-dir=repo.git',
		'show',
		`${app.commit}:devharbour.app.json`
	);
	const manifest = JSON.parse(manifestBuffer.toString('utf8')) as Record<string, unknown>;
	manifest.description = description;
	const contents = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
	const override = await readFile(join(path, 'preview.png')).catch(() => undefined);
	const committed = await git(
		path,
		'--git-dir=repo.git',
		'show',
		`${app.commit}:preview.png`
	).catch(() => undefined);
	const image =
		override && validPreview(override)
			? override
			: committed && validPreview(committed)
				? committed
				: await defaultPreview();
	if (!validPreview(image)) throw new Error('Default preview is not available.');
	const key = createHash('sha256').update(app.commit).update(contents).update(image).digest('hex');
	return { contents, image, ref: `refs/devharbour/publications/${key}` };
}

/** Return the completed marketplace tag only if the current revision and card metadata match. */
export async function webAppPublishedTag(app: WebApp) {
	const saved = Object.entries(app.sourceLink?.versions ?? {}).find(
		([, version]) =>
			version.published &&
			(version.workingCommit ?? version.commit) === (app.draft?.saved ?? app.commit)
	);
	if (saved) return saved[0];
	if (app.sourceLink) return;
	const { marketplace: project, share } = app;
	const description = artifactDescription(app.description);
	if (!project || !share || !/^v[1-9][0-9]*$/.test(share.tag) || !description) return;
	try {
		const origin = new URL(project.webUrl).origin;
		if (share.remote !== `${origin}/${project.path}.git`) return;
		const { ref } = await publicationInput(app, description);
		const [candidate, published] = (
			await git(
				pathOf(app.id),
				'--git-dir=repo.git',
				'rev-parse',
				ref,
				`refs/tags/${share.tag}^{commit}`
			)
		)
			.toString('utf8')
			.trim()
			.split('\n');
		if (candidate && candidate === published) return share.tag;
	} catch {
		// A missing publication ref means this local revision or metadata has not been published.
	}
}

/** Prepare a portable metadata commit without changing the installed/running revision. */
export async function publicationCommit(app: WebApp, description: string) {
	const path = pathOf(app.id);
	const { contents, image, ref } = await publicationInput(app, description);
	const existing = await git(path, '--git-dir=repo.git', 'rev-parse', '--verify', ref).catch(
		() => undefined
	);
	if (existing) return existing.toString('utf8').trim();
	const scratch = await mkdtemp(join(path, '.publication-'));
	try {
		const manifestPath = join(scratch, 'devharbour.app.json');
		await writeFile(manifestPath, contents, { flag: 'wx', mode: 0o600 });
		await git(path, '--git-dir=repo.git', 'read-tree', app.commit);
		const manifestHash = (
			await git(path, '--git-dir=repo.git', 'hash-object', '-w', '--', manifestPath)
		)
			.toString('utf8')
			.trim();
		await git(
			path,
			'--git-dir=repo.git',
			'update-index',
			'--add',
			'--cacheinfo',
			`100644,${manifestHash},devharbour.app.json`
		);
		if (image) {
			const imagePath = join(scratch, 'preview.png');
			await writeFile(imagePath, image, { flag: 'wx', mode: 0o600 });
			const imageHash = (
				await git(path, '--git-dir=repo.git', 'hash-object', '-w', '--', imagePath)
			)
				.toString('utf8')
				.trim();
			await git(
				path,
				'--git-dir=repo.git',
				'update-index',
				'--add',
				'--cacheinfo',
				`100644,${imageHash},preview.png`
			);
		}
		const tree = (await git(path, '--git-dir=repo.git', 'write-tree')).toString('utf8').trim();
		const commit = (
			await git(
				path,
				'--git-dir=repo.git',
				'commit-tree',
				tree,
				'-p',
				app.commit,
				'-m',
				'Update artifact marketplace metadata'
			)
		)
			.toString('utf8')
			.trim();
		await reviewAppCommit(join(path, 'repo.git'), commit, await template());
		await git(path, '--git-dir=repo.git', 'update-ref', ref, commit);
		return commit;
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

/** Tag the latest committed draft, or publish a previously tagged version. */
export async function webAppVersion(id: string, tag?: string) {
	return exclusive(id, async () => {
		const found = await requireWebApp(id);
		await requireEditableApp(found);
		const snapshot = tag ? undefined : await currentAppTree(found);
		if (snapshot?.files.length)
			throw new Error('Commit the working copy before saving or publishing a version.');
		if (!tag && found.draft && !snapshot)
			throw new Error('Open the working preview to confirm there are no uncommitted changes.');
		const app = found;
		const description = artifactDescription(app.description) ?? '';
		if (tag && description.length < 20)
			throw new Error('Describe what the app is for in at least 20 characters.');
		const path = pathOf(id);
		const commit =
			!tag && app.draft ? (await pinDraftRelease(app, snapshot?.parent)).commit : app.commit;
		let versionCommit: string | undefined;
		if (!tag && app.sourceLink) {
			const reviewed = await reviewAppCommit(join(path, 'repo.git'), commit, await template());
			const image = await readFile(join(path, 'preview.png')).catch(() => undefined);
			if (image && validPreview(image)) {
				versionCommit = await publicationCommit(
					{ ...app, commit },
					description || reviewed.manifest.description || ''
				);
			}
		}
		return artifactVersion(
			{
				name: app.name,
				commit,
				repo: join(path, 'repo.git'),
				link: app.sourceLink,
				options: { slug: '', visibility: 'private' },
				save: (sourceLink) => state(path, 'webapp.json', { ...app, sourceLink })
			},
			tag,
			description,
			versionCommit
		);
	});
}

export type BranchSave =
	| { tag: string; projectName: string; kind: string }
	| { conflict: string[] }
	| { mergeRequest: string };

/**
 * Save a branch as the next version: merge it into the default branch, push, and tag the result.
 * On a conflict nothing changes. `overwrite` keeps the branch files. `gitlab` opens a merge request.
 */
export async function saveWebAppBranch(
	id: string,
	branch: string,
	mode: 'merge' | 'overwrite' | 'gitlab' = 'merge'
): Promise<BranchSave> {
	requireBranchName(branch);
	return exclusive(id, async () => {
		const app = await requireWebApp(id, branch);
		await requireEditableApp(app);
		const draft = app.draft;
		if (!draft) throw new Error('Branch not found.');
		const snapshot = await currentAppTree(app);
		if (snapshot?.files.length)
			throw new Error('Commit the changes of this branch before you save a version.');
		const head = snapshot?.parent ?? (await withDraftRepository(app, async (_repo, head) => head));
		if (!head || head === draft.base || head === draft.merged?.commit)
			throw new Error('Commit a change on this branch before you save a version.');
		const link = app.sourceLink;
		if (!link) throw new Error('Back up this artifact to GitLab before you save a version.');
		const path = pathOf(id);
		const repo = join(path, 'repo.git');
		await pinDraftRelease(app, head);
		const merge = await mergeBranch(repo, {
			tip: await defaultBranchTip(repo, link),
			head,
			branch,
			target: artifactBranch(link.branch),
			overwrite: mode === 'overwrite'
		});
		if ('conflict' in merge) {
			if (mode !== 'gitlab') return merge;
			const mergeRequest = await branchMergeRequest(repo, link, branch, head);
			await state(path, 'webapp.json', { ...app, draft: { ...draft, mergeRequest } });
			return { mergeRequest };
		}
		const commit = merge.commit;
		const reviewed = await reviewAppCommit(repo, commit, await template());
		await git(
			path,
			'--git-dir=repo.git',
			'update-ref',
			`refs/devharbour/versions/${commit}`,
			commit
		);
		const description = artifactDescription(app.description) ?? '';
		const image = await readFile(join(path, 'preview.png')).catch(() => undefined);
		const versionCommit =
			image && validPreview(image)
				? await publicationCommit(
						{ ...app, commit },
						description || reviewed.manifest.description || ''
					)
				: undefined;
		let current = app;
		const result = await artifactVersion(
			{
				name: app.name,
				commit,
				repo,
				link,
				options: { slug: '', visibility: 'private' },
				save: (sourceLink) => {
					current = { ...current, sourceLink };
					return state(path, 'webapp.json', current);
				}
			},
			undefined,
			description,
			versionCommit
		);
		await state(path, 'webapp.json', {
			...current,
			draft: { ...draft, merged: { tag: result.tag, commit: head }, mergeRequest: undefined }
		});
		return { ...result, kind: merge.kind };
	});
}

/** Stop exactly the recorded runner and keep the Git repository and bindings. */
async function stop(app: WebApp) {
	const recorded = app.running;
	if (!recorded) return;
	const owned = await ownedRunner(app);
	await closeArtifactBridge(recorded.id);
	await owned?.container.remove({ force: true });
	await state(pathOf(app.id), 'webapp.json', { ...app, running: undefined });
	await removeAppBuild(docker, recorded.build).catch((cause) => {
		if (cause.statusCode !== 404)
			console.error('[artifacts] Could not remove an app build volume.');
	});
}

/** Stop the runner of one version and leave the runners of the other versions running. */
export async function stopWebAppVersion(id: string, commit: string) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		if (commit === app.commit) return stop(app);
		const recorded = app.runners?.[commit];
		if (!recorded) return;
		const runners = { ...app.runners };
		delete runners[commit];
		await state(pathOf(id), 'webapp.json', { ...app, runners: runnerMap(runners) });
		await removeRunner(app, recorded);
	});
}

/**
 * Stop the published runner and the working-copy runner. They are separate containers.
 * The working copy keeps its files and Git state; only its runner stops.
 */
export async function stopWebApp(id: string) {
	return exclusive(id, async () => {
		const app = await findWebApp(id);
		if (!app) throw new Error('Web app not found.');
		await stop(app);
	});
}

/** Read a fixed file from one stored revision without opening the runner or a worktree. */
async function readAppDecoration(
	id: string,
	commit: string,
	file: 'apple-touch-icon.png' | 'theme-color.txt',
	limit: number
) {
	if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{40}$/.test(commit)) return;
	const args = ['--git-dir=repo.git', 'cat-file'];
	const object = `${commit}:${file}`;
	try {
		const path = pathOf(id);
		const size = Number((await git(path, ...args, '-s', object)).toString().trim());
		if (!Number.isSafeInteger(size) || size < 1 || size > limit) return;
		return await git(path, ...args, 'blob', object);
	} catch {
		// Decorations are optional. An absent file leaves the default appearance.
	}
}

/** Read the selected release's bounded PNG, not a draft or a live runner asset. */
export async function selectedWebAppIcon(id: string, commit: string) {
	const image = await readAppDecoration(id, commit, 'apple-touch-icon.png', APP_ICON_LIMIT);
	if (image && validAppIcon(image)) return image;
}

/** Read only one opaque CSS colour from the saved revision. */
export async function webAppThemeColor(id: string, commit: string) {
	const value = (await readAppDecoration(id, commit, 'theme-color.txt', 32))
		?.toString('utf8')
		.trim();
	if (value && /^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
}

/** Read only the selected committed PNG, never a running app or a filesystem path. */
export async function webAppPreview(id: string) {
	const app = await requireWebApp(id);
	if (!/^[a-f0-9]{40}$/.test(app.commit)) throw new Error('Invalid app revision.');
	const override = await readFile(join(pathOf(id), 'preview.png')).catch(() => undefined);
	if (override && validPreview(override)) return override;
	// Show the host branch's committed card image before publication.
	const image = await withDraftRepository(app, (repo, head) =>
		git(pathOf(id), `--git-dir=${repo}`, 'show', `${head}:preview.png`)
	).catch(() => undefined);
	return image && validPreview(image) ? image : defaultPreview();
}

/**
 * Return a runner ID for isolated framing only once live ownership is verified.
 * With a commit, return the runner of that version, viewed or not.
 */
export async function openWebApp(id: string, draft: boolean | string = false, commit?: string) {
	const app = await findWebApp(id, typeof draft === 'string' ? draft : undefined);
	if (!app || busy.has(id)) return;
	const recorded = commit && commit !== app.commit ? app.runners?.[commit] : app.running;
	const owned = draft
		? app.draft?.active && (await inspectDraftApp(docker, id, app.draft))
		: recorded && (await ownedRunner(app, recorded));
	if (!owned || !owned.running || busy.has(id)) return;
	await openArtifactBridge(owned.container.id);
	if (!busy.has(id)) return owned.container.id;
	await closeArtifactBridge(owned.container.id);
}

/** Resolve the requested launch identity without choosing another branch or version. */
export async function findWebAppLaunch(id: string, launch: ArtifactLaunch) {
	const app = await findWebApp(id, launch.kind === 'branch' ? launch.ref : undefined);
	if (!app || (launch.kind === 'branch' && !app.draft)) return;
	if (launch.kind === 'version' && app.commit !== launch.ref && !app.versions?.includes(launch.ref))
		return;
	return app;
}

/** Resolve the current bridge on each request. Opening a URL never starts a runner. */
export async function resolveWebAppLaunchRunner(id: string, launch: ArtifactLaunch) {
	if (!(await findWebAppLaunch(id, launch))) return;
	return launch.kind === 'branch'
		? openWebApp(id, launch.ref)
		: openWebApp(id, false, launch.kind === 'version' ? launch.ref : undefined);
}

/** Start only the requested identity. Starting a historical version must not select it. */
export async function startWebAppLaunch(
	id: string,
	launch: ArtifactLaunch,
	expectedCommit: string
) {
	if (launch.kind === 'branch') return resumeWebAppBranch(id, launch.ref);
	if (launch.kind === 'release') return startWebApp(id, expectedCommit);
	const commit = launch.ref;
	await exclusive(id, async () => {
		const app = await requireWebApp(id);
		const selected = app.commit === commit;
		if (!selected && !app.versions?.includes(commit))
			throw new Error('Version is no longer installed.');
		const recorded = selected ? app.running : app.runners?.[commit];
		if (recorded && (await ownedRunner(app, recorded))?.running) return;
		if (!selected) {
			const reviewed = await reviewAppCommit(
				join(pathOf(id), 'repo.git'),
				commit,
				await template()
			);
			if (needsUpdateReview(app.manifest, reviewed.manifest))
				throw new Error('This version needs a service connection review on desktop.');
		}
		const { build, plan, secrets } = await buildSelected({ ...app, commit });
		try {
			if (recorded) await removeRunner(app, recorded);
			const runner = await startPublishedApp(
				docker,
				build,
				runnerSlug(id, commit),
				plan,
				secrets,
				app.networks ?? [],
				app.internetConnected
			);
			try {
				const running = { id: runner.id, build };
				const next = selected
					? { ...app, running }
					: { ...app, runners: { ...app.runners, [commit]: running } };
				await state(pathOf(id), 'webapp.json', next);
			} catch (cause) {
				await runner.remove({ force: true });
				throw cause;
			}
		} catch (cause) {
			await removeAppBuild(docker, build).catch(() => {});
			throw cause;
		}
	});
}

/** Return serializable row data without Docker IDs, credentials or build paths. */
export async function listWebApps() {
	monitorDrafts();
	const rows = [];
	for (const app of await installedWebApps())
		rows.push({ ...appSummary(app), publishedTag: await webAppPublishedTag(app) });
	return rows.sort((a, b) => b.created - a.created || a.name.localeCompare(b.name));
}

/** Return the row data without the published tag, which can need Git. For frequent reads. */
export async function listWebAppSummaries() {
	return (await installedWebApps()).map(appSummary);
}

/** Read every installed web app from its directory. */
async function installedWebApps() {
	const files = await readdir(root, { withFileTypes: true }).catch(
		(cause: NodeJS.ErrnoException) => {
			if (cause.code === 'ENOENT') return [];
			throw cause;
		}
	);
	const apps: WebApp[] = [];
	for (const entry of files) {
		if (!entry.isDirectory() || !ID.test(entry.name)) continue;
		const app = await findWebApp(entry.name);
		if (app) apps.push(app);
	}
	return apps;
}

/** Keep source and manifest review information, but never runtime internals. */
export function appSummary({
	id,
	name,
	commit,
	created,
	running,
	runners,
	manifest,
	source,
	versions,
	installedVersions,
	share,
	draft,
	branch,
	branches,
	createdAt,
	updatedAt,
	networks,
	description,
	origin,
	installedRelease,
	sourceLink,
	marketplace: published
}: WebApp) {
	return {
		description,
		origin,
		installedRelease: marketplaceInstallRelease({
			origin,
			source,
			versions,
			commit,
			installedRelease
		}),
		marketplace: published,
		sourceLink,
		networks: networks ?? [],
		id,
		name,
		commit,
		created,
		manifest,
		source,
		versions: versions ?? [],
		installedVersions: installedVersions ?? {},
		share,
		draft: draft
			? {
					id: draft.active ? draft.container.slice(0, 12) : undefined,
					name: `devharbour-app-${branchSlug(id, branch)}-draft`,
					devcontainer: Boolean(draft.previewExec),
					checkout: draft.checkout,
					saved: draft.saved,
					base: draft.base,
					reviewNeeded: draft.reviewNeeded,
					active: draft.active
				}
			: undefined,
		/** The branch that `draft` shows, and every branch with its state. */
		branch,
		branches: Object.entries(branches ?? {}).map(([name, value]) => ({
			name,
			base: value.base,
			baseTag: value.baseTag,
			saved: value.saved,
			active: value.active,
			reviewNeeded: value.reviewNeeded,
			merged: value.merged,
			mergeRequest: value.mergeRequest,
			runner: `devharbour-app-${branchSlug(id, name)}-draft`
		})),
		started: Boolean(running),
		/** Exact commits with a runner: the viewed version first, then the other versions. */
		runningCommits: [...(running ? [commit] : []), ...Object.keys(runners ?? {})],
		createdAt: createdAt ?? new Date(created).toISOString(),
		updatedAt: updatedAt ?? createdAt ?? new Date(created).toISOString()
	};
}

/** Offer only running sibling services and their Docker network membership. */
export async function appServiceTargets() {
	const containers = await docker.listContainers();
	return containers.flatMap((item) => {
		if (item.Labels?.['devharbour.artifact.role'] || !ID.test(item.Id)) return [];
		const networks = Object.entries(item.NetworkSettings?.Networks ?? {}).flatMap(
			([name, details]) =>
				ID.test(details.NetworkID) && !['host', 'none'].includes(name)
					? [{ id: details.NetworkID, name }]
					: []
		);
		return networks.length
			? [
					{
						id: item.Id,
						name: (item.Names[0] ?? item.Id.slice(0, 12)).replace(/^\//, ''),
						networks
					}
				]
			: [];
	});
}

type NetworkInfo = Awaited<ReturnType<typeof docker.listNetworks>>[number];

/** Describe one network for the UI and the Agent tools. */
function networkView(network: Pick<NetworkInfo, 'Id' | 'Name' | 'Driver' | 'IPAM'>) {
	return {
		id: network.Id,
		name: network.Name,
		driver: network.Driver,
		subnets: (network.IPAM?.Config ?? [])
			.map(({ Subnet }) => Subnet)
			.filter((subnet): subnet is string => Boolean(subnet))
	};
}

/** Return the container IDs of the runners that run now. */
function liveRunners(app: WebApp) {
	return [
		app.running?.id,
		...Object.values(app.runners ?? {}).map((runner) => runner.id),
		...Object.values(app.branches ?? {}).map((value) =>
			value.active ? value.container : undefined
		)
	].filter((value): value is string => Boolean(value));
}

/** Return saved attachments whose original Docker IDs no longer exist. */
function missingNetworks(app: WebApp, all: NetworkInfo[]) {
	const existing = new Set(all.map(({ Id }) => Id));
	return [...new Set(app.networks ?? [])]
		.filter((id) => !existing.has(id))
		.map((id) => ({
			id,
			name: app.networkNames?.[id] ?? id.slice(0, 12)
		}));
}

/** Check for missing attachments without creating a Docker network. */
export async function missingWebAppNetworks(app: WebApp) {
	return app.networks?.length ? missingNetworks(app, await docker.listNetworks()) : [];
}

/** Docker cannot attach a live runner started in `none` mode; its next start uses saved settings. */
async function runnerCanJoin(id: string) {
	return (await docker.getContainer(id).inspect()).HostConfig.NetworkMode !== 'none';
}

/** List the managed internet network, the app's networks, and the networks it can join. */
export async function webAppNetworks(id: string) {
	const app = await requireWebApp(id);
	const internet = await appsNetwork(docker);
	const attached = new Set(app.networks ?? []);
	const all = await docker.listNetworks();
	const joinable = (network: NetworkInfo) =>
		!['host', 'none', 'bridge'].includes(network.Name) &&
		['bridge', 'macvlan', 'ipvlan'].includes(network.Driver) &&
		network.Scope === 'local' &&
		network.Id !== internet.Id;
	return {
		internet: { ...networkView(internet), connected: app.internetConnected !== false },
		missing: missingNetworks(app, all),
		attached: all.filter(({ Id }) => Id !== internet.Id && attached.has(Id)).map(networkView),
		available: all
			.filter((network) => joinable(network) && !attached.has(network.Id))
			.map(networkView)
			.sort((a, b) => a.name.localeCompare(b.name))
	};
}

/** Add a Docker network to one app and connect its running runners immediately. */
export async function connectWebAppNetwork(id: string, ref: string) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		const network = await appNetwork(docker, ref);
		if (network.Name === APPS_NETWORK)
			throw new Error('Use the Internet control in the Inspector.');
		for (const container of liveRunners(app)) {
			if (!(await runnerCanJoin(container))) continue;
			await docker
				.getNetwork(network.Id)
				.connect({ Container: container })
				.catch((cause: Error) => {
					// Docker reports an existing endpoint as an error; the result is the same.
					if (!/already exists|already attached/i.test(String(cause?.message))) throw cause;
				});
		}
		const networks = [...new Set([...(app.networks ?? []), network.Id])];
		const networkNames = { ...app.networkNames, [network.Id]: network.Name };
		await state(pathOf(id), 'webapp.json', { ...app, networks, networkNames });
		console.info(`[artifacts] connected ${app.name} to network ${network.Name}`);
		return networkView(network);
	});
}

/** Remove a Docker network from one app and disconnect its running runners immediately. */
export async function disconnectWebAppNetwork(id: string, ref: string) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		const network = await docker
			.getNetwork(ref)
			.inspect()
			.catch((cause: { statusCode?: number }) => {
				if (cause.statusCode !== 404) throw cause;
			});
		if (!network) {
			if (!(app.networks ?? []).includes(ref)) throw new Error('Network not found.');
			const networkNames = { ...app.networkNames };
			delete networkNames[ref];
			await state(pathOf(id), 'webapp.json', {
				...app,
				networks: app.networks?.filter((value) => value !== ref),
				networkNames
			});
			return {
				id: ref,
				name: app.networkNames?.[ref] ?? ref.slice(0, 12),
				driver: '',
				subnets: []
			};
		}
		if (network.Name === APPS_NETWORK)
			throw new Error('Use the Internet control in the Inspector.');
		if (!(app.networks ?? []).includes(network.Id))
			throw new Error('The app is not connected to that network.');
		const networks = (app.networks ?? []).filter((value) => value !== network.Id);
		if (app.internetConnected === false && !(await savedAppNetworks(docker, networks)).length)
			throw new Error(
				'Reconnect the internet network before disconnecting the last other network.'
			);
		for (const container of liveRunners(app))
			await docker
				.getNetwork(network.Id)
				.disconnect({ Container: container })
				.catch((cause: Error & { statusCode?: number }) => {
					if (cause?.statusCode !== 404 && !/is not connected/i.test(String(cause?.message)))
						throw cause;
				});

		const networkNames = { ...app.networkNames };
		delete networkNames[network.Id];
		await state(pathOf(id), 'webapp.json', { ...app, networks, networkNames });
		console.info(`[artifacts] disconnected ${app.name} from network ${network.Name}`);
		return networkView(network);
	});
}

/** Set the managed bridge attachment for this install, including any running draft and version. */
export async function setWebAppInternetNetwork(id: string, connected: boolean) {
	return exclusive(id, async () => {
		const app = await requireWebApp(id);
		const internet = await appsNetwork(docker);
		// Older Agent tools could also record the managed bridge as an extra network.
		const networks = (app.networks ?? []).filter((ref) => ref !== internet.Id);
		const available = connected ? [] : await savedAppNetworks(docker, networks);
		if (!connected && !available.length)
			throw new Error('Connect another network before disconnecting the internet network.');
		const network = docker.getNetwork(internet.Id);
		const changed: string[] = [];
		try {
			for (const id of new Set(liveRunners(app))) {
				const info = await docker
					.getContainer(id)
					.inspect()
					.catch((cause: { statusCode?: number }) => {
						if (cause.statusCode !== 404) throw cause;
					});
				if (!info || info.HostConfig.NetworkMode === 'none') continue;
				const attached = Object.values(info.NetworkSettings.Networks);
				if (attached.some(({ NetworkID }) => NetworkID === internet.Id) === connected) continue;
				if (
					!connected &&
					!attached.some(({ NetworkID }) => available.some(({ Id }) => Id === NetworkID))
				)
					throw new Error(
						'A runner is missing its other network. Reconnect that network and try again.'
					);
				if (connected) await network.connect({ Container: id });
				else await network.disconnect({ Container: id });
				changed.push(id);
			}
			await state(pathOf(id), 'webapp.json', { ...app, networks, internetConnected: connected });
		} catch (cause) {
			for (const id of changed.reverse()) {
				const restore = connected
					? network.disconnect({ Container: id })
					: network.connect({ Container: id });
				await restore.catch(() =>
					console.error('[artifacts] Could not restore the runner internet network.')
				);
			}
			throw cause;
		}
		console.info(
			`[artifacts] ${connected ? 'connected' : 'disconnected'} ${app.name} ${connected ? 'to' : 'from'} ${internet.Name}`
		);
	});
}
