import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import docker from '../docker';

const image = process.env.DEVHARBOUR_ARTIFACT_TEST_IMAGE;
const GROUP = '239.255.42.99';
const PORT = 41234;
// The sibling serves HTTP and sends one multicast datagram every 200 ms on its only network.
const SIBLING = `const http=require('node:http');http.createServer((q,s)=>s.end('sibling')).listen(8080);const d=require('node:dgram').createSocket('udp4');setInterval(()=>d.send('polaris-tick',${PORT},'${GROUP}'),200);`;

describe.skipIf(!image)('web app networks', () => {
	let root = '';
	let call: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
	const suffix = randomUUID().slice(0, 8);
	const networkName = `devharbour-test-net-${suffix}`;
	const siblingName = `devharbour-test-sibling-${suffix}`;
	let appId = '';

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'devharbour-networks-'));
		process.env.DASHBOARD_ARTIFACT_ROOT = root;
		process.env.DEVHARBOUR_APP_RUNNER_IMAGE = image;
		process.env.DEVHARBOUR_APP_TEMPLATE = resolve('integrations/artifact-runner/template');
		await docker.createNetwork({ Name: networkName, Driver: 'bridge' });
		const sibling = await docker.createContainer({
			name: siblingName,
			Image: image,
			User: 'node',
			Entrypoint: ['node', '-e', SIBLING],
			HostConfig: { NetworkMode: networkName }
		});
		await sibling.start();
		const { handleArtifactMcp } = await import('./agentTools');
		call = async (name, args) => {
			const response = await handleArtifactMcp({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name, arguments: args }
			});
			const result = response?.result as {
				isError?: boolean;
				structuredContent?: Record<string, unknown>;
				content?: { text: string }[];
			};
			if (result?.isError) throw new Error(result.content?.[0]?.text ?? 'tool failed');
			return result?.structuredContent ?? JSON.parse(result?.content?.[0]?.text ?? '{}');
		};
	}, 60_000);

	afterAll(async () => {
		if (appId) await (await import('./webapps')).deleteWebApp(appId).catch(() => {});
		await docker
			.getContainer(siblingName)
			.remove({ force: true })
			.catch(() => {});
		await docker
			.getNetwork(networkName)
			.remove()
			.catch(() => {});
		await rm(root, { recursive: true, force: true });
	}, 60_000);

	it('reaches the internet and a connected sibling by name, receives multicast, and disconnects', async () => {
		const created = await call('artifact_create', { kind: 'webapp', name: 'Network probe' });
		appId = String(created.id);
		const target = String(created.target_id);
		const before = await call('artifact_networks', { id: appId });
		expect((before.internet as { name: string }).name).toBe('devharbour-apps');
		const connected = await call('artifact_connect_network', { id: appId, network: networkName });
		const attached = connected.attached as { name: string; subnets: string[] }[];
		expect(attached.map(({ name }) => name)).toEqual([networkName]);
		const cidr = attached[0].subnets[0];
		const probe = [
			"const dns=require('node:dns').promises;",
			'(async()=>{',
			"await dns.lookup('registry.npmjs.org');console.log('internet ok');",
			`const r=await fetch('http://${siblingName}:8080');console.log('sibling', await r.text());`,
			"const m=await import('/app/src/lib/server/multicast.ts');",
			`await new Promise((ok,no)=>{const t=setTimeout(()=>no(new Error('no multicast')),5000);const s=m.joinMulticast({group:'${GROUP}',port:${PORT},cidr:'${cidr}',onMessage:(d)=>{clearTimeout(t);console.log('multicast',String(d));s.close();ok()}})});`,
			'})().catch((e)=>{console.error(e.message);process.exit(1)});'
		].join('');
		const result = await call('execute', {
			target_id: target,
			// Pass the probe over stdin so the shell never interprets its JavaScript.
			command: `printf '%s' '${Buffer.from(probe).toString('base64')}' | base64 -d | node --input-type=commonjs`,
			goal: 'Check internet, sibling HTTP and multicast from the draft.',
			wait_seconds: 30
		});
		expect(String(result.output), JSON.stringify(result)).toContain('internet ok');
		expect(String(result.output)).toContain('sibling sibling');
		expect(String(result.output)).toContain('multicast polaris-tick');
		const after = await call('artifact_disconnect_network', { id: appId, network: networkName });
		expect(after.attached).toEqual([]);
		const draft = (await (await import('./webapps')).findWebApp(appId))?.draft;
		const info = await docker.getContainer(String(draft?.container)).inspect();
		expect(Object.keys(info.NetworkSettings.Networks)).toEqual(['devharbour-apps']);
	}, 120_000);
});
