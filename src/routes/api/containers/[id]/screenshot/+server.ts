/** Capture a container display from the authenticated, same-origin operator UI. */
import { error } from '@sveltejs/kit';
import { isScreenshotQuality } from '$lib/screenshotQuality';
import docker from '$lib/server/docker';
import { containerScreenshot, ScreenshotError } from '$lib/server/vncScreenshot';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, url, request }) => {
	const { id } = params;
	const quality = url.searchParams.get('quality') ?? 'balanced';
	if (!isScreenshotQuality(quality)) error(400, 'Unknown screenshot quality.');
	if (!/^[a-f0-9]{12,64}$/.test(id)) error(400, 'Invalid container ID.');
	const info = await docker
		.getContainer(id)
		.inspect()
		.catch(() => error(404, 'Container not found.'));
	if (!info.Id.startsWith(id)) error(404, 'Container not found.');
	try {
		const jpeg = await containerScreenshot(info, {
			boost: url.searchParams.get('boost') === '1',
			quality,
			signal: request.signal
		});
		return new Response(new Uint8Array(jpeg), {
			headers: {
				'Content-Type': 'image/jpeg',
				'Cache-Control': 'no-store',
				'X-Content-Type-Options': 'nosniff'
			}
		});
	} catch (cause) {
		if (cause instanceof ScreenshotError) error(cause.status, cause.message);
		throw cause;
	}
};
