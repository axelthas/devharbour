/** Map dashboard bind-mount paths to Docker host paths using inspected mount metadata. */
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

interface Mount {
	Type?: string;
	Source?: string;
	Destination?: string;
}

/** Read the full Docker ID from Docker-managed mounts, never from a custom hostname. */
export function dashboardDockerId(mountInfo: string): string | undefined {
	const ids = new Set<string>();
	for (const line of mountInfo.split('\n')) {
		const [, , , root, target] = line.split(' ');
		if (target !== '/etc/hostname' && target !== '/etc/hosts' && target !== '/etc/resolv.conf')
			continue;
		const match = root?.match(/(?:^|\/)containers\/([a-f0-9]{64})\/(hostname|hosts|resolv\.conf)$/);
		if (match && target === `/etc/${match[2]}`) ids.add(match[1]);
	}
	return ids.size === 1 ? ids.values().next().value : undefined;
}

/** The longest matching destination wins; named volumes and ambiguous paths are refused. */
export function instanceHostPath(
	path: string,
	mounts: Mount[]
): { source: string } | { reason: string } {
	if (!isAbsolute(path) || path !== normalize(path))
		return { reason: 'the generated path is invalid' };
	const candidates = mounts
		.flatMap((mount) => {
			if (typeof mount.Destination !== 'string' || !isAbsolute(mount.Destination)) return [];
			const dest = resolve(mount.Destination);
			const child = relative(dest, path);
			return child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)
				? []
				: [{ mount, dest, child }];
		})
		.sort((a, b) => b.dest.length - a.dest.length);
	const closest = candidates[0];
	if (!closest) return { reason: 'the dashboard workspace is not mounted from the Docker host' };
	const { mount, dest, child } = closest;
	if (
		candidates.some(
			(candidate) =>
				candidate.dest === dest &&
				(candidate.mount.Source !== mount.Source || candidate.mount.Type !== mount.Type)
		)
	)
		return { reason: 'the dashboard has conflicting mounts for the workspace' };
	if (mount.Type !== 'bind')
		return { reason: 'the dashboard workspace must use a bind mount, not a volume or tmpfs' };
	if (typeof mount.Source !== 'string' || !isAbsolute(mount.Source))
		return { reason: 'Docker did not report a valid source for the workspace bind mount' };
	return { source: join(resolve(mount.Source), child) };
}
