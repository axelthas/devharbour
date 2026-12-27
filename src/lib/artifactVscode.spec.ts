import { describe, expect, it } from 'vitest';
import { artifactVscodeUri } from './artifactVscode';

const runner = 'devharbour-app-sample-draft';

describe('artifact VS Code link', () => {
	it('uses the saved desktop SSH alias instead of the server default', () => {
		expect(artifactVscodeUri(runner, 'configured', 'my-devbox', 'dashboard.example')).toContain(
			'@ssh-remote+my-devbox/app?windowId=_blank'
		);
	});

	it('uses the server default before falling back to a remote browser hostname', () => {
		expect(artifactVscodeUri(runner, 'configured', null, 'dashboard.example')).toContain(
			'@ssh-remote+configured/app?windowId=_blank'
		);
		expect(artifactVscodeUri(runner, '', null, 'dashboard.example')).toContain(
			'@ssh-remote+dashboard.example/app?windowId=_blank'
		);
	});

	it('keeps an intentional blank and a loopback dashboard local', () => {
		expect(artifactVscodeUri(runner, 'configured', '', 'dashboard.example')).not.toContain(
			'@ssh-remote+'
		);
		expect(artifactVscodeUri(runner, '', null, '127.0.0.1')).not.toContain('@ssh-remote+');
	});
});
