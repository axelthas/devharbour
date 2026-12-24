import { crc32, deflateSync } from 'node:zlib';
import { validPreview } from './preview.js';

export const APP_ICON_SIZE = 180;
export const APP_ICON_LIMIT = 256 * 1024;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
// Each hexadecimal digit represents one row of a 4-by-5 pixel letter.
const GLYPHS = [
	'69f99',
	'e9e9e',
	'78887',
	'e999e',
	'f8e8f',
	'f8e88',
	'78b97',
	'99f99',
	'f666f',
	'31196',
	'9aca9',
	'8888f',
	'9ff99',
	'9db99',
	'69996',
	'e9e88',
	'699b7',
	'e9ea9',
	'7861e',
	'f6666',
	'99996',
	'999a4',
	'99ff9',
	'99699',
	'99666',
	'f124f'
];
const COLORS = [0x214765, 0x423473, 0x19564e, 0x673852, 0x693e26, 0x354968];

/** Require a bounded square PNG with the same dimensions advertised to iOS. */
export function validAppIcon(image: Buffer) {
	return (
		image.length <= APP_ICON_LIMIT &&
		validPreview(image) &&
		image.readUInt32BE(16) === APP_ICON_SIZE &&
		image.readUInt32BE(20) === APP_ICON_SIZE
	);
}

/** Encode one PNG chunk with its length and checksum. */
function chunk(type: string, data: Buffer) {
	const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
	const length = Buffer.alloc(4);
	const checksum = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	checksum.writeUInt32BE(crc32(body));
	return Buffer.concat([length, body, checksum]);
}

/** Generate an opaque initials tile without browser or font dependencies. */
export function fallbackAppIcon(id: string, name: string) {
	const words = name
		.normalize('NFKD')
		.toUpperCase()
		.replace(/\p{M}/gu, '')
		.match(/[A-Z]+/g) ?? ['A'];
	const initials = words.slice(0, 2).map((word) => word.charCodeAt(0) - 65);
	const color = COLORS[parseInt(id.slice(0, 8), 16) % COLORS.length];
	const stride = 1 + APP_ICON_SIZE * 3;
	const pixels = Buffer.alloc(APP_ICON_SIZE * stride);
	for (let y = 0; y < APP_ICON_SIZE; y++) {
		for (let x = 0; x < APP_ICON_SIZE; x++) {
			pixels.writeUIntBE(color, y * stride + 1 + x * 3, 3);
		}
	}
	const scale = 12;
	const left = (APP_ICON_SIZE - (initials.length * 5 - 1) * scale) / 2;
	const top = (APP_ICON_SIZE - 5 * scale) / 2;
	for (const [index, glyph] of initials.entries()) {
		for (const [row, mask] of [...GLYPHS[glyph]].entries()) {
			for (let column = 0; column < 4; column++) {
				if (!(parseInt(mask, 16) & (8 >> column))) continue;
				const x = left + (index * 5 + column) * scale;
				for (let y = top + row * scale; y < top + (row + 1) * scale; y++) {
					pixels.fill(255, y * stride + 1 + x * 3, y * stride + 1 + (x + scale) * 3);
				}
			}
		}
	}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(APP_ICON_SIZE, 0);
	header.writeUInt32BE(APP_ICON_SIZE, 4);
	header[8] = 8;
	header[9] = 2;
	return Buffer.concat([
		PNG,
		chunk('IHDR', header),
		chunk('IDAT', deflateSync(pixels)),
		chunk('IEND', Buffer.alloc(0))
	]);
}
