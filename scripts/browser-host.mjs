/**
 * Run one Playwright Chromium server for a DevHarbour browser grant. The dashboard starts this
 * process as an unprivileged user with a private HOME and no dashboard secrets. It prints the
 * loopback WebSocket endpoint once, then stops the browser when stdin closes or on SIGTERM.
 */
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';

/** Close the browser server once and exit, whichever stop signal arrives first. */
function stopper(server) {
	let stopping = false;
	return async () => {
		if (stopping) return;
		stopping = true;
		await server.close().catch(() => {});
		process.exit(0);
	};
}

/** Start Chromium on loopback with an unguessable path and report only the endpoint. */
async function main() {
	const server = await chromium.launchServer({
		headless: true,
		host: '127.0.0.1',
		port: 0,
		wsPath: `/${randomBytes(24).toString('hex')}`,
		handleSIGINT: false,
		handleSIGTERM: false,
		handleSIGHUP: false,
		// Keep Chromium from contacting Google services in the background.
		args: ['--no-pings', '--disable-sync', '--disable-domain-reliability']
	});
	const stop = stopper(server);
	process.stdout.write(`${JSON.stringify({ wsEndpoint: server.wsEndpoint() })}\n`);
	// The dashboard holds stdin open; its exit or close ends this browser.
	process.stdin.on('end', stop);
	process.stdin.on('close', stop);
	process.stdin.resume();
	process.on('SIGTERM', stop);
}

main().catch((cause) => {
	process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
	process.exit(1);
});
