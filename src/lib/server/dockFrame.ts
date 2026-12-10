/** Wrap a server-validated, isolated service origin without relaxing upstream framing policy. */
export function dockFrameResponse(target: URL, options: { editor?: boolean } = {}): Response {
	// The editor is a DevHarbour-owned app. It asks before it closes with unsaved changes, and
	// it opens links and sign-in pages in a new tab.
	const extra = options.editor ? ' allow-modals allow-popups allow-popups-to-escape-sandbox' : '';
	// An app can navigate its own frame. The wrapper's policy prevents it from
	// navigating into the dashboard origin while retaining its own app storage.
	const source = target.href
		.replaceAll('&', '&amp;')
		.replaceAll('"', '&quot;')
		.replaceAll('<', '&lt;');
	return new Response(
		`<!doctype html><html lang="en"><meta charset="utf-8"><title>DevHarbour service</title><style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style><iframe src="${source}" title="Container service" sandbox="allow-same-origin allow-scripts allow-forms allow-downloads allow-pointer-lock${extra}" allow="fullscreen; clipboard-read; clipboard-write" referrerpolicy="no-referrer"></iframe></html>`,
		{
			headers: {
				'cache-control': 'no-store',
				'content-type': 'text/html; charset=utf-8',
				'content-security-policy': `default-src 'none'; frame-src ${target.origin}; frame-ancestors 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`,
				'x-frame-options': 'SAMEORIGIN',
				'x-content-type-options': 'nosniff',
				'referrer-policy': 'no-referrer'
			}
		}
	);
}
