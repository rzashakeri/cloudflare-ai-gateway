export interface Env {
	CONFIG: KVNamespace;
	DB: D1Database;
	ROUTER_STATE: DurableObjectNamespace;
	AI: Ai;
	GATEWAY_KEY: string;
	OPENAI_API_KEY?: string;
	ANTHROPIC_API_KEY?: string;
	GEMINI_API_KEY?: string;
	OPENROUTER_API_KEY?: string;
	GROQ_API_KEY?: string;
	DEEPSEEK_API_KEY?: string;
}

export type ProviderId =
	| 'openai'
	| 'anthropic'
	| 'gemini'
	| 'openrouter'
	| 'groq'
	| 'deepseek'
	| 'workers-ai';

export interface GatewayConfig {
	order?: ProviderId[];
	strategy?: 'priority' | 'round-robin';
	enabled?: Partial<Record<ProviderId, boolean>>;
	models?: Partial<Record<ProviderId, string[]>>;
}

export interface ChatCompletionRequest {
	model?: string;
	messages?: Array<{ role: string; content: unknown }>;
	stream?: boolean;
	temperature?: number;
	max_tokens?: number;
	[key: string]: unknown;
}
