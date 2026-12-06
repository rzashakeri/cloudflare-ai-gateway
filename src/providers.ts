import type { Env, ProviderId } from './types';

// ---------------------------------------------------------------------------
// Providers — API-key only in v1. No OAuth, no MITM, no Ollama.
// Gemini and Groq use their OpenAI-compatible endpoints, so they share the
// OpenAI adapter. Anthropic and Workers AI need a small translation.
// ---------------------------------------------------------------------------

export type ProviderKind = 'openai' | 'anthropic' | 'workers-ai';

export interface ProviderDef {
	id: ProviderId;
	name: string;
	kind: ProviderKind;
	baseUrl: string;
	envVar: keyof Env | null;
	models: string[];
}

export const PROVIDERS: Record<ProviderId, ProviderDef> = {
	openai: {
		id: 'openai',
		name: 'OpenAI',
		kind: 'openai',
		baseUrl: 'https://api.openai.com/v1',
		envVar: 'OPENAI_API_KEY',
		models: ['gpt-5', 'gpt-5-mini', 'gpt-4o', 'gpt-4o-mini'],
	},
	anthropic: {
		id: 'anthropic',
		name: 'Anthropic',
		kind: 'anthropic',
		baseUrl: 'https://api.anthropic.com/v1',
		envVar: 'ANTHROPIC_API_KEY',
		models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'],
	},
	gemini: {
		id: 'gemini',
		name: 'Google Gemini',
		kind: 'openai',
		baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
		envVar: 'GEMINI_API_KEY',
		models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3-pro'],
	},
	openrouter: {
		id: 'openrouter',
		name: 'OpenRouter',
		kind: 'openai',
		baseUrl: 'https://openrouter.ai/api/v1',
		envVar: 'OPENROUTER_API_KEY',
		models: [
			'openai/gpt-4o',
			'anthropic/claude-sonnet-4.5',
			'google/gemini-2.5-flash',
			'meta-llama/llama-3.3-70b-instruct',
		],
	},
	groq: {
		id: 'groq',
		name: 'Groq',
		kind: 'openai',
		baseUrl: 'https://api.groq.com/openai/v1',
		envVar: 'GROQ_API_KEY',
		models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-120b', 'qwen/qwen3-32b'],
	},
	deepseek: {
		id: 'deepseek',
		name: 'DeepSeek',
		kind: 'openai',
		baseUrl: 'https://api.deepseek.com/v1',
		envVar: 'DEEPSEEK_API_KEY',
		models: ['deepseek-chat', 'deepseek-reasoner'],
	},
	'workers-ai': {
		id: 'workers-ai',
		name: 'Cloudflare Workers AI',
		kind: 'workers-ai',
		baseUrl: '',
		envVar: null,
		models: [
			'@cf/meta/llama-3.3-70b-instruct-fp8-fast',
			'@cf/meta/llama-3.1-8b-instruct-fp8',
			'@cf/qwen/qwen3-32b',
		],
	},
};

export const DEFAULT_ORDER: ProviderId[] = [
	'openai',
	'anthropic',
	'gemini',
	'openrouter',
	'groq',
	'deepseek',
	'workers-ai',
];

export function getModels(
	provider: ProviderId,
	configModels?: Partial<Record<ProviderId, string[]>>,
): string[] {
	const override = configModels?.[provider];
	if (override && override.length > 0) return override;
	return PROVIDERS[provider].models;
}

/** Worker secret wins; a key saved from the dashboard (KV) is the fallback. */
export function resolveProviderKey(
	env: Env,
	provider: ProviderId,
	kvKey?: string | null,
): string | null {
	const def = PROVIDERS[provider];
	if (def.envVar) {
		const fromEnv = env[def.envVar];
		if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv;
	}
	if (kvKey && kvKey.length > 0) return kvKey;
	// Workers AI needs no key — it is bound to the Worker's own account.
	if (provider === 'workers-ai') return 'workers-ai';
	return null;
}

export function providerHasKey(env: Env, provider: ProviderId, kvKey?: string | null): boolean {
	return resolveProviderKey(env, provider, kvKey) !== null;
}

// ---------------------------------------------------------------------------
// Model -> provider resolution
// ---------------------------------------------------------------------------

