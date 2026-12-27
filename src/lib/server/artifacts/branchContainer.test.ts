import type Docker from 'dockerode';
import { describe, expect, it } from 'vitest';
import { verifyBranchContainer } from './runner';

const expected = { artifact: 'app', workspace: 'draft', launch: 'launch', image: 'sha256:image' };

/** Return the expected live Docker inspection, with only fields used by the verifier. */
function branch() {
	return {
		Image: expected.image,
		State: { Running: true },
		Config: {
			User: 'node',
			Env: ['HOME=/home/node'],
			Labels: {
				'devharbour.artifact.id': expected.artifact,
				'devharbour.artifact.role': 'draft',
				'devharbour.artifact.build': expected.workspace,
				'devharbour.artifact.launch': expected.launch
			}
		},
		HostConfig: {
			Privileged: false,
			ReadonlyRootfs: true,
			CapDrop: ['ALL'],
			CapAdd: [] as string[],
			SecurityOpt: ['no-new-privileges:true']
		},
		Mounts: [
			{ Type: 'volume', Name: expected.workspace, Destination: '/app', RW: true },
			{
				Type: 'volume',
				Name: 'devharbour-editor',
				Destination: '/opt/devharbour/editor',
				RW: false
			}
		]
	};
}

/** Exercise the projection of Docker state that is used before the preview starts. */
function verify(info: ReturnType<typeof branch>) {
	verifyBranchContainer(info as unknown as Docker.ContainerInspectInfo, expected);
}

describe('branch devcontainer sandbox', () => {
	it('accepts the exact branch volume and the read-only editor runtime', () => {
		expect(() => verify(branch())).not.toThrow();
	});

	it.each([
		['wrong image', (info: ReturnType<typeof branch>) => (info.Image = 'other')],
		['wrong volume', (info: ReturnType<typeof branch>) => (info.Mounts[0].Name = 'other')],
		['writable runtime', (info: ReturnType<typeof branch>) => (info.Mounts[1].RW = true)],
		[
			'extra capability',
			(info: ReturnType<typeof branch>) => info.HostConfig.CapAdd.push('SYS_ADMIN')
		],
		[
			'forwarded SSH agent',
			(info: ReturnType<typeof branch>) => info.Config.Env.push('SSH_AUTH_SOCK=/s')
		]
	])('rejects %s before running preview code', (_name, change) => {
		const info = branch();
		change(info);
		expect(() => verify(info)).toThrow('managed branch sandbox');
	});
});
