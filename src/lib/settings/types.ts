/** Client-safe Settings contract. Secret values never appear in read responses. */
export type SettingValue = string | number | boolean | string[];
export interface ManagedConfig {
	schemaVersion: number;
	instanceName: string;
	restartPolicy: string;
	settings: Record<string, SettingValue>;
	source?: { mode: string; ref?: string; checkout?: string; revision?: string; bundle?: string };
}
export interface SettingDefinition {
	type: string;
	title: string;
	description: string;
	default?: SettingValue;
	minimum?: number;
	maximum?: number;
	'x-section': string;
	'x-apply': string;
	'x-web-editable'?: boolean;
}
export interface SettingsSnapshot {
	available: true;
	config: ManagedConfig;
	revision: string;
	schema: { properties: { settings: { properties: Record<string, SettingDefinition> } } };
	path: string;
	pending: boolean;
	appliedAt: number | null;
	appliedUrl: string | null;
	applyCommand: string;
	environment: { name: string; secret: boolean; set: boolean; value?: string }[];
	environmentEditable: boolean;
	/** Keys of the last save that DevHarbour applied at once. */
	liveApplied?: string[];
	/** Set when a saved live change could not be applied to the running instance. */
	liveError?: string;
}
export type SettingsResult = SettingsSnapshot | { available: false; message: string };
/** How a changed setting reaches the running instance. */
export const APPLY_POLICIES = {
	live: { label: 'Live', effect: 'Applies at once. Nothing restarts.' },
	recreate: {
		label: 'Recreate',
		effect:
			'Replaces the DevHarbour container and keeps its volumes. Your devcontainers keep running. You sign in again.'
	}
} as const;
export type ApplyPolicy = keyof typeof APPLY_POLICIES;

/** The apply policy of a changed key. Restart policy and source are not schema settings. */
export function applyPolicy(
	key: string,
	definitions: Record<string, SettingDefinition>
): ApplyPolicy {
	if (key === 'restartPolicy') return 'live';
	return definitions[key]?.['x-apply'] === 'live' ? 'live' : 'recreate';
}

export const SECTIONS = [
	{
		id: 'general',
		title: 'General',
		description: 'How this DevHarbour identifies itself and when it runs.'
	},
	{
		id: 'access',
		title: 'Access',
		description: 'Who can open DevHarbour in a browser, and how.'
	},
	{
		id: 'tailscale',
		title: 'Tailscale',
		description: 'Private HTTPS access to DevHarbour and your services from your own devices.'
	},
	{
		id: 'host',
		title: 'Workspace and SSH',
		description: 'Where your repositories are on the host, and how DevHarbour reaches Git servers.'
	},
	{
		id: 'env',
		title: 'Devcontainers',
		description: 'Values and tools for the devcontainers that DevHarbour builds.'
	},
	{
		id: 'ai',
		title: 'AI and MCP',
		description: 'The AI web interface and the access of AI agents to your containers.'
	},
	{
		id: 'mcp-gateway',
		title: 'MCP gateway',
		description: 'Test upstream MCP servers that DevHarbour connects to on behalf of agents.'
	},
	{
		id: 'version',
		title: 'Version',
		description: 'Which DevHarbour runs: a published image or a build from source.'
	},
	{
		id: 'file',
		title: 'Config file',
		description: 'One host file holds every setting. The devharbour command reads the same file.'
	}
] as const;

/** Redacted persistent operation state, readable after login to a replacement. */
export interface ApplyOperation {
	id: string;
	phase:
		| 'queued'
		| 'validate'
		| 'image'
		| 'bundle'
		| 'recreate'
		| 'health'
		| 'rollback'
		| 'restored'
		| 'succeeded'
		| 'failed';
	message: string;
	startedAt: number;
	updatedAt: number;
	targetUrl: string;
	previousUrl: string | null;
}
export interface ApplyReview {
	branchTarget?: string;
	token: string;
	revision: string;
	expiresAt: number;
	requiresExposure: boolean;
	targetUrl: string;
	previousUrl: string | null;
	changes: { key: string; before: unknown; after: unknown }[];
}
