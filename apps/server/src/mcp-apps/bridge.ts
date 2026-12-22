export const MCP_APP_MIME = 'text/html;profile=mcp-app'
export const CODE_REVIEW_APP_URI = 'ui://holtkeeper/code-review.html'
export const JIRA_APP_URI = 'ui://holtkeeper/jira.html'
export const FIGMA_APP_URI = 'ui://holtkeeper/figma.html'
export const CONFLUENCE_APP_URI = 'ui://holtkeeper/confluence.html'

export function withPublicResourceDomain(domains: readonly string[], publicUrl?: string): string[] {
  if (!publicUrl) return [...domains]
  try {
    const origin = new URL(publicUrl).origin
    return [origin, ...domains.filter((d) => d !== origin)]
  } catch {
    return [...domains]
  }
}

export const MCP_APP_BASE_CSS = `
:root {
  color-scheme: dark;
  --bg: #0b0b0c;
  --panel: #111113;
  --raise: #18181b;
  --sunk: #0e0e10;
  --chip: #1c1c20;
  --line: rgb(255 255 255 / 0.07);
  --line-strong: rgb(255 255 255 / 0.13);
  --fg: #ededef;
  --muted: #93939b;
  --dim: #7d7d86;
  --brand: #f0a63a;
  --brand-ink: #1b1204;
  --accent: #f0a63a;
  --accent-fg: #1b1204;
  --accent-soft: color-mix(in oklab, var(--brand) 12%, transparent);
  --ok: #3ecf8e;
  --ok-soft: color-mix(in oklab, var(--ok) 12%, transparent);
  --warn: #f0b03a;
  --warn-soft: color-mix(in oklab, var(--warn) 12%, transparent);
  --bad: #f2665f;
  --bad-soft: color-mix(in oklab, var(--bad) 12%, transparent);
  --info: #6aa2ff;
  --info-soft: color-mix(in oklab, var(--info) 12%, transparent);
  --code: #9d8cff;
  --code-soft: color-mix(in oklab, var(--code) 12%, transparent);
  --radius: 7px;
  --card-radius: 12px;
  --font: 'Geist Variable', 'Geist', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
  --mono: 'Geist Mono Variable', 'Geist Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) {
    color-scheme: light;
    --bg: #f4f4f2;
    --panel: #ffffff;
    --raise: #f7f7f5;
    --sunk: #fafaf9;
    --chip: #f2f2f0;
    --line: rgb(12 12 14 / 0.08);
    --line-strong: rgb(12 12 14 / 0.15);
    --fg: #131315;
    --muted: #5f5f67;
    --dim: #6c6c74;
    --brand: #d48a14;
    --brand-ink: #1b1204;
    --accent: #d48a14;
    --accent-fg: #1b1204;
    --ok: #0f8a5a;
    --warn: #9a5b00;
    --bad: #c8372f;
    --info: #2b6ee0;
    --code: #6a55d8;
  }
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #f4f4f2;
  --panel: #ffffff;
  --raise: #f7f7f5;
  --sunk: #fafaf9;
  --chip: #f2f2f0;
  --line: rgb(12 12 14 / 0.08);
  --line-strong: rgb(12 12 14 / 0.15);
  --fg: #131315;
  --muted: #5f5f67;
  --dim: #6c6c74;
  --brand: #d48a14;
  --brand-ink: #1b1204;
  --accent: #d48a14;
  --accent-fg: #1b1204;
  --ok: #0f8a5a;
  --warn: #9a5b00;
  --bad: #c8372f;
  --info: #2b6ee0;
  --code: #6a55d8;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0b0b0c;
  --panel: #111113;
  --raise: #18181b;
  --sunk: #0e0e10;
  --chip: #1c1c20;
  --line: rgb(255 255 255 / 0.07);
  --line-strong: rgb(255 255 255 / 0.13);
  --fg: #ededef;
  --muted: #93939b;
  --dim: #7d7d86;
  --brand: #f0a63a;
  --brand-ink: #1b1204;
  --accent: #f0a63a;
  --accent-fg: #1b1204;
  --ok: #3ecf8e;
  --warn: #f0b03a;
  --bad: #f2665f;
  --info: #6aa2ff;
  --code: #9d8cff;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--fg);
  font-family: var(--font);
  font-size: 13px;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
h1, h2, h3, h4 { letter-spacing: -0.01em; }
a { color: var(--info); text-decoration: none; }
a:hover { text-decoration: underline; }
code {
  font-family: var(--mono);
  font-size: 11.5px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--chip);
  border: 1px solid var(--line);
}
.app {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
}
.card {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--card-radius);
  overflow: hidden;
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--line);
}
.card-body {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.spacer { margin-left: auto; }
.mono { font-family: var(--mono); font-size: 11.5px; letter-spacing: -0.01em; }
.muted { color: var(--muted); }
.dim { color: var(--dim); }
.title { font-weight: 600; font-size: 15px; line-height: 1.3; margin: 0; color: var(--fg); }
.hk-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
.hk-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.hk-section-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--fg);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.hk-count {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--dim);
}
.badge, .tag {
  --tone: var(--muted);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 6px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 500;
  background: var(--chip);
  color: var(--tone);
  border: 1px solid var(--line);
  white-space: nowrap;
}
.badge.ok, .tag.ok { --tone: var(--ok); background: var(--ok-soft); border-color: color-mix(in oklab, var(--ok) 26%, transparent); }
.badge.warn, .tag.warn { --tone: var(--warn); background: var(--warn-soft); border-color: color-mix(in oklab, var(--warn) 26%, transparent); }
.badge.bad, .tag.bad { --tone: var(--bad); background: var(--bad-soft); border-color: color-mix(in oklab, var(--bad) 26%, transparent); }
.badge.info, .tag.info { --tone: var(--info); background: var(--info-soft); border-color: color-mix(in oklab, var(--info) 26%, transparent); }
.badge.code, .tag.code { --tone: var(--code); background: var(--code-soft); border-color: color-mix(in oklab, var(--code) 26%, transparent); }
.badge.accent, .tag.accent { --tone: var(--brand); background: var(--accent-soft); border-color: color-mix(in oklab, var(--brand) 28%, transparent); }
.dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  flex-shrink: 0;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius);
  border: 1px solid var(--line-strong);
  background: var(--panel);
  color: var(--fg);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  text-decoration: none;
  white-space: nowrap;
  transition: background 120ms ease, border-color 120ms ease;
}
.btn:hover:not(:disabled) { background: var(--raise); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn.primary { background: var(--fg); color: var(--bg); border-color: var(--fg); }
.btn.primary:hover:not(:disabled) { opacity: 0.88; background: var(--fg); }
.btn.brand { background: var(--brand); color: var(--brand-ink); border-color: var(--brand); }
.btn.ghost { background: transparent; border-color: transparent; color: var(--muted); }
.btn.ghost:hover:not(:disabled) { background: var(--raise); color: var(--fg); }
.btn.sm { height: 24px; padding: 0 8px; font-size: 11.5px; }
input, textarea, select {
  width: 100%;
  padding: 5px 9px;
  border-radius: var(--radius);
  border: 1px solid var(--line-strong);
  background: var(--raise);
  color: var(--fg);
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
}
input:focus, textarea:focus, select:focus { border-color: var(--brand); }
input, select { height: 28px; padding-top: 0; padding-bottom: 0; }
textarea { min-height: 68px; resize: vertical; line-height: 1.45; }
label.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--muted);
  font-weight: 500;
}
.notice {
  padding: 8px 11px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--raise);
  font-size: 12px;
  color: var(--fg);
}
.notice.warn { background: var(--warn-soft); color: var(--warn); border-color: color-mix(in oklab, var(--warn) 26%, transparent); }
.notice.bad { background: var(--bad-soft); color: var(--bad); border-color: color-mix(in oklab, var(--bad) 26%, transparent); }
.notice.info { background: var(--info-soft); color: var(--info); border-color: color-mix(in oklab, var(--info) 26%, transparent); }
.notice.ok { background: var(--ok-soft); color: var(--ok); border-color: color-mix(in oklab, var(--ok) 26%, transparent); }
pre.code {
  margin: 0;
  padding: 9px 11px;
  border-radius: 7px;
  background: var(--sunk);
  border: 1px solid var(--line);
  font-family: var(--mono);
  font-size: 11.5px;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.tabs {
  display: inline-flex;
  background: var(--raise);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 2px;
  gap: 2px;
}
.tab {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  cursor: pointer;
}
.tab.active {
  background: var(--panel);
  color: var(--fg);
  box-shadow: 0 0 0 1px var(--line-strong);
}
.hk-avatar-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--accent-soft);
  color: var(--brand);
  font-weight: 600;
  border: 1px solid var(--line-strong);
}
.hk-avatar-wrap.xs { width: 18px; height: 18px; font-size: 8.5px; }
.hk-avatar-wrap.sm { width: 22px; height: 22px; font-size: 9.5px; }
.hk-avatar-wrap.md { width: 28px; height: 28px; font-size: 11px; }
.hk-avatar-wrap img { width: 100%; height: 100%; object-fit: cover; display: block; }
.hk-person {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.hk-person-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hk-meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 10px 14px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--sunk);
  border: 1px solid var(--line);
}
.hk-meta-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.hk-meta-label {
  font-size: 11px;
  color: var(--dim);
  font-weight: 500;
}
.hk-meta-val {
  font-size: 12.5px;
  color: var(--fg);
  overflow: hidden;
  text-overflow: ellipsis;
}
.hk-media-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 8px;
}
.hk-media-card {
  display: flex;
  gap: 10px;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--sunk);
  align-items: flex-start;
  min-width: 0;
}
.hk-media-card:hover { border-color: var(--line-strong); }
.hk-media-thumb {
  width: 88px;
  height: 62px;
  border-radius: 6px;
  border: 1px solid var(--line);
  object-fit: cover;
  background: var(--raise);
  flex-shrink: 0;
  cursor: zoom-in;
}
.hk-media-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.hk-media-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hk-excerpt {
  font-size: 11.5px;
  color: var(--muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.4;
}
.hk-att-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 8px;
}
.hk-att-card {
  display: flex;
  flex-direction: column;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--sunk);
  overflow: hidden;
}
.hk-att-thumb {
  width: 100%;
  height: 132px;
  object-fit: cover;
  display: block;
  background: var(--raise);
  cursor: zoom-in;
  border-bottom: 1px solid var(--line);
}
.hk-att-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  min-width: 0;
}
.hk-att-name {
  font-size: 11.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}
.hk-prose {
  font-size: 13px;
  line-height: 1.55;
  color: var(--fg);
  word-break: break-word;
}
.hk-prose p { margin: 0 0 8px; }
.hk-prose p:last-child { margin-bottom: 0; }
.hk-prose h1, .hk-prose h2, .hk-prose h3, .hk-prose h4 { margin: 14px 0 6px; font-weight: 600; line-height: 1.3; }
.hk-prose h1 { font-size: 16px; }
.hk-prose h2 { font-size: 14.5px; border-bottom: 1px solid var(--line); padding-bottom: 4px; }
.hk-prose h3 { font-size: 13.5px; }
.hk-prose h4 { font-size: 12.5px; color: var(--muted); }
.hk-prose ul, .hk-prose ol { margin: 0 0 8px; padding-left: 20px; }
.hk-prose li { margin: 2px 0; }
.hk-prose blockquote {
  margin: 6px 0;
  padding: 6px 10px;
  border-left: 2px solid var(--line-strong);
  color: var(--muted);
  background: var(--sunk);
  border-radius: 0 6px 6px 0;
}
.hk-prose table {
  width: 100%;
  border-collapse: collapse;
  margin: 8px 0;
  font-size: 12px;
  border: 1px solid var(--line);
  border-radius: 7px;
  overflow: hidden;
}
.hk-prose th, .hk-prose td {
  padding: 6px 9px;
  border-bottom: 1px solid var(--line);
  border-right: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
}
.hk-prose th { background: var(--raise); font-weight: 600; color: var(--muted); font-size: 11.5px; }
.hk-prose tr:last-child td { border-bottom: 0; }
.hk-prose td:last-child, .hk-prose th:last-child { border-right: 0; }
.cf-callout {
  margin: 8px 0;
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid var(--line);
  border-left: 3px solid var(--line-strong);
  background: var(--raise);
  font-size: 12.5px;
}
.cf-callout.info { border-left-color: var(--info); background: var(--info-soft); }
.cf-callout.warn { border-left-color: var(--warn); background: var(--warn-soft); }
.cf-callout.ok { border-left-color: var(--ok); background: var(--ok-soft); }
.cf-callout.note { border-left-color: var(--code); background: var(--code-soft); }
.cf-callout-title { font-weight: 600; font-size: 11.5px; margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.03em; }
.cf-expand {
  margin: 8px 0;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--sunk);
  overflow: hidden;
}
.cf-expand summary { padding: 7px 10px; font-weight: 500; cursor: pointer; font-size: 12.5px; }
.cf-expand-body { padding: 0 10px 10px; border-top: 1px solid var(--line); }
.cf-tasks { list-style: none; padding-left: 0; margin: 6px 0; display: flex; flex-direction: column; gap: 4px; }
.cf-task { display: flex; align-items: flex-start; gap: 7px; }
.cf-task.done { color: var(--muted); text-decoration: line-through; }
.cf-check {
  width: 15px;
  height: 15px;
  margin-top: 2px;
  border-radius: 4px;
  border: 1px solid var(--line-strong);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  flex-shrink: 0;
  color: var(--ok);
}
.cf-task.done .cf-check { background: var(--ok-soft); border-color: var(--ok); }
.cf-code-wrap { margin: 8px 0; border-radius: 8px; overflow: hidden; border: 1px solid var(--line); background: var(--sunk); }
.cf-code-head { padding: 4px 10px; background: var(--raise); border-bottom: 1px solid var(--line); font-size: 11px; color: var(--muted); }
.cf-code-wrap pre.code { border: 0; border-radius: 0; }
.cf-inline-img { max-width: 100%; max-height: 280px; object-fit: contain; border-radius: 8px; border: 1px solid var(--line); margin: 6px 0; cursor: zoom-in; background: var(--raise); }
.hk-lightbox {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 16px;
  background: rgb(11 11 12 / 0.88);
}
.hk-lightbox img {
  max-width: 96%;
  max-height: 82%;
  object-fit: contain;
  border-radius: 8px;
  border: 1px solid var(--line-strong);
  background: var(--panel);
}
`

