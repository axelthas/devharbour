/** In-memory desktop dock state. Never restore a frame URL from browser storage. */
import {
	dockContainer,
	dockRevision,
	touchDockFrame,
	type DockService,
	type DockViewer
} from './appDock';
import { latestRequest, requestJson, RequestError, errorMessage } from './requests';
import type { ContainerData } from './types';

type Frame = { key: string; revision: string; target: string; instance: number };

export class AppDock {
	entries = $state<DockService[]>([]);
	frames = $state<Frame[]>([]);
	loading = $state(false);
	reason = $state('');
	expired = $state(false);
	#reads = latestRequest();
	#instance = 0;

	/** Select a valid cached frame or ask the server to resolve a new one. */
	async select(service: DockService | null, revision: string, endpoint: string, reload = false) {
		this.#reads.cancel();
		this.reason = '';
		this.loading = false;
		if (!service || this.expired) return;
		const key = service.ref;
		if (!this.entries.some((entry) => entry.ref === key)) this.entries = [...this.entries, service];
		const cached = this.frames.find((frame) => frame.key === key && frame.revision === revision);
		if (cached && !reload) {
			this.frames = touchDockFrame(this.frames, cached);
			return;
		}
		this.frames = this.frames.filter((frame) => frame.key !== key);
		if (!revision) {
			this.reason = 'This service is not running or is no longer available.';
			return;
		}
		this.loading = true;
		try {
			await this.#reads.run(
				(signal) => requestJson<DockViewer>(endpoint, { signal }),
				(result) => {
					this.loading = false;
					if (result.target === `${endpoint}?frame=1`) {
						this.frames = touchDockFrame(this.frames, {
							key,
							revision,
							target: result.target,
							instance: ++this.#instance
						});
					} else this.reason = result.reason ?? 'This service cannot be opened in DevHarbour.';
				}
			);
		} catch (cause) {
			if (cause instanceof RequestError && cause.status === 401) this.expire();
			this.loading = false;
			this.reason = errorMessage(cause);
		}
	}

	/** Drop stale frames immediately after a successful container poll. */
	reconcile(containers: ContainerData[]) {
		const current = this.frames.filter((frame) => {
			const entry = this.entries.find(({ ref }) => ref === frame.key);
			return entry && dockRevision(dockContainer(containers, entry), entry.port) === frame.revision;
		});
		if (current.length !== this.frames.length) this.frames = current;
	}

	/** Close one entry, independently of terminals and Brain. */
	close(ref: string) {
		this.#reads.cancel();
		this.loading = false;
		this.frames = this.frames.filter(({ key }) => key !== ref);
		this.entries = this.entries.filter((entry) => entry.ref !== ref);
	}

	/** Clear frames when dashboard authentication expires. */
	expire() {
		this.expired = true;
		this.loading = false;
		this.dispose();
		this.frames = [];
	}

	dispose() {
		this.#reads.cancel();
	}
}
