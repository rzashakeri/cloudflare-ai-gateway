import {
	DEFAULT_ORDER,
	PROVIDERS,
	anthropicStreamToOpenAI,
	anthropicToOpenAIResponse,
	getModels,
	openAIToAnthropic,
	providerHasKey,
	resolveProviderForModel,
	resolveProviderKey,
} from './providers';
import type { ChatCompletionRequest, Env, GatewayConfig, ProviderId } from './types';

// ---------------------------------------------------------------------------
// Config (KV) + usage logging (D1, best-effort) + round-robin (Durable Object)
// The Worker itself is stateless: counters live in the Durable Object, not
// in module memory.
// ---------------------------------------------------------------------------

export const DEFAULT_CONFIG: Required<GatewayConfig> = {
	order: DEFAULT_ORDER,
	strategy: 'priority',
	enabled: {},
	models: {},
};

export async function loadConfig(env: Env): Promise<Required<GatewayConfig>> {
	try {
		const raw = await env.CONFIG.get('config');
		if (!raw) return DEFAULT_CONFIG;
		const parsed = JSON.parse(raw) as GatewayConfig;
		return {
			order: parsed.order?.filter((p) => p in PROVIDERS) ?? DEFAULT_ORDER,
			strategy: parsed.strategy === 'round-robin' ? 'round-robin' : 'priority',
			enabled: parsed.enabled ?? {},
			models: parsed.models ?? {},
		};
	} catch {
		return DEFAULT_CONFIG;
	}
}

export async function loadKvKey(env: Env, provider: ProviderId): Promise<string | null> {
	try {
		return await env.CONFIG.get(`key:${provider}`);
	} catch {
		return null;
	}
}

async function loadAllKvKeys(env: Env): Promise<Partial<Record<ProviderId, string>>> {
	const out: Partial<Record<ProviderId, string>> = {};
	for (const id of Object.keys(PROVIDERS) as ProviderId[]) {
		const k = await loadKvKey(env, id);
		if (k) out[id] = k;
	}
	return out;
}

export async function availableProviders(
	env: Env,
	config: Required<GatewayConfig>,
): Promise<ProviderId[]> {
	const kvKeys = await loadAllKvKeys(env);
	return config.order.filter((id) => {
		if (config.enabled[id] === false) return false;
		return providerHasKey(env, id, kvKeys[id] ?? null);
	});
}

async function getRoundRobinStart(env: Env, count: number): Promise<number> {
	try {
		const id = env.ROUTER_STATE.idFromName('router');
		const stub = env.ROUTER_STATE.get(id);
		const res = await stub.fetch(new Request(`https://internal/next?n=${count}`));
		const json = (await res.json()) as { counter?: number };
		return typeof json.counter === 'number' ? json.counter : 0;
	} catch {
		return 0;
	}
}

export interface UsageEntry {
	provider: string;
	model: string;
	status: number;
	latencyMs?: number;
	tokensIn?: number;
	tokensOut?: number;
	error?: string;
}

export function logUsage(env: Env, entry: UsageEntry): void {
	// Fire-and-forget via the caller's ctx.waitUntil. Never throws.
	try {
		const p = env.DB.prepare(
			'INSERT INTO usage_logs (created_at, provider, model, status, latency_ms, tokens_in, tokens_out, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
		)
			.bind(
				new Date().toISOString(),
				entry.provider,
				entry.model,
				entry.status,
				entry.latencyMs ?? null,
				entry.tokensIn ?? null,
				entry.tokensOut ?? null,
				entry.error ?? null,
			)
			.run();
		void p.catch(() => undefined);
	} catch {
		// D1 missing or table not migrated yet — usage is best-effort.
	}
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', ...headers },
	});
}

function openAIError(message: string, code: string, status: number): Response {
	return jsonResponse({ error: { message, type: code, code } }, status);
}

// ---------------------------------------------------------------------------
// Upstream calls
// ---------------------------------------------------------------------------

async function callOpenAICompatible(
	provider: ProviderId,
	key: string,
	body: ChatCompletionRequest,
	model: string,
): Promise<Response> {
	const def = PROVIDERS[provider];
	const headers: Record<string, string> = {
		'content-type': 'application/json',
		authorization: `Bearer ${key}`,
	};
	if (provider === 'openrouter') {
		headers['HTTP-Referer'] = 'https://github.com/rzashakeri/cloudflare-ai-gateway';
		headers['X-Title'] = 'Cloudflare AI Gateway';
	}
	const upstreamBody = { ...body, model };
	return fetch(`${def.baseUrl}/chat/completions`, {
		method: 'POST',
		headers,
		body: JSON.stringify(upstreamBody),
	});
}

async function callAnthropic(
	key: string,
	body: ChatCompletionRequest,
	model: string,
): Promise<Response> {
	const anthropicBody = openAIToAnthropic({ ...body, model });
	const res = await fetch('https://api.anthropic.com/v1/messages', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-api-key': key,
			'anthropic-version': '2023-06-01',
		},
		body: JSON.stringify(anthropicBody),
	});
	if (!res.ok || !res.body) return res;
	if (body.stream) {
		return new Response(anthropicStreamToOpenAI(res.body, model), {
			status: res.status,
			headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' },
		});
	}
	const json = (await res.json()) as Record<string, unknown>;
	return jsonResponse(anthropicToOpenAIResponse(json, model), res.status);
}

