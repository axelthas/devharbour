/** Redacted gateway Settings views. No URLs, credentials or upstream diagnostics. */
export interface GatewayConnection {
	id: string;
	usesOAuth?: boolean;
	enabled: boolean;
	audiences: ('local' | 'remote')[];
	allowed: string[];
}

export interface GatewayProbe {
	tools: string[];
}

export interface GatewaySettingsView {
	connections: GatewayConnection[];
	revision: string;
	editable: boolean;
}

/** Compare effective exposure, not just the remote checkbox. */
export function addedRemoteTools(before: GatewayConnection, after: GatewayConnection): string[] {
	const old = before.enabled && before.audiences.includes('remote') ? before.allowed : [];
	return after.enabled && after.audiences.includes('remote')
		? after.allowed.filter((tool) => !old.includes(tool))
		: [];
}

/** Non-secret details returned only by the authenticated connection editor. */
export interface GatewayConnectionDetails {
	url: string;
	auth: 'none' | 'basic' | 'bearer' | 'oauth';
	username?: string;
	oauth?: { issuer: string; clientId: string; scope?: string };
	revision: string;
}
