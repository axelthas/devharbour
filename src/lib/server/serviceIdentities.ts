/** Resolve metadata and store local service overrides outside the workload container. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
	SERVICE_APPS,
	validServicePort,
	type ServiceApp,
	type ServiceIdentity,
	type ServiceOverride
} from '../serviceIdentity.js';
import { safeRedirectTarget } from './requestPolicy.js';

type Labels = Record<string, string>;
type Overrides = Record<string, ServiceOverride>;
let writes: Promise<void> = Promise.resolve();

/** Read an object without accepting arrays, strings or null. */
function object(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

/** Validate settings both before saving and before using stored or project values. */
export function parseServiceOverride(value: unknown): ServiceOverride | undefined {
	const {
		name,
		protocol,
		app = 'web',
		path = '/',
		launch = 'viewer',
		allowInViewer = false
	} = object(value);
	if (
		typeof name !== 'string' ||
		!name.trim() ||
		name.trim().length > 40 ||
		[...name].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
	)
		return;
	if (protocol !== 'http' && protocol !== 'https' && protocol !== 'off') return;
	if (typeof path !== 'string' || path.length > 512 || safeRedirectTarget(path) !== path) return;
	if ((launch !== 'viewer' && launch !== 'direct') || typeof allowInViewer !== 'boolean') return;
	return {
		name: name.trim(),
		protocol,
		app: SERVICE_APPS.includes(app as ServiceApp) ? (app as ServiceApp) : 'web',
		path,
		launch,
		allowInViewer: protocol !== 'off' && allowInViewer
	};
}

/**
 * Docker's stable identity of a container, never its ID: the devcontainer folder and
 * configuration, the Compose project and service, or the container name.
 */
export function containerScope(labels: Labels, name: string): string[] {
	const config = labels['devcontainer.config_file'];
	const compose = labels['com.docker.compose.project'];
	const service = labels['com.docker.compose.service'];
	const generation =
		compose && labels['devcontainer-dashboard.instance'] === compose
			? (labels['devcontainer-dashboard.volume-identity'] ?? '')
			: '';
	if (config)
		return [
			'devcontainer',
			labels['devcontainer.local_folder'] ?? '',
			config,
			compose ?? '',
			service ?? '',
			generation
		];
	if (compose && service)
		return [
			'compose',
			labels['com.docker.compose.project.working_dir'] ?? '',
			compose,
			service,
			generation
		];
	return ['container', name.replace(/^\//, '')];
}

/** Use Docker's stable identity and TCP container port, never its ID or host port. */
export function serviceOverrideKey(labels: Labels, name: string, port: string): string {
	return createHash('sha256')
		.update(JSON.stringify([...containerScope(labels, name), port, 'tcp']))
		.digest('hex');
}

/** Use a deployment-local volume; an explicit file path supports source deployments and tests. */
export function serviceOverridesFile(): string {
	return process.env.SERVICE_OVERRIDES_FILE ?? '/data/service-overrides.json';
}

/** Missing storage starts empty. A corrupt file is never overwritten by a save. */
export async function readServiceOverrides(file = serviceOverridesFile()): Promise<Overrides> {
	try {
		const body = object(JSON.parse(await readFile(file, 'utf8')));
		if (
			body.version !== 1 ||
			!body.entries ||
			typeof body.entries !== 'object' ||
			Array.isArray(body.entries)
		)
			throw new Error('Invalid service override storage');
		const entries: Overrides = {};
		for (const [key, raw] of Object.entries(object(body.entries))) {
			const value = parseServiceOverride(raw);
			if (!/^[a-f0-9]{64}$/.test(key) || !value) throw new Error('Invalid service override entry');
			entries[key] = value;
		}
		return entries;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
		throw error;
	}
}

/** Serialize read-modify-write and publish the new file by atomic rename. */
export function saveServiceOverride(
	key: string,
	value?: ServiceOverride,
	file = serviceOverridesFile()
): Promise<void> {
	const result = writes.then(async () => {
		if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid service key');
		const entries = await readServiceOverrides(file);
		if (value) entries[key] = value;
		else delete entries[key];
		if (Object.keys(entries).length > 4096) throw new Error('Too many service overrides');
		await mkdir(dirname(file), { recursive: true });
		const temporary = `${file}.${randomUUID()}.tmp`;
		try {
			await writeFile(temporary, JSON.stringify({ version: 1, entries }, null, 2) + '\n', {
				mode: 0o600,
				flag: 'wx'
			});
			await rename(temporary, file);
		} finally {
			await rm(temporary, { force: true });
		}
	});
	writes = result.catch(() => {});
	return result;
}

/** Read project declarations but never take gateway permission from project metadata. */
function projectService(
	labels: Labels,
	port: string,
	knownProtocol?: ServiceOverride['protocol']
): ServiceOverride | undefined {
	const prefix = `devcontainer-dashboard.service.${port}.`;
	const fields = ['protocol', 'name', 'app', 'path', 'launch'] as const;
	const declaration: Record<string, unknown> = {};
	for (const field of fields)
		if (labels[prefix + field] !== undefined) declaration[field] = labels[prefix + field];
	try {
		const metadata = JSON.parse(labels['devcontainer.metadata'] ?? '[]');
		for (const item of Array.isArray(metadata) ? metadata : [metadata]) {
			const entry = object(item);
			const attrs = object(object(entry.portsAttributes)[port]);
			if (typeof attrs.label === 'string') declaration.name = attrs.label;
			if (typeof attrs.protocol === 'string') declaration.protocol = attrs.protocol;
			const customization = object(object(entry.customizations)['devcontainer-dashboard']);
			const custom = object(object(customization.ports)[port]);
			for (const field of fields)
				if (custom[field] !== undefined) declaration[field] = custom[field];
		}
	} catch {
		/* Malformed metadata does not suppress valid Docker labels. */
	}
	if (!Object.keys(declaration).length) return;
	return parseServiceOverride({ name: `Port ${port}`, protocol: knownProtocol, ...declaration });
}

/** Resolve the display layer independently from permission to proxy. */
export function resolveServiceIdentity(
	overrides: Overrides,
	labels: Labels,
	name: string,
	port: string,
	knownProtocol?: ServiceOverride['protocol']
): ServiceIdentity | undefined {
	const override = overrides[serviceOverrideKey(labels, name, port)];
	if (override) return { ...override, source: 'yours' };
	const project = projectService(labels, port, knownProtocol);
	return project && { ...project, source: 'project' };
}

/** Publish a managed Compose declaration as metadata, never as a launch permission. */
export function composeServiceLabels(config: unknown, service: string): Labels {
	const extension = object(object(config)['x-devharbour']);
	const declarations = object(object(object(extension.services)[service]).ports);
	const labels: Labels = {};
	for (const [port, raw] of Object.entries(declarations).slice(0, 128)) {
		if (!validServicePort(port)) continue;
		const settings = parseServiceOverride({
			name: `Port ${port}`,
			...object(raw),
			allowInViewer: false
		});
		if (!settings) continue;
		for (const field of ['name', 'protocol', 'app', 'path', 'launch'] as const) {
			labels[`devcontainer-dashboard.service.${port}.${field}`] = settings[field];
		}
	}
	return labels;
}
