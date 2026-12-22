import type { McpResource } from '@holtkeeper/agent-tools'

import {
  JIRA_APP_URI,
  MCP_APP_BASE_CSS,
  MCP_APP_MIME,
  mcpAppBridgeScript,
  withPublicResourceDomain,
} from './bridge.ts'

function renderJiraAppHtml(): string {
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
  padding: 9px 14px;
  border-bottom: 1px solid var(--line);
  cursor: pointer;
}
.issue-row:last-child { border-bottom: 0; }
.issue-row:hover { background: var(--raise); }
.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 8px;
}
.hk-issue-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 268px;
  gap: 14px;
  align-items: start;
}
@media (max-width: 680px) {
  .hk-issue-layout { grid-template-columns: 1fr; }
}
.hk-main-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.hk-side-card {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--sunk);
  overflow: visible;
}
.hk-side-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
  font-weight: 600;
  color: var(--fg);
}
.hk-side-body {
  padding: 6px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.hk-detail-row {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  align-items: center;
  gap: 6px 8px;
  padding: 5px 0;
  border-bottom: 1px solid rgb(255 255 255 / 0.03);
}
.hk-detail-row:last-child { border-bottom: 0; }
.hk-detail-label {
  font-size: 11.5px;
  color: var(--dim);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hk-detail-val {
  min-width: 0;
  font-size: 12.5px;
  color: var(--fg);
  position: relative;
}
.hk-picker-wrap {
  position: relative;
  width: 100%;
}
.hk-picker-trigger {
  width: 100%;
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 26px;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--fg);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
}
.hk-picker-trigger:hover {
  background: var(--raise);
  border-color: var(--line);
}
.hk-picker-trigger.bordered {
  background: var(--raise);
  border-color: var(--line-strong);
  height: 28px;
}
.hk-popover {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  min-width: 220px;
  z-index: 80;
  border-radius: 9px;
  border: 1px solid var(--line-strong);
  background: var(--panel);
  box-shadow: 0 12px 28px -8px rgb(0 0 0 / 0.55);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.hk-popover.right { left: auto; right: 0; }
.hk-pop-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 210px;
  overflow-y: auto;
}
.hk-pop-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.hk-pop-item:hover { background: var(--raise); }
.hk-pop-sub {
  font-size: 11px;
  color: var(--dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hk-status-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 5px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.01em;
  text-transform: uppercase;
  cursor: pointer;
  border: 1px solid var(--line-strong);
  background: var(--chip);
  color: var(--muted);
}
.hk-status-btn.ok { color: var(--ok); background: var(--ok-soft); border-color: color-mix(in oklab, var(--ok) 28%, transparent); }
.hk-status-btn.info { color: var(--info); background: var(--info-soft); border-color: color-mix(in oklab, var(--info) 28%, transparent); }
.hk-status-btn:hover { filter: brightness(1.1); }
.desc-box {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--sunk);
}
.comment-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--sunk);
  border: 1px solid var(--line);
}
.att-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--sunk);
  border: 1px solid var(--line);
  font-size: 12px;
}
.hk-link-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.hk-link-group-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--dim);
  text-transform: lowercase;
  padding-top: 2px;
}
.hk-link-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: var(--sunk);
  font-size: 12px;
}
.hk-link-row:hover { border-color: var(--line-strong); }
.hk-link-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg);
}
.hk-prog {
  height: 4px;
  border-radius: 999px;
  background: var(--chip);
  overflow: hidden;
  width: 72px;
}
.hk-prog-fill {
  height: 100%;
  background: var(--ok);
}
.hk-inline-select {
  height: 24px;
  font-size: 12px;
  padding: 0 6px;
  background: var(--panel);
  border-color: var(--line);
}
.hk-inline-select:hover { border-color: var(--line-strong); }
.hk-field-input {
  height: 25px;
  font-size: 12px;
  padding: 0 7px;
}
.hk-composer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--line-strong);
  background: var(--raise);
}
</style>
</head>
<body>
<div id="root" class="app">
  <div class="card"><div class="card-body muted">Loading Jira workspace…</div></div>
</div>
<script>
${mcpAppBridgeScript('holtkeeper-jira')}

