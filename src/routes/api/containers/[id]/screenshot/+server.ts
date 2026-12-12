import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import docker from '$lib/server/docker';
import { captureVncFrame, encodeFrameAsJpeg } from '$lib/server/vncScreenshot';

/** VNC server port inside the container. */
const VNC_PORT = 5904;

/**
 * GET /api/containers/[id]/screenshot
 *
 * Capture a VNC screenshot from a running container. The container must
 * expose VNC on port 5904 and accept security type None.
 *
 * Query parameters:
 * - scale: downscale factor (default 4, range 1-8)
 * - quality: JPEG quality (default 55, range 10-95)
 * - boost: contrast gain (default 1, range 1-4; >1 brightens dark displays)
 */
export const GET: RequestHandler = async ({ params, url }) => {
	const { id } = params;

	// Validate the container ID.
	if (!/^[a-f0-9]{12,64}$/i.test(id)) {
		throw error(400, 'Invalid container ID');
	}

	// Find the container and check it is running.
	let info;
	try {
		info = await docker.getContainer(id).inspect();
	} catch {
		throw error(404, 'Container not found');
	}
	if (!info.State.Running) {
		throw error(409, 'Container is not running');
	}

	// Find the container's address on a shared network.
	const networks = info.NetworkSettings?.Networks ?? {};
	let vncHost: string | undefined;

	// Try each network; prefer one with an IP.
	for (const [, endpoint] of Object.entries(networks)) {
		if (endpoint.IPAddress) {
			vncHost = endpoint.IPAddress;
			break;
		}
	}

	// Fall back to container name (Docker DNS).
	if (!vncHost) {
		vncHost = info.Name.replace(/^\//, '');
	}

	// Parse options.
	const scale = Math.max(1, Math.min(8, Number(url.searchParams.get('scale')) || 4));
	const quality = Math.max(10, Math.min(95, Number(url.searchParams.get('quality')) || 55));
	const boost = Math.max(1, Math.min(4, Number(url.searchParams.get('boost')) || 1));

	try {
		const frame = await captureVncFrame({ host: vncHost, port: VNC_PORT, timeoutMs: 15_000 });
		const jpeg = encodeFrameAsJpeg(frame, {
			scale,
			quality,
			contrastGain: boost,
			contrastFloor: boost > 1 ? 24 : 0
		});

		return new Response(new Uint8Array(jpeg), {
			headers: {
				'Content-Type': 'image/jpeg',
				'Content-Length': String(jpeg.length),
				'Cache-Control': 'no-store',
				'X-VNC-Width': String(frame.width),
				'X-VNC-Height': String(frame.height)
			}
		});
	} catch (err) {
		const msg = err instanceof Error ? err.message : 'VNC screenshot failed';
		throw error(502, msg);
	}
};
