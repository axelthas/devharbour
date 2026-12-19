/**
 * The pinned code-server runtime. DevHarbour downloads one release archive per CPU
 * architecture, verifies its SHA-256 and keeps it in its data volume. Containers get
 * the runtime from that archive: through a read-only volume, or as a copy.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, rename, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const CODE_SERVER_VERSION = '4.149.0';
export type EditorArch = 'amd64' | 'arm64';

/** SHA-256 of the release archives. Update both values together with the version. */
const ARCHIVE_SHA256: Record<EditorArch, string> = {
	amd64: '2a6afc1696d11214b03ac6114e7a46e87d6454efb022f9d5bee4d1fd10e510c1',
	arm64: 'f9b22c68c3a6a4ecacd06ff6ad800f2913af33c6c87dfa5715f0b54fedbc7067'
};

/** Every container sees the runtime below this directory. */
export const EDITOR_ROOT = '/opt/devharbour/editor';
/** Named volume that DevHarbour mounts read-only into the devcontainers that it builds. */
export const EDITOR_VOLUME = 'devharbour-editor';

const shared = globalThis as typeof globalThis & {
	__devharbourEditorArchives?: Map<string, Promise<string>>;
};

/** Map `uname -m` output to a release architecture. */
export function editorArch(machine: string): EditorArch | undefined {
	if (machine === 'x86_64' || machine === 'amd64') return 'amd64';
	if (machine === 'aarch64' || machine === 'arm64') return 'arm64';
	return undefined;
}

/** Top-level directory of the release archive. */
export function runtimeDirectory(arch: EditorArch): string {
	return `code-server-${CODE_SERVER_VERSION}-linux-${arch}`;
}

/** Absolute path of the runtime in a container. */
export function runtimePath(arch: EditorArch): string {
	return `${EDITOR_ROOT}/${runtimeDirectory(arch)}`;
}

/** DevHarbour writes this file after a complete extraction. A partial copy has no marker. */
export function runtimeMarker(arch: EditorArch): string {
	return `${runtimeDirectory(arch)}.complete`;
}

/** Download address of the pinned release. */
function archiveUrl(arch: EditorArch): string {
	const file = `${runtimeDirectory(arch)}.tar.gz`;
	return `https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/${file}`;
}

/** Return the first directory of the list that exists or can be created, and is writable. */
export async function writableDirectory(candidates: (string | undefined)[]): Promise<string> {
	for (const candidate of candidates) {
		if (!candidate) continue;
		try {
			await mkdir(candidate, { recursive: true, mode: 0o700 });
			await access(candidate, constants.W_OK);
			return candidate;
		} catch {
			// Try the next location.
		}
	}
	throw new Error('No writable directory.');
}

/** Use the data volume in production and a temporary directory in development. */
function cacheDirectory(): Promise<string> {
	return writableDirectory([
		process.env.EDITOR_CACHE_DIR,
		'/data/editor',
		join(tmpdir(), 'devharbour-editor')
	]);
}

/** Hash a file without loading it into memory. */
async function sha256(path: string): Promise<string> {
	const hash = createHash('sha256');
	await pipeline(createReadStream(path), hash);
	return hash.digest('hex');
}

/** Download a file to a temporary path, verify it, then publish it by rename. */
async function download(url: string, checksum: string, target: string): Promise<void> {
	const temporary = `${target}.${process.pid}.tmp`;
	try {
		const response = await fetch(url, { redirect: 'follow' });
		if (!response.ok || !response.body) throw new Error('Download failed');
		await pipeline(
			Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
			createWriteStream(temporary, { mode: 0o600 })
		);
		if ((await sha256(temporary)) !== checksum)
			throw new Error('The download has an unexpected checksum.');
		await rename(temporary, target);
	} finally {
		await rm(temporary, { force: true });
	}
}

/**
 * Return the path of a verified download in the cache. `file` is its name there. One
 * download runs per file and per process; a failed attempt can be repeated.
 */
