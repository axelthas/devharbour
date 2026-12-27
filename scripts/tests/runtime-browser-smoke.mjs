// Smoke-test the baked headless browser against a disposable built DevHarbour server.
// Click only the sign-in password field. Do not enter a password or submit the form.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';

/** Record a page, click a harmless control, and verify the resulting PNG and video. */
async function checkCapture(outputDir) {
	const browser = await chromium.launch({ timeout: 15_000 });
	try {
		const size = { width: 800, height: 600 };
		const context = await browser.newContext({
			viewport: size,
			recordVideo: { dir: outputDir, size }
		});
		const page = await context.newPage();
		page.setDefaultTimeout(10_000);
		const capture = page.video();
		try {
			const response = await page.goto('http://127.0.0.1:3000/login');
			assert.equal(response?.status(), 200);
			assert.equal(await page.title(), 'Sign in | DevHarbour');
			const password = page.getByLabel('Password', { exact: true });
			await password.click();
			assert.equal(await password.evaluate((field) => document.activeElement === field), true);
			const png = await page.screenshot();
			assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
		} finally {
			await context.close();
		}
		assert.ok(capture, 'Playwright did not start recording');
		const videoPath = await capture.path();
		const video = await readFile(videoPath);
		assert.ok(video.length > 0, 'Playwright produced an empty video');
		execFileSync(
			'ffmpeg',
			['-v', 'error', '-xerror', '-i', videoPath, '-map', '0:v:0', '-f', 'null', '-'],
			{
				timeout: 10_000
			}
		);
	} finally {
		await browser.close();
	}
}

/** Run as an unprivileged user and remove all fixture recordings at exit. */
async function main() {
	assert.notEqual(process.getuid(), 0, 'Run the browser smoke check as a non-root user');
	const outputDir = await mkdtemp(`${tmpdir()}/devharbour-browser-`);
	try {
		await checkCapture(outputDir);
		console.log('PASS: non-root Chromium rendered DevHarbour, captured PNG, and recorded video');
	} finally {
		await rm(outputDir, { force: true, recursive: true });
	}
}

await main();
