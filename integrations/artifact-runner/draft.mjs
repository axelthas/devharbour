/** Serve Vite through a private Unix socket, not a container TCP listener. */
import { createServer as httpServer } from 'node:http';
import { createServer as viteServer } from '/app/node_modules/vite/dist/node/index.js';

const server = httpServer();
const vite = await viteServer({
	root: '/app',
	server: {
		middlewareMode: true,
		allowedHosts: process.env.DEVHARBOUR_DRAFT_HOST ? [process.env.DEVHARBOUR_DRAFT_HOST] : [],
		hmr: { server }
	}
});
server.on('request', vite.middlewares);
server.listen(process.env.SOCKET_PATH);

/** Stop Vite and the HTTP listener when the container receives a stop request. */
async function shutdown() {
	server.closeAllConnections();
	server.close();
	await vite.close();
	process.exit(0);
}

process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
