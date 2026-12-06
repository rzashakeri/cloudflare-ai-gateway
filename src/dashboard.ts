// Single dependency-free dashboard page, served by the Worker itself.
// No external JS/CSS — it has to work from one Worker with no Pages project.
export function dashboardHtml(): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Cloudflare AI Gateway</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 760px; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; color: #111; }
  h1 { font-size: 1.6rem; } h2 { font-size: 1.15rem; margin-top: 2rem; }
  code, pre { background: #f3f4f6; border-radius: 6px; }
  code { padding: 0.1em 0.35em; } pre { padding: 1rem; overflow-x: auto; font-size: 0.85rem; }
  input, select, textarea, button { font: inherit; padding: 0.5rem; border: 1px solid #d1d5db; border-radius: 6px; }
  input, select, textarea { width: 100%; box-sizing: border-box; margin: 0.25rem 0 0.75rem; }
  button { background: #f6821f; color: #fff; border: none; cursor: pointer; }
  button:hover { opacity: 0.9; }
  .row { display: flex; gap: 0.5rem; } .row > * { flex: 1; }
  .ok { color: #15803d; } .missing { color: #b91c1c; }
  #out { white-space: pre-wrap; }
  small { color: #6b7280; }
</style>
</head>
<body>
<h1>Cloudflare AI Gateway</h1>
<p>One OpenAI-compatible endpoint, routing to the providers <em>you</em> configured on <em>your</em> Cloudflare account. No central server — your keys never leave your account.</p>

<h2>Your endpoint</h2>
<p><code id="base"></code><code>/v1</code></p>
<pre id="curl"></pre>
<button onclick="copyCurl()">Copy curl example</button>

<h2>Providers</h2>
<div id="providers">Loading…</div>

<h2>Save a provider key</h2>
<p><small>Preferred: <code>wrangler secret put OPENAI_API_KEY</code> etc. This form is a convenience fallback — the key is stored in <em>your own</em> KV namespace on <em>your</em> account, never sent anywhere else. A Worker secret, if set, always wins over a dashboard-saved key.</small></p>
<label>Gateway key <input id="gwkey" type="password" placeholder="GATEWAY_KEY" autocomplete="off" /></label>
<div class="row">
  <label>Provider
    <select id="provider">
      <option value="openai">OpenAI</option>
      <option value="anthropic">Anthropic</option>
      <option value="gemini">Gemini</option>
      <option value="openrouter">OpenRouter</option>
      <option value="groq">Groq</option>
      <option value="deepseek">DeepSeek</option>
    </select>
  </label>
</div>
<label>Provider API key <input id="pkey" type="password" placeholder="sk-…" autocomplete="off" /></label>
<button onclick="saveKey()">Save provider key</button>
<p id="saveMsg"></p>

<h2>Test it</h2>
<label>Model <input id="model" value="auto" /></label>
<label>Prompt <textarea id="prompt" rows="3">Hello, say one sentence about why the sky is blue.</textarea></label>
<button onclick="testChat()">Send test request</button>
<pre id="out"></pre>

<script>
const base = location.origin;
document.getElementById('base').textContent = base;
const curlExample = 'curl ' + base + '/v1/chat/completions \\\n  -H "Authorization: Bearer YOUR_GATEWAY_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "auto", "messages": [{"role": "user", "content": "Hello!"}]}'';
document.getElementById('curl').textContent = curlExample;
function copyCurl() { navigator.clipboard.writeText(curlExample); }
function gw() { return document.getElementById('gwkey').value.trim(); }
async function loadProviders() {
  const key = gw();
  if (!key) { document.getElementById('providers').innerHTML = '<p>Enter your gateway key above, then <button onclick="loadProviders()">load providers</button>.</p>'; return; }
  const res = await fetch('/api/config', { headers: { Authorization: 'Bearer ' + key } });
  const data = await res.json();
  if (!res.ok) { document.getElementById('providers').textContent = 'Error: ' + (data.error?.message || res.status); return; }
  document.getElementById('providers').innerHTML =
    '<p>Strategy: <code>' + data.config.strategy + '</code> &nbsp;·&nbsp; Fallback order: <code>' + data.config.order.join(' → ') + '</code></p>' +
    '<ul>' + data.providers.map(function(p) {
      return '<li>' + p.name + ' — ' + (p.configured ? '<span class="ok">configured</span>' : '<span class="missing">no key</span>') + ' <small>(' + p.models.join(', ') + ')</small></li>';
    }).join('') + '</ul>';
}
async function saveKey() {
  const provider = document.getElementById('provider').value;
  const apiKey = document.getElementById('pkey').value.trim();
  const res = await fetch('/api/config', { method: 'POST', headers: { Authorization: 'Bearer ' + gw(), 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: provider, apiKey: apiKey }) });
  const data = await res.json();
  document.getElementById('saveMsg').textContent = res.ok ? 'Saved. ' + (data.note || '') : 'Error: ' + (data.error?.message || res.status);
  if (res.ok) loadProviders();
}
async function testChat() {
  const out = document.getElementById('out');
  out.textContent = 'Sending…';
  const res = await fetch('/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + gw(), 'Content-Type': 'application/json' }, body: JSON.stringify({ model: document.getElementById('model').value.trim() || 'auto', messages: [{ role: 'user', content: document.getElementById('prompt').value }] }) });
  const data = await res.json().catch(function() { return {}; });
  out.textContent = res.ok ? (data.choices && data.choices[0] ? data.choices[0].message.content : JSON.stringify(data, null, 2)) : 'Error ' + res.status + ': ' + JSON.stringify(data, null, 2);
}
loadProviders();
</script>
</body>
</html>`;
}
