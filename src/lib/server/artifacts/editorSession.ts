import { randomUUID } from 'node:crypto';

/** The artifact of one Brimi conversation. A web app conversation belongs to one branch. */
export type ArtifactEditor = { id: string; kind: 'page' | 'webapp'; branch?: string };

interface Turn {
	editor: ArtifactEditor;
	session: string;
	grant?: string;
	pageRevision?: string;
	expires: number;
	executions: Set<string>;
}

// The SvelteKit bridge and local MCP listener have separate bundles in one process.
const shared = globalThis as typeof globalThis & { __devharbourArtifactTurns?: Map<string, Turn> };
const turns = (shared.__devharbourArtifactTurns ??= new Map());

/** Read the artifact this Brimi session is bound to by the dashboard. */
export function artifactEditorOf(info: unknown): ArtifactEditor | undefined {
	const editor = (
		info as { metadata?: { devharbour?: { artifactEditor?: ArtifactEditor } } } | undefined
	)?.metadata?.devharbour?.artifactEditor;
	if (
		editor &&
		/^[a-f0-9]{64}$/.test(editor.id) &&
		['page', 'webapp'].includes(editor.kind) &&
		(editor.branch === undefined || /^[a-z0-9][a-z0-9-]{0,39}$/.test(editor.branch))
	)
		return editor;
}

/** Give one turn access to that artifact only, never to commit or publication. */
export function issueArtifactTurn(session: string, editor: ArtifactEditor, grant?: string) {
	for (const [key, value] of turns) if (value.expires <= Date.now()) turns.delete(key);
	if (turns.size >= 128) throw new Error('Too many active artifact requests.');
	const key = randomUUID();
	turns.set(key, {
		editor,
		session,
		grant,
		expires: Date.now() + 30 * 60_000,
		executions: new Set()
	});
	return key;
}

/** Refuse stale editor capabilities. The tool never accepts an artifact ID from the model. */
export function artifactTurn(key: unknown) {
	const value = typeof key === 'string' ? turns.get(key) : undefined;
	if (!value || value.expires <= Date.now())
		throw new Error('This artifact editing request is no longer active.');
	return value;
}

/** Stop this session's scoped calls without affecting another agent's grant. */
export function endArtifactTurns(session: string) {
	const executions = new Set<string>();
	for (const [key, turn] of turns)
		if (turn.session === session) {
			for (const id of turn.executions) executions.add(id);
			turns.delete(key);
		}
	return [...executions];
}
