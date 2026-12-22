import type { McpResource } from '@holtkeeper/agent-tools'

import { JIRA_APP_URI, MCP_APP_BASE_CSS, MCP_APP_MIME, mcpAppBridgeScript } from './bridge.ts'

function renderJiraAppHtml(demoPayload?: Record<string, unknown>): string {
  const demoBoot = demoPayload
    ? `<script>window.__HOLTKEEPER_DEMO__ = ${JSON.stringify(demoPayload).replaceAll('<', '\\u003c')};</script>`
    : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Holtkeeper Jira</title>
<style>
${MCP_APP_BASE_CSS}
.issue-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
  cursor: pointer;
}
.issue-row:last-child { border-bottom: 0; }
.issue-row:hover { background: var(--raise); }
.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 8px;
}
.kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 6px 12px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg);
  border: 1px solid var(--line);
  font-size: 12px;
}
.kv-item { display: flex; flex-direction: column; gap: 1px; }
.kv-label { font-size: 11px; color: var(--muted); }
.comment-box {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg);
  border: 1px solid var(--line);
  font-size: 12px;
  white-space: pre-wrap;
}
.att-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 7px;
  background: var(--bg);
  border: 1px solid var(--line);
  font-size: 12px;
}
.figma-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 8px;
}
.figma-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 8px;
  background: var(--bg);
  border: 1px solid var(--line);
  font-size: 12px;
}
img.preview {
  max-width: 100%;
  border-radius: 8px;
  border: 1px solid var(--line);
}
</style>
</head>
<body>
<div id="root" class="app">
  <div class="card"><div class="card-body muted">Loading Jira workspace…</div></div>
</div>
${demoBoot}
<script>
${mcpAppBridgeScript('holtkeeper-jira')}

