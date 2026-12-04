/** Browser-safe projections of OpenCode v2.4.4 chat responses and events. */
export interface ChatModel {
	id: string;
	providerID: string;
	name: string;
}
export interface ChatSession {
	id: string;
	title?: string;
	model?: { id: string; providerID: string };
	time?: { updated: number };
}
export interface ChatPart {
	type: string;
	text?: string;
	id?: string;
	name?: string;
	state?: {
		status?: string;
		input?: unknown;
		content?: unknown;
		error?: { message?: string };
		metadata?: unknown;
	};
}
export interface ChatMessage {
	id: string;
	type: string;
	text?: string;
	content?: ChatPart[];
	error?: { message?: string };
	outcome?: string;
	time?: { created?: number };
}
export interface ChatPermission {
	id: string;
	sessionID: string;
	action: string;
	resources: string[];
	save?: string[];
	message?: string;
	metadata?: Record<string, unknown>;
}
export interface ChatInbox {
	id: string;
	type: string;
	payload?: { text?: string };
}
export interface ChatSnapshot {
	messages: ChatMessage[];
	permissions: ChatPermission[];
	inbox: ChatInbox[];
	info: ChatSession;
	busy: boolean;
	cursor?: { previous?: string | null; next?: string | null };
}
export interface ChatEvent {
	type: string;
	data?: Record<string, unknown>;
}