export function mcpAppBridgeScript(appName: string): string {
  return `
const bridge = (() => {
  let seq = 1;
  const pending = new Map();
  let lastInput = {};
  let onResult = () => {};
  let onTeardown = () => {};
  let lastHeight = 0;

  function post(msg) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(msg, '*');
    }
  }

  function request(method, params) {
    return new Promise((resolve, reject) => {
      const id = seq++;
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error('Host timed out on ' + method));
        }
      }, 45000);
      pending.set(id, { resolve, reject, timer });
      post({ jsonrpc: '2.0', id, method, params });
    });
  }

  function applyContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return;
    if (ctx.theme === 'dark' || ctx.theme === 'light') {
      document.documentElement.dataset.theme = ctx.theme;
    }
  }

  function notifySize() {
    const h = Math.ceil(document.documentElement.scrollHeight);
    if (h > 0 && Math.abs(h - lastHeight) > 2) {
      lastHeight = h;
      post({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: h } });
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0') return;
    if (data.id !== undefined && (data.result !== undefined || data.error !== undefined)) {
      const entry = pending.get(data.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(data.id);
      if (data.error) entry.reject(new Error(data.error.message || 'RPC error'));
      else entry.resolve(data.result);
      return;
    }
    if (data.method === 'ui/notifications/tool-input') {
      lastInput = (data.params && data.params.arguments) || {};
    } else if (data.method === 'ui/notifications/tool-result') {
      onResult(data.params || {});
      requestAnimationFrame(notifySize);
    } else if (data.method === 'ui/notifications/host-context-changed') {
      applyContext(data.params);
    } else if (data.method === 'ui/resource-teardown') {
      onTeardown();
      if (data.id !== undefined) post({ jsonrpc: '2.0', id: data.id, result: {} });
    }
  });

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => notifySize()).observe(document.documentElement);
  }

  return {
    get input() { return lastInput; },
    escape(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    },
    start(handlers) {
      onResult = handlers.onResult || (() => {});
      onTeardown = handlers.onTeardown || (() => {});
      if (window.__HOLTKEEPER_DEMO__) {
        onResult({ structuredContent: window.__HOLTKEEPER_DEMO__ });
        return;
      }
      request('ui/initialize', {
        protocolVersion: '2026-01-26',
        appInfo: { name: ${JSON.stringify(appName)}, version: '1.0.0' },
        appCapabilities: {}
      }).then((res) => {
        applyContext(res && res.hostContext);
        post({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
        notifySize();
      }).catch(() => {});
    },
    async callTool(name, args) {
      const res = await request('tools/call', { name, arguments: args });
      if (res && res.isError) {
        const msg = (res.content && res.content[0] && res.content[0].text) || 'Tool call failed';
        throw new Error(msg);
      }
      return res;
    },
    openLink(url) {
      if (!url) return;
      if (window.parent && window.parent !== window) {
        request('ui/open-link', { url }).catch(() => window.open(url, '_blank', 'noopener'));
      } else {
        window.open(url, '_blank', 'noopener');
      }
    }
  };
})();

const ui = (() => {
  function initials(name) {
    const parts = String(name || '?').trim().split(/\\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function avatar(name, avatarUrl, size) {
    const cls = size || 'sm';
    const ini = bridge.escape(initials(name));
    if (avatarUrl) {
      return '<span class="hk-avatar-wrap ' + cls + '" title="' + bridge.escape(name || '') + '">' +
        '<img src="' + bridge.escape(avatarUrl) + '" alt="' + ini + '" loading="lazy" onerror="this.style.display=\\'none\\';this.nextElementSibling.style.display=\\'inline\\';" />' +
        '<span style="display:none;">' + ini + '</span></span>';
    }
    return '<span class="hk-avatar-wrap ' + cls + '" title="' + bridge.escape(name || '') + '"><span>' + ini + '</span></span>';
  }

  function person(name, avatarUrl, size) {
    return '<span class="hk-person">' + avatar(name, avatarUrl, size || 'sm') + '<span class="hk-person-name">' + bridge.escape(name || 'Unknown') + '</span></span>';
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
    const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()];
    const day = d.getDate();
    const yr = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return mon + ' ' + day + ', ' + yr + ' · ' + hh + ':' + mm;
  }

  function fmtBytes(n) {
    if (!n || n < 1024) return (n || 0) + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  function shortUrlLabel(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const h = u.hostname.replace(/^www\\./, '');
      if (h.includes('figma.com')) return 'Figma design';
      if (u.pathname.includes('/wiki/')) {
        const seg = u.pathname.split('/').filter(Boolean).pop() || 'Confluence page';
        return decodeURIComponent(seg.replace(/\\+/g, ' ')).slice(0, 42);
      }
      if (h.includes('slack.com')) return 'Slack thread';
      return h;
    } catch {
      return rawUrl.slice(0, 36);
    }
  }

  function formatInline(raw) {
    const escaped = bridge.escape(raw);
    return escaped
      .replace(/\`([^\`]+)\`/g, '<code>$1</code>')
      .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
      .replace(/(^|[\\s(])(https?:\\/\\/[^\\s<)]+)/g, (_, lead, url) => {
        const clean = url.replace(/[.,;:!?]+$/, '');
        const label = bridge.escape(shortUrlLabel(clean));
        return lead + '<a href="#" data-link="' + clean + '">' + label + ' ↗</a>';
      })
      .replace(/(^|\\s)(@[A-Za-z][A-Za-z0-9._-]*(?:\\s[A-Z][a-zA-Z0-9._-]*)?)/g, '$1<span class="tag info">$2</span>');
  }

  function renderText(text) {
    if (!text) return '';
    const lines = String(text).replace(/\\r\\n/g, '\\n').split('\\n');
    let html = '';
    let listTag = null;
    const closeList = () => {
      if (listTag) { html += '</' + listTag + '>'; listTag = null; }
    };
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) { closeList(); continue; }
      const heading = /^(#{1,4})\\s+(.+)$/.exec(line);
      if (heading) {
        closeList();
        const lvl = Math.min(heading[1].length + 1, 4);
        html += '<h' + lvl + '>' + formatInline(heading[2]) + '</h' + lvl + '>';
        continue;
      }
      const bullet = /^[-*]\\s+(.+)$/.exec(line);
      if (bullet) {
        if (listTag !== 'ul') { closeList(); html += '<ul>'; listTag = 'ul'; }
        html += '<li>' + formatInline(bullet[1]) + '</li>';
        continue;
      }
      const numbered = /^\\d+[.)]\\s+(.+)$/.exec(line);
      if (numbered) {
        if (listTag !== 'ol') { closeList(); html += '<ol>'; listTag = 'ol'; }
        html += '<li>' + formatInline(numbered[1]) + '</li>';
        continue;
      }
      closeList();
      html += '<p>' + formatInline(line) + '</p>';
    }
    closeList();
    return '<div class="hk-prose">' + html + '</div>';
  }

  function openLightbox(src, title, downloadUrl) {
    const existing = document.getElementById('hk-lightbox');
    if (existing) existing.remove();
    const wrap = document.createElement('div');
    wrap.id = 'hk-lightbox';
    wrap.className = 'hk-lightbox';
    wrap.innerHTML =
      '<div class="row" style="width:96%;justify-content:space-between;">' +
        '<span style="font-weight:600;color:#ededef;font-size:13px;">' + bridge.escape(title || 'Preview') + '</span>' +
        '<div class="row">' +
          (downloadUrl ? '<button class="btn sm" data-link="' + bridge.escape(downloadUrl) + '">Download ↓</button>' : '') +
          '<button class="btn sm primary" data-close-lb="1">Close</button>' +
        '</div>' +
      '</div>' +
      '<img src="' + bridge.escape(src) + '" alt="' + bridge.escape(title || '') + '" />';
    wrap.addEventListener('click', (ev) => {
      if (ev.target === wrap || ev.target.closest('[data-close-lb]')) {
        wrap.remove();
        return;
      }
      const linkBtn = ev.target.closest('[data-link]');
      if (linkBtn) {
        ev.preventDefault();
        bridge.openLink(linkBtn.dataset.link);
      }
    });
    document.body.appendChild(wrap);
  }

  document.addEventListener('click', (ev) => {
    const zoom = ev.target.closest('[data-zoom-src]');
    if (zoom) {
      ev.preventDefault();
      openLightbox(zoom.dataset.zoomSrc, zoom.dataset.zoomTitle || '', zoom.dataset.zoomDownload || '');
      return;
    }
    const anchor = ev.target.closest('a[data-link]');
    if (anchor) {
      ev.preventDefault();
      bridge.openLink(anchor.dataset.link);
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      const lb = document.getElementById('hk-lightbox');
      if (lb) lb.remove();
    }
  });

  return { initials, avatar, person, fmtDate, fmtBytes, renderText, openLightbox };
})();
`
}
