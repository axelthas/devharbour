/** Add a Docker container to the dock, or remove it, through the dashboard API. */

/** Save the dock setting of one container. Throws with the server message when it fails. */
export async function setDockPromotion(containerId: string, promoted: boolean): Promise<void> {
	const response = await fetch(`/api/containers/${encodeURIComponent(containerId)}/dock`, {
		method: 'PUT',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ promoted })
	});
	if (response.ok) return;
	const body = (await response.json().catch(() => null)) as { message?: string } | null;
	throw new Error(body?.message ?? `Could not ${promoted ? 'add' : 'remove'} the container`);
}
