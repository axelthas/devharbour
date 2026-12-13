/** Serve a captured frame through the dashboard's session authentication, never MCP. */
import { screenshotViews } from '$lib/server/brain/screenshotFiles';
import type { RequestHandler } from './$types';

const headers = {
	'Cache-Control': 'no-store',
	'Referrer-Policy': 'no-referrer',
	'X-Content-Type-Options': 'nosniff',
	'X-Frame-Options': 'DENY',
	'Cross-Origin-Resource-Policy': 'same-origin'
};

/** Display the stored JPEG or download its unchanged bytes. The dashboard hook requires login. */
export const GET: RequestHandler = async ({ params, url }) => {
	const image = /^[a-f0-9]{48}$/.test(params.id)
		? await screenshotViews.redeem(params.id)
		: undefined;
	if (!image) return new Response('Screenshot unavailable or expired.', { status: 404, headers });
	if (url.searchParams.get('image') === '1' || url.searchParams.get('download') === '1') {
		return new Response(new Uint8Array(image), {
			headers: {
				...headers,
				'Content-Type': 'image/jpeg',
				...(url.searchParams.get('download') === '1'
					? { 'Content-Disposition': 'attachment; filename="container-screenshot.jpg"' }
					: {})
			}
		});
	}
	return new Response(
		`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Container screenshot | DevHarbour</title>
<style>body{margin:1.25rem;background:#242933;color:#eceff4;font:1rem system-ui}header{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;flex-wrap:wrap;margin-bottom:1rem}h1{margin:0;font-size:1.25rem}a{color:#88c0d0}img{display:block;max-width:100%;max-height:85vh;object-fit:contain;margin:auto}</style>
<header><h1>Container screenshot</h1><a href="?download=1">Download original JPEG</a></header>
<img src="?image=1" alt="Captured container display"></html>`,
		{
			headers: {
				...headers,
				'Content-Type': 'text/html; charset=utf-8',
				'Content-Security-Policy':
					"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
			}
		}
	);
};
