import { dashboardHtml } from './dashboard';
import { PROVIDERS, getModels } from './providers';
import { availableProviders, loadConfig, loadKvKey, logUsage, routeChatCompletion } from './router';
import type { Env, GatewayConfig, ProviderId } from './types';

// ---------------------------------------------------------------------------
// Durable Object: the only stateful piece. Workers are stateless, so the
// round-robin counter lives here (persisted in DO storage, not memory).
// ---------------------------------------------------------------------------

export class RouterState implements DurableObject {
	private state: DurableObjectState;
	private env: Env;

	constructor(state: DurableObjectState, env: Env) {
		this.state = state;
		this.env = env;
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === '/next') {
			const n = Number(url.searchParams.get('n') || '1') || 1;
			const stored = (await this.state.storage.get<number>('counter')) ?? 0;
			const start = stored;
			await this.state.storage.put('counter', (stored + 1) % 1_000_000);
			void n;
			void this.env;
			return Response.json({ counter: start });
		}
		if (url.pathname === '/reset' && request.method === 'POST') {
			await this.state.storage.put('counter', 0);
			return Response.json({ counter: 0 });
		}
		return new Response('Not found', { status: 404 });
	}
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});
}

function error(message: string, status: number, code = 'error'): Response {
	return json({ error: { message, type: code, code } }, status);
}

