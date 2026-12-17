import type { ServiceIdentity } from './serviceIdentity.js';
import type { KindDescriptor } from './stackKinds/types.js';
export interface ContainerData {
	id: string;
	name: string;
	projectName: string;
	state: 'running' | 'exited' | 'created' | string;
	isDevcontainer: boolean;
	/** The operator added this Docker container to the dock; it follows the devcontainer app rules. */
	isPromoted?: boolean;
	ports: Record<string, string>;
	/** Published addresses for display; service authorization always re-inspects Docker. */
	portBindings?: PublishedPortBinding[];
	/** Stable, server-computed references for TCP services in the desktop dock. */
	serviceDockRefs?: Record<string, string>;
	serviceIdentities?: Record<string, ServiceIdentity>;
	/** Effective upstream protocol of published devcontainer apps. */
	serviceAppProtocols?: Record<string, 'http' | 'https' | 'off'>;
	image: string;
	localWorkspacePath?: string;
	/** Absolute host path of the devcontainer.json the container was built from */
	devcontainerConfigFile?: string;
	/** Path the workspace is mounted at inside the container */
	containerWorkspaceFolder?: string;
	/**
	 * Effective remote user from the `devcontainer.metadata` label: the last `remoteUser`,
	 * else the last `containerUser`. Undefined: the container's default user applies.
	 */
	remoteUser?: string;
	/** Metadata property that supplied `remoteUser` */
	remoteUserSource?: 'remoteUser' | 'containerUser';
	/** Set when the metadata names a user that cannot be used; container commands are then disabled */
	remoteUserError?: string;
	composeProject?: string;
	/** `com.docker.compose.service` label */
	composeService?: string;
	/** `com.docker.compose.project.working_dir` label: the Compose project folder on the host */
	composeWorkingDir?: string;
	/** Sandbox tag from the `devcontainer-dashboard.sandbox.tag` label that DevHarbour writes */
	sandboxTag?: string;
	/** Slot of a DevHarbour Compose instance, from its instance labels */
	composeInstanceSlot?: number;
	/** Kind and built-in presenter from the `devcontainer-dashboard.kind` labels */
	composeKind?: string;
	composePresenter?: 'generic' | 'web' | 'database' | 'profile';
	/** Docker networks of the container, sorted by name. Empty or missing when unknown. */
	networks?: ContainerNetwork[];
	/** Container declares TCP 5904 in Docker metadata; reachability is checked on capture. */
	hasVnc?: boolean;
	/** Networks and seats declared in devcontainer.json under customizations.devcontainer-dashboard */
	networkPresets?: NetworkPreset[];
}

/** Web-service protocol per container port: built-in defaults plus `--gateway-ports`. */
export type ServicePortPolicy = Record<string, 'http' | 'https' | 'off'>;

/**
 * How the dashboard opens a web port: a Tailscale HTTPS origin, the same-origin gateway,
 * or a direct `http://host:port` URL.
 */
export type ServiceAccess = 'https' | 'gateway' | 'direct';

/** One published Docker host binding, preserving transport and address family. */
export interface PublishedPortBinding {
	containerPort: string;
	hostPort: string;
	hostIp: string;
	protocol: string;
}

/** One network endpoint of a container. */
export interface ContainerNetwork {
	name: string;
	/** Current IPv4 address. Empty while the container is stopped. */
	ip: string;
	/** Static IPv4 address from the endpoint configuration. Docker keeps it while the container is stopped. */
	configuredIp?: string;
	/** Network aliases other than the container ID */
	aliases: string[];
}

/** A network that a devcontainer project declares, with optional seats (hostname and address). */
export interface NetworkPreset {
	network: string;
	seats: { hostname: string; ip?: string }[];
}

/** One container on a user-defined network, running or stopped. */
export interface NetworkEndpoint {
	/** Short (12 character) container ID */
	containerId: string;
	containerName: string;
	state: string;
	isDevcontainer: boolean;
	/** Current address, else the configured static address, else empty */
	ip: string;
	aliases: string[];
	/** Name that other nodes use: the first alias, else the Compose service, else the container name */
	hostname: string;
	composeProject?: string;
}

/** What the network drawer opens on: a devcontainer, and optionally a network and a seat. */
export interface NetworkDrawerTarget {
	containerId: string;
	network?: string;
	seatIp?: string;
}

/** A user-defined Docker network. The dashboard never lists bridge, host, or none. */
export interface NetworkData {
	name: string;
	driver: string;
	/** First IPv4 subnet of the network IPAM configuration */
	subnet?: string;
	gateway?: string;
	/** Compose projects that created the network or have containers on it */
	projects: string[];
	endpoints: NetworkEndpoint[];
}

