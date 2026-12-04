/** AI launch identities are separate from conversations, which applications create on first send. */
export type AiTool = 'opencode' | 'openchamber';
/** `session`: an Agent session that the TUI continues in its scratch folder at `path`. */
export type AiRequest = { launch: string; path: string; tool: AiTool; session?: string };

/** Window identities are filenames, terminal IDs and URL parameters. */
export function validAiId(value: unknown): value is string {
	return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(value);
}