(function() {
  const root = document.getElementById('root');
  let state = null;
  let modeView = null;
  let editing = false;
  let creating = false;
  let busy = false;
  let flash = '';
  let form = {};

  function catTone(cat) {
    if (cat === 'done') return 'ok';
    if (cat === 'doing') return 'info';
    return '';
  }

  function changeTone(kind) {
    if (kind === 'merge-request') return 'ok';
    if (kind === 'open-merge-request') return 'info';
    return 'warn';
  }

  function changeLabel(kind) {
    if (kind === 'merge-request') return 'Merged';
    if (kind === 'open-merge-request') return 'Open';
    if (kind === 'commit') return 'Direct';
    return kind;
  }

  function fmtBytes(n) {
    if (!n || n < 1024) return (n || 0) + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  function ensureWriteAccess(pendingCall) {
    if (state && state.authMode === 'personal') return true;
    modeView = 'connect';
    form.email = (state && state.auth && state.auth.defaultEmail) || '';
    form.token = '';
    form.pendingCall = pendingCall || (state && state.pendingCall) || null;
    flash = '';
    render();
    return false;
  }

  async function callJira(args) {
    if (busy) return;
    busy = true;
    flash = '';
    render();
    try {
      const res = await bridge.callTool('jira', args);
      if (res && res.structuredContent) {
        state = res.structuredContent;
        modeView = state.view || 'issue';
        editing = false;
        creating = false;
        if (state.notice) flash = state.notice;
      }
    } catch (err) {
      flash = 'Error: ' + (err && err.message ? err.message : String(err));
    } finally {
      busy = false;
      render();
    }
  }

  async function inspectFigma(url) {
    if (busy) return;
    busy = true;
    flash = 'Opening Figma inspection…';
    render();
    try {
      await bridge.callTool('figma', { action: 'inspect', url });
      flash = 'Inspected in Figma tool.';
    } catch (err) {
      flash = 'Error: ' + (err && err.message ? err.message : String(err));
    } finally {
      busy = false;
      render();
    }
  }

  function renderAuthChip() {
    if (!state) return '';
    if (state.authMode === 'personal') {
      const who = (state.me && state.me.displayName) ? (' · ' + state.me.displayName) : '';
      return '<span class="badge ok">Personal token' + bridge.escape(who) + '</span>';
    }
    return '<button class="btn sm" data-act="open-connect">Connect token to edit</button>';
  }

  function renderCodeActivity(activity) {
    if (!activity) return '';
    let html = '<div style="display:flex;flex-direction:column;gap:6px;">';
    html += '<strong style="font-size:12px;">Code & Merge Requests</strong>';
    if (Array.isArray(activity.repos) && activity.repos.length) {
      html += '<div class="row">';
      for (const r of activity.repos) {
        html += '<span class="badge ' + (r.tracked ? 'info' : '') + ' mono">' + bridge.escape(r.repo) + ' (' + r.changes + (r.tracked ? '' : ', untracked') + ')</span>';
      }
      html += '</div>';
    }
    if (Array.isArray(activity.changes)) {
      for (const c of activity.changes.slice(0, 20)) {
        const branch = c.sourceBranch ? (c.sourceBranch + ' → ' + c.branch) : c.branch;
        html += '<div class="att-row"><span class="badge ' + changeTone(c.kind) + '">' + bridge.escape(changeLabel(c.kind)) + '</span>';
        html += '<span class="mono" style="font-weight:600;">' + bridge.escape(c.repo + ' ' + c.id) + '</span>';
        html += '<span style="flex:1;min-width:140px;">' + bridge.escape(c.title) + '</span>';
        html += '<span class="muted mono">' + bridge.escape(branch) + ' · ' + bridge.escape((c.at || '').slice(0, 10)) + '</span>';
        if (c.url) html += '<button class="btn sm" data-link="' + bridge.escape(c.url) + '">Open ↗</button>';
        html += '</div>';
      }
    }
    if (Array.isArray(activity.unmergedBranches) && activity.unmergedBranches.length) {
      html += '<div class="muted" style="font-size:11.5px;margin-top:2px;">Unmerged branches:</div>';
      for (const b of activity.unmergedBranches.slice(0, 10)) {
        html += '<div class="att-row"><span class="badge warn">Branch</span><span class="mono">' + bridge.escape(b.repo + ' · ' + b.branch) + '</span>';
        if (b.url) html += '<button class="btn sm spacer" data-link="' + bridge.escape(b.url) + '">Open ↗</button>';
        html += '</div>';
      }
    }
    if (activity.qaSummary && activity.qaSummary.sections) {
      const s = activity.qaSummary;
      html += '<div class="notice info"><strong>QA Test Notes</strong> (' + bridge.escape((s.at || '').slice(0, 10)) + (s.stale ? ', outdated' : '') + '): ' + bridge.escape(s.sections.overview) + '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderFigmaLinks(links, issueKey) {
    if (!Array.isArray(links) || !links.length) return '';
    let html = '<div style="display:flex;flex-direction:column;gap:6px;">';
    html += '<strong style="font-size:12px;">Figma designs (' + links.length + ')</strong>';
    html += '<div class="figma-grid">';
    for (const link of links) {
      const title = link.nodeName || link.fileName || link.title || link.fileKey;
      html += '<div class="figma-card">';
      html += '<div class="row"><strong>' + bridge.escape(title) + '</strong>';
      if (link.accessRequired) html += '<span class="badge warn">Access required</span>';
      html += '</div>';
      if (link.previewDataUrl || link.thumbnailUrl) {
        html += '<img class="preview" src="' + bridge.escape(link.previewDataUrl || link.thumbnailUrl) + '" alt="' + bridge.escape(title) + '" />';
      }
      html += '<div class="muted mono">' + bridge.escape(link.fileKey + (link.nodeId ? ' · ' + link.nodeId : '')) + '</div>';
      html += '<div class="row">';
      if (link.connected && !link.accessRequired && !link.previewDataUrl && issueKey) {
        html += '<button class="btn sm" data-act="load-figma-preview" data-url="' + bridge.escape(link.url) + '"' + (busy ? ' disabled' : '') + '>Load preview</button>';
      }
      if (link.connected && !link.accessRequired) {
        html += '<button class="btn sm" data-act="inspect-figma" data-url="' + bridge.escape(link.url) + '"' + (busy ? ' disabled' : '') + '>Inspect</button>';
      }
      html += '<button class="btn sm spacer" data-link="' + bridge.escape(link.url) + '">' + (link.accessRequired ? 'Request access ↗' : 'Figma ↗') + '</button>';
      html += '</div></div>';
    }
    html += '</div></div>';
    return html;
  }

  function renderConnect() {
    const auth = (state && state.auth) || {};
    const isCloud = auth.flavor !== 'datacenter';
    const email = form.email !== undefined ? form.email : (auth.defaultEmail || '');
    const tok = form.token || '';
    let html = '<div class="card"><div class="card-head">';
    html += '<div><h2 class="title">Connect your personal Jira token</h2>';
    html += '<div class="muted" style="font-size:12px;">Write actions in Jira run under your own account and permissions.</div></div>';
    html += '<div class="spacer row">';
    if (state && state.view !== 'connect') html += '<button class="btn sm" data-act="back">Back</button>';
    html += '</div></div><div class="card-body">';

    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    if (state && state.reason) html += '<div class="notice warn">' + bridge.escape(state.reason) + '</div>';

    html += '<div class="notice"><div class="row"><strong>How to get your ' + (isCloud ? 'Jira Cloud API token' : 'Jira Personal Access Token') + '</strong>';
    if (auth.tokenHelpUrl) {
      html += '<button class="btn sm spacer" data-link="' + bridge.escape(auth.tokenHelpUrl) + '">Open Jira token page ↗</button>';
    }
    html += '</div><ol style="margin:6px 0 0 18px;padding:0;">';
    if (isCloud) {
      html += '<li>Open Atlassian Account Security → <strong>API tokens</strong> and click <strong>Create API token</strong>.</li>';
      html += '<li>Name it <code>Holtkeeper MCP</code>, copy the token and paste it below with your Atlassian email.</li>';
    } else {
      html += '<li>Open your Jira Profile' + (auth.siteUrl ? ' (<code>' + bridge.escape(auth.siteUrl) + '</code>)' : '') + ' → <strong>Personal Access Tokens</strong>.</li>';
      html += '<li>Create a token named <code>Holtkeeper MCP</code> and paste it below.</li>';
    }
    html += '</ol></div>';

    html += '<div class="grid-2">';
    html += '<label class="field">' + (isCloud ? 'Atlassian email' : 'Email or username (optional for PAT)') + '<input data-field="email" type="email" value="' + bridge.escape(email) + '" placeholder="you@example.com" /></label>';
    html += '<label class="field">' + (isCloud ? 'Jira API token' : 'Personal Access Token') + '<input data-field="token" type="password" value="' + bridge.escape(tok) + '" placeholder="Paste token (encrypted at rest)" /></label>';
    html += '</div>';

    html += '<div class="row">';
    html += '<button class="btn primary" data-act="save-token"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Verifying…' : (form.pendingCall || (state && state.pendingCall) ? 'Verify & apply change' : 'Verify & connect')) + '</button>';
    if (auth.accountSettingsUrl) {
      html += '<button class="btn" data-link="' + bridge.escape(auth.accountSettingsUrl) + '">Open Holtkeeper Account settings ↗</button>';
    }
    html += '</div></div></div>';
    return html;
  }

  function renderCreateForm() {
    let html = '<div class="card"><div class="card-head"><h2 class="title">Create Jira task</h2>';
    html += '<button class="btn sm spacer" data-act="cancel-create">Cancel</button></div>';
    html += '<div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    html += '<div class="grid-2">';
    html += '<label class="field">Project key<input data-field="project" value="' + bridge.escape(form.project || '') + '" placeholder="ABC" /></label>';
    html += '<label class="field">Issue type<input data-field="type" value="' + bridge.escape(form.type || 'Task') + '" placeholder="Task / Bug / Story" /></label>';
    html += '</div>';
    html += '<label class="field">Summary<input data-field="summary" value="' + bridge.escape(form.summary || '') + '" placeholder="Short task summary" /></label>';
    html += '<label class="field">Description<textarea data-field="description" placeholder="Context, acceptance criteria…">' + bridge.escape(form.description || '') + '</textarea></label>';
    html += '<div class="grid-2">';
    html += '<label class="field">Assignee<input data-field="assignee" value="' + bridge.escape(form.assignee || 'me') + '" placeholder="me, email, or colleague name" /></label>';
    html += '<label class="field">Priority<input data-field="priority" value="' + bridge.escape(form.priority || '') + '" placeholder="High / Medium / Low" /></label>';
    html += '<label class="field">Labels (comma-separated)<input data-field="labels" value="' + bridge.escape(form.labels || '') + '" placeholder="checkout, backend" /></label>';
    html += '</div>';
    html += '<div class="row"><button class="btn primary" data-act="submit-create"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Creating…' : 'Create issue') + '</button></div>';
    html += '</div></div>';
    return html;
  }

  function renderList() {
    const issues = Array.isArray(state.issues) ? state.issues : [];
    let html = '<div class="card"><div class="card-head">';
    html += '<div><h2 class="title">' + bridge.escape(state.heading || 'Jira tasks') + ' (' + issues.length + ')</h2>';
    if (state.scopeNote) html += '<div class="muted" style="font-size:11.5px;">' + bridge.escape(state.scopeNote) + '</div>';
    html += '</div><div class="spacer row">' + renderAuthChip();
    html += '<button class="btn sm primary" data-act="start-create">+ New task</button>';
    html += '<button class="btn sm" data-act="refresh-list"' + (busy ? ' disabled' : '') + '>Refresh</button>';
    html += '</div></div>';

    if (flash) html += '<div style="padding:8px 12px 0;"><div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div></div>';

    if (!issues.length) {
      html += '<div class="card-body muted">No matching Jira tasks found.</div>';
    } else {
      html += '<div>';
      for (const item of issues) {
        html += '<div class="issue-row" data-open-issue="' + bridge.escape(item.key) + '">';
        html += '<span class="mono" style="font-weight:600;min-width:68px;">' + bridge.escape(item.key) + '</span>';
        if (item.status) html += '<span class="badge ' + catTone(item.category) + '">' + bridge.escape(item.status) + '</span>';
        if (item.priority) html += '<span class="badge">' + bridge.escape(item.priority) + '</span>';
        html += '<span style="flex:1;min-width:180px;font-weight:500;">' + bridge.escape(item.title) + '</span>';
        if (item.assignee) html += '<span class="muted" style="font-size:12px;">' + bridge.escape(item.assignee.displayName) + '</span>';
        html += '</div>';
      }
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderRecentActivity() {
    const tasks = Array.isArray(state.tasks) ? state.tasks : [];
    let html = '<div class="card"><div class="card-head">';
    html += '<h2 class="title">Recent task activity (' + tasks.length + ')</h2>';
    html += '<button class="btn sm spacer" data-act="to-list">Jira tasks</button></div>';
    if (!tasks.length) {
      html += '<div class="card-body muted">No task changes in the last ' + bridge.escape(state.days || 30) + ' days.</div>';
    } else {
      html += '<div>';
      for (const task of tasks) {
        html += '<div class="issue-row" data-open-issue="' + bridge.escape(task.key) + '">';
        html += '<span class="mono" style="font-weight:600;min-width:68px;">' + bridge.escape(task.key) + '</span>';
        html += '<span style="flex:1;min-width:160px;font-weight:500;">' + bridge.escape(task.title || '(no title)') + '</span>';
        html += '<span class="muted mono">' + bridge.escape((task.repos || []).join(', ')) + '</span>';
        if (task.summary) html += '<span class="badge ' + (task.summary === 'stale' ? 'warn' : 'ok') + '">QA ' + bridge.escape(task.summary) + '</span>';
        html += '</div>';
      }
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderChangesOnly() {
    let html = '<div class="card"><div class="card-head">';
    html += '<h2 class="title">Code & Merge Requests: ' + bridge.escape(state.key || '') + '</h2>';
    html += '<button class="btn sm spacer" data-act="open-issue-key" data-key="' + bridge.escape(state.key || '') + '">Open Jira issue</button></div>';
    html += '<div class="card-body">' + renderCodeActivity(state.codeActivity) + '</div></div>';
    return html;
  }

  function renderIssue() {
    const issue = state.issue;
    if (!issue) return '<div class="card"><div class="card-body muted">Issue not found.</div></div>';
    const comments = Array.isArray(state.comments) ? state.comments : [];
    const transitions = Array.isArray(issue.availableTransitions) ? issue.availableTransitions : [];
    const attachments = Array.isArray(issue.attachments) ? issue.attachments : [];

    let html = '<div class="card"><div class="card-head">';
    html += '<div style="flex:1;min-width:220px;"><div class="row">';
    if (state.cameFromList) html += '<button class="btn sm ghost" data-act="to-list">← Tasks</button>';
    html += '<span class="mono" style="font-weight:700;">' + bridge.escape(issue.key) + '</span>';
    if (issue.type) html += '<span class="badge">' + bridge.escape(issue.type) + '</span>';
    if (issue.status) html += '<span class="badge ' + catTone(issue.category) + '">' + bridge.escape(issue.status) + '</span>';
    if (issue.priority) html += '<span class="badge">' + bridge.escape(issue.priority) + '</span>';
    html += '</div><h2 class="title" style="margin-top:4px;">' + bridge.escape(issue.title) + '</h2></div>';

    html += '<div class="spacer row">' + renderAuthChip();
    html += '<button class="btn sm" data-act="toggle-edit">' + (editing ? 'Cancel edit' : 'Edit') + '</button>';
    html += '<button class="btn sm" data-act="refresh-issue"' + (busy ? ' disabled' : '') + '>Refresh</button>';
    if (issue.url) html += '<button class="btn sm" data-link="' + bridge.escape(issue.url) + '">Jira ↗</button>';
    html += '</div></div>';

    html += '<div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';

    if (transitions.length) {
      html += '<div class="row"><span class="muted" style="font-size:11.5px;">Move to:</span>';
      for (const tr of transitions) {
        html += '<button class="btn sm" data-act="transition" data-status="' + bridge.escape(tr.toStatus) + '"' + (busy ? ' disabled' : '') + '>→ ' + bridge.escape(tr.toStatus) + '</button>';
      }
      html += '</div>';
    }

    if (editing) {
      html += '<div class="notice" style="display:flex;flex-direction:column;gap:8px;">';
      html += '<label class="field">Summary<input data-field="summary" value="' + bridge.escape(form.summary ?? issue.title) + '" /></label>';
      html += '<div class="grid-2">';
      html += '<label class="field">Assignee (name, email, "me" or "none")<input data-field="assignee" value="' + bridge.escape(form.assignee ?? (issue.assignee ? issue.assignee.displayName : '')) + '" /></label>';
      html += '<label class="field">Priority<input data-field="priority" value="' + bridge.escape(form.priority ?? (issue.priority || '')) + '" /></label>';
      html += '<label class="field">Labels (comma-separated)<input data-field="labels" value="' + bridge.escape(form.labels ?? (issue.labels || []).join(', ')) + '" /></label>';
      html += '<label class="field">Property / Custom field (key=value)<input data-field="propPair" value="' + bridge.escape(form.propPair || '') + '" placeholder="Story Points=5" /></label>';
      html += '</div>';
      html += '<label class="field">Description<textarea data-field="description">' + bridge.escape(form.description ?? (issue.description || '')) + '</textarea></label>';
      html += '<div class="row"><button class="btn sm primary" data-act="save-edit"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Saving…' : 'Save changes') + '</button></div>';
      html += '</div>';
    } else {
      html += '<div class="kv">';
      html += '<div class="kv-item"><span class="kv-label">Assignee</span><span>' + bridge.escape(issue.assignee ? issue.assignee.displayName : 'Unassigned') + '</span></div>';
      html += '<div class="kv-item"><span class="kv-label">Reporter</span><span>' + bridge.escape(issue.reporter ? issue.reporter.displayName : '—') + '</span></div>';
      html += '<div class="kv-item"><span class="kv-label">Labels</span><span>' + bridge.escape((issue.labels && issue.labels.length) ? issue.labels.join(', ') : '—') + '</span></div>';
      if (issue.fixVersions && issue.fixVersions.length) {
        html += '<div class="kv-item"><span class="kv-label">Fix version</span><span>' + bridge.escape(issue.fixVersions.join(', ')) + '</span></div>';
      }
      if (issue.customFields) {
        for (const [k, v] of Object.entries(issue.customFields)) {
          html += '<div class="kv-item"><span class="kv-label">' + bridge.escape(k) + '</span><span>' + bridge.escape(typeof v === 'object' ? JSON.stringify(v) : String(v)) + '</span></div>';
        }
      }
      if (issue.properties) {
        for (const [k, v] of Object.entries(issue.properties)) {
          html += '<div class="kv-item"><span class="kv-label">prop:' + bridge.escape(k) + '</span><span class="mono">' + bridge.escape(typeof v === 'object' ? JSON.stringify(v) : String(v)) + '</span></div>';
        }
      }
      html += '</div>';

      if (issue.description) {
        html += '<div style="white-space:pre-wrap;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:var(--bg);">' + bridge.escape(issue.description) + '</div>';
      }
    }

    html += renderFigmaLinks(state.figmaLinks, issue.key);
    html += renderCodeActivity(state.codeActivity);

    html += '<div style="display:flex;flex-direction:column;gap:6px;">';
    html += '<div class="row"><strong style="font-size:12px;">Attachments (' + attachments.length + ')</strong>';
    html += '<label class="btn sm spacer" style="cursor:pointer;">+ Attach file<input type="file" id="att-input" style="display:none;" /></label></div>';
    if (attachments.length) {
      for (const att of attachments) {
        html += '<div class="att-row"><span class="mono">' + bridge.escape(att.filename) + '</span>';
        html += '<span class="muted">' + bridge.escape(att.mimeType) + ' · ' + fmtBytes(att.size) + '</span>';
        html += '<button class="btn sm spacer" data-act="preview-att" data-id="' + bridge.escape(att.id) + '"' + (busy ? ' disabled' : '') + '>Preview</button></div>';
      }
    }
    if (state.attachmentPreview) {
      const ap = state.attachmentPreview;
      if (ap.imageDataUrl) {
        html += '<div><div class="muted mono" style="margin-bottom:4px;">' + bridge.escape(ap.filename) + '</div><img class="preview" src="' + bridge.escape(ap.imageDataUrl) + '" alt="' + bridge.escape(ap.filename) + '" /></div>';
      } else if (ap.textExcerpt) {
        html += '<div><div class="muted mono" style="margin-bottom:4px;">' + bridge.escape(ap.filename) + '</div><pre class="code">' + bridge.escape(ap.textExcerpt) + '</pre></div>';
      }
    }
    html += '</div>';

    html += '<div style="display:flex;flex-direction:column;gap:6px;">';
    html += '<strong style="font-size:12px;">Comments (' + comments.length + ')</strong>';
    for (const c of comments) {
      html += '<div class="comment-box"><div class="row" style="margin-bottom:3px;font-size:11px;color:var(--muted);"><strong style="color:var(--fg);">' + bridge.escape(c.authorName) + '</strong><span class="spacer">' + bridge.escape((c.createdAt || '').slice(0, 16).replace('T', ' ')) + '</span></div>' + bridge.escape(c.body) + '</div>';
    }
    html += '<div style="display:flex;flex-direction:column;gap:6px;margin-top:2px;">';
    html += '<textarea data-field="newComment" placeholder="Write a comment…">' + bridge.escape(form.newComment || '') + '</textarea>';
    html += '<div class="row"><button class="btn sm primary" data-act="post-comment"' + (busy ? ' disabled' : '') + '>Post comment</button></div>';
    html += '</div></div>';

    html += '</div></div>';
    return html;
  }

  function render() {
    if (!state) return;
    if (modeView === 'connect') {
      root.innerHTML = renderConnect();
    } else if (creating) {
      root.innerHTML = renderCreateForm();
    } else if (modeView === 'list') {
      root.innerHTML = renderList();
    } else if (modeView === 'recent_activity') {
      root.innerHTML = renderRecentActivity();
    } else if (modeView === 'changes') {
      root.innerHTML = renderChangesOnly();
    } else {
      root.innerHTML = renderIssue();
    }
    const fileInput = document.getElementById('att-input');
    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file || !state || !state.issue) return;
        if (file.size > 4 * 1024 * 1024) {
          flash = 'Error: Attachment exceeds 4 MB inline upload limit.';
          render();
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const comma = dataUrl.indexOf(',');
          const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
          const args = {
            action: 'attach',
            key: state.issue.key,
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            contentBase64: b64
          };
          if (!ensureWriteAccess({ tool: 'jira', args })) return;
          callJira(args);
        };
        reader.readAsDataURL(file);
      });
    }
  }

  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t && t.dataset && t.dataset.field) {
      form[t.dataset.field] = t.value;
    }
  });

  root.addEventListener('click', async (e) => {
    const row = e.target.closest('[data-open-issue]');
    if (row) {
      const key = row.dataset.openIssue;
      await callJira({ action: 'get', key });
      if (state) state.cameFromList = true;
      render();
      return;
    }
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.link) {
      bridge.openLink(btn.dataset.link);
      return;
    }
    const act = btn.dataset.act;
    if (act === 'open-connect') {
      ensureWriteAccess(null);
    } else if (act === 'open-issue-key') {
      callJira({ action: 'get', key: btn.dataset.key });
    } else if (act === 'load-figma-preview' && state && state.issue) {
      callJira({ action: 'get', key: state.issue.key, figmaUrl: btn.dataset.url });
    } else if (act === 'inspect-figma') {
      inspectFigma(btn.dataset.url);
    } else if (act === 'back') {
      modeView = (state && state.issue) ? 'issue' : 'list';
      render();
    } else if (act === 'save-token') {
      const token = (form.token || '').trim();
      const email = (form.email || '').trim();
      if (!token) {
        flash = 'Error: Paste your Jira API token first.';
        render();
        return;
      }
      busy = true;
      flash = '';
      render();
      try {
        const connected = await bridge.callTool('jira', {
          action: 'account',
          accountAction: 'connect',
          email: email || undefined,
          token
        });
        form.token = '';
        const pending = form.pendingCall || (state && state.pendingCall);
        form.pendingCall = null;
        if (pending && pending.args) {
          busy = false;
          await callJira(pending.args);
          return;
        }
        if (connected && connected.structuredContent) {
          if (state) {
            state.authMode = 'personal';
            state.me = connected.structuredContent.account;
          }
          modeView = (state && state.issue) ? 'issue' : 'list';
          flash = 'Personal Jira token connected.';
        }
      } catch (err) {
        flash = 'Error: ' + (err && err.message ? err.message : String(err));
      } finally {
        busy = false;
        render();
      }
    } else if (act === 'start-create') {
      if (!ensureWriteAccess(null)) return;
      creating = true;
      form = { type: 'Task', assignee: 'me', project: (state && state.defaultProject) || '' };
      render();
    } else if (act === 'cancel-create') {
      creating = false;
      render();
    } else if (act === 'submit-create') {
      const labels = (form.labels || '').split(',').map((s) => s.trim()).filter(Boolean);
      const args = {
        action: 'create',
        project: (form.project || '').trim(),
        type: (form.type || 'Task').trim(),
        summary: (form.summary || '').trim(),
        description: (form.description || '').trim() || undefined,
        assignee: (form.assignee || '').trim() || undefined,
        priority: (form.priority || '').trim() || undefined,
        labels: labels.length ? labels : undefined
      };
      if (!ensureWriteAccess({ tool: 'jira', args })) return;
      callJira(args);
    } else if (act === 'refresh-list') {
      callJira(Object.assign({ action: 'search' }, bridge.input || {}));
    } else if (act === 'to-list') {
      callJira({ action: 'search' });
    } else if (act === 'refresh-issue' && state && state.issue) {
      callJira({ action: 'get', key: state.issue.key });
    } else if (act === 'toggle-edit' && state && state.issue) {
      if (!editing && !ensureWriteAccess(null)) return;
      editing = !editing;
      form = {
        summary: state.issue.title,
        assignee: state.issue.assignee ? (state.issue.assignee.email || state.issue.assignee.displayName) : '',
        priority: state.issue.priority || '',
        labels: (state.issue.labels || []).join(', '),
        description: state.issue.description || '',
        propPair: ''
      };
      render();
    } else if (act === 'save-edit' && state && state.issue) {
      const labels = (form.labels ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const args = {
        action: 'update',
        key: state.issue.key,
        summary: (form.summary ?? state.issue.title).trim(),
        description: form.description ?? '',
        assignee: (form.assignee ?? '').trim() || 'none',
        priority: (form.priority ?? '').trim() || undefined,
        labels
      };
      if (form.propPair && form.propPair.includes('=')) {
        const eq = form.propPair.indexOf('=');
        const k = form.propPair.slice(0, eq).trim();
        const rawV = form.propPair.slice(eq + 1).trim();
        const numV = Number(rawV);
        args.fields = { [k]: (rawV !== '' && !Number.isNaN(numV)) ? numV : rawV };
      }
      if (!ensureWriteAccess({ tool: 'jira', args })) return;
      callJira(args);
    } else if (act === 'transition' && state && state.issue) {
      const args = { action: 'transition', key: state.issue.key, status: btn.dataset.status };
      if (!ensureWriteAccess({ tool: 'jira', args })) return;
      callJira(args);
    } else if (act === 'post-comment' && state && state.issue) {
      const body = (form.newComment || '').trim();
      if (!body) return;
      const args = { action: 'comment', key: state.issue.key, comment: body };
      if (!ensureWriteAccess({ tool: 'jira', args })) return;
      form.newComment = '';
      callJira(args);
    } else if (act === 'preview-att' && state && state.issue) {
      callJira({ action: 'get', key: state.issue.key, attachmentId: btn.dataset.id });
    }
  });

  bridge.start({
    onResult(result) {
      if (result && result.structuredContent) {
        state = result.structuredContent;
        modeView = state.view || (state.issues ? 'list' : 'issue');
        render();
      } else if (result && result.content && result.content[0]) {
        root.innerHTML = '<div class="card"><div class="card-body"><pre class="code">' + bridge.escape(result.content[0].text) + '</pre></div></div>';
      }
    }
  });
})();
</script>
</body>
</html>`
}

export const jiraAppResource: McpResource = {
  name: 'holtkeeper-jira-app',
  title: 'Holtkeeper Jira',
  description:
    'Interactive Jira task viewer, editor, Figma previewer, code activity and token setup.',
  uri: JIRA_APP_URI,
  mimeType: MCP_APP_MIME,
  meta: { ui: { prefersBorder: true } },
  read: () => renderJiraAppHtml(),
}
