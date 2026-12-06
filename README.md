# Cloudflare AI Gateway

One OpenAI-compatible endpoint, routing to the providers **you** configured on **your** Cloudflare account. No central server. BYOK — your API keys never leave your account.

Point Claude Code, Cursor, Codex, or any OpenAI-compatible client at your own Worker, and it picks the next available provider when one hits a rate limit or goes down.

## Deploy it on your own account

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/rzashakeri/cloudflare-ai-gateway)

> If this repo is renamed or moved, the button URL changes in two places: the link above and the `HTTP-Referer` header in `src/router.ts`.

Three steps, under five minutes, no terminal needed:

1. **Connect GitHub** — Cloudflare forks this repo into your account.
2. **Connect Cloudflare** — pick your account. KV, D1, and the Durable Object are provisioned automatically from `wrangler.jsonc`.
3. **Click Deploy** — the Deploy form asks for only one secret, `GATEWAY_KEY`. Your gateway is live at `https://cloudflare-ai-gateway.<your-account>.workers.dev`.

### Secrets — only one at Deploy time

| Secret | When |
| --- | --- |
| `GATEWAY_KEY` | **Required at Deploy.** Your gateway password — clients send it as `Authorization: Bearer <GATEWAY_KEY>`; there is no default. |

Provider API keys are **not** entered at Deploy time, on purpose — the Deploy form would otherwise block you until every provider has a key. Add them **after** deploy, in the gateway's own admin dashboard:

1. Open your Worker URL (`https://cloudflare-ai-gateway.<your-account>.workers.dev`).
2. Enter your `GATEWAY_KEY` in the "Gateway key" field.
3. Use **Save a provider key** to add only the providers you use: OpenAI (`OPENAI_API_KEY`), Anthropic (`ANTHROPIC_API_KEY`), Gemini (`GEMINI_API_KEY`), OpenRouter (`OPENROUTER_API_KEY`), Groq (`GROQ_API_KEY`), DeepSeek (`DEEPSEEK_API_KEY`).

Cloudflare Workers AI needs no key — it is bound to your own account and works as a built-in fallback, so the gateway works even with zero provider keys added.

You can also add a provider key later with Wrangler (`npx wrangler secret put OPENAI_API_KEY`) or in the Cloudflare dashboard (Workers & Pages → your Worker → Settings → Variables and Secrets). A Worker secret always wins over a dashboard-saved key; dashboard-saved keys are stored in your own KV namespace, never sent anywhere else.

## Use it

### curl

```bash
curl https://cloudflare-ai-gateway.<your-account>.workers.dev/v1/chat/completions \
  -H "Authorization: Bearer YOUR_GATEWAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Hello!"}]}'
```

`model: "auto"` picks the first configured provider. Or name a model directly, e.g. `"gpt-4o"`, `"claude-sonnet-4-5"`, `"gemini-2.5-flash"`, or `"openai/gpt-4o"` for OpenRouter.

### Claude Code

```bash
export ANTHROPIC_BASE_URL=https://cloudflare-ai-gateway.<your-account>.workers.dev
export ANTHROPIC_API_KEY=YOUR_GATEWAY_KEY
```

Claude Code talks to `/v1/messages`, which this gateway translates to the OpenAI path (streaming on `/v1/messages` is not supported in v1 — use `stream: false`, or point OpenAI-compatible clients at `/v1/chat/completions` for streaming).

### Cursor / Codex / any OpenAI-compatible client

Set the base URL to `https://cloudflare-ai-gateway.<your-account>.workers.dev/v1` and the API key to your `GATEWAY_KEY`.

## How routing works

- **Priority (default):** providers are tried in the order saved in config (dashboard or `/api/config`). The first available provider answers.
- **Round-robin:** the order rotates per request. The counter lives in a Durable Object, because Workers themselves are stateless.
- **Fallback:** on HTTP 429, 5xx, or a fetch error, the gateway tries the next provider. Other 4xx errors (bad request, bad key) are returned as-is so you see the real problem.
- **Streaming:** upstream SSE is passed through, not buffered. Usage is logged to D1 with `ctx.waitUntil`, so logging never blocks a response.

## API

| Endpoint | Description |
| --- | --- |
| `GET /` | Dashboard (endpoint URL, curl example, provider status, key form, test box) |
| `GET /health` | Health check, no auth |
| `GET /v1/models` | Models from configured providers |
| `POST /v1/chat/completions` | OpenAI-compatible, streaming + non-streaming |
| `POST /v1/messages` | Minimal Anthropic-compatible translation (non-streaming) |
| `GET /api/config` | Routing config + provider status (never returns key values) |
| `POST /api/config` | Save routing config or a provider key |
| `GET /api/usage` | Last 50 usage rows from D1 |

All `/v1/*` and `/api/*` endpoints require `Authorization: Bearer <GATEWAY_KEY>`.

## Limits

- Workers Free: 100,000 requests/day, 10 ms CPU per request. Waiting on upstream `fetch()` does not count toward CPU time, so a proxy like this fits the free tier well for personal use.
- Heavy use needs Workers Paid ($5/month): unlimited requests, up to 5 minutes CPU per request.
- Some free-tier providers rate-limit Cloudflare datacenter IPs. If a provider 429s from the Worker, add another provider to the fallback chain.

## Deploy with an agent instead

Prefer to let your coding agent do it? Copy the prompt in [`PROMPT.md`](PROMPT.md) and paste it into Claude Code, Cursor, or Codex. It clones this repo, asks you for a worker name and your `GATEWAY_KEY` (provider keys are optional at deploy time, added later in the dashboard), runs `wrangler login`, sets the secrets, deploys, and verifies with `curl /health` and `curl /v1/models`.

## What is intentionally not in v1

OAuth login flows (Copilot, Claude Code OAuth, Gemini CLI), TLS-interception / MITM mode, local models (Ollama), and token compression. Those need a persistent local process or a local CA and do not fit a stateless Worker. See `PROMPT.md` and the issues for v2 ideas.

## License

MIT — see [LICENSE](LICENSE).
