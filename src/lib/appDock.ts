/** Public route coordinates, cache policy and launch intent for the desktop dock. */
import { validServicePort } from './serviceIdentity';
import type { ContainerData } from './types';

export const DOCK_FRAME_LIMIT = 6;
export type DockService = { ref: string; port: string };
export type DockViewer = { target?: string; reason?: string };

/** A reference locates a service; it never grants permission to open it. */
export function dockService(ref: unknown, port: unknown): DockService | null {
	return typeof ref === 'string' &&
		/^[a-f0-9]{64}(?:-\d{1,10})?$/.test(ref) &&
		validServicePort(port)
		? { ref, port }
		: null;
}

/** Never pick an arbitrary replica when the live identity is ambiguous. */
export function dockContainer(containers: ContainerData[], { ref, port }: DockService) {
	const matches = containers.filter((container) => container.serviceDockRefs?.[port] === ref);
	return matches.length === 1 ? matches[0] : undefined;
}

/** Invalidate a mounted frame when live binding or service configuration changes. */
export function dockRevision(container: ContainerData | undefined, port: string): string {
	if (container?.state !== 'running') return '';
	const bindings = container.portBindings?.filter(
		(binding) => binding.protocol === 'tcp' && binding.containerPort === port
	);
	return JSON.stringify([
		container.id,
		container.ports[port],
		bindings,
		container.serviceIdentities?.[port]
	]);
}

/** Move a loaded frame to the end of the most-recently-used order. */
export function touchDockFrame<T extends { key: string }>(frames: T[], frame: T): T[] {
	return [...frames.filter(({ key }) => key !== frame.key), frame].slice(-DOCK_FRAME_LIMIT);
}

/** Keep native modifier and middle-click launch behavior. */
export function requestsNewTab(event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'button'>): boolean {
	return event.ctrlKey || event.metaKey || event.button === 1;
}