/** Returns null when auth passes, otherwise the error Response to return. */
function checkAuth(request: Request, env: Env): Response | null {
	if (!env.GATEWAY_KEY) {
		return error(
			'GATEWAY_KEY is not configured on this Worker. Set it with `wrangler secret put GATEWAY_KEY` or in the Cloudflare dashboard, then redeploy.',
			503,
			'gateway_key_not_configured',
		);
	}
	const auth = request.headers.get('authorization') ?? '';
	if (auth !== `Bearer ${env.GATEWAY_KEY}`) {
		return error('Unauthorized. Send `Authorization: Bearer <GATEWAY_KEY>`.', 401, 'unauthorized');
	}
	return null;
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
	try {
		return (await request.json()) as Record<string, unknown>;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// Worker entry point — one Worker serves the API and the dashboard.
// ---------------------------------------------------------------------------

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname;

		if (request.method === 'GET' && path === '/') {
			return new Response(dashboardHtml(), { headers: { 'content-type': 'text/html; charset=utf-8' } });
		}

		if (request.method === 'GET' && path === '/health') {
			return json({ status: 'ok', version: '0.1.0', time: new Date().toISOString() });
		}

		// --- OpenAI-compatible API (auth required) -------------------------
		if (path === '/v1/models' && request.method === 'GET') {
			const authErr = checkAuth(request, env);
			if (authErr) return authErr;
			const config = await loadConfig(env);
			const available = await availableProviders(env, config);
			const data = available.flatMap((id) =>
				getModels(id, config.models).map((model) => ({
					id: model,
					object: 'model',
					created: 0,
					owned_by: id,
				})),
			);
			return json({ object: 'list', data });
		}

		if (path === '/v1/chat/completions' && request.method === 'POST') {
			const authErr = checkAuth(request, env);
			if (authErr) return authErr;
			const body = await readJson(request);
			if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
				return error('Request body must be JSON with a non-empty `messages` array.', 400, 'invalid_request');
			}
			return routeChatCompletion(env, ctx, {
				model: typeof body.model === 'string' ? body.model : 'auto',
				messages: body.messages as Array<{ role: string; content: unknown }>,
				stream: body.stream === true,
				temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
				max_tokens: typeof body.max_tokens === 'number' ? body.max_tokens : undefined,
			});
		}

		// --- Minimal Anthropic-compatible API (auth required) ---------------
		// Translates /v1/messages -> the OpenAI path and back. Streaming is
		// not supported in v1; clients should send stream: false.
		if (path === '/v1/messages' && request.method === 'POST') {
			const authErr = checkAuth(request, env);
			if (authErr) return authErr;
			const body = await readJson(request);
			if (!body || !Array.isArray(body.messages)) {
				return error('Request body must be JSON with a `messages` array.', 400, 'invalid_request');
			}
			if (body.stream === true) {
				return error('Streaming is not supported on /v1/messages in v1. Send stream: false or use /v1/chat/completions.', 400, 'streaming_not_supported');
			}
			const system = typeof body.system === 'string' ? body.system : undefined;
			const messages: Array<{ role: string; content: unknown }> = [];
			if (system) messages.push({ role: 'system', content: system });
			for (const m of body.messages as Array<{ role: string; content: unknown }>) messages.push(m);
			const openAIRes = await routeChatCompletion(env, ctx, {
				model: typeof body.model === 'string' ? body.model : 'auto',
				messages,
				stream: false,
				max_tokens: typeof body.max_tokens === 'number' ? body.max_tokens : undefined,
				temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
			});
			if (!openAIRes.ok) return openAIRes;
			const j = (await openAIRes.json()) as {
				id?: string;
				choices?: Array<{ message?: { content?: string } }>;
				model?: string;
				usage?: { prompt_tokens?: number; completion_tokens?: number };
			};
			const text = j.choices?.[0]?.message?.content ?? '';
			return json({
				id: j.id ?? `msg-${Date.now()}`,
				type: 'message',
				role: 'assistant',
				content: [{ type: 'text', text }],
				model: j.model ?? body.model,
				stop_reason: 'end_turn',
				usage: {
					input_tokens: j.usage?.prompt_tokens ?? 0,
					output_tokens: j.usage?.completion_tokens ?? 0,
				},
			});
		}

		// --- Admin API (auth required, never returns key values) ------------
		if (path === '/api/config' && request.method === 'GET') {
			const authErr = checkAuth(request, env);
			if (authErr) return authErr;
			const config = await loadConfig(env);
			const providers = await Promise.all(
				(Object.keys(PROVIDERS) as ProviderId[]).map(async (id) => {
					const kvKey = await loadKvKey(env, id);
					const def = PROVIDERS[id];
					const fromEnv = def.envVar ? env[def.envVar] : undefined;
					return {
						id,
						name: def.name,
						configured: Boolean((typeof fromEnv === 'string' && fromEnv.length > 0) || kvKey || id === 'workers-ai'),
						source: typeof fromEnv === 'string' && fromEnv.length > 0 ? 'secret' : kvKey ? 'dashboard' : id === 'workers-ai' ? 'binding' : 'none',
						models: getModels(id, config.models),
					};
				}),
			);
			return json({ config, providers });
		}

		if (path === '/api/config' && request.method === 'POST') {
			const authErr = checkAuth(request, env);
			if (authErr) return authErr;
			const body = await readJson(request);
			if (!body) return error('Request body must be JSON.', 400, 'invalid_request');
			// Save a provider key (dashboard fallback; Worker secret wins).
			if (typeof body.provider === 'string' && typeof body.apiKey === 'string') {
				const provider = body.provider as ProviderId;
				if (!(provider in PROVIDERS) || provider === 'workers-ai') {
					return error(`Unknown provider: ${provider}.`, 400, 'invalid_provider');
				}
				if (body.apiKey.length < 8) return error('API key looks too short.', 400, 'invalid_key');
				await env.CONFIG.put(`key:${provider}`, body.apiKey);
				return json({
					ok: true,
					note: 'Key saved in your own KV namespace. Prefer `wrangler secret put` for production use — a Worker secret always takes precedence over a dashboard-saved key.',
				});
			}
			// Merge routing config.
			const current = await loadConfig(env);
			const next: GatewayConfig = {
				order: Array.isArray(body.order)
					? (body.order as string[]).filter((p): p is ProviderId => p in PROVIDERS)
					: current.order,
				strategy: body.strategy === 'round-robin' || body.strategy === 'priority' ? body.strategy : current.strategy,
				enabled: (body.enabled as GatewayConfig['enabled']) ?? current.enabled,
				models: (body.models as GatewayConfig['models']) ?? current.models,
			};
			await env.CONFIG.put('config', JSON.stringify(next));
			return json({ ok: true, config: next });
		}

		if (path === '/api/usage' && request.method === 'GET') {
			const authErr = checkAuth(request, env);
			if (authErr) return authErr;
			try {
				const rows = await env.DB.prepare(
					'SELECT created_at, provider, model, status, latency_ms, tokens_in, tokens_out, error FROM usage_logs ORDER BY id DESC LIMIT 50',
				).all();
				return json({ usage: rows.results ?? [] });
			} catch {
				return json({ usage: [], note: 'Usage table not available yet — run the D1 migration (it runs automatically on deploy).' });
			}
		}

		// Log an unexpected error path without breaking the response contract.
		void logUsage;
		return error(`Not found: ${request.method} ${path}`, 404, 'not_found');
	},
} satisfies ExportedHandler<Env>;