export interface RepositoryData {
	name: string;
	path: string;
	hasDevcontainer: boolean;
	/** Relative paths to each devcontainer.json found in the repo (e.g. '.devcontainer/rocky8/devcontainer.json') */
	devcontainerConfigs: string[];
	isRunning: boolean;
	currentBranch?: string;
	/** Current tag when HEAD is detached on a tag */
	currentTag?: string;
	/** Matched container ID (short) when a container exists for this repo */
	containerId?: string;
	/** Container state when a container exists (e.g. 'running', 'exited') */
	containerState?: string;
	/** Port mappings from the matched container */
	containerPorts?: Record<string, string>;
	/** Active devcontainer build session for this repo */
	buildSession?: {
		id: string;
		status: 'running' | 'success' | 'failed';
		startedAt: string;
		/** True when the output of a failed build is kept as a log */
		hasLog?: boolean;
	};
	/**
	 * Compose files at the repository root and one directory deep, relative to `path`.
	 * Hidden directories such as `.devcontainer/` are not scanned.
	 */
	composeFiles?: string[];
	/** Newest Compose operation for this repo */
	composeRun?: ComposeRunData;
}

/** One tracked Compose lifecycle operation. */
export interface ComposeRunData {
	id: string;
	action: 'build' | 'up' | 'up-build' | 'stop' | 'pull' | 'up-pull';
	/** Sandbox tag of the run; absent: the image references in the Compose files */
	tag?: string;
	/** `up-pull`: the Start run after Pull and start pulled. `setup`: the Stop run after a setup Start */
	after?: 'up-pull' | 'setup';
	status: 'running' | 'success' | 'failed';
	startedAt: string;
	/** Selected files, in merge order, relative to the repository */
	files: string[];
	/** Services passed to Compose; empty means every service */
	services: string[];
	/** True when the output of a failed run is kept as a log */
	hasLog?: boolean;
}

/** Non-secret structure of one resolved Compose service. */
export interface ComposeServiceSummary {
	name: string;
	image?: string;
	hasBuild: boolean;
	/** `registry`: pulled, takes the sandbox tag. `build`: built locally. `none`: no image. */
	source: 'registry' | 'build' | 'none';
	/** Image with the sandbox tag, when a tag is selected */
	effectiveImage?: string;
	/** Registry services: whether the effective image is on this host */
	imagePresent?: boolean;
	/** Registry services: the local repository digest of the effective image */
	imageDigest?: string;
	profiles: string[];
	ports: { target: string; published?: string; protocol: string; hostIp?: string }[];
	networks: string[];
	/** Services from `depends_on`; Compose also starts them with this service */
	dependsOn: string[];
	containerName?: string;
}

/** One network of the resolved configuration. External networks must already exist. */
export interface ComposeNetworkSummary {
	key: string;
	name: string;
	external: boolean;
	subnet?: string;
}

/** One existing container of the resolved project name. */
export interface ComposeStackContainer {
	/** Short (12 character) container ID */
	id: string;
	name: string;
	service: string;
	state: string;
	/** Image reference that Docker reports for the container */
	image?: string;
	/** Sandbox tag label, when DevHarbour created the container with a tag */
	sandboxTag?: string;
	/** `com.docker.compose.project.working_dir` label, when present */
	workingDir?: string;
}

/** Result of resolving one Compose selection and comparing it with live Docker state. */
export interface ComposeInspection {
	kind: KindDescriptor;
	projectName: string;
	/** Absolute project directory used for relative paths and the default `.env` */
	projectDirectory: string;
	selection: { files: string[]; envFile?: string; profiles: string[]; tag?: string };
	/** The applied sandbox tag and its managed override file, the last `--file` */
	tag?: string;
	overrideFile?: string;
	services: ComposeServiceSummary[];
	networks: ComposeNetworkSummary[];
	/** Compose warnings, for example unset variables */
	warnings: string[];
	/**
	 * `none`: no containers of this project exist. `this`: all belong to this project directory.
	 * `other`: some belong to another working directory; the dashboard refuses actions.
	 */
	ownership: 'none' | 'this' | 'other';
	containers: ComposeStackContainer[];
	otherWorkingDirs: string[];
}

export interface LocalWorkspaceData {
	id: string;
	name: string;
	path: string;
	repos: RepositoryData[];
	solutionMetadata?: SolutionMetadata;
	buildSession?: {
		id: string;
		status: 'running' | 'success' | 'failed';
		startedAt: string;
		/** True when the output of a failed bootstrap run is kept as a log */
		hasLog?: boolean;
	};
}

export interface SolutionMetadata {
	solution: string;
	config_repo: string;
	projects: string[];
	tag: string;
	shellconf: boolean;
	nobackup: boolean;
	bootstrap_version: string;
}

