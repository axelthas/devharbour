/** Per-layout failure history. Never share browser state across server requests. */
import { getContext, setContext } from 'svelte';

interface Problem {
	id: number;
	message: string;
	source: string;
	time: string;
}

const key = Symbol('devharbour-notices');

class Notices {
	problems = $state<Problem[]>([]);
	unread = $state(0);
	toasts = $state<Problem[]>([]);
	#sequence = 0;

	/** Keep only display text and coalesce repeats from polling or remounting. */
	record(message: string, source: string, toast = false) {
		const text = message.slice(0, 500);
		const recent = this.problems.find(
			(problem) => problem.message === text && problem.source === source
		);
		if (!toast && recent && Date.now() - Date.parse(recent.time) < 60_000) return;
		const entry = { id: ++this.#sequence, message: text, source, time: new Date().toISOString() };
		this.problems = [entry, ...this.problems].slice(0, 50);
		if (toast) this.toasts = [entry, ...this.toasts].slice(0, 3);
		this.unread = Math.min(this.unread + 1, this.problems.length);
	}

	/** Dismiss the toast without removing the history entry. */
	dismiss(id: number) {
		this.toasts = this.toasts.filter((entry) => entry.id !== id);
	}

	/** Clear the list without affecting any failure still visible in context. */
	clear() {
		this.problems = [];
		this.unread = 0;
	}
}

/** Set up a history for this shell and its children. */
export function provideNotices() {
	return setContext(key, new Notices());
}

/** Return undefined for a standalone component outside the shell. */
export function useNotices() {
	return getContext<Notices | undefined>(key);
}
