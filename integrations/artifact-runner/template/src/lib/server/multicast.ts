/**
 * Multicast helpers for DevHarbour web apps.
 *
 * A runner can be on several Docker networks. Multicast leaves through the first
 * network unless the socket names an interface, so these helpers pick the local
 * address inside the subnet of the network that the traffic belongs to.
 */
import { createSocket, type Socket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

/** Convert a dotted IPv4 address to a number. */
function toNumber(address: string): number {
	return address.split('.').reduce((value, part) => value * 256 + Number(part), 0);
}

/** Return the local IPv4 address inside a CIDR such as 172.20.0.0/16. */
export function localAddressIn(cidr: string): string {
	const [base, size] = cidr.split('/');
	const bits = Number(size);
	if (!base || !Number.isInteger(bits) || bits < 0 || bits > 32)
		throw new Error(`Invalid CIDR: ${cidr}`);
	const span = 2 ** (32 - bits);
	const start = Math.floor(toNumber(base) / span) * span;
	for (const entries of Object.values(networkInterfaces())) {
		for (const entry of entries ?? []) {
			if (entry.family !== 'IPv4' || entry.internal) continue;
			const value = toNumber(entry.address);
			if (value >= start && value < start + span) return entry.address;
		}
	}
	throw new Error(`This runner has no address in ${cidr}. Connect the app to that network first.`);
}

/** Join a multicast group on the interface of one subnet and receive its datagrams. */
export function joinMulticast(options: {
	group: string;
	port: number;
	cidr: string;
	onMessage: (data: Buffer, from: string) => void;
}): Socket {
	const address = localAddressIn(options.cidr);
	const socket = createSocket({ type: 'udp4', reuseAddr: true });
	socket.on('message', (data, remote) => options.onMessage(data, remote.address));
	socket.bind(options.port, () => socket.addMembership(options.group, address));
	return socket;
}

/** Send one datagram to a multicast group through the interface of one subnet. */
export async function sendMulticast(options: {
	group: string;
	port: number;
	cidr: string;
	data: Buffer | string;
	ttl?: number;
}): Promise<void> {
	const address = localAddressIn(options.cidr);
	const socket = createSocket('udp4');
	await new Promise<void>((resolve) => socket.bind(0, address, resolve));
	socket.setMulticastInterface(address);
	socket.setMulticastTTL(options.ttl ?? 1);
	await new Promise<void>((resolve, reject) =>
		socket.send(options.data, options.port, options.group, (cause) =>
			cause ? reject(cause) : resolve()
		)
	);
	socket.close();
}
