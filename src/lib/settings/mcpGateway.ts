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

/** Every tool the picker can show: saved approvals, discovered tools and the draft, sorted. */
export function toolCatalog(
	saved: readonly string[],
	discovered: readonly string[] | undefined,
	draft: readonly string[]
): string[] {
	return [...new Set([...saved, ...(discovered ?? []), ...draft])].sort();
}

/** Keep the tools whose names contain the query, ignoring case. A blank query keeps all. */
export function matchTools(tools: readonly string[], query: string): string[] {
	const needle = query.trim().toLowerCase();
	return needle ? tools.filter((tool) => tool.toLowerCase().includes(needle)) : [...tools];
}

/** Select or clear only the tools in scope. Selections outside the scope stay unchanged. */
export function setTools(
	selected: readonly string[],
	scope: readonly string[],
	select: boolean
): string[] {
	const inScope = new Set(scope);
	const kept = selected.filter((tool) => !inScope.has(tool));
	return select ? [...new Set([...kept, ...scope])].sort() : kept;
}

/** The approvals that a draft adds to or removes from the saved policy. */
export function toolChanges(before: readonly string[], after: readonly string[]) {
	return {
		added: after.filter((tool) => !before.includes(tool)),
		removed: before.filter((tool) => !after.includes(tool))
	};
}

/** Whether a draft changes the enabled state or listeners of the saved policy. */
export function accessChanged(before: GatewayConnection, after: GatewayConnection): boolean {
	return (
		before.enabled !== after.enabled ||
		[...before.audiences].sort().join() !== [...after.audiences].sort().join()
	);
}
