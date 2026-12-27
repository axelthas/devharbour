let writes: Promise<unknown> = Promise.resolve();

/** Run network writes one at a time, so two requests cannot claim the same address. */
export function serializeNetworkWrite<T>(work: () => Promise<T>): Promise<T> {
	const next = writes.then(work, work);
	writes = next.catch(() => undefined);
	return next;
}