async function callWorkersAI(
	env: Env,
	body: ChatCompletionRequest,
	model: string,
): Promise<Response> {
	const messages = (body.messages ?? []).map((m) => ({
		role: m.role as 'user' | 'assistant' | 'system',
		content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
	}));
	const started = Date.now();
	// Workers AI streaming returns a raw token stream, not OpenAI SSE.
	// For a streaming request we do one non-streaming call and re-emit it
	// as a single OpenAI SSE chunk, so clients still get valid SSE.
	const result = (await (env.AI as unknown as {
		run: (model: string, input: Record<string, unknown>) => Promise<{ response?: string } | string>;
	}).run(model, {
		messages,
		max_tokens: typeof body.max_tokens === 'number' ? body.max_tokens : 1024,
		temperature: body.temperature,
	})) as { response?: string } | string;
	const text = typeof result === 'string' ? result : (result.response ?? '');
	const created = Math.floor(Date.now() / 1000);
	if (body.stream) {
		const id = `chatcmpl-${Date.now()}`;
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				const chunk = {
					id,
					object: 'chat.completion.chunk',
					created,
					model,
					choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
				};
				controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
				const stop = {
					id,
					object: 'chat.completion.chunk',
					created,
					model,
					choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
				};
				controller.enqueue(encoder.encode(`data: ${JSON.stringify(stop)}\n\n`));
				controller.enqueue(encoder.encode('data: [DONE]\n\n'));
				controller.close();
			},
		});
		return new Response(stream, {
			headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' },
		});
	}
	void started;
	return jsonResponse({
		id: `chatcmpl-${Date.now()}`,
		object: 'chat.completion',
		created,
		model,
		choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
		usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
	});
}

// ---------------------------------------------------------------------------
// Main routing entry point
// ---------------------------------------------------------------------------

export async function routeChatCompletion(
	env: Env,
	ctx: ExecutionContext,
	body: ChatCompletionRequest,
): Promise<Response> {
	const config = await loadConfig(env);
	const available = await availableProviders(env, config);
	if (available.length === 0) {
		return openAIError(
			'No provider is configured. Set at least one provider API key with `wrangler secret put <PROVIDER>_API_KEY` or from the dashboard, then retry.',
			'provider_not_configured',
			503,
		);
	}

	const { provider: preferred, model } = resolveProviderForModel(body.model, available, config.models);

	// Order: preferred provider first, then the configured order.
	let ordered = [preferred, ...available.filter((p) => p !== preferred)];
	if (config.strategy === 'round-robin' && available.length > 1) {
		const start = await getRoundRobinStart(env, available.length);
		const rotated = [...available.slice(start % available.length), ...available.slice(0, start % available.length)];
		// Preferred provider still goes first if the client asked for its model.
		ordered = body.model && body.model !== 'auto' ? [preferred, ...rotated.filter((p) => p !== preferred)] : rotated;
	}

	const kvKeys = await loadAllKvKeys(env);
	const attempts: Array<{ provider: string; status?: number; error?: string }> = [];

	for (const providerId of ordered) {
		const key = resolveProviderKey(env, providerId, kvKeys[providerId] ?? null);
		if (!key) continue;
		const started = Date.now();
		const modelForProvider =
			providerId === preferred ? model : getModels(providerId, config.models)[0];
		try {
			let res: Response;
			if (PROVIDERS[providerId].kind === 'anthropic') {
				res = await callAnthropic(key, body, modelForProvider);
			} else if (PROVIDERS[providerId].kind === 'workers-ai') {
				res = await callWorkersAI(env, body, modelForProvider);
			} else {
				res = await callOpenAICompatible(providerId, key, body, modelForProvider);
			}

			// Fall back only on rate limits, server errors, and transport errors.
			// Other 4xx errors (bad request, bad key) are returned as-is so the
			// client sees the real problem instead of a misleading fallback.
			if (res.status === 429 || res.status >= 500) {
				attempts.push({ provider: providerId, status: res.status });
				ctx.waitUntil(
					(async () => {
						logUsage(env, { provider: providerId, model: modelForProvider, status: res.status, latencyMs: Date.now() - started });
					})(),
				);
				continue;
			}

			// Success (or a client error worth surfacing): log usage without
			// blocking the response. For non-streaming JSON, record tokens.
			ctx.waitUntil(
				(async () => {
					let tokensIn: number | undefined;
					let tokensOut: number | undefined;
					if (!body.stream && res.headers.get('content-type')?.includes('application/json')) {
						try {
							const clone = res.clone();
							const j = (await clone.json()) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
							tokensIn = j.usage?.prompt_tokens;
							tokensOut = j.usage?.completion_tokens;
						} catch {
							// Streaming or non-JSON body — tokens stay unknown.
						}
					}
					logUsage(env, {
						provider: providerId,
						model: modelForProvider,
						status: res.status,
						latencyMs: Date.now() - started,
						tokensIn,
						tokensOut,
					});
				})(),
			);
			return res;
		} catch (err) {
			attempts.push({ provider: providerId, error: err instanceof Error ? err.message : 'fetch failed' });
			continue;
		}
	}

	return jsonResponse(
		{
			error: {
				message: 'All providers failed. See attempts for the per-provider status.',
				type: 'all_providers_failed',
				code: 'all_providers_failed',
				attempts,
			},
		},
		502,
	);
}
