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

/**
 * The Tern OpenWork model policy, as in the dev-bootstrap OpenCode feature (opencode-defaults.sh):
 * OpenRouter Auto Router through OpenWork is the default model, and every provider except the
 * OpenWork OpenRouter gateway is denied. Free OpenCode Zen models are off unless
 * OPENCODE_DISABLE_FREE_MODELS=0. AI_OPENWORK_ONLY=0 keeps the inherited model and policies.
 */
export const OPENWORK_PROVIDER_ID = 'ipr_01m3kstvvge1386ex2pwbtcxtg';
export const OPENWORK_DEFAULT_MODEL = `${OPENWORK_PROVIDER_ID}/gwm_01m3ksty4yer69qf42xt9bnx1p_01m3ksty2pe0xvc40m0gz5q1ac_01m643g196edbt265jac9qbpf1`;

/** The configured default model reference as { providerID, id }, or undefined. */
export function defaultModelRef(env = process.env): { providerID: string; id: string } | undefined {
	if (env.AI_OPENWORK_ONLY === '0') return undefined;
	const ref = env.OPENCODE_DEFAULT_MODEL_REF || OPENWORK_DEFAULT_MODEL;
	const slash = ref.indexOf('/');
	return slash > 0 ? { providerID: ref.slice(0, slash), id: ref.slice(slash + 1) } : undefined;
}

/**
 * Merge the model default and the provider allowlist into inline config. The defaults win over
 * inherited values; inherited policies stay, and the managed deny and allow pair is appended once.
 */
export function withModelPolicy(
	config: Record<string, unknown>,
	env = process.env
): Record<string, unknown> {
	if (env.AI_OPENWORK_ONLY === '0') return config;
	const provider = env.OPENCODE_OPENWORK_PROVIDER_ID || OPENWORK_PROVIDER_ID;
	const model = env.OPENCODE_DEFAULT_MODEL_REF || OPENWORK_DEFAULT_MODEL;
	const managed = [
		{ action: 'provider.use', resource: '*', effect: 'deny' },
		{ action: 'provider.use', resource: provider, effect: 'allow' }
	];
	if (config.policies !== undefined && !Array.isArray(config.policies))
		throw new Error('Invalid OpenCode policy configuration.');
	const same = (a: unknown, b: Record<string, string>) =>
		!!a &&
		typeof a === 'object' &&
		(a as Record<string, unknown>).action === b.action &&
		(a as Record<string, unknown>).resource === b.resource &&
		(a as Record<string, unknown>).effect === b.effect;
	const inherited = ((config.policies as unknown[] | undefined) ?? []).filter(
		(p) => !managed.some((m) => same(p, m))
	);
	return { ...config, model, policies: [...inherited, ...managed] };
}

/** OPENCODE_DISABLE_FREE_MODELS for the OpenCode server: 1 unless the operator set it. */
export function freeModelsSwitch(env = process.env): string {
	return env.OPENCODE_DISABLE_FREE_MODELS ?? '1';
}
