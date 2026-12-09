/** Service display settings and the operator's preferred launch destination. */
export const SERVICE_APPS = [
	'web',
	'map',
	'api',
	'docs',
	'dashboard',
	'opencode',
	'openchamber',
	'novnc',
	'supervisor'
] as const;
export type ServiceApp = (typeof SERVICE_APPS)[number];
export type ServiceOverride = {
	name: string;
	protocol: 'http' | 'https' | 'off';
	app: ServiceApp;
	path: string;
	launch: 'viewer' | 'direct';
	/** No longer used: adding the container to the dock replaced it. Kept so older settings still load. */
	allowInViewer: boolean;
};
export type ServiceIdentity = ServiceOverride & { source: 'yours' | 'project' };

/** Accept decimal Docker ports without aliases or leading zeroes. */
export function validServicePort(value: unknown): value is string {
	return typeof value === 'string' && /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535;
}
