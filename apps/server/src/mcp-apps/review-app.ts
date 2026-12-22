import type { McpResource } from '@holtkeeper/agent-tools'

import {
  CODE_REVIEW_APP_URI,
  MCP_APP_BASE_CSS,
  MCP_APP_MIME,
  mcpAppBridgeScript,
} from './bridge.ts'

function renderCodeReviewAppHtml(demoPayload?: Record<string, unknown>): string {
  const demoBoot = demoPayload
    ? `<script>window.__HOLTKEEPER_DEMO__ = ${JSON.stringify(demoPayload).replaceAll('<', '\\u003c')};</script>`
    : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Holtkeeper Code Review</title>
<style>
${MCP_APP_BASE_CSS}
.steps {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.step {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 11.5px;
  background: var(--raise);
  border: 1px solid var(--line);
  color: var(--muted);
}
.step.done { color: var(--ok); background: var(--ok-soft); border-color: transparent; }
.step.running { color: var(--info); background: var(--info-soft); border-color: transparent; font-weight: 600; }
.pulse {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  animation: pulse 1.3s infinite ease-in-out;
}
@keyframes pulse {
  0%, 100% { opacity: 0.35; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1.1); }
}
.thread {
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--bg);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.thread.resolved { opacity: 0.76; }
.msg {
  padding: 7px 9px;
  border-radius: 7px;
  background: var(--panel);
  border: 1px solid var(--line);
  font-size: 12px;
  white-space: pre-wrap;
}
.msg.bot { border-left: 3px solid var(--accent); }
.msg-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 3px;
  font-size: 11px;
  color: var(--muted);
}
</style>
</head>
<body>
<div id="root" class="app">
  <div class="card"><div class="card-body muted">Waiting for review data…</div></div>
</div>
${demoBoot}
<script>
${mcpAppBridgeScript('holtkeeper-code-review')}

