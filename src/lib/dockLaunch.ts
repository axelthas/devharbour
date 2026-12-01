/** Desktop route context for service controls shared with standalone views. */
import { getContext, setContext } from 'svelte';
import { resolve } from '$app/paths';
import { dockService, requestsNewTab, type DockService } from './appDock';
import type { ContainerData } from './types';

const KEY = Symbol('desktop dock');
export type DockLaunch = (service: DockService) => void;

export function provideDockLaunch(launch: DockLaunch) {
	setContext(KEY, launch);
}

export function useDockLaunch(): DockLaunch | undefined {
	return getContext(KEY);
}

/** Viewer choices go to the dock. Direct choices and modifier clicks stay in a new tab. */
export function launchServiceChoice(
	dock: DockLaunch | undefined,
	container: ContainerData,
	port: string,
	routes: { viewer?: string; direct?: string },
	choice: string,
	event: MouseEvent
) {
	if (event.type === 'auxclick' && event.button !== 1) return;
	const service = dockService(container.serviceDockRefs?.[port], port);
	const newTab = requestsNewTab(event);
	if (dock && service && choice === routes.viewer && !newTab) {
		dock(service);
		return;
	}
	const url = newTab && choice === routes.viewer ? (routes.direct ?? choice) : choice;
	window.open(
		url.startsWith('/service?') ? resolve(url as `/service?${string}`) : url,
		'_blank',
		'noopener,noreferrer'
	);
}