export interface BootstrapToolInfo {
	installed: boolean;
	currentBranch?: string;
	/** The tag at HEAD when HEAD is detached. */
	currentTag?: string;
	version?: string;
	repoPath: string;
}

export interface BootstrapProvider {
	id: string;
	name: string;
	repoPath: string;
	commands: {
		update: string;
		rerun: string;
		version?: string;
	};
	metadataFile?: string;
}

export interface BootstrapPreset {
	id: string;
	name: string;
	command: string;
	interactive?: boolean;
	/** Which form fields to display. Omit to show all fields. */
	fields?: Array<'command' | 'destDir'>;
}

export interface TerminalSession {
	id: string;
	name: string;
	command?: string;
	cwd?: string;
	startedAt?: string;
	status?: 'running' | 'exited';
}

/** One registry tag, and the selected services whose image lacks it. */
export interface RegistryTagData {
	name: string;
	missingIn: string[];
}

/** One registry image of a tag listing, with its services and any listing failure. */
export interface RegistryImageData {
	repository: string;
	services: string[];
	count: number;
	error?: { kind: 'unauthorized' | 'not-found' | 'timeout' | 'unavailable'; message: string };
}

/** Response of GET /api/compose/tags. */
export interface ComposeTagListing {
	images: RegistryImageData[];
	tags: RegistryTagData[];
}

/** One resource of a sandbox removal preview. */
export interface RemovalContainer {
	id: string;
	name: string;
	service: string;
	state: string;
}

export interface RemovalNetwork {
	id: string;
	name: string;
	/** Containers outside the project on this network; a network with any stays */
	attached: string[];
}

/** Response of GET /api/compose/remove: what removal changes and keeps. */
export interface SandboxRemovalPreview {
	project: string;
	/** `com.docker.compose.project.working_dir` of the containers, when known */
	source?: string;
	version: string;
	containers: RemovalContainer[];
	networks: RemovalNetwork[];
	volumes: string[];
	/** Digest of the resource set; removal requires the same token */
	token: string;
}

/** Result for one resource after removal. */
export interface RemovalResult {
	kind: 'container' | 'network' | 'volume';
	name: string;
	result: 'removed' | 'kept' | 'failed';
	reason?: string;
}

/** One branch or tag in the Git ref menu. Lists are ordered newest commit first. */
export interface GitRefEntry {
	/** Short name, for example `main`, `origin/main` or `v1.0.2`. */
	name: string;
	/** Abbreviated commit SHA. */
	sha: string;
	/** ISO 8601 committer date (tags: creation date). Undefined when Git cannot report it. */
	date?: string;
}

/** A local branch with its upstream state. */
export interface GitLocalBranch extends GitRefEntry {
	/** Upstream short name, for example `origin/main`. */
	upstream?: string;
	ahead?: number;
	behind?: number;
	/** True when the configured upstream no longer exists on the remote. */
	upstreamGone?: boolean;
}

/** A remote-tracking branch. */
export interface GitRemoteBranch extends GitRefEntry {
	/** Remote name, for example `origin`. */
	remote: string;
	/** Branch name on the remote, for example `feat/x`. */
	branch: string;
	/** True when a local branch with the same name exists. Checkout then selects that branch. */
	hasLocal: boolean;
}

/** Local branches, remote branches and tags, each newest first. */
export interface GitRefs {
	local: GitLocalBranch[];
	remote: GitRemoteBranch[];
	tags: GitRefEntry[];
	/** Time of the last fetch (modification time of `.git/FETCH_HEAD`). */
	lastFetchedAt?: string;
}

/** Response of `GET /api/repos/branches`. `branches` and `tags` stay for older clients. */
export interface RepoRefsResponse {
	branches: string[];
	tags: string[];
	currentBranch?: string;
	currentTag?: string;
	/** Ordered refs. Undefined when `git for-each-ref` fails; `refsError` then explains why. */
	refs?: GitRefs;
	refsError?: string;
}

/** One instance of a Compose selection, as GET /api/compose/instances returns it. */
export interface ComposeInstanceData {
	project: string;
	slot: number;
	state: 'planned' | 'ready' | 'failed' | 'removing';
	subnets: string[];
	createdAt: string;
	/** Managed override file, the last `--file` of every instance command */
	overrideFile: string;
	/** Last stored value of each declared action; process memory only */
	actions: Record<string, { value: string; at: string; result: 'ok' | 'partial' | 'failed' }>;
}

/** Preview of one instance removal. */
export interface ComposeInstanceRemovalPreview {
	project: string;
	state: ComposeInstanceData['state'];
	files: string[];
	containers: RemovalContainer[];
	networks: RemovalNetwork[];
	volumes: string[];
	token: string;
}
