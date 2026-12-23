/**
 * Run one Playwright Chromium server for a DevHarbour browser grant. The dashboard starts this
 * process as an unprivileged user with a private HOME and no dashboard secrets. It prints the
 * loopback WebSocket endpoint once, then stops the browser when stdin closes or on SIGTERM.
 * DEVHARBOUR_BROWSER_HOST_RULES names the only hosts that Chromium may resolve.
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

/** Read the host rules of the dashboard; refuse to start a browser without valid rules. */
function hostRules() {
	const rules = process.env.DEVHARBOUR_BROWSER_HOST_RULES ?? '';
	if (!/^MAP \* ~NOTFOUND(, EXCLUDE [A-Za-z0-9.*:[\]-]+)+$/.test(rules))
		throw new Error('DEVHARBOUR_BROWSER_HOST_RULES is missing or invalid');
	return rules;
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
		args: [
			'--no-pings',
			'--disable-sync',
			'--disable-domain-reliability',
			`--host-resolver-rules=${hostRules()}`
		]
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
