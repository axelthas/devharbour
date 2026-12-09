import { describe, expect, it } from 'vitest';
import {
	dashboardFrameAncestors,
	FRAME_ANCESTORS_VARIABLE,
	publishFrameAncestors
} from './frameAncestors';

describe('dashboardFrameAncestors', () => {
	it('uses the configured origin', () => {
		expect(dashboardFrameAncestors({ ORIGIN: 'https://node.tailnet.ts.net' })).toBe(
			'https://node.tailnet.ts.net'
		);
	});

	it('names both loopback hosts with local app viewing', () => {
		expect(dashboardFrameAncestors({ LOCAL_SERVICE_DOCK: '1', PORT: '4321' })).toBe(
			'http://localhost:4321 http://127.0.0.1:4321'
		);
		expect(dashboardFrameAncestors({ LOCAL_SERVICE_DOCK: '1' })).toBe(
			'http://localhost:3000 http://127.0.0.1:3000'
		);
		expect(dashboardFrameAncestors({ LOCAL_SERVICE_DOCK: '1', PORT: '80' })).toBe(
			'http://localhost http://127.0.0.1'
		);
	});

	it('is empty when the deployment does not frame apps', () => {
		expect(dashboardFrameAncestors({})).toBe('');
	});

	it('replaces a value from an env file', () => {
		const env = { [FRAME_ANCESTORS_VARIABLE]: 'https://stale.example', LOCAL_SERVICE_DOCK: '1' };
		publishFrameAncestors(env);
		expect(env[FRAME_ANCESTORS_VARIABLE]).toBe('http://localhost:3000 http://127.0.0.1:3000');
	});
});
