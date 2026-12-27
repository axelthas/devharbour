import { error } from '@sveltejs/kit';
import { setTimeout as sleep } from 'node:timers/promises';
import { activeBrowserGrant, liveBrowserFrame } from '$lib/server/brain/browserPage';
import type { RequestHandler } from './$types';

const BOUNDARY = 'devharbour-browser-frame';
/** About four frames per second: smooth enough to follow the pointer, light on the browser. */
const FRAME_MS = 250;

/**
 * Stream the page of the open Brain browser as MJPEG for the operator live view. The stream
 * ends when the viewer leaves or the browser grant ends. The request hook refuses this path
 * for the Brain browser itself.
 */
export const GET: RequestHandler = ({ request }) => {
	const grantId = activeBrowserGrant();
	if (!grantId) throw error(404, 'Brain has no open DevHarbour browser.');
	const encoder = new TextEncoder();
	let stopped = false;
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			while (!stopped && !request.signal.aborted) {
				const started = Date.now();
				const frame = await liveBrowserFrame(grantId);
				if (!frame || stopped) break;
				controller.enqueue(
					encoder.encode(
						`--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`
					)
				);
				controller.enqueue(new Uint8Array(frame));
				controller.enqueue(encoder.encode('\r\n'));
				await sleep(Math.max(0, FRAME_MS - (Date.now() - started)));
			}
			if (!stopped) controller.close();
		},
		cancel() {
			stopped = true;
		}
	});
	return new Response(stream, {
		headers: {
			'Content-Type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff'
		}
	});
};
