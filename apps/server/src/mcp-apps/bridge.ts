export const MCP_APP_MIME = 'text/html;profile=mcp-app'
export const CODE_REVIEW_APP_URI = 'ui://holtkeeper/code-review.html'
export const JIRA_APP_URI = 'ui://holtkeeper/jira.html'
export const FIGMA_APP_URI = 'ui://holtkeeper/figma.html'

/**
 * Shared CSS tokens (Graphite-aligned dark & light palette, zero `vh` heights so iframe auto-sizing
 * and `html_preview` never enter height feedback loops).
 */
export const MCP_APP_BASE_CSS = `
:root {
  color-scheme: light dark;
  --bg: #ffffff;
  --panel: #f8f9fb;
  --raise: #f1f3f7;
  --fg: #14171f;
  --muted: #5b6270;
  --dim: #8790a0;
  --line: #e2e6ee;
  --line-strong: #cbd2df;
  --accent: #2563eb;
  --accent-fg: #ffffff;
  --accent-soft: rgba(37, 99, 235, 0.11);
  --ok: #15803d;
  --ok-soft: rgba(21, 128, 61, 0.12);
  --warn: #b45309;
  --warn-soft: rgba(180, 83, 9, 0.13);
  --bad: #b91c1c;
  --bad-soft: rgba(185, 28, 28, 0.12);
  --info: #1d4ed8;
  --info-soft: rgba(29, 78, 216, 0.11);
  --radius: 10px;
  --font: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #111318;
    --panel: #171a21;
    --raise: #1e222b;
    --fg: #eceff4;
    --muted: #9aa2b2;
    --dim: #6e7787;
    --line: #272c38;
    --line-strong: #363d4d;
    --accent: #3b82f6;
    --accent-fg: #ffffff;
    --accent-soft: rgba(59, 130, 246, 0.16);
    --ok: #4ade80;
    --ok-soft: rgba(74, 222, 128, 0.14);
    --warn: #fbbf24;
    --warn-soft: rgba(251, 191, 36, 0.15);
    --bad: #f87171;
    --bad-soft: rgba(248, 113, 113, 0.15);
    --info: #60a5fa;
    --info-soft: rgba(96, 165, 250, 0.16);
  }
}
:root[data-theme="dark"] {
  --bg: #111318;
  --panel: #171a21;
  --raise: #1e222b;
  --fg: #eceff4;
  --muted: #9aa2b2;
  --dim: #6e7787;
  --line: #272c38;
  --line-strong: #363d4d;
  --accent: #3b82f6;
  --accent-fg: #ffffff;
  --accent-soft: rgba(59, 130, 246, 0.16);
  --ok: #4ade80;
  --ok-soft: rgba(74, 222, 128, 0.14);
  --warn: #fbbf24;
  --warn-soft: rgba(251, 191, 36, 0.15);
  --bad: #f87171;
  --bad-soft: rgba(248, 113, 113, 0.15);
  --info: #60a5fa;
  --info-soft: rgba(96, 165, 250, 0.16);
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
}
.app {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
}
.card {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
}
.card-body {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.spacer { margin-left: auto; }
.mono { font-family: var(--mono); font-size: 11.5px; }
.muted { color: var(--muted); }
.dim { color: var(--dim); }
.title { font-weight: 600; font-size: 14px; margin: 0; }
.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--raise);
  color: var(--muted);
  border: 1px solid var(--line);
  white-space: nowrap;
}
.badge.ok { background: var(--ok-soft); color: var(--ok); border-color: transparent; }
.badge.warn { background: var(--warn-soft); color: var(--warn); border-color: transparent; }
.badge.bad { background: var(--bad-soft); color: var(--bad); border-color: transparent; }
.badge.info { background: var(--info-soft); color: var(--info); border-color: transparent; }
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid var(--line-strong);
  background: var(--raise);
  color: var(--fg);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  text-decoration: none;
}
.btn:hover:not(:disabled) { filter: brightness(1.06); }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.btn.primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); }
.btn.ghost { background: transparent; border-color: transparent; color: var(--muted); }
.btn.ghost:hover:not(:disabled) { background: var(--raise); color: var(--fg); }
.btn.sm { padding: 3px 8px; font-size: 11.5px; }
input, textarea, select {
  width: 100%;
  padding: 6px 9px;
  border-radius: 7px;
  border: 1px solid var(--line-strong);
  background: var(--bg);
  color: var(--fg);
  font-family: inherit;
  font-size: 12.5px;
}
textarea { min-height: 64px; resize: vertical; }
label.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--muted);
  font-weight: 500;
}
.notice {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--raise);
  font-size: 12px;
}
.notice.warn { background: var(--warn-soft); color: var(--warn); border-color: transparent; }
.notice.bad { background: var(--bad-soft); color: var(--bad); border-color: transparent; }
.notice.info { background: var(--info-soft); color: var(--info); border-color: transparent; }
.notice.ok { background: var(--ok-soft); color: var(--ok); border-color: transparent; }
pre.code {
  margin: 0;
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--bg);
  border: 1px solid var(--line);
  font-family: var(--mono);
  font-size: 11.5px;
  overflow-x: auto;
  white-space: pre-wrap;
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
  font-size: 11.5px;
  font-weight: 500;
  padding: 4px 9px;
  border-radius: 6px;
  cursor: pointer;
}
.tab.active {
  background: var(--panel);
  color: var(--fg);
  box-shadow: 0 1px 2px rgba(0,0,0,0.08);
}
`

/**
 * Minimal self-contained MCP Apps (`io.modelcontextprotocol/ui`, protocol `2026-01-26`) JSON-RPC
 * bridge over `window.postMessage`.
 */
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
`
}