(function() {
  const root = document.getElementById('root');
  let state = null;
  let tab = 'open';
  let replyOpen = {};
  let replyDraft = {};
  let busy = false;
  let flash = '';
  let pollTimer = null;

  function stopPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function syncPoll() {
    const shouldPoll = Boolean(state && (state.active || state.replyJob) && state.repo && state.mergeRequest);
    if (!shouldPoll) {
      stopPoll();
      return;
    }
    if (pollTimer) return;
    pollTimer = setInterval(async () => {
      if (!state || busy) return;
      try {
        const res = await bridge.callTool('code_review', {
          repo: state.repo,
          mergeRequest: state.mergeRequest.id,
          statusOnly: true
        });
        if (res && res.structuredContent) {
          state = res.structuredContent;
          render();
          syncPoll();
        }
      } catch (_e) {}
    }, 4000);
  }

  function sevTone(s) {
    if (s === 'critical' || s === 'major') return 'bad';
    if (s === 'minor') return 'warn';
    return 'info';
  }

  function verdictBadge(s) {
    if (s.active) return '<span class="badge info"><span class="pulse"></span>Reviewing (' + bridge.escape(s.active.status) + ')</span>';
    if (s.verdict === 'looks-good') return '<span class="badge ok">Looks good</span>';
    if (s.verdict === 'needs-changes') return '<span class="badge warn">Needs changes</span>';
    return '<span class="badge">Not reviewed yet</span>';
  }

  async function runAction(extraArgs) {
    if (!state || busy) return;
    busy = true;
    flash = '';
    render();
    try {
      const res = await bridge.callTool('code_review', Object.assign({
        repo: state.repo,
        mergeRequest: state.mergeRequest.id
      }, extraArgs));
      if (res && res.structuredContent) {
        state = res.structuredContent;
        if (state.actionSummary) flash = state.actionSummary;
      }
    } catch (err) {
      flash = 'Error: ' + (err && err.message ? err.message : String(err));
    } finally {
      busy = false;
      render();
      syncPoll();
    }
  }

  function renderProgress(job, label) {
    if (!job) return '';
    const p = job.progress;
    const steps = (p && Array.isArray(p.steps)) ? p.steps : [];
    const meta = [];
    if (job.ref) meta.push('commit ' + job.ref.slice(0, 8));
    if (p && p.agents) meta.push(p.agents.running + '/' + p.agents.total + ' agents');
    if (p && typeof p.findings === 'number') meta.push(p.findings + ' findings so far');
    if (p && typeof p.minutesLeft === 'number') meta.push('~' + p.minutesLeft + 'm left');
    let html = '<div class="notice info"><div class="row"><strong>' + bridge.escape(label) + '</strong>';
    if (meta.length) html += '<span class="muted">· ' + bridge.escape(meta.join(' · ')) + '</span>';
    html += '</div>';
    if (steps.length) {
      html += '<div class="steps" style="margin-top:6px;">';
      for (const st of steps) {
        const icon = st.status === 'done' ? '✓' : st.status === 'running' ? '●' : '○';
        html += '<span class="step ' + bridge.escape(st.status) + '">' + icon + ' ' + bridge.escape(st.label) + (st.detail ? ' (' + bridge.escape(st.detail) + ')' : '') + '</span>';
      }
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderThread(t) {
    const loc = t.path ? (t.path + (t.line ? ':' + t.line : '')) : 'general';
    const isReplyOpen = Boolean(replyOpen[t.discussionId]);
    const draft = replyDraft[t.discussionId] || '';
    let html = '<div class="thread' + (t.resolved ? ' resolved' : '') + '">';
    html += '<div class="row">';
    if (t.severity) html += '<span class="badge ' + sevTone(t.severity) + '">' + bridge.escape(t.severity) + '</span>';
    if (t.category) html += '<span class="badge">' + bridge.escape(t.category) + '</span>';
    html += '<span class="mono muted">' + bridge.escape(loc) + '</span>';
    html += '<span class="badge ' + (t.resolved ? 'ok' : 'warn') + '">' + (t.resolved ? 'Resolved' : 'Open') + '</span>';
    html += '<span class="spacer mono dim">#' + bridge.escape(t.discussionId.slice(0, 8)) + '</span>';
    html += '</div>';
    html += '<div style="font-weight:600;">' + bridge.escape(t.title) + '</div>';
    if (t.body) html += '<div class="muted" style="white-space:pre-wrap;">' + bridge.escape(t.body) + '</div>';
    if (t.suggestion) html += '<pre class="code">' + bridge.escape(t.suggestion) + '</pre>';

    if (Array.isArray(t.messages) && t.messages.length) {
      html += '<div style="display:flex;flex-direction:column;gap:5px;margin-top:2px;">';
      for (const m of t.messages) {
        html += '<div class="msg ' + (m.role === 'bot' ? 'bot' : 'user') + '">';
        html += '<div class="msg-head"><strong style="color:var(--fg);">' + bridge.escape(m.author) + '</strong>';
        if (m.role === 'bot') html += '<span class="badge info">Review bot</span>';
        if (m.createdAt) html += '<span class="spacer">' + bridge.escape(m.createdAt.slice(0, 16).replace('T', ' ')) + '</span>';
        html += '</div>' + bridge.escape(m.body) + '</div>';
      }
      html += '</div>';
    }

    if (state.canAct !== false) {
      html += '<div class="row" style="margin-top:2px;">';
      html += '<button class="btn sm" data-act="toggle-reply" data-id="' + bridge.escape(t.discussionId) + '">' + (isReplyOpen ? 'Cancel reply' : 'Reply to bot') + '</button>';
      if (t.resolvable) {
        html += '<button class="btn sm ' + (t.resolved ? '' : 'primary') + '" data-act="resolve" data-id="' + bridge.escape(t.discussionId) + '" data-val="' + (!t.resolved) + '"' + (busy ? ' disabled' : '') + '>' + (t.resolved ? 'Reopen thread' : 'Resolve') + '</button>';
      }
      html += '</div>';
      if (isReplyOpen) {
        html += '<div style="display:flex;flex-direction:column;gap:6px;margin-top:4px;">';
        html += '<textarea data-draft="' + bridge.escape(t.discussionId) + '" placeholder="Explain why, ask a question, or note your fix — Holtkeeper will re-evaluate…">' + bridge.escape(draft) + '</textarea>';
        html += '<div class="row"><button class="btn sm primary" data-act="send-reply" data-id="' + bridge.escape(t.discussionId) + '"' + (busy ? ' disabled' : '') + '>Send reply</button>';
        if (!t.resolved && t.resolvable) {
          html += '<button class="btn sm" data-act="reply-resolve" data-id="' + bridge.escape(t.discussionId) + '"' + (busy ? ' disabled' : '') + '>Reply & resolve</button>';
        }
        html += '</div></div>';
      }
    }
    html += '</div>';
    return html;
  }

  function render() {
    if (!state || !state.mergeRequest) {
      root.innerHTML = '<div class="card"><div class="card-body muted">No merge request review loaded.</div></div>';
      return;
    }
    const mr = state.mergeRequest;
    const threads = Array.isArray(state.threads) ? state.threads : [];
    const openThreads = threads.filter((t) => !t.resolved);
    const findings = Array.isArray(state.findings) ? state.findings : [];

    let html = '<div class="card">';
    html += '<div class="card-head">';
    html += '<div><div class="row"><span class="mono muted">' + bridge.escape(state.repoLabel || state.repo) + '!' + mr.id + '</span>' + verdictBadge(state) + '</div>';
    html += '<h2 class="title" style="margin-top:3px;">' + bridge.escape(mr.title) + '</h2>';
    html += '<div class="muted mono" style="margin-top:2px;">' + bridge.escape(mr.sourceBranch) + ' → ' + bridge.escape(mr.targetBranch) + (mr.headSha ? ' · head ' + bridge.escape(mr.headSha.slice(0, 8)) : '') + '</div></div>';
    html += '<div class="spacer row">';
    html += '<button class="btn sm" data-act="refresh"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Working…' : 'Refresh / Review') + '</button>';
    if (mr.webUrl) html += '<button class="btn sm" data-link="' + bridge.escape(mr.webUrl) + '">Open MR ↗</button>';
    html += '</div></div>';

    html += '<div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    html += renderProgress(state.active, state.active && state.active.status === 'running' ? 'Review in progress' : 'Review queued');
    html += renderProgress(state.replyJob, 'Review bot is answering thread replies…');
    if (state.failed && !state.active) {
      html += '<div class="notice warn">Last review job ' + bridge.escape(state.failed.status) + (state.failed.error ? ': ' + bridge.escape(state.failed.error) : '') + '</div>';
    }
    if (state.summary) {
      html += '<div style="white-space:pre-wrap;">' + bridge.escape(state.summary) + '</div>';
    }

    html += '<div class="row"><div class="tabs">';
    html += '<button class="tab ' + (tab === 'open' ? 'active' : '') + '" data-tab="open">Open threads (' + openThreads.length + ')</button>';
    html += '<button class="tab ' + (tab === 'all' ? 'active' : '') + '" data-tab="all">All threads (' + threads.length + ')</button>';
    html += '<button class="tab ' + (tab === 'findings' ? 'active' : '') + '" data-tab="findings">Latest run findings (' + findings.length + ')</button>';
    html += '</div></div>';

    if (tab === 'findings') {
      if (!findings.length) {
        html += '<div class="muted">No findings posted in the latest review run.</div>';
      } else {
        for (const f of findings) {
          const loc = f.path ? (f.path + (f.line ? ':' + f.line : '')) : 'general';
          html += '<div class="thread"><div class="row">';
          html += '<span class="badge ' + sevTone(f.severity) + '">' + bridge.escape(f.severity) + '</span>';
          html += '<span class="badge">' + bridge.escape(f.category) + '</span>';
          html += '<span class="mono muted">' + bridge.escape(loc) + '</span></div>';
          html += '<div style="font-weight:600;">' + bridge.escape(f.title) + '</div>';
          if (f.body) html += '<div class="muted" style="white-space:pre-wrap;">' + bridge.escape(f.body) + '</div>';
          if (f.suggestion) html += '<pre class="code">' + bridge.escape(f.suggestion) + '</pre>';
          html += '</div>';
        }
      }
    } else {
      const list = tab === 'open' ? openThreads : threads;
      if (!list.length) {
        html += '<div class="muted">' + (tab === 'open' ? 'No unresolved Holtkeeper threads.' : 'No Holtkeeper threads on this merge request yet.') + '</div>';
      } else {
        for (const t of list) html += renderThread(t);
      }
    }

    if (Array.isArray(state.nextSteps) && state.nextSteps.length) {
      html += '<div class="notice">' + state.nextSteps.map((s) => '• ' + bridge.escape(s)).join('<br/>') + '</div>';
    }
    html += '</div></div>';
    root.innerHTML = html;
  }

  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t && t.dataset && t.dataset.draft) {
      replyDraft[t.dataset.draft] = t.value;
    }
  });

  root.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.link) {
      bridge.openLink(btn.dataset.link);
      return;
    }
    if (btn.dataset.tab) {
      tab = btn.dataset.tab;
      render();
      return;
    }
    const act = btn.dataset.act;
    const id = btn.dataset.id;
    if (act === 'refresh') {
      runAction({});
    } else if (act === 'toggle-reply' && id) {
      replyOpen[id] = !replyOpen[id];
      render();
    } else if (act === 'resolve' && id) {
      runAction({ discussionId: id, resolve: btn.dataset.val === 'true' });
    } else if ((act === 'send-reply' || act === 'reply-resolve') && id) {
      const text = (replyDraft[id] || '').trim();
      if (!text) return;
      replyOpen[id] = false;
      replyDraft[id] = '';
      const payload = { discussionId: id, reply: text };
      if (act === 'reply-resolve') payload.resolve = true;
      runAction(payload);
    }
  });

  bridge.start({
    onResult(result) {
      if (result && result.structuredContent) {
        state = result.structuredContent;
        if (state.threads && !state.threads.some((t) => !t.resolved) && state.threads.length > 0) {
          tab = 'all';
        }
        render();
        syncPoll();
      } else if (result && result.content && result.content[0]) {
        root.innerHTML = '<div class="card"><div class="card-body"><pre class="code">' + bridge.escape(result.content[0].text) + '</pre></div></div>';
      }
    },
    onTeardown() {
      stopPoll();
    }
  });
})();
</script>
</body>
</html>`
}

export const codeReviewAppResource: McpResource = {
  name: 'holtkeeper-code-review-app',
  title: 'Holtkeeper Code Review',
  description: 'Interactive merge request review progress, findings and discussion threads.',
  uri: CODE_REVIEW_APP_URI,
  mimeType: MCP_APP_MIME,
  meta: {
    ui: {
      prefersBorder: true,
      permissions: { clipboardWrite: {} },
    },
  },
  read: () => renderCodeReviewAppHtml(),
}
