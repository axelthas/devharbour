/** Redacted gateway Settings views. No URLs, credentials or upstream diagnostics. */
export interface GatewayConnection {
	id: string;
	enabled: boolean;
	audiences: ('local' | 'remote')[];
	allowed: string[];
}

export interface GatewayProbe {
	tools: string[];
}

export interface GatewaySettingsView {
	connections: GatewayConnection[];
	available: string[];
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
