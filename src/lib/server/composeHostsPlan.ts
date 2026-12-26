import { BlockList, isIP } from 'node:net';

const begin = '# devharbour-compose-hosts begin';
const end = '# devharbour-compose-hosts end';
const original = '# devharbour-compose-hosts original ';
const namePattern = /^[a-z0-9_][a-z0-9_.-]{0,252}$/i;
const normalized = (name: string) => name.toLowerCase().replace(/\.$/, '');

/** Parse only hosts-file records. Comments and unknown target lines are retained as text. */
function record(line: string) {
	const [ip, ...names] = line.split('#', 1)[0].trim().split(/\s+/);
	return isIP(ip) && names.length && names.every((name) => namePattern.test(name))
		? { ip, names }
		: undefined;
}

const local = new BlockList();
local.addSubnet('127.0.0.0', 8);
local.addAddress('0.0.0.0');
local.addAddress('::', 'ipv6');
local.addAddress('::1', 'ipv6');
const isLocal = (ip: string) => local.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
const protectedName = (name: string) =>
	/^(?:localhost(?:[.-].*)?|ip6-.*|host\.docker\.internal|gateway\.docker\.internal)$/.test(
		normalized(name)
	);

/** Restore only rows that the previous import changed. Refuse to undo an edited replacement. */
export function restoreComposeHosts(text: string) {
	const lines = text.split('\n');
	const first = lines.indexOf(begin);
	const last = lines.indexOf(end);
	if (first === -1 && last === -1 && !lines.some((line) => line.startsWith(original)))
		return { text, active: false };
	if (
		first < 0 ||
		last < first ||
		lines.lastIndexOf(begin) !== first ||
		lines.lastIndexOf(end) !== last
	)
		throw new Error(
			'The managed hosts section is incomplete. Inspect /etc/hosts before editing it.'
		);
	lines.splice(first, last - first + 1);
	for (let i = 0; i < lines.length; i++) {
		if (!lines[i].startsWith(original)) continue;
		const pair = JSON.parse(Buffer.from(lines[i].slice(original.length), 'base64url').toString());
		if (
			!Array.isArray(pair) ||
			pair.length !== 2 ||
			!pair.every((line) => typeof line === 'string' && !line.includes('\n')) ||
			!record(pair[0]) ||
			(pair[1] && lines[i + 1] !== pair[1])
		)
			throw new Error(
				'A managed hosts entry changed outside DevHarbour. Inspect /etc/hosts before editing it.'
			);
		lines.splice(i, pair[1] ? 2 : 1, pair[0]);
	}
	return { text: lines.join('\n'), active: true };
}

/** One plan for preview and apply. Preserve donor order and distinct addresses for each alias. */
export function planComposeHosts(input: {
	target: string;
	donor: string;
	identityNames: string[];
	foreignAddress: (ip: string) => boolean;
}) {
	const baseline = restoreComposeHosts(input.target).text;
	const target = baseline.split('\n');
	const protectedAliases = new Set(input.identityNames.map(normalized));
	for (const line of target) {
		const row = record(line);
		if (row && isLocal(row.ip)) row.names.forEach((name) => protectedAliases.add(normalized(name)));
	}
	const mappings: string[] = [];
	const skipped: string[] = [];
	const imported = new Set<string>();
	const seen = new Set<string>();
	for (const line of input.donor.split('\n')) {
		const row = record(line);
		if (!row || isLocal(row.ip)) continue;
		const names = row.names.filter(
			(name) => !protectedName(name) && !protectedAliases.has(normalized(name))
		);
		if (!names.length) continue;
		if (input.foreignAddress(row.ip)) {
			skipped.push(`${row.ip} ${names.join(' ')} (another Docker network)`);
			continue;
		}
		const fresh = names.filter((name) => {
			const alias = normalized(name);
			const key = `${row.ip} ${alias}`;
			if (seen.has(key)) return false;
			seen.add(key);
			imported.add(alias);
			return true;
		});
		if (fresh.length) mappings.push(`${row.ip}\t${fresh.join(' ')}`);
	}
	const conflicts: string[] = [];
	const edited = target.flatMap((line) => {
		const row = record(line);
		if (!row) return [line];
		const shadowed = row.names.filter((name) => imported.has(normalized(name)));
		if (!shadowed.length) return [line];
		conflicts.push(`${row.ip} ${shadowed.join(' ')}`);
		const remaining = row.names.filter((name) => !imported.has(normalized(name)));
		const comment = line.indexOf('#');
		const suffix = comment < 0 ? '' : line.slice(comment);
		const kept = remaining.length
			? `${row.ip}\t${remaining.join(' ')}${suffix ? ` ${suffix}` : ''}`
			: suffix;
		return [
			original + Buffer.from(JSON.stringify([line, kept])).toString('base64url'),
			...(kept ? [kept] : [])
		];
	});
	return {
		mappings,
		conflicts,
		skipped,
		text: [...(mappings.length ? [begin, ...mappings, end] : []), ...edited].join('\n')
	};
}
