/** Shared browser requests and response types for the Compose hosts review. */
import { resolve } from '$app/paths';
import { requestJson } from '$lib/requests';

export interface HostsSource {
	id: string;
	network: string;
	networkId: string;
	project: string;
	service: string;
	name: string;
}

interface Mapping {
	name: string;
	addresses: string[];
}

interface HostsStatus {
	sources: HostsSource[];
	active: boolean;
	activeNetwork?: string;
	importSource: { networkId: string; sourceId: string } | null;
}

export interface HostsReview {
	revision: string;
	noWrite: boolean;
	additions: Mapping[];
	unchanged: Mapping[];
	changes: { name: string; before: string[]; after: string[] }[];
	skipped: string[];
}

/** List the attached sources and the active import. */
export function hostsStatus(id: string, signal?: AbortSignal) {
	return requestJson<HostsStatus>(resolve('/api/containers/[id]/compose-hosts', { id }), {
		signal
	});
}

/** List running sources before connecting. This does not read or modify either hosts file. */
export function hostsSources(id: string, network: string, signal: AbortSignal) {
	const url = resolve('/api/containers/[id]/compose-hosts', { id });
	return requestJson<Pick<HostsStatus, 'sources'>>(`${url}?${new URLSearchParams({ network })}`, {
		signal
	});
}

/** Request a preview or commit a reviewed import. The server revalidates every write. */
export function hostsAction<T>(
	id: string,
	body: {
		action: 'preview' | 'apply' | 'remove';
		source?: string;
		network?: string;
		revision?: string;
		replace?: boolean;
	},
	signal?: AbortSignal
) {
	return requestJson<T>(resolve('/api/containers/[id]/compose-hosts', { id }), {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
		signal
	});
}
