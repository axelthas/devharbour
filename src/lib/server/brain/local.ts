/** A private MCP listener for the dashboard-owned OpenCode server. */
import { randomBytes } from 'node:crypto';
import { createBrainServer } from './gateway.js';

/** The credential belongs to this process only and is never shared with the external listener. */
export async function startLocalAiMcp(registerGateway: boolean) {
	const token = randomBytes(32).toString('base64url');
	const server = createBrainServer({ token, port: 0 }, undefined, registerGateway, true);
	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolve);
		});
		const address = server.address();
		if (!address || typeof address === 'string')
			throw new Error('Cannot bind the local MCP listener');
		return {
			url: `http://127.0.0.1:${address.port}/mcp`,
			token,
			async close() {
				server.closeAllConnections();
				await new Promise<void>((resolve) => server.close(() => resolve()));
			}
		};
	} catch (cause) {
		server.close();
		throw cause;
	}
}
