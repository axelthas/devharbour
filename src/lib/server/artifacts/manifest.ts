/** Portable web app requirements. Local bindings and secret values are not part of this file. */
const PROTOCOLS = ['http', 'websocket', 'nats', 'amqp', 'postgresql', 'grpc'] as const;
type Protocol = (typeof PROTOCOLS)[number];

export interface AppNeed {
	key: string;
	protocol: Protocol;
	access: 'read' | 'read-write';
	matchHint?: string;
	secret?: string;
	optional?: boolean;
}

export interface AppManifest {
	kind: 'webapp';
	templateVersion: 1;
	needs: AppNeed[];
}

/** Accept only declared object fields. Report field names from the schema, not supplied values. */
function fields(value: unknown, allowed: string[], context: string): Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error(`${context} must be an object.`);
	}
	if (Object.keys(value).some((key) => !allowed.includes(key))) {
		throw new Error(`${context} contains an unsupported field.`);
	}
	return value as Record<string, unknown>;
}

/** Validate portable keys before they are used to derive environment variable names. */
function isKey(value: unknown): value is string {
	return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value);
}

/** Validate one need without resolving a service or reading any secret. */
function parseNeed(value: unknown, index: number): AppNeed {
	const context = `Need ${index + 1}`;
	const { key, protocol, access, matchHint, secret, optional } = fields(
		value,
		['key', 'protocol', 'access', 'matchHint', 'secret', 'optional'],
		context
	);
	if (!isKey(key)) throw new Error(`${context} has an invalid key.`);
	const supportedProtocol = PROTOCOLS.find((candidate) => protocol === candidate);
	if (!supportedProtocol) throw new Error(`${context} has an unsupported protocol.`);
	if (access !== 'read' && access !== 'read-write') {
		throw new Error(`${context} has an invalid access declaration.`);
	}
	if (
		matchHint !== undefined &&
		(typeof matchHint !== 'string' || !matchHint.trim() || matchHint.length > 128)
	) {
		throw new Error(`${context} has an invalid match hint.`);
	}
	if (secret !== undefined && !isKey(secret))
		throw new Error(`${context} has an invalid secret name.`);
	if (optional !== undefined && typeof optional !== 'boolean') {
		throw new Error(`${context} has an invalid optional flag.`);
	}
	return {
		key,
		protocol: supportedProtocol,
		access,
		matchHint,
		secret,
		optional: optional || undefined
	};
}

/** Parse the versioned manifest contract without loading or executing repository code. */
export function parseAppManifest(text: string): AppManifest {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error('Invalid devharbour.app.json.');
	}
	const manifest = fields(data, ['kind', 'templateVersion', 'needs'], 'Manifest');
	if (manifest.kind !== 'webapp') throw new Error('Manifest kind must be webapp.');
	if (manifest.templateVersion !== 1) throw new Error('Unsupported app template version.');
	if (!Array.isArray(manifest.needs)) throw new Error('Manifest needs must be an array.');
	const needs = manifest.needs.map(parseNeed);
	if (new Set(needs.map(({ key }) => key)).size !== needs.length) {
		throw new Error('Manifest need keys must be unique.');
	}
	return { kind: 'webapp', templateVersion: 1, needs };
}

/** Compare validated manifests. Formatting, property order and need order do not change access. */
export function needsUpdateReview(current: AppManifest, candidate: AppManifest): boolean {
	if (
		current.templateVersion !== candidate.templateVersion ||
		current.needs.length !== candidate.needs.length
	) {
		return true;
	}
	const previous = new Map(current.needs.map((need) => [need.key, need]));
	return candidate.needs.some((need) => {
		const prior = previous.get(need.key);
		return (
			!prior ||
			prior.protocol !== need.protocol ||
			prior.access !== need.access ||
			prior.matchHint !== need.matchHint ||
			prior.secret !== need.secret ||
			Boolean(prior.optional) !== Boolean(need.optional)
		);
	});
}
