/** Node tests for the client-safe MCP gateway selection helpers. */
import { describe, expect, it } from 'vitest';
import {
	accessChanged,
	addedRemoteTools,
	matchTools,
	setTools,
	toolCatalog,
	toolChanges,
	type GatewayConnection
} from './mcpGateway';

const saved: GatewayConnection = {
	id: 'fixture',
	enabled: true,
	audiences: ['local'],
	allowed: ['read']
};

describe('MCP gateway tool selection', () => {
	it('lists saved, discovered and draft tools once in name order', () => {
		expect(toolCatalog(['stale'], ['write', 'read'], ['read', 'draft'])).toEqual([
			'draft',
			'read',
			'stale',
			'write'
		]);
		expect(toolCatalog([], undefined, [])).toEqual([]);
	});

	it('filters without case sensitivity and keeps every tool for a blank query', () => {
		const tools = ['getJob', 'listJobs', 'getBuild'];
		expect(matchTools(tools, ' JOB ')).toEqual(['getJob', 'listJobs']);
		expect(matchTools(tools, '  ')).toEqual(tools);
	});

	it('changes only the tools in scope during bulk selection', () => {
		expect(setTools(['c', 'a'], ['a', 'b'], true)).toEqual(['a', 'b', 'c']);
		expect(setTools(['a', 'b', 'c'], ['a', 'b'], false)).toEqual(['c']);
		expect(setTools([], [], true)).toEqual([]);
	});

	it('reports added and removed approvals and access changes', () => {
		expect(toolChanges(['read', 'old'], ['read', 'write'])).toEqual({
			added: ['write'],
			removed: ['old']
		});
		expect(accessChanged(saved, { ...saved, audiences: ['local'] })).toBe(false);
		expect(accessChanged(saved, { ...saved, audiences: ['remote', 'local'] })).toBe(true);
		expect(accessChanged(saved, { ...saved, enabled: false })).toBe(true);
	});

	it('reviews only tools that become newly callable through Remote MCP', () => {
		const remote = { ...saved, audiences: ['local', 'remote'] as GatewayConnection['audiences'] };
		expect(addedRemoteTools(saved, { ...remote, allowed: ['read', 'write'] })).toEqual([
			'read',
			'write'
		]);
		expect(addedRemoteTools(remote, { ...remote, allowed: ['read', 'write'] })).toEqual(['write']);
		expect(addedRemoteTools(remote, { ...remote, enabled: false })).toEqual([]);
	});
});
