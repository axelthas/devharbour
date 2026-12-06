/**
 * The pinned VS Code CLI. DevHarbour downloads one release archive per CPU architecture
 * from the Microsoft download service, verifies its SHA-256, and puts the `code` program
 * into the editor runtime of a container. The CLI is the static Linux build, so it runs on
 * glibc and musl images.
 */
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { RuntimePart } from '../editor/provide.js';
import { EDITOR_ROOT, singleFileTar, verifiedArchive, type EditorArch } from '../editor/runtime.js';

export const VSCODE_CLI_VERSION = '1.149.0';
/** Commit of the release. The download address contains it. */
const VSCODE_CLI_COMMIT = 'fd90a6deb021003d28f232fd2199a70348aa3d28';

/** Platform name and SHA-256 of each archive. Update all values together with the version. */
const RELEASE: Record<EditorArch, { platform: string; sha256: string }> = {
	amd64: {
		platform: 'x64',
		sha256: 'd342509f67386acc0a02877f382ea780f43934cb2510dd72cdea09512562f04a'
	},
	arm64: {
		platform: 'arm64',
		sha256: 'e8ef83b03dd5384ad3e4ad04026dc53c72e59afa5533b817028b3541da94179f'
	}
};

/** Directory of the CLI below the editor root. */
export function cliDirectory(arch: EditorArch): string {
	return `vscode-cli-${VSCODE_CLI_VERSION}-${RELEASE[arch].platform}`;
}

/** Absolute path of the `code` program in a container. */
export function cliPath(arch: EditorArch): string {
	return `${EDITOR_ROOT}/${cliDirectory(arch)}/code`;
}

/** Download address of the pinned release. */
function archiveUrl(arch: EditorArch): string {
	const file = `vscode_cli_alpine_${RELEASE[arch].platform}_cli.tar.gz`;
	return `https://vscode.download.prss.microsoft.com/dbazure/download/stable/${VSCODE_CLI_COMMIT}/${file}`;
}

/**
 * Read the `code` program from the release archive. The archive holds that one file. The
 * owner in the archive is a build account, so the caller packs the program again.
 */
export async function codeProgram(archive: Buffer): Promise<Buffer> {
	const tar = await promisify(gunzip)(archive);
	const text = (start: number, end: number) =>
		tar.subarray(start, end).toString('ascii').split(String.fromCharCode(0))[0];
	const size = parseInt(text(124, 136).trim(), 8);
	const type = text(156, 157);
	if (text(0, 100) !== 'code' || (type !== '0' && type !== '') || !(size > 0))
		throw new Error('The VS Code CLI archive has an unexpected layout.');
	const program = tar.subarray(512, 512 + size);
	if (program.length !== size) throw new Error('The VS Code CLI archive is incomplete.');
	return program;
}

/** The CLI as a part of the editor runtime: one root-owned directory with the program. */
export function cliPart(arch: EditorArch): RuntimePart {
	const directory = cliDirectory(arch);
	return {
		label: 'VS Code CLI',
		marker: `${directory}.complete`,
		archive: async () => {
			const path = await verifiedArchive(
				`${directory}.tar.gz`,
				archiveUrl(arch),
				RELEASE[arch].sha256
			);
			const tar = singleFileTar(directory, 'code', await codeProgram(await readFile(path)), 0o755);
			return () => tar;
		}
	};
}