export function resolveProviderForModel(
	model: string | undefined,
	available: ProviderId[],
	configModels?: Partial<Record<ProviderId, string[]>>,
): { provider: ProviderId; model: string } {
	const fallback = available[0];
	if (!model || model === 'auto') {
		const first = fallback;
		return { provider: first, model: getModels(first, configModels)[0] };
	}
	// "provider/model" form, e.g. "openai/gpt-4o". For OpenRouter the full
	// "vendor/model" string is the model name itself, so keep it intact.
	if (model.includes('/')) {
		const prefix = model.split('/')[0] as ProviderId;
		if (prefix in PROVIDERS && (available as string[]).includes(prefix) && prefix !== 'openrouter') {
			return { provider: prefix, model: model.slice(prefix.length + 1) };
		}
		if ((available as string[]).includes('openrouter')) {
			return { provider: 'openrouter', model };
		}
	}
	for (const id of available) {
		if (getModels(id, configModels).includes(model)) return { provider: id, model };
	}
	// Unknown model: pass it through to the first available provider and let
	// the upstream reject it with a clear error instead of guessing.
	return { provider: fallback, model };
}

// ---------------------------------------------------------------------------
// OpenAI -> Anthropic translation (basic messages only, no tools in v1)
// ---------------------------------------------------------------------------

function messageContentToText(content: unknown): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		return content
			.filter((p) => p && typeof p === 'object' && (p as { type?: string }).type === 'text')
			.map((p) => (p as { text?: string }).text ?? '')
			.join('');
	}
	return '';
}

export function openAIToAnthropic(body: Record<string, unknown>): Record<string, unknown> {
	const messages = (body.messages as Array<{ role: string; content: unknown }>) ?? [];
	let system: string | undefined;
	const anthropicMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
	for (const m of messages) {
		const text = messageContentToText(m.content);
		if (m.role === 'system') {
			system = system ? `${system}\n${text}` : text;
		} else if (m.role === 'user' || m.role === 'assistant') {
			anthropicMessages.push({ role: m.role, content: text });
		}
	}
	return {
		model: body.model,
		max_tokens: typeof body.max_tokens === 'number' ? body.max_tokens : 4096,
		system,
		messages: anthropicMessages,
		stream: Boolean(body.stream),
		temperature: body.temperature,
	};
}

export function anthropicToOpenAIResponse(json: Record<string, unknown>, model: string): Record<string, unknown> {
	const content = (json.content as Array<{ text?: string }>) ?? [];
	const text = content.map((c) => c.text ?? '').join('');
	const usage = (json.usage as { input_tokens?: number; output_tokens?: number }) ?? {};
	return {
		id: (json.id as string) ?? `chatcmpl-${Date.now()}`,
		object: 'chat.completion',
		created: Math.floor(Date.now() / 1000),
		model,
		choices: [
			{
				index: 0,
				message: { role: 'assistant', content: text },
				finish_reason: (json.stop_reason as string) ?? 'stop',
			},
		],
		usage: {
			prompt_tokens: usage.input_tokens ?? 0,
			completion_tokens: usage.output_tokens ?? 0,
			total_tokens: (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0),
		},
	};
}

/** Convert an Anthropic SSE stream into OpenAI-compatible SSE chunks. */
export function anthropicStreamToOpenAI(stream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
	const decoder = new TextDecoder();
	const encoder = new TextEncoder();
	const id = `chatcmpl-${Date.now()}`;
	const created = Math.floor(Date.now() / 1000);
	let buffer = '';
	let sentStop = false;

	const send = (controller: TransformStreamDefaultController<Uint8Array>, text: string) => {
		const chunk = {
			id,
			object: 'chat.completion.chunk',
			created,
			model,
			choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
		};
		controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
	};
	const sendStop = (controller: TransformStreamDefaultController<Uint8Array>) => {
		if (sentStop) return;
		sentStop = true;
		const chunk = {
			id,
			object: 'chat.completion.chunk',
			created,
			model,
			choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
		};
		controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
		controller.enqueue(encoder.encode('data: [DONE]\n\n'));
	};

	return stream.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				buffer += decoder.decode(chunk, { stream: true });
				const lines = buffer.split('\n');
				buffer = lines.pop() ?? '';
				for (const line of lines) {
					const trimmed = line.trim();
					if (!trimmed.startsWith('data:')) continue;
					const data = trimmed.slice(5).trim();
					if (!data || data === '[DONE]') continue;
					try {
						const evt = JSON.parse(data) as { type?: string; delta?: { text?: string } };
						if (evt.type === 'content_block_delta' && evt.delta?.text) send(controller, evt.delta.text);
						if (evt.type === 'message_stop') sendStop(controller);
					} catch {
						// Ignore a malformed SSE line; the upstream stream continues.
					}
				}
			},
			flush(controller) {
				sendStop(controller);
			},
		}),
	);
}
