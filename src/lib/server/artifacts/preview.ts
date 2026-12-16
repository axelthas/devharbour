import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Preview images are passive PNG files. SVG and external URLs are not accepted. */
export const PREVIEW_LIMIT = 2 * 1024 * 1024;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Check the PNG header and dimensions before serving an untrusted repository file. */
export function validPreview(buffer: Buffer): boolean {
	if (buffer.length < 33 || buffer.length > PREVIEW_LIMIT || !buffer.subarray(0, 8).equals(PNG))
		return false;
	if (buffer.toString('ascii', 12, 16) !== 'IHDR') return false;
	const width = buffer.readUInt32BE(16);
	const height = buffer.readUInt32BE(20);
	return width > 0 && height > 0 && width <= 4096 && height <= 4096;
}

/** Default image for repositories created before previews existed. */
export async function defaultPreview() {
	const root = process.env.DEVHARBOUR_APP_TEMPLATE ?? '/opt/devharbour/artifact-template';
	return readFile(join(root, 'preview.png'));
}
