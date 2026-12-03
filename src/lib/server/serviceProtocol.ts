/** Effective service protocol for a live Docker inspection. */
import { isDevcontainer } from '../devcontainerIdentity.js';
import { resolveServiceIdentity, serviceOverrideKey } from './serviceIdentities.js';
import type { ServiceOverride } from '../serviceIdentity.js';

type Protocol = 'http' | 'https' | 'off';
type Inspection = { Name?: string; Config?: { Labels?: Record<string, string>; Image?: string } };

/** Explicit off always wins. A devcontainer port defaults to HTTP, never to browser HTTPS. */
export function serviceProtocol(
	info: Inspection,
	port: string,
	policy: Protocol | undefined,
	explicit: Protocol | undefined,
	overrides: Record<string, ServiceOverride>
): Protocol | undefined {
	if (!info.Name) return policy;
	if (explicit === 'off') return 'off';
	const labels = info.Config?.Labels ?? {};
	const override = overrides[serviceOverrideKey(labels, info.Name, port)];
	if (override?.protocol === 'off') return 'off';
	if (isDevcontainer(labels, info.Config?.Image)) {
		const identity = resolveServiceIdentity({}, labels, info.Name, port, explicit ?? 'http');
		return override?.protocol ?? identity?.protocol ?? explicit ?? 'http';
	}
	return override?.allowInViewer ? override.protocol : policy;
}
