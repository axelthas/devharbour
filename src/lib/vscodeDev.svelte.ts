/** vscode.dev tunnel state of the desktop shell, shared with rows and menus through context. */
import { getContext, setContext } from 'svelte';
import { errorMessage, requestJson, RequestError } from './requests';
import type { TunnelSession, VscodeDevStatus } from './vscodeDevTypes';

const CONTEXT = Symbol('vscode-dev');

export class VscodeDevStore {
	status = $state<VscodeDevStatus>({ enabled: false, accepted: false, version: '', tunnels: [] });
	/** False until the first answer of the server. The feature state is unknown before it. */
	loaded = $state(false);
	/** Start and stop failures by container ID. A failure stays until the next action. */
	errors = $state<Record<string, string>>({});
	/** Container IDs with a request in flight. */
	busy = $state<Record<string, true>>({});
	expired = $state(false);

	/** The tunnel of a container. Container IDs on the client are 12-character prefixes. */
	tunnelFor(container: string | undefined): TunnelSession | undefined {
		if (!container) return undefined;
		return this.status.tunnels.find((tunnel) => tunnel.containerId.startsWith(container));
	}

	/** Read the feature state and the tunnels. */
	async refresh() {
		if (this.expired) return;
		try {
			this.status = await requestJson<VscodeDevStatus>('/api/vscode-dev');
			this.loaded = true;
		} catch (cause) {
			if (cause instanceof RequestError && cause.status === 401) this.expired = true;
		}
	}

	/** Run one request for a container, and record its failure. */
	async #run(container: string, work: () => Promise<void>) {
		if (this.expired || this.busy[container]) return;
		this.busy = { ...this.busy, [container]: true };
		this.errors = Object.fromEntries(
			Object.entries(this.errors).filter(([name]) => name !== container)
		);
		try {
			await work();
		} catch (cause) {
			if (cause instanceof RequestError && cause.status === 401) this.expired = true;
			this.errors = { ...this.errors, [container]: errorMessage(cause) };
		} finally {
			this.busy = Object.fromEntries(
				Object.entries(this.busy).filter(([name]) => name !== container)
			);
		}
	}

	/** Start the tunnel of a container. `accept` records that the operator accepted the terms. */
	async start(container: string, accept = false) {
		await this.#run(container, async () => {
			const failed = this.tunnelFor(container);
			if (failed?.state === 'failed')
				await requestJson(`/api/vscode-dev/${failed.id}`, { method: 'DELETE' }).catch(() => {});
			await requestJson<TunnelSession>('/api/vscode-dev', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ container, ...(accept ? { accept: true } : {}) })
			});
			await this.refresh();
		});
	}

	/**
	 * Stop the tunnel of a container. With `remove`, also unregister the tunnel from the
	 * GitHub account and sign the CLI out.
	 */
	async stop(container: string, remove = false) {
		const tunnel = this.tunnelFor(container);
		if (!tunnel) return;
		await this.#run(container, async () => {
			const result = await requestJson<{ unregistered?: boolean }>(
				`/api/vscode-dev/${tunnel.id}${remove ? '?remove=1' : ''}`,
				{ method: 'DELETE' }
			).finally(() => this.refresh());
			if (remove && result.unregistered === false)
				throw new Error(
					'The tunnel is stopped. DevHarbour could not unregister it, and the GitHub sign-in stays in the container. Start the tunnel and use Remove again, or unregister it in the Remote Explorer of VS Code.'
				);
		});
	}
}

/** Create the store of the desktop shell and share it with descendants. */
export function provideVscodeDev(): VscodeDevStore {
	const store = new VscodeDevStore();
	setContext(CONTEXT, store);
	return store;
}

/** The store of the desktop shell. Undefined outside it, for example in the phone layout. */
export function useVscodeDev(): VscodeDevStore | undefined {
	return getContext<VscodeDevStore | undefined>(CONTEXT);
}
