/** Redacted gateway Settings views. No URLs, credentials or upstream diagnostics. */
export interface GatewayConnection {
	id: string;
	enabled: boolean;
	audiences: ('local' | 'remote')[];
	allowed: string[];
}

export interface GatewayProbe {
	tools: string[];
}
