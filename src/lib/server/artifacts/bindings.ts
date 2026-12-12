import { isIP } from 'node:net';
import type { AppManifest, AppNeed } from './manifest.js';

/** Operator-approved selection. Keep this outside the artifact repository. */
export interface AppBinding {
	need: string;
	containerId: string;
	networkId: string;
	port: number;
}

/** A current endpoint resolved by DevHarbour from Docker, not supplied by the app or client. */
export interface ServiceEndpoint {
	containerId: string;
	networkId: string;
	port: number;
	address: string;
	protocol: AppNeed['protocol'];
	tls?: boolean;
}

const DOCKER_ID = /^[a-f0-9]{64}$/;
const SCHEMES: Record<AppNeed['protocol'], readonly [string, string]> = {
	http: ['http', 'https'],
	websocket: ['ws', 'wss'],
	nats: ['nats', 'tls'],
	amqp: ['amqp', 'amqps'],
	postgresql: ['postgresql', 'postgresql'],
	grpc: ['grpc', 'grpcs']
};

/** Resolve a complete plan before allocating a runner or injecting credentials. */
export function planBindings(
	manifest: AppManifest,
	bindings: readonly AppBinding[],
	endpoints: readonly ServiceEndpoint[]
) {
	const needs = new Map(manifest.needs.map((need) => [need.key, need]));
	const networks = new Set<string>();
	const covered = new Set<string>();
	const variables: Record<string, string> = {};
	const secrets = new Set<string>();
	for (const binding of bindings) {
		const need = needs.get(binding.need);
		if (!need || covered.has(need.key)) throw new Error('Invalid or duplicate service binding.');
		if (
			!DOCKER_ID.test(binding.containerId) ||
			!DOCKER_ID.test(binding.networkId) ||
			!Number.isInteger(binding.port) ||
			binding.port < 1 ||
			binding.port > 65535
		)
			throw new Error(`Invalid service binding for ${need.key}.`);
		const matches = endpoints.filter(
			(candidate) =>
				candidate.containerId === binding.containerId &&
				candidate.networkId === binding.networkId &&
				candidate.port === binding.port &&
				candidate.protocol === need.protocol
		);
		const endpoint = matches[0];
		const version = endpoint ? isIP(endpoint.address) : 0;
		if (matches.length !== 1 || !version || endpoint.address.includes('%')) {
			throw new Error(`Recheck the service binding for ${need.key}.`);
		}
		const host = version === 6 ? `[${endpoint.address}]` : endpoint.address;
		const scheme = SCHEMES[need.protocol][endpoint.tls ? 1 : 0];
		const url = `${scheme}://${host}:${binding.port}`;
		variables[`DEVHARBOUR_NEED_${need.key.toUpperCase()}_URL`] =
			need.protocol === 'postgresql' && endpoint.tls ? `${url}?sslmode=verify-full` : url;
		covered.add(need.key);
		networks.add(binding.networkId);
		if (need.secret) secrets.add(need.secret);
	}
	const missing = manifest.needs.filter((need) => !need.optional && !covered.has(need.key));
	if (missing.length)
		throw new Error(`Bind the required needs: ${missing.map(({ key }) => key).join(', ')}.`);
	return { networkIds: [...networks].sort(), variables, secretNames: [...secrets].sort() };
}
