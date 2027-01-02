/** Dedicated binary upload route. Preserve dashboard session and origin checks without changing the adapter's body limit. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isSessionValid, sessionTokenFromCookieHeader } from './auth.js';
import { browserAuthTokens } from './brain/browser.js';
import { resolveRemoteUser } from './devcontainerUser.js';
import docker from './docker.js';
import { sameOrigin } from './requestPolicy.js';
import { storeContainerUpload, UploadError, uploadName, uploadSize } from './containerUpload.js';

export const DASHBOARD_UPLOAD = /^\/api\/containers\/([a-f0-9]{12,64})\/uploads$/;

/** Use the deployment's existing trusted proxy configuration, not arbitrary forwarded headers. */
function originOf(request: IncomingMessage) {
	const header = (name: string | undefined) => {
		const value = name && request.headers[name.toLowerCase()];
		return typeof value === 'string' ? value : undefined;
	};
	const protocol = header(process.env.PROTOCOL_HEADER) ?? 'https';
	const host = header(process.env.HOST_HEADER) ?? header('host');
	const port = header(process.env.PORT_HEADER);
	return process.env.ORIGIN || `${protocol}://${host}${port ? `:${port}` : ''}`;
}

/** Read safe request metadata and write to the selected container's inbox. */
export async function dashboardUpload(
	request: IncomingMessage,
	response: ServerResponse,
	id: string
) {
	const token = sessionTokenFromCookieHeader(request.headers.cookie);
	const authorize = async () => {
		if (!token || !isSessionValid(token)) throw new UploadError('Sign in to upload files.', 401);
		if (browserAuthTokens.has(token))
			throw new UploadError('Use the grant-scoped AI upload tool.', 403);
	};
	const cancel = new AbortController();
	response.once('close', () => cancel.abort());
	try {
		if (request.method !== 'POST') {
			response.setHeader('Allow', 'POST');
			throw new UploadError('Use POST.', 405);
		}
		if (!sameOrigin(request.headers.origin, originOf(request)))
			throw new UploadError('Dashboard origin required.', 403);
		await authorize();
		if (request.headers['content-type'] !== 'application/octet-stream')
			throw new UploadError('Expected a binary file.', 415);
		let filename;
		try {
			filename = decodeURIComponent(String(request.headers['x-devharbour-filename'] ?? ''));
		} catch {
			throw new UploadError('Invalid filename.', 400);
		}
		const name = uploadName(filename);
		const header = request.headers['content-length'];
		const size = uploadSize(header !== undefined && /^\d+$/.test(header) ? Number(header) : NaN);
		const info = await docker
			.getContainer(id)
			.inspect()
			.catch(() => undefined);
		if (!info?.State.Running) throw new UploadError('Choose a running container.', 409);
		const labels = info.Config?.Labels ?? {};
		if (labels['devharbour.artifact.role'])
			throw new UploadError('Use the artifact editor for this container.', 409);
		const remote = resolveRemoteUser(labels);
		if (remote.remoteUserError) throw new UploadError('Cannot resolve the container user.', 409);
		const result = await storeContainerUpload(
			{
				containerId: info.Id,
				startedAt: info.State.StartedAt,
				execUser: remote.remoteUser ?? (info.Config.User || undefined)
			},
			request,
			name,
			size,
			authorize,
			cancel.signal
		);
		response.writeHead(201, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
		response.end(JSON.stringify(result));
	} catch (cause) {
		if (response.destroyed) return;
		response.writeHead(cause instanceof UploadError ? cause.status : 409, {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
			Connection: 'close'
		});
		response.end(
			JSON.stringify({
				message:
					cause instanceof UploadError
						? cause.message
						: 'Could not upload the file to this container.'
			})
		);
	}
}
