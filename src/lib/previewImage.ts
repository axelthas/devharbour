/**
 * Client-side card image helpers. They crop an image to 16:10 and encode it as a PNG that stays
 * below the dashboard request limit, so uploads and screen captures always fit.
 */
const LIMIT = 480 * 1024;
const SIZES = [
	[1280, 800],
	[1024, 640],
	[800, 500],
	[640, 400]
];

interface Crop {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Crop to 16:10 (centered across, top-aligned down) and encode the smallest PNG under the limit. */
export async function previewPng(
	source: CanvasImageSource,
	width: number,
	height: number,
	crop?: Crop
) {
	const box = crop ?? { x: 0, y: 0, w: width, h: height };
	const { y } = box;
	let { x, w, h } = box;
	if (w / h > 1.6) {
		x += (w - h * 1.6) / 2;
		w = h * 1.6;
	} else h = w / 1.6;
	for (const [tw, th] of SIZES) {
		const canvas = document.createElement('canvas');
		canvas.width = tw;
		canvas.height = th;
		const context = canvas.getContext('2d');
		if (!context) break;
		context.drawImage(source, x, y, w, h, 0, 0, tw, th);
		const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
		if (blob && blob.size <= LIMIT) return blob;
	}
	throw new Error('The image is too detailed to store. Try a simpler image.');
}

/** Convert a PNG, JPEG, WebP or other browser-readable image file. */
export async function fileToPreview(file: File) {
	const bitmap = await createImageBitmap(file).catch(() => {
		throw new Error('The browser cannot read this image file.');
	});
	try {
		return await previewPng(bitmap, bitmap.width, bitmap.height);
	} finally {
		bitmap.close();
	}
}

/** Capture this browser tab once and crop it to one element, such as the embedded running app. */
export async function captureElement(element: Element) {
	if (!navigator.mediaDevices?.getDisplayMedia) {
		throw new Error(
			'This browser cannot capture the screen here. Open DevHarbour over HTTPS, or upload an image.'
		);
	}
	const options = {
		video: { displaySurface: 'browser' },
		audio: false,
		preferCurrentTab: true,
		selfBrowserSurface: 'include'
	};
	const stream = await navigator.mediaDevices.getDisplayMedia(options as DisplayMediaStreamOptions);
	try {
		const video = document.createElement('video');
		video.muted = true;
		video.srcObject = stream;
		await video.play();
		// Give the capture a moment to show the tab without the browser's sharing prompt.
		await new Promise((done) => setTimeout(done, 400));
		const rect = element.getBoundingClientRect();
		const scaleX = video.videoWidth / window.innerWidth;
		const scaleY = video.videoHeight / window.innerHeight;
		const crop = {
			x: rect.left * scaleX,
			y: rect.top * scaleY,
			w: rect.width * scaleX,
			h: rect.height * scaleY
		};
		return await previewPng(video, video.videoWidth, video.videoHeight, crop);
	} finally {
		for (const track of stream.getTracks()) track.stop();
	}
}
