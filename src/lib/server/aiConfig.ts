/** Inline OpenCode configuration that DevHarbour adds to its OpenCode server. No imports: tests load it directly. */

/** The OpenCode plugin that gives every DevHarbour OpenCode the OpenWork models and MCP. */
export const OPENWORK_PLUGIN = 'opencode-openwork';

/** Parse inherited inline OpenCode configuration; it must be a JSON object. */
export function inlineConfig(text: string | undefined): Record<string, unknown> {
	let configured: unknown;
	try {
		configured = text ? JSON.parse(text) : {};
	} catch {
		throw new Error('Invalid OpenCode inline configuration.');
	}
	if (!configured || typeof configured !== 'object' || Array.isArray(configured))
		throw new Error('Invalid OpenCode inline configuration.');
	return configured as Record<string, unknown>;
}

/**
 * Add the OpenWork plugin to inherited plugins once. Entries are package names or
 * { package } objects. AI_OPENWORK_PLUGIN=0 keeps the inherited list unchanged.
 */
export function withDefaultPlugins(plugins: unknown, env = process.env): unknown[] {
	if (plugins !== undefined && !Array.isArray(plugins))
		throw new Error('Invalid OpenCode plugin configuration.');
	const list = [...((plugins as unknown[] | undefined) ?? [])];
	if (env.AI_OPENWORK_PLUGIN === '0') return list;
	const named = (entry: unknown) =>
		entry === OPENWORK_PLUGIN ||
		(typeof entry === 'string' && entry.startsWith(`${OPENWORK_PLUGIN}@`)) ||
		(!!entry &&
			typeof entry === 'object' &&
			(entry as { package?: unknown }).package === OPENWORK_PLUGIN);
	return list.some(named) ? list : [...list, OPENWORK_PLUGIN];
}
