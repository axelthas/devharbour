import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import docker from '../docker';
import { execCapture } from '../editor/exec';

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

	afterEach(async () => {
		if (appId) await (await import('./webapps')).deleteWebApp(appId);
		appId = '';
	}, 60_000);

	afterAll(async () => {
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
		expect(before.internet).toMatchObject({ name: 'devharbour-apps', connected: true });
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
		const { setWebAppInternetNetwork } = await import('./webapps');
		await expect(setWebAppInternetNetwork(appId, false)).rejects.toThrow('Connect another network');
	}, 120_000);

	it('disconnects the managed bridge live and keeps it detached when runners are recreated', async () => {
		const apps = await import('./webapps');
		const created = await call('artifact_create', { kind: 'webapp', name: 'Network toggle probe' });
		appId = String(created.id);
		await apps.connectWebAppNetwork(appId, networkName);
		const published = await apps.startWebApp(appId);
		const draft = (await apps.findWebApp(appId))?.draft;
		expect(draft?.container).toBeTruthy();
		expect(published.running?.id).toBeTruthy();
		const endpoints = async (id: string) =>
			Object.keys((await docker.getContainer(id).inspect()).NetworkSettings.Networks).sort();
		await apps.setWebAppInternetNetwork(appId, false);
		expect((await apps.webAppNetworks(appId)).internet.connected).toBe(false);
		for (const id of [draft!.container, published.running!.id]) {
			expect(await endpoints(id)).toEqual([networkName]);
			const result = await execCapture(
				id,
				[
					'node',
					'-e',
					`
				const socket = require('node:dgram').createSocket('udp4');
				const timeout = setTimeout(() => { socket.close(); process.exitCode = 1; }, 5000);
				socket.on('message', (message) => { clearTimeout(timeout); console.log(String(message)); socket.close(); });
				socket.bind(${PORT}, () => socket.addMembership('${GROUP}'));
			`
				],
				{ timeoutMs: 7000 }
			);
			expect(result).toMatchObject({ code: 0, stdout: expect.stringContaining('polaris-tick') });
		}
		await expect(apps.disconnectWebAppNetwork(appId, networkName)).rejects.toThrow(
			'last other network'
		);
		await apps.pauseWebAppEdit(appId);
		await call('artifact_edit', { id: appId });
		await apps.stopWebApp(appId);
		const restarted = await apps.startWebApp(appId);
		const reopened = (await apps.findWebApp(appId))?.draft;
		expect(reopened!.container).not.toBe(draft!.container);
		expect(restarted.running!.id).not.toBe(published.running!.id);
		for (const id of [reopened!.container, restarted.running!.id])
			expect(await endpoints(id)).toEqual([networkName]);
		await apps.setWebAppInternetNetwork(appId, true);
		expect((await apps.webAppNetworks(appId)).internet.connected).toBe(true);
		for (const id of [reopened!.container, restarted.running!.id])
			expect(await endpoints(id)).toEqual(['devharbour-apps', networkName].sort());
	}, 180_000);

	it('starts both runners offline until the operator reconnects a replaced network', async () => {
		const apps = await import('./webapps');
		const name = `devharbour-test-replaced-${suffix}`;
		const original = await docker.createNetwork({ Name: name, Driver: 'bridge' });
		let replacement: Awaited<ReturnType<typeof docker.createNetwork>> | undefined;
		try {
			const created = await call('artifact_create', {
				kind: 'webapp',
				name: 'Missing network probe'
			});
			appId = String(created.id);
			await apps.connectWebAppNetwork(appId, original.id);
			await apps.setWebAppInternetNetwork(appId, false);
			await apps.pauseWebAppEdit(appId);
			await original.remove();
			replacement = await docker.createNetwork({ Name: name, Driver: 'bridge' });
			const endpoints = async (id: string) =>
				Object.keys((await docker.getContainer(id).inspect()).NetworkSettings.Networks);
			const published = await apps.startWebApp(appId);
			await call('artifact_edit', { id: appId });
			const draft = (await apps.findWebApp(appId))?.draft;
			for (const id of [published.running!.id, draft!.container])
				expect(await endpoints(id)).toEqual(['none']);
			expect(await apps.webAppNetworks(appId)).toMatchObject({
				internet: { connected: false },
				missing: [{ id: original.id, name }],
				attached: [],
				available: expect.arrayContaining([expect.objectContaining({ id: replacement.id, name })])
			});
			await apps.connectWebAppNetwork(appId, replacement.id);
			await apps.disconnectWebAppNetwork(appId, original.id);
			await apps.pauseWebAppEdit(appId);
			await apps.stopWebApp(appId);
			const restarted = await apps.startWebApp(appId);
			await call('artifact_edit', { id: appId });
			const reopened = (await apps.findWebApp(appId))?.draft;
			for (const id of [restarted.running!.id, reopened!.container])
				expect(await endpoints(id)).toEqual([name]);
			expect((await apps.webAppNetworks(appId)).missing).toEqual([]);
		} finally {
			if (appId) await apps.deleteWebApp(appId);
			appId = '';
			await original.remove().catch(() => {});
			await replacement?.remove().catch(() => {});
		}
	}, 180_000);
});