export function verifiedArchive(file: string, url: string, checksum: string): Promise<string> {
	const archives = (shared.__devharbourEditorArchives ??= new Map());
	const existing = archives.get(file);
	if (existing) return existing;
	const result = (async () => {
		const target = join(await cacheDirectory(), file);
		try {
			if ((await sha256(target)) === checksum) return target;
			await rm(target, { force: true });
		} catch {
			// No cached file yet.
		}
		await download(url, checksum, target);
		return target;
	})();
	archives.set(file, result);
	result.catch(() => archives.delete(file));
	return result;
}

/** Return the path of the verified code-server release archive. */
export function runtimeArchive(arch: EditorArch): Promise<string> {
	return verifiedArchive(
		`${runtimeDirectory(arch)}.tar.gz`,
		archiveUrl(arch),
		ARCHIVE_SHA256[arch]
	);
}

/** One 512-byte ustar header. Only the fields that Docker reads are set. */
function tarHeader(
	name: string,
	directory: boolean,
	mode: number,
	owner: number,
	group: number,
	size = 0
): Buffer {
	const header = Buffer.alloc(512);
	const octal = (value: number, length: number) =>
		value.toString(8).padStart(length - 1, '0') + '\0';
	header.write(name, 0, 100, 'utf8');
	header.write(octal(mode, 8), 100, 8, 'ascii');
	header.write(octal(owner, 8), 108, 8, 'ascii');
	header.write(octal(group, 8), 116, 8, 'ascii');
	header.write(octal(size, 12), 124, 12, 'ascii');
	header.write(octal(Math.floor(Date.now() / 1000), 12), 136, 12, 'ascii');
	header.write('        ', 148, 8, 'ascii');
	header.write(directory ? '5' : '0', 156, 1, 'ascii');
	header.write('ustar\0' + '00', 257, 8, 'ascii');
	let sum = 0;
	for (const byte of header) sum += byte;
	header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
	return header;
}

export interface TarEntry {
	/** Relative path. A directory ends with `/`. Names stay below 100 bytes. */
	name: string;
	mode: number;
	owner?: number;
	group?: number;
}

/** Build a small tar archive of directories and empty files for `putArchive`. */
export function emptyEntriesTar(entries: TarEntry[]): Buffer {
	const blocks = entries.map((entry) => {
		if (Buffer.byteLength(entry.name) >= 100 || entry.name.startsWith('/'))
			throw new Error('Invalid archive entry.');
		return tarHeader(
			entry.name,
			entry.name.endsWith('/'),
			entry.mode,
			entry.owner ?? 0,
			entry.group ?? 0
		);
	});
	return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

/** Build a tar archive of one regular file at the destination root, owned by the given IDs. */
export function ownedFileTar(
	name: string,
	content: Buffer,
	mode: number,
	owner: number,
	group: number
): Buffer {
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,98}$/.test(name)) throw new Error('Invalid archive entry.');
	return Buffer.concat([
		tarHeader(name, false, mode, owner, group, content.length),
		content,
		Buffer.alloc((512 - (content.length % 512)) % 512),
		Buffer.alloc(1024)
	]);
}

/** Build a tar archive of one directory that holds one file. Both belong to root. */
export function singleFileTar(
	directory: string,
	name: string,
	content: Buffer,
	mode: number
): Buffer {
	const path = `${directory}/${name}`;
	if (Buffer.byteLength(path) >= 100 || path.startsWith('/'))
		throw new Error('Invalid archive entry.');
	return Buffer.concat([
		tarHeader(`${directory}/`, true, 0o755, 0, 0),
		tarHeader(path, false, mode, 0, 0, content.length),
		content,
		Buffer.alloc((512 - (content.length % 512)) % 512),
		Buffer.alloc(1024)
	]);
}

/** Build an in-memory tar containing only prevalidated regular files at the destination root. */
export function privateFilesTar(files: ReadonlyMap<string, Buffer>, owner: number, group: number) {
	const blocks: Buffer[] = [];
	for (const [name, content] of files) {
		if (!/^[a-z][a-z0-9_]{0,63}$/.test(name)) throw new Error('Invalid private file name.');
		blocks.push(
			tarHeader(name, false, 0o400, owner, group, content.length),
			content,
			Buffer.alloc((512 - (content.length % 512)) % 512)
		);
	}
	return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
