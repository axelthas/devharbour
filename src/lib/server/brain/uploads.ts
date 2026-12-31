/** One-use upload tickets carry only a bounded filename and a live container grant. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { BrainAccessError, liveGrant } from './access.js';
import type { BrainGrant } from './state.js';
import { brainState, recordAudit } from './state.js';
import type { IncomingMessage } from 'node:http';
import { storeContainerUpload, UploadError, uploadName, uploadSize } from '../containerUpload.js';

const TTL = 10 * 60_000;
const MAX_TICKETS = 32;
export const UPLOAD_ROUTE = /^\/mcp\/file-upload\/([a-f0-9]{48})$/;
interface Ticket {
	grant: BrainGrant;
	name: string;
	size: number;
	expiresAt: number;
}
export const uploadScope = new AsyncLocalStorage<{ tickets: UploadTickets; origin: string }>();

export class UploadTickets {
	private tickets = new Map<string, Ticket>();

	/** Issue a grant-bound, single-use URL path. Never log this path. */
	issue(grant: BrainGrant, name: unknown, size: unknown) {
		this.sweep();
		if (grant.kind === 'browser' || grant.artifactId)
			throw new BrainAccessError('Choose a container grant.', 403);
		if (this.tickets.size >= MAX_TICKETS) throw new UploadError('Too many pending uploads.', 503);
		const id = randomBytes(24).toString('hex');
		const expiresAt = Math.min(Date.now() + TTL, grant.expiresAt);
		this.tickets.set(id, { grant, name: uploadName(name), size: uploadSize(size), expiresAt });
		return { path: `/mcp/file-upload/${id}`, expiresAt: new Date(expiresAt).toISOString() };
	}

	/** Drop expired tickets without touching any container. */
	sweep() {
		for (const [id, ticket] of this.tickets)
			if (ticket.expiresAt <= Date.now()) this.tickets.delete(id);
	}

	clear() {
		this.tickets.clear();
	}

	/** Consume once before reading any bytes; record only metadata and the final result. */
	async redeem(id: string, request: IncomingMessage, signal: AbortSignal) {
		this.sweep();
		const ticket = this.tickets.get(id);
		if (!ticket) throw new UploadError('Upload link unavailable.', 404);
		this.tickets.delete(id);
		const { grant, name, size, expiresAt } = ticket;
		const recheck = async () => {
			if (Date.now() >= expiresAt || (await liveGrant(grant.id)) !== grant)
				throw new UploadError('Upload access ended.', 410);
		};
		const grantEnded = new AbortController();
		const timer = setInterval(() => {
			if (Date.now() >= expiresAt || brainState.grants.get(grant.id) !== grant) grantEnded.abort();
		}, 500);
		timer.unref();
		const audit = {
			callId: randomUUID(),
			tool: 'upload_file',
			target: grant.containerName,
			grantId: grant.id,
			detail: `${name} (${size} bytes)`
		};
		try {
			if (
				request.headers['content-length'] !== undefined &&
				request.headers['content-length'] !== String(size)
			)
				throw new UploadError('The body does not match the declared file size.', 400);
			const result = await storeContainerUpload(
				grant,
				request,
				name,
				size,
				recheck,
				AbortSignal.any([signal, grantEnded.signal])
			);
			recordAudit({ ...audit, outcome: 'ok', result: `Stored as ${result.path}`.slice(0, 280) });
			return result;
		} catch (cause) {
			recordAudit({ ...audit, outcome: 'error', result: 'File not stored' });
			throw cause;
		} finally {
			clearInterval(timer);
		}
	}
}
