import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Duplex } from 'node:stream';
import { execPipe } from '../editor/exec.js';

export const ARTIFACT_SERVICE_PORT = '13338';
const KEY_HEADER = 'x-devharbour-artifact-key';
const RUNNER_SOCKET = '/tmp/devharbour-app.sock';
const RELAY = `const s=require('node:net').connect(${JSON.stringify(RUNNER_SOCKET)});
process.stdin.pipe(s);s.pipe(process.stdout);
s.on('error',()=>{process.exitCode=1;process.stdin.destroy()});
s.on('close',()=>process.stdin.destroy());`;

interface Bridge {
	key: Buffer;
	server: Server;
	port: number;
	connections: Set<Duplex>;
	lastUsed: () => number;
}

const shared = globalThis as typeof globalThis & {
	__devharbourArtifactBridges?: Map<string, Promise<Bridge>>;
	__devharbourActiveArtifactBridges?: Map<string, Bridge>;
};
const pending = (shared.__devharbourArtifactBridges ??= new Map());
const active = (shared.__devharbourActiveArtifactBridges ??= new Map());

/** Confirm that a first-hop request is from DevHarbour's authenticated service gateway. */
function authorized(req: IncomingMessage, key: Buffer) {
	const supplied = req.headers[KEY_HEADER];
	if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied)) return false;
	return timingSafeEqual(key, Buffer.from(supplied, 'hex'));
}

/** The relay is fixed. The operator app never decides what Docker executes. */
async function transport(id: string): Promise<Duplex> {
	const { connection, output } = await execPipe(id, ['node', '-e', RELAY], { user: 'node' });
	const stream = Duplex.from({ readable: output, writable: connection });
	stream.once('close', () => connection.destroy());
	return stream;
}

/** Bind a secret-gated loopback listener. Only the gateway sees the key. */
async function listen(id: string): Promise<Bridge> {
	const key = randomBytes(32);
	const connections = new Set<Duplex>();
	let last = Date.now();
	const server = createServer({ requestTimeout: 30_000 }, (incoming, response) => {
		if (!authorized(incoming, key)) {
			response.writeHead(403, { connection: 'close' }).end();
			return;
		}
		last = Date.now();
		const headers = { ...incoming.headers, connection: 'close' };
		delete headers[KEY_HEADER as keyof typeof headers];
		const outgoing = request(
			{
				method: incoming.method,
				path: incoming.url,
				headers,
				createConnection: (_options, ready) => {
					void transport(id).then(
						(stream) => {
							if (response.destroyed || outgoing.destroyed) {
								stream.destroy();
								return;
							}
							ready(null, stream);
						},
						(cause) => outgoing.destroy(cause)
					);
				}
			},
			(upstream) => {
				response.writeHead(upstream.statusCode ?? 502, upstream.headers);
				upstream.on('error', () => response.destroy());
				upstream.pipe(response);
			}
		);
		outgoing.on('error', () => {
			if (!response.headersSent) response.writeHead(502).end();
			else response.destroy();
		});
		response.once('close', () => outgoing.destroy());
		incoming.pipe(outgoing);
	});
	server.on('connection', (socket) => {
		connections.add(socket);
		socket.once('close', () => connections.delete(socket));
	});
	server.on('upgrade', (incoming, socket, head) => {
		if (!authorized(incoming, key) || incoming.headers.upgrade?.toLowerCase() !== 'websocket') {
			socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
			return;
		}
		last = Date.now();
		socket.pause();
		void transport(id).then(
			(stream) => {
				if (socket.destroyed) {
					stream.destroy();
					return;
				}
				const lines = [`${incoming.method} ${incoming.url} HTTP/1.1`];
				for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
					if (incoming.rawHeaders[i].toLowerCase() !== KEY_HEADER)
						lines.push(`${incoming.rawHeaders[i]}: ${incoming.rawHeaders[i + 1]}`);
				}
				stream.on('error', () => socket.destroy());
				socket.on('error', () => stream.destroy());
				socket.once('close', () => stream.destroy());
				stream.write(`${lines.join('\r\n')}\r\n\r\n`);
				if (head.length) stream.write(head);
				stream.pipe(socket);
				socket.pipe(stream).resume();
				socket.resume();
			},
			() => socket.destroy()
		);
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	return {
		key,
		server,
		port: (server.address() as AddressInfo).port,
		connections,
		lastUsed: () => last
	};
}

/** Open one loopback bridge for a previously verified runner ID. */
export async function openArtifactBridge(id: string) {
	if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid runner ID.');
	let opening = pending.get(id);
	if (!opening) {
		opening = listen(id);
		pending.set(id, opening);
	}
	try {
		const bridge = await opening;
		if (pending.get(id) === opening) active.set(id, bridge);
	} catch (cause) {
		if (pending.get(id) === opening) pending.delete(id);
		throw cause;
	}
}

/** Close the authenticated listener before the runner is removed. */
export async function closeArtifactBridge(id: string) {
	const opening = pending.get(id);
	pending.delete(id);
	active.delete(id);
	const bridge = await opening?.catch(() => undefined);
	if (!bridge) return;
	bridge.server.close();
	for (const connection of bridge.connections) connection.destroy();
}

/** Close all operator app listeners at process shutdown. */
export async function closeArtifactBridges() {
	await Promise.all([...pending.keys()].map(closeArtifactBridge));
}

/** Present a private bridge to the existing isolated-origin gateway. */
export function inspectArtifactBridge(id: string) {
	const bridge = active.get(id);
	if (!bridge) return;
	return {
		Id: id,
		State: { Running: true },
		NetworkSettings: {
			Ports: {
				[`${ARTIFACT_SERVICE_PORT}/tcp`]: [{ HostIp: '127.0.0.1', HostPort: String(bridge.port) }]
			}
		}
	};
}

/** Build the replacement auth header that only the service gateway can send. */
export function artifactUpstreamHeaders(id: string): Record<string, string> | undefined {
	const bridge = active.get(id);
	return bridge ? { [KEY_HEADER]: bridge.key.toString('hex') } : undefined;
}

/** Return preview activity for the draft idle policy without exposing the bridge credential. */
export function artifactBridgeActivity(id: string) {
	const bridge = active.get(id);
	return bridge ? { busy: bridge.connections.size > 0, last: bridge.lastUsed() } : undefined;
}
