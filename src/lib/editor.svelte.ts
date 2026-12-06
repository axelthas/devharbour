/** Editor state of the desktop shell. Frame targets live in memory only and end with the session. */
import { errorMessage, requestJson, RequestError } from './requests';
import type { EditorSession, EditorStatus, EditorViewer } from './editorTypes';

/** What the operator opens: the editor of one container, or the workspace editor. */
export type EditorTarget = { container: string } | { workspace: true };
type Frame = { session: string; folder: string; target: string; direct?: string; instance: number };

/** Stable key of a target for pending and failed starts. */
export function editorTargetKey(target: EditorTarget): string {
	return 'workspace' in target ? 'workspace' : `container:${target.container}`;
}

export class EditorStore {
	status = $state<EditorStatus>({ available: true, version: '', sessions: [] });
	frames = $state<Frame[]>([]);
	/** Start or frame failures by target key. A failed target waits for an explicit retry. */
	errors = $state<Record<string, string>>({});
	expired = $state(false);
	/** Target keys with a request in flight. Not reactive. */
	#pending: Record<string, true> = {};
	#instance = 0;

	/** The session of a target, or undefined. Container IDs on the client are 12-character prefixes. */
	sessionFor(target: EditorTarget | null): EditorSession | undefined {
		if (!target) return undefined;
		return this.status.sessions.find((session) =>
			'workspace' in target
				? session.kind === 'workspace'
				: session.kind !== 'workspace' && session.containerId.startsWith(target.container)
		);
	}

	/** The loaded frame of a session. */
	frameOf(session: string | undefined) {
		return this.frames.find((frame) => frame.session === session);
	}

	/** Read the sessions, and drop the frames of sessions that no longer run. */
	async refresh() {
		try {
			this.status = await requestJson<EditorStatus>('/api/editor');
			const running = this.status.sessions
				.filter(({ state }) => state === 'running')
				.map(({ id }) => id);
			if (this.frames.some((frame) => !running.includes(frame.session)))
				this.frames = this.frames.filter((frame) => running.includes(frame.session));
		} catch (cause) {
			if (cause instanceof RequestError && cause.status === 401) this.expire();
		}
	}

	/** Start the editor of a target once. A failure stays until `retry`. */
	async ensure(target: EditorTarget) {
		const key = editorTargetKey(target);
		if (this.expired || this.#pending[key] || this.errors[key] || this.sessionFor(target)) return;
		this.#pending[key] = true;
		try {
			const session = await requestJson<EditorSession>('/api/editor', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(target)
			});
			if (!this.status.sessions.some(({ id }) => id === session.id))
				this.status = { ...this.status, sessions: [...this.status.sessions, session] };
		} catch (cause) {
			if (cause instanceof RequestError && cause.status === 401) this.expire();
			this.errors = { ...this.errors, [key]: errorMessage(cause) };
		} finally {
			delete this.#pending[key];
		}
	}

	/** Clear the failure of a target, stop its failed session, and start again. */
	async retry(target: EditorTarget) {
		const key = editorTargetKey(target);
		this.errors = Object.fromEntries(Object.entries(this.errors).filter(([name]) => name !== key));
		const failed = this.sessionFor(target);
		if (failed?.state === 'failed') await this.stop(failed.id);
		await this.ensure(target);
	}

	/** Load the frame of a running session for a folder. Another folder replaces the frame. */
	async open(target: EditorTarget, session: EditorSession, folder: string) {
		const key = editorTargetKey(target);
		const current = this.frameOf(session.id);
		if (this.expired || this.#pending[key] || this.errors[key] || current?.folder === folder)
			return;
		this.#pending[key] = true;
		try {
			const endpoint = `/api/editor/${session.id}/frame?folder=${encodeURIComponent(folder)}`;
			const viewer = await requestJson<EditorViewer & { direct?: string }>(endpoint);
			if (!viewer.target?.startsWith(`/api/editor/${session.id}/frame?`))
				throw new Error(viewer.reason ?? 'The editor cannot open in DevHarbour.');
			this.frames = [
				...this.frames.filter((frame) => frame.session !== session.id),
				{
					session: session.id,
					folder,
					target: viewer.target,
					direct: viewer.direct,
					instance: ++this.#instance
				}
			];
		} catch (cause) {
			if (cause instanceof RequestError && cause.status === 401) this.expire();
			this.errors = { ...this.errors, [key]: errorMessage(cause) };
		} finally {
			delete this.#pending[key];
		}
	}

	/** Remove the frame. code-server keeps running until its idle time ends. */
	unload(session: string) {
		this.frames = this.frames.filter((frame) => frame.session !== session);
	}

	/** Stop code-server in the container. */
	async stop(session: string) {
		this.unload(session);
		this.status = {
			...this.status,
			sessions: this.status.sessions.filter(({ id }) => id !== session)
		};
		await requestJson(`/api/editor/${session}`, { method: 'DELETE' }).catch(() => {});
		await this.refresh();
	}

	/** Remove every frame when dashboard authentication expires. */
	expire() {
		this.expired = true;
		this.frames = [];
	}
}
