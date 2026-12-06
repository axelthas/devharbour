/**
 * Put one part of the editor runtime below the editor root of a container: through the
 * read-only runtime volume when the container mounts it, or as a copy. A part is complete
 * when its marker file exists. No command of the part runs during the copy.
 */
import docker from '../docker.js';
import { execCapture, type ExecOptions } from './exec.js';
import { EDITOR_ROOT, emptyEntriesTar } from './runtime.js';

/** A failure with a message that is safe to show to the operator. */
export class ProvideError extends Error {}

/** A tar archive, plain or gzip. Its entries are relative to the editor root. */
export type PartArchive = () => NodeJS.ReadableStream | Buffer;

export interface RuntimePart {
	/** Name in step texts and messages, for example "editor runtime". */
	label: string;
	/** Name of the completion marker below the editor root. */
	marker: string;
	/** Download and verify the part, then return a function that opens its archive. */
	archive: () => Promise<PartArchive>;
}

/** The part of a Docker container that accepts a tar archive. */
interface ArchiveTarget {
	putArchive(file: NodeJS.ReadableStream | Buffer, options: { path: string }): Promise<unknown>;
}

const shared = globalThis as typeof globalThis & {
	__devharbourEditorFills?: Map<string, Promise<void>>;
};
const fills = (shared.__devharbourEditorFills ??= new Map());

/** Run one fill of a container or a volume at a time. */
function once(key: string, work: () => Promise<void>): Promise<void> {
	const running = fills.get(key);
	if (running) return running;
	const result = work().finally(() => fills.delete(key));
	fills.set(key, result);
	return result;
}

/** Extract the archive and then the completion marker into `target`. */
async function extract(target: ArchiveTarget, archive: PartArchive, marker: string) {
	await target.putArchive(archive(), { path: EDITOR_ROOT });
	await target.putArchive(emptyEntriesTar([{ name: marker, mode: 0o644 }]), { path: EDITOR_ROOT });
}

/** Copy the part into the file system of one container. */
async function fillContainer(containerId: string, archive: PartArchive, marker: string) {
	const container = docker.getContainer(containerId);
	await container.putArchive(
		emptyEntriesTar([
			{ name: 'opt/', mode: 0o755 },
			{ name: 'opt/devharbour/', mode: 0o755 },
			{ name: 'opt/devharbour/editor/', mode: 0o755 }
		]),
		{ path: '/' }
	);
	await extract(container, archive, marker);
}

/** Fill a runtime volume through a helper container that is created and never started. */
async function fillVolume(volume: string, image: string, archive: PartArchive, marker: string) {
	const helper = await docker.createContainer({
		Image: image,
		Entrypoint: ['true'],
		Cmd: [],
		NetworkDisabled: true,
		Labels: { 'devharbour.editor': 'runtime-helper' },
		HostConfig: { Binds: [`${volume}:${EDITOR_ROOT}`] }
	});
	try {
		await extract(helper, archive, marker);
	} finally {
		await helper.remove({ force: true }).catch(() => {});
	}
}

/**
 * Make the part available in the container and report how. `options` name the user that
 * must be able to read the part. `onStep` receives the text of each step.
 */
export async function providePart(
	containerId: string,
	part: RuntimePart,
	options: ExecOptions,
	onStep: (text: string) => void
): Promise<'mounted' | 'copied'> {
	const { label } = part;
	const title = label[0].toUpperCase() + label.slice(1);
	const marker = `${EDITOR_ROOT}/${part.marker}`;
	const info = await docker.getContainer(containerId).inspect();
	const mount = (info.Mounts ?? []).find((item) => item.Destination === EDITOR_ROOT);
	const present = async () =>
		(await execCapture(containerId, ['sh', '-c', 'test -e "$0"', marker], options)).code === 0;
	if (await present()) {
		onStep(mount ? `${title} found (read-only mount)` : `${title} found (copied earlier)`);
		return mount ? 'mounted' : 'copied';
	}
	if (mount && (mount.Type !== 'volume' || !mount.Name))
		throw new ProvideError(`Another mount occupies ${EDITOR_ROOT} in this container.`);
	onStep(`Download the ${label}`);
	const archive = await part.archive().catch((cause) => {
		console.error(
			`[editor] Download of the ${label} failed:`,
			cause instanceof Error ? cause.message : ''
		);
		throw new ProvideError(`Cannot download the ${label}. Check the network access of DevHarbour.`);
	});
	try {
		if (mount?.Name) {
			onStep(`Copy the ${label} into the runtime volume`);
			await once(`volume:${mount.Name}:${part.marker}`, () =>
				fillVolume(mount.Name as string, info.Image, archive, part.marker)
			);
		} else {
			onStep(`Copy the ${label} into the container`);
			await once(`container:${containerId}:${part.marker}`, () =>
				fillContainer(containerId, archive, part.marker)
			);
		}
	} catch (cause) {
		console.error(
			`[editor] Copy of the ${label} failed:`,
			cause instanceof Error ? cause.message : ''
		);
		throw new ProvideError(
			`Cannot copy the ${label} into this container. Its file system may be read-only or full.`
		);
	}
	if (!(await present())) throw new ProvideError(`The ${label} is incomplete in this container.`);
	onStep(mount ? `${title} ready (read-only mount)` : `${title} copied into the container`);
	return mount ? 'mounted' : 'copied';
}
