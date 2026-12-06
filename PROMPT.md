# Agent prompt — deploy Cloudflare AI Gateway on my Cloudflare account

Copy everything below the line and paste it into Claude Code, Cursor, Codex, or any coding agent with terminal access.

---

You are deploying the **Cloudflare AI Gateway** — a single Cloudflare Worker that exposes one OpenAI-compatible `/v1` endpoint and routes requests to multiple LLM providers with fallback. The source is in this repo: `https://github.com/rzashakeri/cloudflare-ai-gateway`

## Goal

Deploy a working gateway on **my own** Cloudflare account, then prove it works and report the deployed URL. Do not deploy it anywhere else, and do not use any central server.

## Steps

1. **Clone the repo** (if it is not already checked out) and `cd` into it. Install dependencies with `npm install`.

2. **Ask me before doing anything that needs my input:**
   - Worker name (default: `cloudflare-ai-gateway`).
   - My `GATEWAY_KEY` — a long random password I choose. If I do not have one, generate a strong random one and show it to me once so I can save it. Never invent a weak default and never reuse a key from another project.
   - Which provider API keys I want to set now, if any: OpenAI, Anthropic, Gemini, OpenRouter, Groq, DeepSeek. These are OPTIONAL at deploy time — if I skip them, deploy with only `GATEWAY_KEY` and tell me I can add provider keys later in the gateway's own dashboard (open the Worker URL, enter `GATEWAY_KEY`, use "Save a provider key"). Cloudflare Workers AI needs no key and works as a built-in fallback.

3. **Log in to Cloudflare with Wrangler:** run `npx wrangler login`.
   - This opens a browser for me to approve. Stop and wait for me if it needs my browser — do not try to bypass the login, do not ask me for a Cloudflare password, API token, or MFA code in chat.
   - If `wrangler login` is already done (a previous session works), continue without re-logging in.

4. **Create the resources if the Deploy button was NOT used:**
   - `npx wrangler kv namespace create CONFIG`
   - `npx wrangler d1 create cloudflare-ai-gateway-db`
   - Put the returned IDs into `wrangler.jsonc`, replacing the `PLACEHOLDER_KV_ID` and `PLACEHOLDER_D1_ID` values. Do not commit anyone else's IDs.
   - The Durable Object (`ROUTER_STATE`) and Workers AI binding (`AI`) need no manual creation — Wrangler provisions them from `wrangler.jsonc`.

5. **Set the secrets** (never put them in a file, never commit them):
   - `npx wrangler secret put GATEWAY_KEY`
   - For each provider I chose: `npx wrangler secret put OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY` as applicable.
   - When Wrangler prompts for a value, ask me for it, or let me paste it at the prompt. Do not echo a secret back in full after I give it to you.

6. **Apply the D1 migration and deploy:**
   - `npx wrangler d1 migrations apply DB --remote`
   - `npx wrangler deploy` (or `npm run deploy`, which chains both steps).

7. **Verify and report:**
   - `curl https://<worker-name>.<my-account>.workers.dev/health` — expect `{"status":"ok",...}`.
   - `curl https://<worker-name>.<my-account>.workers.dev/v1/models -H "Authorization: Bearer <GATEWAY_KEY>"` — expect a JSON list of models from the providers I configured.
   - If `/v1/models` lists only Workers AI models, that is expected when I skipped provider keys — tell me plainly I can add them later in the gateway dashboard. Do not invent a key.
   - Report the deployed URL, which providers are configured, and the exact `ANTHROPIC_BASE_URL` / base-URL lines I need for Claude Code and Cursor. Do not report any secret value.

## Rules — do not break these

- **Never commit secrets.** Never write an API key or `GATEWAY_KEY` into any file, including `.dev.vars`, `wrangler.jsonc`, `README.md`, or a test script. `.dev.vars` is gitignored for a reason.
- **Never hardcode keys.** Keys come only from Worker secrets (or, as a fallback the user explicitly approves, the dashboard form that stores them in the user's own KV).
- **Never share the user's keys** with any third party, service, or log. Do not paste a full key into chat after the user gives it to you.
- **Never change the routing logic** unless the user asks. Deploy the repo as-is; if the deploy fails, show the exact error and ask, do not silently rewrite `src/`.
- **Stop and ask** if `wrangler login` needs the user's browser, if a step asks for a Cloudflare password or MFA code, or if the account hits the Workers Free 100k requests/day limit. The fix for heavy use is Workers Paid ($5/month), not a workaround.
- If a provider returns 429 from the Worker, say so plainly — some free-tier providers rate-limit Cloudflare datacenter IPs — and suggest adding another provider to the fallback chain instead of retrying in a loop.