(function() {
  const root = document.getElementById('root');
  let state = null;
  let modeView = null;
  let editing = false;
  let editingFields = false;
  let showEmptyFields = false;
  let creating = false;
  let statusMenuOpen = false;
  let linkComposerOpen = false;
  let subtaskOpen = false;
  let editingCommentId = null;
  let busy = false;
  let flash = '';
  let form = {};
  let fieldDraft = {};
  let commentDraft = {};
  let subtaskDraft = { summary: '', assignee: '', assigneeLabel: 'Unassigned', assigneeAvatar: '' };
  let linkDraft = { linkType: '', query: '', targetKey: '', results: [], searching: false };
  let userPicker = { key: null, query: '', results: [], loading: false };
  let userTimer = null;
  let linkTimer = null;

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

  function isIsoDateString(val) {
    return typeof val === 'string' && /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}/.test(val);
  }

  function cleanScalar(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    if (Array.isArray(val)) {
      const parts = val.filter((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean');
      return parts.length === val.length && parts.length > 0 ? parts.join(', ') : '';
    }
    if (typeof val === 'object') return '';
    const trimmed = String(val).trim();
    if (!trimmed || trimmed === 'null' || trimmed === '{}' || trimmed === '[]') return '';
    if (/^\\d+\\|[0-9a-z]+:[0-9a-z]*$/i.test(trimmed)) return '';
    if (/^\\s*(?:\\{[\\s\\S]*\\}|\\[[\\s\\S]*\\])\\s*$/.test(trimmed)) return '';
    if (isIsoDateString(trimmed)) return ui.fmtDate(trimmed);
    return trimmed;
  }

  function getFieldDefs(issue) {
    if (Array.isArray(issue.customFieldDefs) && issue.customFieldDefs.length) {
      return issue.customFieldDefs.filter((f) => {
        const lower = (f.name || '').trim().toLowerCase();
        return lower !== 'rank' && lower !== 'global rank' && lower !== 'development' && !lower.startsWith('[chart]') && lower !== 'days since last comment';
      });
    }
    const defs = [];
    for (const [k, v] of Object.entries(issue.customFields || {})) {
      const lower = k.trim().toLowerCase();
      if (lower === 'rank' || lower === 'global rank' || lower === 'development' || lower.startsWith('[chart]') || lower === 'days since last comment') continue;
      const text = cleanScalar(v);
      if (!text) continue;
      defs.push({
        id: k,
        name: k,
        kind: (text.length > 90 || text.includes('\\n')) ? 'textarea' : (typeof v === 'number' ? 'number' : (Array.isArray(v) ? 'tags' : 'text')),
        value: typeof v === 'number' || Array.isArray(v) ? v : text,
        editable: true
      });
    }
    return defs;
  }

  function getCleanProps(issue) {
    const out = [];
    for (const [k, v] of Object.entries(issue.properties || {})) {
      if (/^(?:com\\.atlassian\\.|ari:|jira\\.|sd\\.|jsd\\.|opsbar|hipchat|tempo)/i.test(k) || k.includes('::extension/') || k.includes('/static/')) continue;
      const text = cleanScalar(v);
      if (!text || text.length > 90) continue;
      out.push({ key: k, value: text });
    }
    return out;
  }

  function getRelationshipChoices() {
    const raw = (state && Array.isArray(state.linkTypes) && state.linkTypes.length)
      ? state.linkTypes
      : [
          { name: 'Blocks', outward: 'blocks', inward: 'is blocked by' },
          { name: 'Relates', outward: 'relates to', inward: 'relates to' },
          { name: 'Duplicate', outward: 'duplicates', inward: 'is duplicated by' }
        ];
    const seen = new Set();
    const out = [];
    for (const t of raw) {
      if (t.outward && !seen.has(t.outward.toLowerCase())) {
        seen.add(t.outward.toLowerCase());
        out.push(t.outward);
      }
      if (t.inward && !seen.has(t.inward.toLowerCase())) {
        seen.add(t.inward.toLowerCase());
        out.push(t.inward);
      }
    }
    return out;
  }

  function ensureWriteAccess() {
    if (state && state.authMode === 'personal') return true;
    modeView = 'connect';
    flash = '';
    render();
    return false;
  }

  async function callJira(tool, args) {
    if (busy) return;
    busy = true;
    flash = '';
    statusMenuOpen = false;
    userPicker = { key: null, query: '', results: [], loading: false };
    render();
    try {
      const res = await bridge.callTool(tool, args);
      if (res && res.structuredContent) {
        state = res.structuredContent;
        modeView = state.view || 'issue';
        editing = false;
        editingFields = false;
        creating = false;
        editingCommentId = null;
        if (state.notice) flash = state.notice;
      }
    } catch (err) {
      flash = 'Error: ' + (err && err.message ? err.message : String(err));
    } finally {
      busy = false;
      render();
    }
  }

  async function runSideTool(tool, args, pendingMsg, doneMsg) {
    if (busy) return;
    busy = true;
    flash = pendingMsg;
    render();
    try {
      await bridge.callTool(tool, args);
      flash = doneMsg;
    } catch (err) {
      flash = 'Error: ' + (err && err.message ? err.message : String(err));
    } finally {
      busy = false;
      render();
    }
  }

  function updateUserPopoverDom() {
    const listEl = document.getElementById('hk-user-pop-list');
    if (!listEl) return;
    let html = '';
    if (state && state.me) {
      html += '<button class="hk-pop-item" data-pick-user="me" data-pick-name="' + bridge.escape(state.me.displayName) + '" data-pick-avatar="' + bridge.escape(state.me.avatarUrl || '') + '">';
      html += ui.avatar(state.me.displayName, state.me.avatarUrl, 'xs');
      html += '<span><strong>Assign to me</strong> <span class="dim">(' + bridge.escape(state.me.displayName) + ')</span></span></button>';
    }
    html += '<button class="hk-pop-item" data-pick-user="none" data-pick-name="Unassigned" data-pick-avatar="">';
    html += '<span class="hk-avatar-wrap xs"><span>—</span></span><span class="muted">Unassigned</span></button>';
    if (userPicker.loading) {
      html += '<div class="muted" style="padding:6px 8px;font-size:11.5px;">Searching users…</div>';
    } else if (userPicker.results.length) {
      for (const u of userPicker.results) {
        html += '<button class="hk-pop-item" data-pick-user="' + bridge.escape(u.id) + '" data-pick-name="' + bridge.escape(u.displayName) + '" data-pick-avatar="' + bridge.escape(u.avatarUrl || '') + '">';
        html += ui.avatar(u.displayName, u.avatarUrl, 'xs');
        html += '<span style="min-width:0;flex:1;"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + bridge.escape(u.displayName) + '</div>';
        if (u.email || u.username) html += '<div class="hk-pop-sub">' + bridge.escape(u.email || u.username) + '</div>';
        html += '</span></button>';
      }
    } else if (userPicker.query.trim()) {
      html += '<div class="muted" style="padding:6px 8px;font-size:11.5px;">No matching users.</div>';
    }
    listEl.innerHTML = html;
  }

  async function fetchAssignableUsers(query) {
    userPicker.loading = true;
    updateUserPopoverDom();
    try {
      const issue = state && state.issue;
      const res = await bridge.callTool('jira_read', {
        action: 'users',
        ...(issue ? { key: issue.key, project: issue.projectKey } : (form.project ? { project: form.project } : {})),
        ...(query.trim() ? { query: query.trim() } : {}),
        limit: 12
      });
      userPicker.results = (res && res.structuredContent && Array.isArray(res.structuredContent.users))
        ? res.structuredContent.users
        : [];
    } catch {
      userPicker.results = [];
    } finally {
      userPicker.loading = false;
      updateUserPopoverDom();
    }
  }

  function updateLinkResultsDom() {
    const listEl = document.getElementById('hk-link-results');
    if (!listEl) return;
    if (linkDraft.searching) {
      listEl.innerHTML = '<div class="muted" style="padding:5px 7px;font-size:11.5px;">Searching issues…</div>';
      return;
    }
    if (!linkDraft.results.length) {
      listEl.innerHTML = linkDraft.query.trim()
        ? '<div class="muted" style="padding:5px 7px;font-size:11.5px;">No issues matched. Enter an exact key like BCT-5400.</div>'
        : '';
      return;
    }
    listEl.innerHTML = linkDraft.results.map((item) =>
      '<button class="hk-pop-item" data-pick-link-key="' + bridge.escape(item.key) + '">' +
        '<span class="mono" style="font-weight:600;">' + bridge.escape(item.key) + '</span>' +
        '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + bridge.escape(item.title) + '</span>' +
        (item.status ? '<span class="tag ' + catTone(item.category) + '">' + bridge.escape(item.status) + '</span>' : '') +
      '</button>'
    ).join('');
  }

  async function fetchIssuesForLink(query) {
    const trimmed = query.trim();
    if (!trimmed) {
      linkDraft.results = [];
      linkDraft.searching = false;
      updateLinkResultsDom();
      return;
    }
    linkDraft.searching = true;
    updateLinkResultsDom();
    try {
      const isKeyLike = /^[A-Za-z][A-Za-z0-9_]+-\\d+$/i.test(trimmed);
      const args = isKeyLike
        ? { action: 'search', assignee: 'any', status: 'all', jql: 'key = "' + trimmed.toUpperCase() + '"', limit: 5 }
        : { action: 'search', assignee: 'any', status: 'all', query: trimmed, limit: 8 };
      const res = await bridge.callTool('jira_read', args);
      const items = (res && res.structuredContent && Array.isArray(res.structuredContent.issues))
        ? res.structuredContent.issues
        : [];
      const selfKey = state && state.issue ? state.issue.key : '';
      linkDraft.results = items.filter((i) => i.key !== selfKey);
    } catch {
      linkDraft.results = [];
    } finally {
      linkDraft.searching = false;
      updateLinkResultsDom();
    }
  }

  function renderUserPopover(pickerKey, alignRight) {
    if (userPicker.key !== pickerKey) return '';
    return '<div class="hk-popover' + (alignRight ? ' right' : '') + '" data-popover="user">' +
      '<input id="hk-user-search" data-user-search="1" value="' + bridge.escape(userPicker.query) + '" placeholder="Search user…" autocomplete="off" />' +
      '<div class="hk-pop-list" id="hk-user-pop-list"></div></div>';
  }

  function renderAuthChip() {
    if (!state) return '';
    if (state.authMode === 'personal' && state.me) {
      return '<span class="tag ok">' + ui.avatar(state.me.displayName, state.me.avatarUrl, 'xs') + '<span>' + bridge.escape(state.me.displayName) + '</span></span>';
    }
    if (state.authMode === 'personal') return '<span class="tag ok"><span class="dot"></span>Personal token</span>';
    return '<button class="btn sm" data-act="open-connect">Connect token</button>';
  }

  function renderConfluenceLinks(links) {
    if (!Array.isArray(links) || !links.length) return '';
    let html = '<section class="hk-section"><div class="hk-section-head">';
    html += '<h3 class="hk-section-title">Confluence pages <span class="hk-count">' + links.length + '</span></h3></div>';
    html += '<div class="hk-media-grid">';
    for (const link of links) {
      const title = link.title || link.pageId || 'Confluence page';
      html += '<div class="hk-media-card"><div class="hk-media-body">';
      html += '<div class="row" style="gap:5px;flex-wrap:nowrap;">';
      if (link.spaceKey) html += '<span class="tag info mono">' + bridge.escape(link.spaceKey) + '</span>';
      html += '<span class="hk-media-title" title="' + bridge.escape(title) + '">' + bridge.escape(title) + '</span></div>';
      html += '<div class="row" style="gap:5px;">';
      if (link.anchor) html += '<span class="tag code">#' + bridge.escape(link.anchor) + '</span>';
      if (link.version) html += '<span class="muted" style="font-size:11px;">v' + bridge.escape(link.version) + '</span>';
      if (link.updatedAt) html += '<span class="muted" style="font-size:11px;">' + bridge.escape(ui.fmtDate(link.updatedAt)) + '</span>';
      if (link.accessRequired) html += '<span class="tag warn">Access required</span>';
      else if (!link.connected) html += '<span class="tag">Connect token</span>';
      html += '</div>';
      if (link.excerpt) html += '<div class="hk-excerpt">' + bridge.escape(link.excerpt) + '</div>';
      html += '<div class="row" style="margin-top:2px;">';
      if (link.connected && !link.accessRequired) {
        html += '<button class="btn sm" data-act="read-confluence" data-url="' + bridge.escape(link.url) + '"' + (busy ? ' disabled' : '') + '>Read</button>';
      }
      html += '<button class="btn sm ghost spacer" data-link="' + bridge.escape(link.url) + '">Confluence ↗</button>';
      html += '</div></div></div>';
    }
    html += '</div></section>';
    return html;
  }

  function renderFigmaLinks(links) {
    if (!Array.isArray(links) || !links.length) return '';
    let html = '<section class="hk-section"><div class="hk-section-head">';
    html += '<h3 class="hk-section-title">Figma designs <span class="hk-count">' + links.length + '</span></h3></div>';
    html += '<div class="hk-media-grid">';
    for (const link of links) {
      const title = link.nodeName || link.fileName || link.title || link.fileKey;
      const thumb = link.previewUrl || link.previewDataUrl || link.thumbnailUrl;
      html += '<div class="hk-media-card">';
      if (thumb) {
        html += '<img class="hk-media-thumb" src="' + bridge.escape(thumb) + '" alt="' + bridge.escape(title) + '" data-zoom-src="' + bridge.escape(thumb) + '" data-zoom-title="' + bridge.escape(title) + '" />';
      }
      html += '<div class="hk-media-body">';
      html += '<div class="hk-media-title" title="' + bridge.escape(title) + '">' + bridge.escape(title) + '</div>';
      html += '<div class="row" style="gap:5px;">';
      if (link.fileName && link.nodeName && link.fileName !== link.nodeName) {
        html += '<span class="muted" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + bridge.escape(link.fileName) + '</span>';
      }
      if (link.nodeId) html += '<span class="tag mono">' + bridge.escape(link.nodeId) + '</span>';
      if (link.accessRequired) html += '<span class="tag warn">Access required</span>';
      html += '</div>';
      html += '<div class="row" style="margin-top:2px;">';
      if (link.connected && !link.accessRequired) {
        html += '<button class="btn sm" data-act="inspect-figma" data-url="' + bridge.escape(link.url) + '"' + (busy ? ' disabled' : '') + '>Inspect</button>';
      }
      html += '<button class="btn sm ghost spacer" data-link="' + bridge.escape(link.url) + '">' + (link.accessRequired ? 'Request ↗' : 'Figma ↗') + '</button>';
      html += '</div></div></div>';
    }
    html += '</div></section>';
    return html;
  }

  function renderCodeActivity(activity) {
    if (!activity) return '';
    let html = '<section class="hk-section"><div class="hk-section-head">';
    html += '<h3 class="hk-section-title">Code & Merge Requests</h3></div>';
    if (Array.isArray(activity.repos) && activity.repos.length) {
      html += '<div class="row">';
      for (const r of activity.repos) {
        html += '<span class="tag ' + (r.tracked ? 'info' : '') + ' mono">' + bridge.escape(r.repo) + ' · ' + r.changes + (r.tracked ? '' : ' untracked') + '</span>';
      }
      html += '</div>';
    }
    if (Array.isArray(activity.changes)) {
      for (const c of activity.changes.slice(0, 20)) {
        const branch = c.sourceBranch ? (c.sourceBranch + ' → ' + c.branch) : c.branch;
        html += '<div class="att-row"><span class="tag ' + changeTone(c.kind) + '"><span class="dot"></span>' + bridge.escape(changeLabel(c.kind)) + '</span>';
        html += '<span class="mono" style="font-weight:600;">' + bridge.escape(c.repo + ' ' + c.id) + '</span>';
        html += '<span style="flex:1;min-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + bridge.escape(c.title) + '</span>';
        html += '<span class="muted mono" style="font-size:11px;">' + bridge.escape(branch) + ' · ' + bridge.escape((c.at || '').slice(0, 10)) + '</span>';
        if (c.url) html += '<button class="btn sm ghost" data-link="' + bridge.escape(c.url) + '">Open ↗</button>';
        html += '</div>';
      }
    }
    if (Array.isArray(activity.unmergedBranches) && activity.unmergedBranches.length) {
      for (const b of activity.unmergedBranches.slice(0, 10)) {
        html += '<div class="att-row"><span class="tag warn">Branch</span><span class="mono">' + bridge.escape(b.repo + ' · ' + b.branch) + '</span>';
        if (b.url) html += '<button class="btn sm ghost spacer" data-link="' + bridge.escape(b.url) + '">Open ↗</button>';
        html += '</div>';
      }
    }
    if (activity.qaSummary && activity.qaSummary.sections) {
      const s = activity.qaSummary;
      html += '<div class="notice info"><strong>QA Test Notes</strong> (' + bridge.escape((s.at || '').slice(0, 10)) + (s.stale ? ', outdated' : '') + '): ' + bridge.escape(s.sections.overview) + '</div>';
    }
    html += '</section>';
    return html;
  }

  function renderRelatedContext(related) {
    if (!related || (!related.parent && !(Array.isArray(related.epicIssues) && related.epicIssues.length))) return '';
    let html = '<section class="hk-section"><div class="hk-section-head">';
    const title = related.relationKind === 'epic-children'
      ? 'Epic children'
      : 'Parent & Epic siblings';
    const count = Array.isArray(related.epicIssues) ? related.epicIssues.length : 0;
    html += '<h3 class="hk-section-title">' + bridge.escape(title) + (count ? ' <span class="hk-count">' + count + '</span>' : '') + '</h3></div>';
    if (related.parent) {
      const p = related.parent;
      html += '<div class="desc-box" style="padding:8px 10px;">';
      html += '<div class="row" style="gap:6px;">';
      html += '<a href="#" class="tag mono" data-open-issue="' + bridge.escape(p.key) + '">' + bridge.escape(p.key) + '</a>';
      html += '<strong style="font-size:12px;">' + bridge.escape(p.title) + '</strong>';
      if (p.status) html += '<span class="tag">' + bridge.escape(p.status) + '</span>';
      html += '</div>';
      if (p.descriptionExcerpt) {
        html += '<div class="muted" style="font-size:11.5px;margin-top:4px;white-space:pre-wrap;">' + bridge.escape(p.descriptionExcerpt) + '</div>';
      }
      if (Array.isArray(p.links) && p.links.length) {
        html += '<div class="row" style="gap:4px;margin-top:5px;">';
        for (const pl of p.links.slice(0, 6)) {
          html += '<a href="#" class="tag mono" data-open-issue="' + bridge.escape(pl.key) + '" title="' + bridge.escape((pl.type || '') + ' ' + (pl.title || '')) + '">' + bridge.escape(pl.key) + (pl.status ? ' · ' + bridge.escape(pl.status) : '') + '</a>';
        }
        html += '</div>';
      }
      html += '</div>';
    }
    if (Array.isArray(related.epicIssues) && related.epicIssues.length) {
      for (const s of related.epicIssues.slice(0, 12)) {
        html += '<div class="hk-link-row" style="cursor:pointer;" data-open-issue="' + bridge.escape(s.key) + '">';
        html += '<span class="mono" style="font-weight:600;min-width:68px;">' + bridge.escape(s.key) + '</span>';
        html += '<span class="hk-link-title" title="' + bridge.escape(s.title) + '">' + bridge.escape(s.title) + '</span>';
        if (s.status) html += '<span class="tag ' + catTone(s.category) + '">' + bridge.escape(s.status) + '</span>';
        html += '</div>';
      }
    }
    html += '</section>';
    return html;
  }

  function renderSubtasks(issue) {
    const subtasks = Array.isArray(issue.subtasks) ? issue.subtasks : [];
    if (!subtasks.length && !subtaskOpen) return '';
    const doneCount = subtasks.filter((s) => s.category === 'done').length;
    const pct = subtasks.length ? Math.round((doneCount / subtasks.length) * 100) : 0;
    let html = '<section class="hk-section"><div class="hk-section-head">';
    html += '<h3 class="hk-section-title">Subtasks <span class="hk-count">' + subtasks.length + '</span></h3>';
    html += '<div class="row">';
    if (subtasks.length) {
      html += '<span class="muted" style="font-size:11px;">' + doneCount + '/' + subtasks.length + ' done</span>';
      html += '<span class="hk-prog"><span class="hk-prog-fill" style="width:' + pct + '%;display:block;"></span></span>';
    }
    html += '<button class="btn sm" data-act="toggle-subtask">' + (subtaskOpen ? 'Close' : '+ Subtask') + '</button></div></div>';

    for (const sub of subtasks) {
      html += '<div class="hk-link-row" style="cursor:pointer;" data-open-issue="' + bridge.escape(sub.key) + '">';
      html += '<span class="mono" style="font-weight:600;min-width:68px;">' + bridge.escape(sub.key) + '</span>';
      html += '<span class="hk-link-title">' + bridge.escape(sub.title) + '</span>';
      if (sub.status) html += '<span class="tag ' + catTone(sub.category) + '">' + bridge.escape(sub.status) + '</span>';
      html += '</div>';
    }

    if (subtaskOpen) {
      html += '<div class="hk-composer">';
      html += '<div class="grid-2">';
      html += '<input data-subtask-field="summary" value="' + bridge.escape(subtaskDraft.summary) + '" placeholder="Subtask summary…" />';
      html += '<div class="hk-picker-wrap"><button class="hk-picker-trigger bordered" data-open-user-picker="subtask">' +
        (subtaskDraft.assignee ? ui.person(subtaskDraft.assigneeLabel, subtaskDraft.assigneeAvatar, 'xs') : '<span class="muted">Assignee</span>') +
        '<span class="dim">▾</span></button>' + renderUserPopover('subtask', true) + '</div>';
      html += '</div>';
      html += '<div class="row"><button class="btn sm primary" data-act="submit-subtask"' + (busy ? ' disabled' : '') + '>Create subtask</button></div>';
      html += '</div>';
    }
    html += '</section>';
    return html;
  }

  function renderLinkedIssues(issue) {
    const links = Array.isArray(issue.links) ? issue.links : [];
    const grouped = new Map();
    for (const l of links) {
      const group = l.type || 'relates to';
      if (!grouped.has(group)) grouped.set(group, []);
      grouped.get(group).push(l);
    }
    let html = '<section class="hk-section"><div class="hk-section-head">';
    html += '<h3 class="hk-section-title">Linked issues <span class="hk-count">' + links.length + '</span></h3>';
    html += '<button class="btn sm" data-act="toggle-link">' + (linkComposerOpen ? 'Close' : '+ Link issue') + '</button></div>';

    if (linkComposerOpen) {
      const choices = getRelationshipChoices();
      if (!linkDraft.linkType) linkDraft.linkType = choices[0] || 'relates to';
      html += '<div class="hk-composer">';
      html += '<div class="grid-2">';
      html += '<label class="field">Relationship<select data-link-field="linkType">';
      for (const rel of choices) {
        html += '<option value="' + bridge.escape(rel) + '"' + (linkDraft.linkType === rel ? ' selected' : '') + '>' + bridge.escape(rel) + '</option>';
      }
      html += '</select></label>';
      html += '<label class="field">Issue key or search<input data-link-field="query" value="' + bridge.escape(linkDraft.query) + '" placeholder="Search or type BCT-5400" autocomplete="off" /></label>';
      html += '</div>';
      html += '<div class="hk-pop-list" id="hk-link-results"></div>';
      html += '<div class="row">';
      if (linkDraft.targetKey) html += '<span class="tag info mono">Target: ' + bridge.escape(linkDraft.targetKey) + '</span>';
      html += '<button class="btn sm primary spacer" data-act="submit-link"' + (busy ? ' disabled' : '') + '>Link</button></div>';
      html += '</div>';
    }

    if (!links.length && !linkComposerOpen) {
      html += '<div class="dim" style="font-size:12px;">No linked issues.</div>';
    }
    for (const [rel, items] of grouped.entries()) {
      html += '<div class="hk-link-group"><div class="hk-link-group-label">' + bridge.escape(rel) + '</div>';
      for (const l of items) {
        html += '<div class="hk-link-row">';
        html += '<a href="#" class="mono" style="font-weight:600;min-width:68px;" data-open-issue="' + bridge.escape(l.key) + '">' + bridge.escape(l.key) + '</a>';
        html += '<span class="hk-link-title" title="' + bridge.escape(l.title || '') + '">' + bridge.escape(l.title || l.key) + '</span>';
        if (l.status) html += '<span class="tag ' + catTone(l.category) + '">' + bridge.escape(l.status) + '</span>';
        html += '<button class="btn sm ghost" data-act="unlink-issue" data-link-id="' + bridge.escape(l.id || '') + '" data-link-key="' + bridge.escape(l.key) + '" title="Remove link">×</button>';
        html += '</div>';
      }
      html += '</div>';
    }
    html += '</section>';
    return html;
  }

  function renderAttachments(attachments, preview) {
    const images = attachments.filter((a) => Boolean(a.previewUrl || a.previewDataUrl));
    const files = attachments.filter((a) => !(a.previewUrl || a.previewDataUrl));
    let html = '<section class="hk-section"><div class="hk-section-head">';
    html += '<h3 class="hk-section-title">Attachments <span class="hk-count">' + attachments.length + '</span></h3>';
    html += '<label class="btn sm" style="cursor:pointer;">+ Attach file<input type="file" id="att-input" style="display:none;" /></label></div>';

    if (images.length) {
      html += '<div class="hk-att-grid">';
      for (const att of images) {
        const src = att.previewUrl || att.previewDataUrl;
        html += '<div class="hk-att-card">';
        html += '<img class="hk-att-thumb" src="' + bridge.escape(src) + '" alt="' + bridge.escape(att.filename) + '" data-zoom-src="' + bridge.escape(src) + '" data-zoom-title="' + bridge.escape(att.filename) + '"' + (att.downloadUrl ? ' data-zoom-download="' + bridge.escape(att.downloadUrl) + '"' : '') + ' />';
        html += '<div class="hk-att-foot"><span class="hk-att-name" title="' + bridge.escape(att.filename) + '">' + bridge.escape(att.filename) + '</span>';
        html += '<span class="dim" style="font-size:10.5px;">' + ui.fmtBytes(att.size) + '</span>';
        if (att.downloadUrl) html += '<button class="btn sm ghost" data-link="' + bridge.escape(att.downloadUrl) + '" title="Download">↓</button>';
        html += '</div></div>';
      }
      html += '</div>';
    }

    for (const att of files) {
      const isImg = /^image\\//i.test(att.mimeType || '');
      html += '<div class="att-row"><span style="font-weight:500;">' + bridge.escape(att.filename) + '</span>';
      html += '<span class="dim" style="font-size:11.5px;">' + bridge.escape(att.mimeType) + ' · ' + ui.fmtBytes(att.size) + '</span>';
      html += '<div class="spacer row" style="gap:4px;">';
      html += '<button class="btn sm" data-act="preview-att" data-id="' + bridge.escape(att.id) + '"' + (busy ? ' disabled' : '') + '>' + (isImg ? 'Preview' : 'Inspect') + '</button>';
      if (att.downloadUrl) html += '<button class="btn sm ghost" data-link="' + bridge.escape(att.downloadUrl) + '">Download ↓</button>';
      html += '</div></div>';
    }

    if (preview && !attachments.some((a) => a.id === preview.id && (a.previewUrl || a.previewDataUrl))) {
      const pSrc = preview.previewUrl || preview.imageDataUrl;
      if (pSrc) {
        html += '<img class="cf-inline-img" src="' + bridge.escape(pSrc) + '" alt="' + bridge.escape(preview.filename) + '" data-zoom-src="' + bridge.escape(pSrc) + '" data-zoom-title="' + bridge.escape(preview.filename) + '"' + (preview.downloadUrl ? ' data-zoom-download="' + bridge.escape(preview.downloadUrl) + '"' : '') + ' />';
      } else if (preview.textExcerpt) {
        html += '<div><div class="muted mono" style="margin-bottom:4px;">' + bridge.escape(preview.filename) + '</div><pre class="code">' + bridge.escape(preview.textExcerpt) + '</pre></div>';
      }
      if (preview.visualDescription) {
        html += '<div class="notice info" style="white-space:pre-wrap;"><strong>Visual description & OCR</strong>\\n' + bridge.escape(preview.visualDescription) + '</div>';
      }
    }
    html += '</section>';
    return html;
  }

  function renderSidebarFieldInput(f) {
    const val = fieldDraft[f.id] !== undefined ? fieldDraft[f.id] : f.value;
    if (f.kind === 'option' && Array.isArray(f.options) && f.options.length) {
      let html = '<select class="hk-field-input" data-cf-field="' + bridge.escape(f.id) + '">';
      html += '<option value="">—</option>';
      for (const opt of f.options) {
        html += '<option value="' + bridge.escape(opt.value) + '"' + (String(val ?? '') === opt.value ? ' selected' : '') + '>' + bridge.escape(opt.value) + '</option>';
      }
      return html + '</select>';
    }
    if (f.kind === 'multi-option' || f.kind === 'tags') {
      const joined = Array.isArray(val) ? val.join(', ') : String(val ?? '');
      return '<input class="hk-field-input" data-cf-field="' + bridge.escape(f.id) + '" value="' + bridge.escape(joined) + '" placeholder="tag1, tag2" />';
    }
    if (f.kind === 'user') {
      const p = (val && typeof val === 'object') ? val : null;
      const pkKey = 'cf:' + f.id;
      return '<div class="hk-picker-wrap"><button class="hk-picker-trigger bordered" data-open-user-picker="' + bridge.escape(pkKey) + '">' +
        (p ? ui.person(p.displayName, p.avatarUrl, 'xs') : '<span class="muted">Select user</span>') +
        '<span class="dim">▾</span></button>' + renderUserPopover(pkKey, true) + '</div>';
    }
    if (f.kind === 'number') {
      return '<input class="hk-field-input" type="number" step="any" data-cf-field="' + bridge.escape(f.id) + '" value="' + bridge.escape(val ?? '') + '" />';
    }
    if (f.kind === 'date' || f.kind === 'datetime') {
      const dateVal = typeof val === 'string' ? val.slice(0, 10) : '';
      return '<input class="hk-field-input" type="date" data-cf-field="' + bridge.escape(f.id) + '" value="' + bridge.escape(dateVal) + '" />';
    }
    return '<input class="hk-field-input" data-cf-field="' + bridge.escape(f.id) + '" value="' + bridge.escape(val ?? '') + '" />';
  }

  function renderSidebarFieldValue(f) {
    if (f.value === null || f.value === undefined || f.value === '') {
      return '<span class="dim">—</span>';
    }
    if (f.kind === 'user' && typeof f.value === 'object') {
      const pkKey = 'cf:' + f.id;
      if (f.editable) {
        return '<div class="hk-picker-wrap"><button class="hk-picker-trigger" data-open-user-picker="' + bridge.escape(pkKey) + '">' +
          ui.person(f.value.displayName, f.value.avatarUrl, 'xs') + '<span class="dim">▾</span></button>' +
          renderUserPopover(pkKey, true) + '</div>';
      }
      return ui.person(f.value.displayName, f.value.avatarUrl, 'xs');
    }
    if (f.kind === 'issue') {
      return '<a href="#" class="tag mono" data-open-issue="' + bridge.escape(String(f.value)) + '">' + bridge.escape(String(f.value)) + '</a>';
    }
    if (f.kind === 'option') {
      if (f.editable && Array.isArray(f.options) && f.options.length) {
        let html = '<select class="hk-inline-select" data-inline-cf="' + bridge.escape(f.id) + '">';
        html += '<option value="">—</option>';
        for (const opt of f.options) {
          html += '<option value="' + bridge.escape(opt.value) + '"' + (String(f.value) === opt.value ? ' selected' : '') + '>' + bridge.escape(opt.value) + '</option>';
        }
        return html + '</select>';
      }
      return '<span class="tag">' + bridge.escape(String(f.value)) + '</span>';
    }
    if ((f.kind === 'multi-option' || f.kind === 'tags') && Array.isArray(f.value)) {
      return '<div class="row" style="gap:4px;">' + f.value.map((v) => '<span class="tag">' + bridge.escape(String(v)) + '</span>').join('') + '</div>';
    }
    if (f.kind === 'datetime' || f.kind === 'date') {
      return '<span>' + bridge.escape(isIsoDateString(f.value) ? ui.fmtDate(f.value) : String(f.value)) + '</span>';
    }
    return '<span>' + bridge.escape(String(f.value)) + '</span>';
  }

  function renderDetailsSidebar(issue, defs, cleanProps) {
    const sideDefs = defs.filter((d) => d.kind !== 'textarea');
    const filledDefs = sideDefs.filter((d) => d.value !== null && d.value !== undefined && d.value !== '');
    const emptyDefs = sideDefs.filter((d) => d.editable && (d.value === null || d.value === undefined || d.value === ''));
    const priorityChoices = (Array.isArray(issue.editablePriorities) && issue.editablePriorities.length)
      ? issue.editablePriorities.map((p) => p.value)
      : ['Highest', 'High', 'Medium', 'Low', 'Lowest'];

    let html = '<aside class="hk-side-card">';
    html += '<div class="hk-side-head"><span>Details</span>';
    html += '<button class="btn sm ghost" data-act="toggle-edit-fields">' + (editingFields ? 'Done' : 'Edit fields') + '</button></div>';
    html += '<div class="hk-side-body">';

    html += '<div class="hk-detail-row"><span class="hk-detail-label">Assignee</span><div class="hk-detail-val">';
    html += '<div class="hk-picker-wrap"><button class="hk-picker-trigger" data-open-user-picker="assignee">';
    html += issue.assignee ? ui.person(issue.assignee.displayName, issue.assignee.avatarUrl, 'xs') : '<span class="dim">Unassigned</span>';
    html += '<span class="dim">▾</span></button>' + renderUserPopover('assignee', true) + '</div></div></div>';

    html += '<div class="hk-detail-row"><span class="hk-detail-label">Reporter</span><div class="hk-detail-val">';
    html += issue.reporter ? ui.person(issue.reporter.displayName, issue.reporter.avatarUrl, 'xs') : '<span class="dim">—</span>';
    html += '</div></div>';

    html += '<div class="hk-detail-row"><span class="hk-detail-label">Priority</span><div class="hk-detail-val">';
    if (state.authMode === 'personal') {
      html += '<select class="hk-inline-select" data-inline-priority="1">';
      for (const pr of priorityChoices) {
        html += '<option value="' + bridge.escape(pr) + '"' + (issue.priority === pr ? ' selected' : '') + '>' + bridge.escape(pr) + '</option>';
      }
      html += '</select>';
    } else {
      html += issue.priority ? '<span class="tag">' + bridge.escape(issue.priority) + '</span>' : '<span class="dim">—</span>';
    }
    html += '</div></div>';

    html += '<div class="hk-detail-row"><span class="hk-detail-label">Parent</span><div class="hk-detail-val">';
    if (editingFields) {
      html += '<input class="hk-field-input mono" data-field="parentKey" value="' + bridge.escape(form.parentKey ?? (issue.parent ? issue.parent.key : '')) + '" placeholder="BCT-5375 or none" />';
    } else if (issue.parent) {
      html += '<a href="#" class="tag mono" data-open-issue="' + bridge.escape(issue.parent.key) + '">' + bridge.escape(issue.parent.key) + '</a>';
    } else {
      html += '<span class="dim">—</span>';
    }
    html += '</div></div>';

    if ((issue.labels && issue.labels.length) || editingFields) {
      html += '<div class="hk-detail-row"><span class="hk-detail-label">Labels</span><div class="hk-detail-val">';
      if (editingFields) {
        html += '<input class="hk-field-input" data-field="labels" value="' + bridge.escape(form.labels ?? (issue.labels || []).join(', ')) + '" placeholder="checkout, ui" />';
      } else {
        html += '<div class="row" style="gap:4px;">' + issue.labels.map((l) => '<span class="tag">' + bridge.escape(l) + '</span>').join('') + '</div>';
      }
      html += '</div></div>';
    }

    if (issue.fixVersions && issue.fixVersions.length) {
      html += '<div class="hk-detail-row"><span class="hk-detail-label">Fix version</span><div class="hk-detail-val">' + bridge.escape(issue.fixVersions.join(', ')) + '</div></div>';
    }
    if (issue.components && issue.components.length) {
      html += '<div class="hk-detail-row"><span class="hk-detail-label">Components</span><div class="hk-detail-val">' + bridge.escape(issue.components.join(', ')) + '</div></div>';
    }

    for (const f of filledDefs) {
      html += '<div class="hk-detail-row"><span class="hk-detail-label" title="' + bridge.escape(f.name) + '">' + bridge.escape(f.name) + '</span><div class="hk-detail-val">';
      html += (editingFields && f.editable) ? renderSidebarFieldInput(f) : renderSidebarFieldValue(f);
      html += '</div></div>';
    }

    if (emptyDefs.length && (editingFields || showEmptyFields)) {
      for (const f of emptyDefs) {
        html += '<div class="hk-detail-row"><span class="hk-detail-label" title="' + bridge.escape(f.name) + '">' + bridge.escape(f.name) + '</span><div class="hk-detail-val">';
        html += editingFields ? renderSidebarFieldInput(f) : '<span class="dim">—</span>';
        html += '</div></div>';
      }
    }

    for (const p of cleanProps) {
      html += '<div class="hk-detail-row"><span class="hk-detail-label mono" title="' + bridge.escape(p.key) + '">' + bridge.escape(p.key) + '</span><div class="hk-detail-val">' + bridge.escape(p.value) + '</div></div>';
    }

    if (editingFields) {
      html += '<div class="row" style="margin-top:8px;"><button class="btn sm primary" style="flex:1;" data-act="save-fields"' + (busy ? ' disabled' : '') + '>Save fields</button>';
      html += '<button class="btn sm" data-act="toggle-edit-fields">Cancel</button></div>';
    } else if (emptyDefs.length) {
      html += '<button class="btn sm ghost" style="margin-top:4px;justify-content:flex-start;" data-act="toggle-empty-fields">' +
        (showEmptyFields ? 'Hide empty fields' : 'Show ' + emptyDefs.length + ' empty field' + (emptyDefs.length === 1 ? '' : 's')) + '</button>';
    }

    html += '</div></aside>';
    return html;
  }

  function renderConnect() {
    const auth = (state && state.auth) || {};
    const isCloud = auth.flavor !== 'datacenter';
    let html = '<div class="card"><div class="card-head">';
    html += '<div><h2 class="title">Personal Atlassian token required</h2>';
    html += '<div class="muted" style="font-size:12px;">Your personal Jira token powers both Jira writes and Confluence access.</div></div>';
    html += '<div class="spacer row">';
    if (state && state.view !== 'connect') html += '<button class="btn sm" data-act="back">Back</button>';
    html += '</div></div><div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    if (state && state.reason) html += '<div class="notice warn">' + bridge.escape(state.reason) + '</div>';
    html += '<div class="notice"><div class="row"><strong>How to get your ' + (isCloud ? 'Atlassian API token' : 'Jira Personal Access Token') + '</strong>';
    if (auth.tokenHelpUrl) html += '<button class="btn sm spacer" data-link="' + bridge.escape(auth.tokenHelpUrl) + '">Open token page ↗</button>';
    html += '</div><ol style="margin:6px 0 0 18px;padding:0;">';
    if (isCloud) {
      html += '<li>Open Atlassian Account Security → <strong>API tokens</strong> and click <strong>Create API token</strong>.</li>';
      html += '<li>Name it <code>Holtkeeper MCP</code>, copy the token and save it in Holtkeeper <strong>Account › Connect agents</strong>.</li>';
    } else {
      html += '<li>Open your Jira Profile' + (auth.siteUrl ? ' (<code>' + bridge.escape(auth.siteUrl) + '</code>)' : '') + ' → <strong>Personal Access Tokens</strong>.</li>';
      html += '<li>Create a token named <code>Holtkeeper MCP</code> and save it in Holtkeeper <strong>Account › Connect agents</strong>.</li>';
    }
    html += '<li>Return here and click <strong>Retry</strong>.</li></ol></div>';
    html += '<div class="row">';
    if (auth.accountSettingsUrl) html += '<button class="btn primary" data-link="' + bridge.escape(auth.accountSettingsUrl) + '">Open Account settings ↗</button>';
    html += '<button class="btn" data-act="retry"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Checking…' : 'Retry') + '</button>';
    html += '</div></div></div>';
    return html;
  }

  function renderCreateForm() {
    let html = '<div class="card"><div class="card-head"><h2 class="title">Create Jira task</h2>';
    html += '<button class="btn sm spacer" data-act="cancel-create">Cancel</button></div>';
    html += '<div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    html += '<div class="grid-2">';
    html += '<label class="field">Project key<input data-field="project" value="' + bridge.escape(form.project || '') + '" placeholder="BCT" /></label>';
    html += '<label class="field">Issue type<input data-field="type" value="' + bridge.escape(form.type || 'Task') + '" placeholder="Task / Bug / Story" /></label>';
    html += '</div>';
    html += '<label class="field">Summary<input data-field="summary" value="' + bridge.escape(form.summary || '') + '" placeholder="Short task summary" /></label>';
    html += '<label class="field">Description<textarea data-field="description" placeholder="Context, acceptance criteria…">' + bridge.escape(form.description || '') + '</textarea></label>';
    html += '<div class="grid-2">';
    html += '<label class="field">Assignee<div class="hk-picker-wrap"><button class="hk-picker-trigger bordered" data-open-user-picker="create">' +
      (form.assignee ? ui.person(form.assigneeLabel || form.assignee, form.assigneeAvatar, 'xs') : '<span class="muted">Select assignee</span>') +
      '<span class="dim">▾</span></button>' + renderUserPopover('create', false) + '</div></label>';
    html += '<label class="field">Priority<select data-field="priority">' +
      ['Highest', 'High', 'Medium', 'Low', 'Lowest'].map((p) => '<option value="' + p + '"' + ((form.priority || 'Medium') === p ? ' selected' : '') + '>' + p + '</option>').join('') +
      '</select></label>';
    html += '<label class="field">Labels (comma-separated)<input data-field="labels" value="' + bridge.escape(form.labels || '') + '" placeholder="checkout, backend" /></label>';
    html += '</div>';
    html += '<div class="row"><button class="btn primary" data-act="submit-create"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Creating…' : 'Create issue') + '</button></div>';
    html += '</div></div>';
    return html;
  }

  function renderList() {
    const issues = Array.isArray(state.issues) ? state.issues : [];
    let html = '<div class="card"><div class="card-head">';
    html += '<div><h2 class="title">' + bridge.escape(state.heading || 'Jira tasks') + ' <span class="hk-count">' + issues.length + '</span></h2>';
    if (state.scopeNote) html += '<div class="muted" style="font-size:11.5px;margin-top:2px;">' + bridge.escape(state.scopeNote) + '</div>';
    html += '</div><div class="spacer row">' + renderAuthChip();
    html += '<button class="btn sm primary" data-act="start-create">+ New task</button>';
    html += '<button class="btn sm" data-act="refresh-list"' + (busy ? ' disabled' : '') + '>Refresh</button>';
    html += '</div></div>';
    if (flash) html += '<div style="padding:10px 14px 0;"><div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div></div>';
    if (!issues.length) {
      html += '<div class="card-body muted">No matching Jira tasks found.</div>';
    } else {
      html += '<div>';
      for (const item of issues) {
        html += '<div class="issue-row" data-open-issue="' + bridge.escape(item.key) + '">';
        html += '<span class="mono" style="font-weight:600;min-width:72px;">' + bridge.escape(item.key) + '</span>';
        if (item.status) html += '<span class="tag ' + catTone(item.category) + '"><span class="dot"></span>' + bridge.escape(item.status) + '</span>';
        if (item.priority) html += '<span class="tag">' + bridge.escape(item.priority) + '</span>';
        html += '<span style="flex:1;min-width:180px;font-weight:500;">' + bridge.escape(item.title) + '</span>';
        if (item.assignee) html += '<span class="muted" style="font-size:12px;">' + ui.person(item.assignee.displayName, item.assignee.avatarUrl, 'xs') + '</span>';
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
    html += '<h2 class="title">Recent task activity <span class="hk-count">' + tasks.length + '</span></h2>';
    html += '<button class="btn sm spacer" data-act="to-list">Jira tasks</button></div>';
    if (!tasks.length) {
      html += '<div class="card-body muted">No task changes in the last ' + bridge.escape(state.days || 30) + ' days.</div>';
    } else {
      html += '<div>';
      for (const task of tasks) {
        html += '<div class="issue-row" data-open-issue="' + bridge.escape(task.key) + '">';
        html += '<span class="mono" style="font-weight:600;min-width:72px;">' + bridge.escape(task.key) + '</span>';
        html += '<span style="flex:1;min-width:160px;font-weight:500;">' + bridge.escape(task.title || '(no title)') + '</span>';
        html += '<span class="muted mono">' + bridge.escape((task.repos || []).join(', ')) + '</span>';
        if (task.summary) html += '<span class="tag ' + (task.summary === 'stale' ? 'warn' : 'ok') + '">QA ' + bridge.escape(task.summary) + '</span>';
        html += '</div>';
      }
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderChangesOnly() {
    let html = '<div class="card"><div class="card-head">';
    html += '<h2 class="title">Code & Merge Requests · <span class="mono">' + bridge.escape(state.key || '') + '</span></h2>';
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
    const defs = getFieldDefs(issue);
    const textareaDefs = defs.filter((d) => d.kind === 'textarea' && d.value);
    const cleanProps = getCleanProps(issue);

    let html = '<div class="card"><div class="card-head">';
    html += '<div style="flex:1;min-width:220px;"><div class="row" style="gap:6px;">';
    if (state.cameFromList) html += '<button class="btn sm ghost" data-act="to-list">← Tasks</button>';
    if (issue.parent) {
      html += '<a href="#" class="tag mono" data-open-issue="' + bridge.escape(issue.parent.key) + '">' + bridge.escape(issue.parent.key) + '</a><span class="dim">/</span>';
    }
    html += '<span class="mono" style="font-weight:700;color:var(--fg);">' + bridge.escape(issue.key) + '</span>';
    if (issue.type) html += '<span class="tag">' + bridge.escape(issue.type) + '</span>';
    if (issue.status) {
      html += '<span class="hk-picker-wrap" style="width:auto;display:inline-flex;">';
      html += '<button class="hk-status-btn ' + catTone(issue.category) + '" data-act="toggle-status-menu"><span class="dot"></span>' + bridge.escape(issue.status) + (transitions.length ? ' ▾' : '') + '</button>';
      if (statusMenuOpen && transitions.length) {
        html += '<div class="hk-popover" style="min-width:190px;" data-popover="status"><div class="hk-pop-list">';
        for (const tr of transitions) {
          html += '<button class="hk-pop-item" data-act="transition" data-status="' + bridge.escape(tr.toStatus) + '">';
          html += '<span class="tag ' + catTone(tr.toCategory) + '"><span class="dot"></span>' + bridge.escape(tr.toStatus) + '</span></button>';
        }
        html += '</div></div>';
      }
      html += '</span>';
    }
    html += '</div>';
    if (editing) {
      html += '<input style="margin-top:8px;font-size:14px;font-weight:600;" data-field="summary" value="' + bridge.escape(form.summary ?? issue.title) + '" />';
    } else {
      html += '<h2 class="title" style="margin-top:6px;">' + bridge.escape(issue.title) + '</h2>';
    }
    html += '</div>';

    html += '<div class="spacer row">' + renderAuthChip();
    html += '<button class="btn sm" data-act="toggle-edit">' + (editing ? 'Cancel' : 'Edit') + '</button>';
    html += '<button class="btn sm ghost" data-act="open-subtask">+ Subtask</button>';
    html += '<button class="btn sm ghost" data-act="refresh-issue"' + (busy ? ' disabled' : '') + '>Refresh</button>';
    if (issue.url) html += '<button class="btn sm" data-link="' + bridge.escape(issue.url) + '">Jira ↗</button>';
    html += '</div></div>';

    html += '<div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';

    html += '<div class="hk-issue-layout"><div class="hk-main-col">';

    if (editing) {
      html += '<div class="hk-composer">';
      html += '<label class="field">Description<textarea style="min-height:120px;" data-field="description">' + bridge.escape(form.description ?? (issue.description || '')) + '</textarea></label>';
      html += '<div class="row"><button class="btn sm primary" data-act="save-edit"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Saving…' : 'Save changes') + '</button>';
      html += '<button class="btn sm" data-act="toggle-edit">Cancel</button></div></div>';
    } else if (issue.description) {
      html += '<div class="desc-box">' + ui.renderText(issue.description) + '</div>';
    }

    for (const tf of textareaDefs) {
      html += '<div class="desc-box"><div class="hk-detail-label" style="margin-bottom:4px;">' + bridge.escape(tf.name) + '</div>' + ui.renderText(String(tf.value)) + '</div>';
    }

    html += renderRelatedContext(state.relatedContext);
    html += renderSubtasks(issue);
    html += renderLinkedIssues(issue);
    html += renderConfluenceLinks(state.confluenceLinks);
    html += renderFigmaLinks(state.figmaLinks);
    html += renderCodeActivity(state.codeActivity);
    html += renderAttachments(attachments, state.attachmentPreview);

    html += '<section class="hk-section"><div class="hk-section-head">';
    html += '<h3 class="hk-section-title">Comments <span class="hk-count">' + comments.length + '</span></h3></div>';
    for (const c of comments) {
      html += '<div class="comment-card">';
      html += '<div class="row" style="font-size:11.5px;color:var(--muted);">';
      html += '<strong style="color:var(--fg);">' + ui.person(c.authorName, c.authorAvatarUrl, 'sm') + '</strong>';
      html += '<span class="dim">' + bridge.escape(ui.fmtDate(c.createdAt)) + '</span>';
      if (state.authMode === 'personal') {
        html += '<button class="btn sm ghost spacer" data-act="edit-comment" data-comment-id="' + bridge.escape(c.id) + '">Edit</button>';
      }
      html += '</div>';
      if (editingCommentId === c.id) {
        html += '<textarea data-comment-draft="' + bridge.escape(c.id) + '">' + bridge.escape(commentDraft[c.id] ?? c.body) + '</textarea>';
        html += '<div class="row"><button class="btn sm primary" data-act="save-comment" data-comment-id="' + bridge.escape(c.id) + '">Save</button>';
        html += '<button class="btn sm" data-act="cancel-comment">Cancel</button></div>';
      } else {
        html += ui.renderText(c.body);
      }
      html += '</div>';
    }
    html += '<div style="display:flex;flex-direction:column;gap:6px;margin-top:2px;">';
    html += '<textarea data-field="newComment" placeholder="Write a comment…">' + bridge.escape(form.newComment || '') + '</textarea>';
    html += '<div class="row"><button class="btn sm primary" data-act="post-comment"' + (busy ? ' disabled' : '') + '>Post comment</button></div>';
    html += '</div></section>';

    html += '</div>';
    html += renderDetailsSidebar(issue, defs, cleanProps);
    html += '</div></div></div>';
    return html;
  }

  function render() {
    if (!state) return;
    if (modeView === 'connect') root.innerHTML = renderConnect();
    else if (creating) root.innerHTML = renderCreateForm();
    else if (modeView === 'list') root.innerHTML = renderList();
    else if (modeView === 'recent_activity') root.innerHTML = renderRecentActivity();
    else if (modeView === 'changes') root.innerHTML = renderChangesOnly();
    else root.innerHTML = renderIssue();

    if (userPicker.key) {
      updateUserPopoverDom();
      const searchEl = document.getElementById('hk-user-search');
      if (searchEl) searchEl.focus();
    }
    if (linkComposerOpen) updateLinkResultsDom();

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
          if (!ensureWriteAccess()) return;
          callJira('jira_write', {
            action: 'attach',
            key: state.issue.key,
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            contentBase64: b64
          });
        };
        reader.readAsDataURL(file);
      });
    }
  }

  root.addEventListener('input', (e) => {
    const t = e.target;
    if (!t || !t.dataset) return;
    if (t.dataset.field) form[t.dataset.field] = t.value;
    if (t.dataset.cfField) fieldDraft[t.dataset.cfField] = t.value;
    if (t.dataset.commentDraft) commentDraft[t.dataset.commentDraft] = t.value;
    if (t.dataset.subtaskField) subtaskDraft[t.dataset.subtaskField] = t.value;
    if (t.dataset.userSearch) {
      userPicker.query = t.value;
      clearTimeout(userTimer);
      userTimer = setTimeout(() => fetchAssignableUsers(userPicker.query), 200);
    }
    if (t.dataset.linkField === 'query') {
      linkDraft.query = t.value;
      const trimmed = t.value.trim().toUpperCase();
      if (/^[A-Z][A-Z0-9_]+-\\d+$/.test(trimmed)) linkDraft.targetKey = trimmed;
      clearTimeout(linkTimer);
      linkTimer = setTimeout(() => fetchIssuesForLink(linkDraft.query), 200);
    }
  });

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (!t || !t.dataset) return;
    if (t.dataset.cfField) fieldDraft[t.dataset.cfField] = t.value;
    if (t.dataset.linkField === 'linkType') linkDraft.linkType = t.value;
    if (t.dataset.field === 'priority') form.priority = t.value;
    if (t.dataset.inlinePriority && state && state.issue) {
      if (!ensureWriteAccess()) return;
      callJira('jira_write', { action: 'update', key: state.issue.key, priority: t.value });
    }
    if (t.dataset.inlineCf && state && state.issue) {
      if (!ensureWriteAccess()) return;
      callJira('jira_write', {
        action: 'update',
        key: state.issue.key,
        fields: { [t.dataset.inlineCf]: t.value || null }
      });
    }
  });

  root.addEventListener('click', async (e) => {
    const pickUser = e.target.closest('[data-pick-user]');
    if (pickUser) {
      e.preventDefault();
      const uid = pickUser.dataset.pickUser;
      const uname = pickUser.dataset.pickName || '';
      const uavatar = pickUser.dataset.pickAvatar || '';
      const pkKey = userPicker.key;
      userPicker = { key: null, query: '', results: [], loading: false };
      if (pkKey === 'assignee' && state && state.issue) {
        if (!ensureWriteAccess()) return;
        callJira('jira_write', { action: 'update', key: state.issue.key, assignee: uid });
      } else if (pkKey === 'create') {
        form.assignee = uid;
        form.assigneeLabel = uname;
        form.assigneeAvatar = uavatar;
        render();
      } else if (pkKey === 'subtask') {
        subtaskDraft.assignee = uid;
        subtaskDraft.assigneeLabel = uname;
        subtaskDraft.assigneeAvatar = uavatar;
        render();
      } else if (pkKey && pkKey.startsWith('cf:') && state && state.issue) {
        const fieldId = pkKey.slice(3);
        if (editingFields) {
          fieldDraft[fieldId] = uid === 'none' ? null : { id: uid, displayName: uname, avatarUrl: uavatar };
          render();
        } else {
          if (!ensureWriteAccess()) return;
          callJira('jira_write', {
            action: 'update',
            key: state.issue.key,
            fields: { [fieldId]: uid === 'none' ? null : (uid === 'me' && state.me ? state.me.id : uid) }
          });
        }
      }
      return;
    }

    const pickLink = e.target.closest('[data-pick-link-key]');
    if (pickLink) {
      e.preventDefault();
      linkDraft.targetKey = pickLink.dataset.pickLinkKey;
      linkDraft.query = pickLink.dataset.pickLinkKey;
      linkDraft.results = [];
      render();
      return;
    }

    const openPicker = e.target.closest('[data-open-user-picker]');
    if (openPicker) {
      e.preventDefault();
      e.stopPropagation();
      const targetKey = openPicker.dataset.openUserPicker;
      if (targetKey === 'assignee' && !ensureWriteAccess()) return;
      if (userPicker.key === targetKey) {
        userPicker = { key: null, query: '', results: [], loading: false };
        render();
      } else {
        userPicker = { key: targetKey, query: '', results: [], loading: false };
        statusMenuOpen = false;
        render();
        fetchAssignableUsers('');
      }
      return;
    }

    const openIssue = e.target.closest('[data-open-issue]');
    if (openIssue) {
      e.preventDefault();
      const key = openIssue.dataset.openIssue;
      await callJira('jira_read', { action: 'get', key });
      if (state) state.cameFromList = true;
      render();
      return;
    }

    if (!e.target.closest('[data-popover]') && (userPicker.key || statusMenuOpen)) {
      userPicker = { key: null, query: '', results: [], loading: false };
      statusMenuOpen = false;
      render();
    }

    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.link) {
      bridge.openLink(btn.dataset.link);
      return;
    }
    const act = btn.dataset.act;
    if (act === 'open-connect') ensureWriteAccess();
    else if (act === 'open-issue-key') callJira('jira_read', { action: 'get', key: btn.dataset.key });
    else if (act === 'inspect-figma') runSideTool('figma_inspect', { url: btn.dataset.url }, 'Opening Figma inspection…', 'Inspected in Figma tool.');
    else if (act === 'read-confluence') runSideTool('confluence_read', { url: btn.dataset.url }, 'Opening Confluence page…', 'Loaded in Confluence tool.');
    else if (act === 'toggle-status-menu') {
      e.stopPropagation();
      if (!ensureWriteAccess()) return;
      statusMenuOpen = !statusMenuOpen;
      userPicker = { key: null, query: '', results: [], loading: false };
      render();
    } else if (act === 'toggle-empty-fields') {
      showEmptyFields = !showEmptyFields;
      render();
    } else if (act === 'toggle-edit-fields' && state && state.issue) {
      if (!editingFields && !ensureWriteAccess()) return;
      editingFields = !editingFields;
      if (editingFields) {
        form.parentKey = state.issue.parent ? state.issue.parent.key : '';
        form.labels = (state.issue.labels || []).join(', ');
        fieldDraft = {};
      }
      render();
    } else if (act === 'save-fields' && state && state.issue) {
      if (!ensureWriteAccess()) return;
      const defs = getFieldDefs(state.issue);
      const changed = {};
      for (const [fid, rawVal] of Object.entries(fieldDraft)) {
        const def = defs.find((d) => d.id === fid);
        if (def && def.kind === 'user') {
          changed[fid] = rawVal && typeof rawVal === 'object' ? rawVal.id : rawVal;
        } else if (def && (def.kind === 'tags' || def.kind === 'multi-option')) {
          changed[fid] = String(rawVal || '').split(',').map((s) => s.trim()).filter(Boolean);
        } else {
          changed[fid] = rawVal;
        }
      }
      const labels = (form.labels ?? (state.issue.labels || []).join(', ')).split(',').map((s) => s.trim()).filter(Boolean);
      const parentVal = (form.parentKey ?? '').trim();
      callJira('jira_write', {
        action: 'update',
        key: state.issue.key,
        labels,
        ...(parentVal ? { parentKey: parentVal } : (state.issue.parent ? { parentKey: 'none' } : {})),
        ...(Object.keys(changed).length ? { fields: changed } : {})
      });
    } else if (act === 'open-subtask') {
      if (!ensureWriteAccess()) return;
      subtaskOpen = true;
      render();
    } else if (act === 'toggle-subtask') {
      subtaskOpen = !subtaskOpen;
      render();
    } else if (act === 'submit-subtask' && state && state.issue) {
      const summary = (subtaskDraft.summary || '').trim();
      if (!summary) return;
      if (!ensureWriteAccess()) return;
      const assignee = subtaskDraft.assignee || undefined;
      subtaskDraft = { summary: '', assignee: '', assigneeLabel: 'Unassigned', assigneeAvatar: '' };
      subtaskOpen = false;
      callJira('jira_write', {
        action: 'create',
        project: state.issue.projectKey,
        type: 'Sub-task',
        parentKey: state.issue.key,
        summary,
        ...(assignee && assignee !== 'none' ? { assignee } : {})
      });
    } else if (act === 'toggle-link') {
      if (!linkComposerOpen && !ensureWriteAccess()) return;
      linkComposerOpen = !linkComposerOpen;
      render();
    } else if (act === 'submit-link' && state && state.issue) {
      const target = (linkDraft.targetKey || linkDraft.query || '').trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]+-\\d+$/.test(target)) {
        flash = 'Error: Select or enter a valid target issue key (e.g. BCT-5400).';
        render();
        return;
      }
      if (!ensureWriteAccess()) return;
      const rel = linkDraft.linkType || getRelationshipChoices()[0] || 'relates to';
      linkDraft = { linkType: rel, query: '', targetKey: '', results: [], searching: false };
      linkComposerOpen = false;
      callJira('jira_write', {
        action: 'link',
        key: state.issue.key,
        linkType: rel,
        linkTarget: target
      });
    } else if (act === 'unlink-issue' && state && state.issue) {
      if (!ensureWriteAccess()) return;
      const lid = btn.dataset.linkId;
      const lkey = btn.dataset.linkKey;
      callJira('jira_write', {
        action: 'unlink',
        key: state.issue.key,
        ...(lid ? { unlinkId: lid } : { unlinkTarget: lkey })
      });
    } else if (act === 'edit-comment') {
      editingCommentId = btn.dataset.commentId;
      render();
    } else if (act === 'cancel-comment') {
      editingCommentId = null;
      render();
    } else if (act === 'save-comment' && state && state.issue) {
      const cid = btn.dataset.commentId;
      const text = (commentDraft[cid] || '').trim();
      if (!text) return;
      callJira('jira_write', { action: 'comment', key: state.issue.key, commentId: cid, comment: text });
    } else if (act === 'back') {
      modeView = (state && state.issue) ? 'issue' : 'list';
      render();
    } else if (act === 'retry') {
      if (state && state.issue) callJira('jira_read', { action: 'get', key: state.issue.key });
      else callJira('jira_read', { action: 'search' });
    } else if (act === 'start-create') {
      if (!ensureWriteAccess()) return;
      creating = true;
      form = { type: 'Task', assignee: 'me', assigneeLabel: state.me ? state.me.displayName : 'Me', assigneeAvatar: state.me ? state.me.avatarUrl : '', priority: 'Medium', project: (state && state.defaultProject) || '' };
      render();
    } else if (act === 'cancel-create') {
      creating = false;
      render();
    } else if (act === 'submit-create') {
      const labels = (form.labels || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!ensureWriteAccess()) return;
      callJira('jira_write', {
        action: 'create',
        project: (form.project || '').trim(),
        type: (form.type || 'Task').trim(),
        summary: (form.summary || '').trim(),
        description: (form.description || '').trim() || undefined,
        assignee: (form.assignee && form.assignee !== 'none') ? form.assignee : undefined,
        priority: form.priority || undefined,
        labels: labels.length ? labels : undefined
      });
    } else if (act === 'refresh-list') callJira('jira_read', Object.assign({ action: 'search' }, bridge.input || {}));
    else if (act === 'to-list') callJira('jira_read', { action: 'search' });
    else if (act === 'refresh-issue' && state && state.issue) callJira('jira_read', { action: 'get', key: state.issue.key });
    else if (act === 'toggle-edit' && state && state.issue) {
      if (!editing && !ensureWriteAccess()) return;
      editing = !editing;
      form = { summary: state.issue.title, description: state.issue.description || '' };
      render();
    } else if (act === 'save-edit' && state && state.issue) {
      if (!ensureWriteAccess()) return;
      callJira('jira_write', {
        action: 'update',
        key: state.issue.key,
        summary: (form.summary ?? state.issue.title).trim(),
        description: form.description ?? ''
      });
    } else if (act === 'transition' && state && state.issue) {
      if (!ensureWriteAccess()) return;
      callJira('jira_write', { action: 'transition', key: state.issue.key, status: btn.dataset.status });
    } else if (act === 'post-comment' && state && state.issue) {
      const body = (form.newComment || '').trim();
      if (!body) return;
      if (!ensureWriteAccess()) return;
      form.newComment = '';
      callJira('jira_write', { action: 'comment', key: state.issue.key, comment: body });
    } else if (act === 'preview-att' && state && state.issue) {
      callJira('jira_read', { action: 'get', key: state.issue.key, attachmentId: btn.dataset.id });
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

const JIRA_RESOURCE_DOMAINS = [
  'https://*.figma.com',
  'https://*.amazonaws.com',
  'https://*.atl-paas.net',
  'https://*.atlassian.com',
  'https://*.atlassian.net',
  'https://*.gravatar.com',
  'https://*.wp.com',
]

export function jiraAppResourceFor(publicUrl?: string): McpResource {
  return {
    name: 'holtkeeper-jira-app',
    title: 'Holtkeeper Jira',
    description:
      'Interactive Jira task workspace with searchable user picker, typed custom fields, issue linking, Confluence and Figma previews, attachment gallery, code activity and token setup.',
    uri: JIRA_APP_URI,
    mimeType: MCP_APP_MIME,
    meta: {
      ui: {
        prefersBorder: true,
        permissions: { clipboardWrite: {} },
        csp: {
          resourceDomains: withPublicResourceDomain(JIRA_RESOURCE_DOMAINS, publicUrl),
        },
      },
    },
    read: () => renderJiraAppHtml(),
  }
}
