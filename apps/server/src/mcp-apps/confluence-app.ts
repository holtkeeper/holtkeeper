import type { McpResource } from '@holtkeeper/agent-tools'

import {
  CONFLUENCE_APP_URI,
  MCP_APP_BASE_CSS,
  MCP_APP_MIME,
  mcpAppBridgeScript,
  withPublicResourceDomain,
} from './bridge.ts'

function renderConfluenceAppHtml(demoPayload?: Record<string, unknown>): string {
  const demoBoot = demoPayload
    ? `<script>window.__HOLTKEEPER_DEMO__ = ${JSON.stringify(demoPayload).replaceAll('<', '\\u003c')};</script>`
    : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Holtkeeper Confluence</title>
<style>
${MCP_APP_BASE_CSS}
.cf-list-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line);
  cursor: pointer;
}
.cf-list-row:last-child { border-bottom: 0; }
.cf-list-row:hover { background: var(--raise); }
.cf-crumb {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--muted);
}
.cf-crumb a { color: var(--muted); cursor: pointer; }
.cf-crumb a:hover { color: var(--fg); }
.cf-space-pill {
  border: 1px solid var(--line);
  background: var(--chip);
  color: var(--muted);
  border-radius: 5px;
  padding: 2px 7px;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  font-family: inherit;
}
.cf-space-pill.active {
  background: var(--accent-soft);
  color: var(--brand);
  border-color: color-mix(in oklab, var(--brand) 28%, transparent);
}
.cf-comment {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--sunk);
  border: 1px solid var(--line);
}
.cf-quote {
  padding: 5px 8px;
  border-left: 2px solid var(--brand);
  background: var(--accent-soft);
  border-radius: 0 5px 5px 0;
  font-size: 11.5px;
  color: var(--muted);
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
.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 8px;
}
</style>
</head>
<body>
<div id="root" class="app">
  <div class="card"><div class="card-body muted">Loading Confluence workspace…</div></div>
</div>
${demoBoot}
<script>
${mcpAppBridgeScript('holtkeeper-confluence')}

(function() {
  const root = document.getElementById('root');
  let state = null;
  let view = null;
  let activeTab = 'content';
  let editMode = null;
  let busy = false;
  let flash = '';
  let form = {};

  async function callConf(tool, args) {
    if (busy) return;
    busy = true;
    flash = '';
    render();
    try {
      const res = await bridge.callTool(tool, args);
      if (res && res.structuredContent) {
        state = res.structuredContent;
        view = state.view || 'page';
        editMode = null;
        if (state.notice) flash = state.notice;
      }
    } catch (err) {
      flash = 'Error: ' + (err && err.message ? err.message : String(err));
    } finally {
      busy = false;
      render();
    }
  }

  function renderConnect() {
    const auth = (state && state.auth) || {};
    const isCloud = auth.flavor !== 'datacenter';
    let html = '<div class="card"><div class="card-head">';
    html += '<div><h2 class="title">Connect your Atlassian token for Confluence</h2>';
    html += '<div class="muted" style="font-size:12px;">Confluence uses your personal Jira token from Account settings on the same site.</div></div></div>';
    html += '<div class="card-body">';
    if (state && state.reason) html += '<div class="notice warn">' + bridge.escape(state.reason) + '</div>';
    html += '<div class="notice"><div class="row"><strong>How to connect (' + (isCloud ? 'Atlassian API token' : 'Personal Access Token') + ')</strong>';
    if (auth.tokenHelpUrl) html += '<button class="btn sm spacer" data-link="' + bridge.escape(auth.tokenHelpUrl) + '">Open token page ↗</button>';
    html += '</div><ol style="margin:6px 0 0 18px;padding:0;">';
    if (isCloud) {
      html += '<li>Create an API token at Atlassian Account Security (unscoped tokens cover both Jira and Confluence, or include <code>read:confluence-content.all</code>, <code>write:confluence-content</code> and <code>search:confluence</code>).</li>';
    } else {
      html += '<li>Create a Personal Access Token on <span class="mono">' + bridge.escape(auth.siteUrl || '') + '</span>.</li>';
    }
    html += '<li>Save it in Holtkeeper <strong>Account › Connect agents</strong> under <strong>Personal Jira & Confluence token</strong>.</li>';
    html += '<li>Click <strong>Retry</strong> below.</li></ol></div>';
    html += '<div class="row">';
    if (auth.accountSettingsUrl) html += '<button class="btn primary" data-link="' + bridge.escape(auth.accountSettingsUrl) + '">Open Account settings ↗</button>';
    html += '<button class="btn" data-act="retry"' + (busy ? ' disabled' : '') + '>Retry</button>';
    html += '</div></div></div>';
    return html;
  }

  function renderSearchOrSpaces() {
    const spaces = Array.isArray(state.spaces) ? state.spaces : [];
    const results = Array.isArray(state.results) ? state.results : [];
    const activeSpace = state.space || '';

    let html = '<div class="card"><div class="card-head">';
    html += '<div><h2 class="title">' + (view === 'spaces' ? 'Confluence spaces' : 'Confluence pages') + ' <span class="hk-count">' + (view === 'spaces' ? spaces.length : results.length) + '</span></h2></div>';
    html += '<div class="spacer row">';
    html += '<button class="btn sm primary" data-act="start-create">+ New page</button>';
    html += '<button class="btn sm ghost" data-act="list-spaces">Spaces</button>';
    html += '</div></div><div class="card-body">';

    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';

    html += '<div class="row" style="flex-wrap:nowrap;">';
    html += '<input data-field="searchQuery" value="' + bridge.escape(form.searchQuery ?? state.query ?? '') + '" placeholder="Search Confluence pages…" />';
    html += '<button class="btn sm" data-act="run-search"' + (busy ? ' disabled' : '') + '>Search</button>';
    html += '</div>';

    if (spaces.length) {
      html += '<div class="row">';
      html += '<button class="cf-space-pill' + (!activeSpace ? ' active' : '') + '" data-space="">All spaces</button>';
      for (const sp of spaces.slice(0, 16)) {
        html += '<button class="cf-space-pill' + (activeSpace === sp.key ? ' active' : '') + '" data-space="' + bridge.escape(sp.key) + '">' + bridge.escape(sp.name) + ' <span class="dim mono">' + bridge.escape(sp.key) + '</span></button>';
      }
      html += '</div>';
    }

    html += '</div>';

    if (view === 'spaces') {
      html += '<div>';
      for (const sp of spaces) {
        html += '<div class="cf-list-row" data-space-open="' + bridge.escape(sp.key) + '">';
        html += '<div class="row"><span class="tag info mono">' + bridge.escape(sp.key) + '</span><strong>' + bridge.escape(sp.name) + '</strong><span class="spacer muted" style="font-size:11px;">' + bridge.escape(sp.type) + '</span></div>';
        html += '</div>';
      }
      html += '</div>';
    } else if (!results.length) {
      html += '<div class="card-body muted">No matching pages found.</div>';
    } else {
      html += '<div>';
      for (const item of results) {
        html += '<div class="cf-list-row" data-open-page="' + bridge.escape(item.id) + '">';
        html += '<div class="row">';
        if (item.spaceKey) html += '<span class="tag info mono">' + bridge.escape(item.spaceKey) + '</span>';
        html += '<strong style="font-size:13px;">' + bridge.escape(item.title) + '</strong>';
        html += '<span class="tag mono spacer">v' + bridge.escape(item.version) + '</span>';
        html += '</div>';
        if (item.excerpt) html += '<div class="hk-excerpt">' + bridge.escape(item.excerpt) + '</div>';
        html += '<div class="row muted" style="font-size:11px;">';
        if (item.author) html += ui.person(item.author.displayName, item.author.avatarUrl, 'xs');
        if (item.updatedAt) html += '<span>' + bridge.escape(ui.fmtDate(item.updatedAt)) + '</span>';
        html += '</div></div>';
      }
      html += '</div>';
    }

    html += '</div>';
    return html;
  }

  function renderEditor() {
    const page = state && state.page;
    const isCreate = editMode === 'create';
    const isSection = editMode === 'section';
    const headings = (page && Array.isArray(page.headings)) ? page.headings : [];

    let html = '<div class="card"><div class="card-head">';
    html += '<h2 class="title">' + (isCreate ? 'Create Confluence page' : (isSection ? 'Edit section' : 'Edit page')) + '</h2>';
    html += '<button class="btn sm spacer" data-act="cancel-edit">Cancel</button></div><div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';

    if (isCreate) {
      html += '<div class="grid-2">';
      html += '<label class="field">Space key<input data-field="space" value="' + bridge.escape(form.space || '') + '" placeholder="PD" /></label>';
      html += '<label class="field">Parent page ID (optional)<input data-field="parentId" value="' + bridge.escape(form.parentId || '') + '" /></label>';
      html += '</div>';
      html += '<label class="field">Title<input data-field="title" value="' + bridge.escape(form.title || '') + '" placeholder="Page title" /></label>';
      html += '<label class="field">Labels (comma-separated)<input data-field="labels" value="' + bridge.escape(form.labels || '') + '" placeholder="spec, backend" /></label>';
    } else if (isSection) {
      html += '<div class="notice info">Only the chosen heading section is replaced; Confluence macros elsewhere on the page remain intact.</div>';
      html += '<label class="field">Section heading<select data-field="heading">';
      for (const h of headings) {
        const sel = (form.heading === h.title) ? ' selected' : '';
        html += '<option value="' + bridge.escape(h.title) + '"' + sel + '>' + bridge.escape('#'.repeat(h.level) + ' ' + h.title) + '</option>';
      }
      html += '</select></label>';
    } else {
      html += '<label class="field">Title<input data-field="title" value="' + bridge.escape(form.title ?? (page ? page.title : '')) + '" /></label>';
    }

    html += '<label class="field">Markdown content<textarea data-field="body" style="min-height:180px;font-family:var(--mono);font-size:12px;">' + bridge.escape(form.body ?? '') + '</textarea></label>';
    html += '<label class="field">Version message (optional)<input data-field="versionMessage" value="' + bridge.escape(form.versionMessage || '') + '" placeholder="Updated requirements" /></label>';
    html += '<div class="row"><button class="btn primary" data-act="submit-edit"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Saving…' : (isCreate ? 'Create page' : 'Save changes')) + '</button></div>';
    html += '</div></div>';
    return html;
  }

  function renderPage() {
    const page = state.page;
    if (!page) return renderSearchOrSpaces();
    const children = Array.isArray(state.children) ? state.children : [];
    const comments = Array.isArray(state.comments) ? state.comments : [];
    const attachments = Array.isArray(state.attachments) ? state.attachments : [];
    const ancestors = Array.isArray(page.ancestors) ? page.ancestors : [];
    const headings = Array.isArray(page.headings) ? page.headings : [];
    const linkedKeys = Array.isArray(state.linkedJiraKeys) ? state.linkedJiraKeys : [];
    const linkedFigma = Array.isArray(state.linkedFigmaUrls) ? state.linkedFigmaUrls : [];

    let html = '<div class="card"><div class="card-head"><div style="flex:1;min-width:220px;">';
    html += '<div class="cf-crumb">';
    html += '<a href="#" data-act="back-search">Search</a>';
    if (page.spaceKey) {
      html += '<span>/</span><a href="#" data-space-open="' + bridge.escape(page.spaceKey) + '">' + bridge.escape(page.spaceName || page.spaceKey) + '</a>';
    }
    for (const anc of ancestors.slice(-3)) {
      html += '<span>/</span><a href="#" data-open-page="' + bridge.escape(anc.id) + '">' + bridge.escape(anc.title) + '</a>';
    }
    html += '</div>';
    html += '<h2 class="title" style="margin-top:6px;">' + bridge.escape(page.title) + '</h2>';
    html += '<div class="row" style="margin-top:6px;">';
    html += '<span class="tag mono">v' + bridge.escape(page.version) + '</span>';
    if (page.author) html += '<span class="muted" style="font-size:11.5px;">' + ui.person(page.author.displayName, page.author.avatarUrl, 'xs') + '</span>';
    if (page.updatedAt) html += '<span class="dim" style="font-size:11.5px;">Updated ' + bridge.escape(ui.fmtDate(page.updatedAt)) + '</span>';
    for (const lbl of (page.labels || [])) {
      html += '<span class="tag">' + bridge.escape(lbl) + '</span>';
    }
    html += '</div></div>';

    html += '<div class="spacer row">';
    if (headings.length) html += '<button class="btn sm" data-act="edit-section">Edit section</button>';
    html += '<button class="btn sm" data-act="edit-page">Edit</button>';
    html += '<button class="btn sm" data-act="new-subpage">+ Subpage</button>';
    html += '<button class="btn sm ghost" data-act="copy-md">Copy MD</button>';
    html += '<button class="btn sm ghost" data-act="refresh-page"' + (busy ? ' disabled' : '') + '>Refresh</button>';
    if (page.url) html += '<button class="btn sm" data-link="' + bridge.escape(page.url) + '">Confluence ↗</button>';
    html += '</div></div>';

    html += '<div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    if (state.anchor) html += '<div class="notice info">Focused section: <strong>#' + bridge.escape(state.anchor) + '</strong></div>';

    html += '<div class="tabs">';
    html += '<button class="tab' + (activeTab === 'content' ? ' active' : '') + '" data-tab="content">Page</button>';
    html += '<button class="tab' + (activeTab === 'children' ? ' active' : '') + '" data-tab="children">Children (' + children.length + ')</button>';
    html += '<button class="tab' + (activeTab === 'comments' ? ' active' : '') + '" data-tab="comments">Comments (' + comments.length + ')</button>';
    html += '<button class="tab' + (activeTab === 'attachments' ? ' active' : '') + '" data-tab="attachments">Attachments (' + attachments.length + ')</button>';
    html += '</div>';

    if (activeTab === 'content') {
      if (state.bodyHtml) {
        html += '<div class="hk-prose">' + state.bodyHtml + '</div>';
      } else {
        html += ui.renderText(page.bodyMarkdown || '');
      }
      const imageDescs = state.imageDescriptions && typeof state.imageDescriptions === 'object'
        ? Object.entries(state.imageDescriptions)
        : [];
      if (imageDescs.length) {
        html += '<section class="hk-section"><details class="cf-expand"><summary>Extracted diagrams &amp; image text (' + imageDescs.length + ')</summary><div class="cf-expand-body">';
        for (const [imgName, imgText] of imageDescs) {
          html += '<div style="margin-bottom:10px;"><div class="mono muted" style="font-size:11.5px;margin-bottom:4px;">' + bridge.escape(imgName) + '</div>' + ui.renderText(String(imgText || '')) + '</div>';
        }
        html += '</div></details></section>';
      }
      if (linkedKeys.length || linkedFigma.length) {
        html += '<section class="hk-section"><div class="row">';
        for (const key of linkedKeys.slice(0, 12)) {
          html += '<button class="btn sm" data-open-jira="' + bridge.escape(key) + '"><span class="mono">' + bridge.escape(key) + '</span></button>';
        }
        for (const fig of linkedFigma.slice(0, 6)) {
          html += '<button class="btn sm ghost" data-link="' + bridge.escape(fig) + '">Figma ↗</button>';
        }
        html += '</div></section>';
      }
    } else if (activeTab === 'children') {
      html += '<div class="row"><button class="btn sm primary" data-act="new-subpage">+ New subpage</button></div>';
      if (!children.length) html += '<div class="muted">No child pages yet.</div>';
      else {
        for (const ch of children) {
          html += '<div class="att-row" style="cursor:pointer;" data-open-page="' + bridge.escape(ch.id) + '">';
          html += '<strong style="flex:1;">' + bridge.escape(ch.title) + '</strong>';
          html += '<span class="tag mono">v' + bridge.escape(ch.version) + '</span>';
          if (ch.updatedAt) html += '<span class="dim" style="font-size:11px;">' + bridge.escape(ui.fmtDate(ch.updatedAt)) + '</span>';
          html += '</div>';
        }
      }
    } else if (activeTab === 'comments') {
      if (!comments.length) html += '<div class="muted">No comments yet.</div>';
      for (const c of comments) {
        html += '<div class="cf-comment">';
        html += '<div class="row" style="font-size:11.5px;">';
        html += '<strong>' + ui.person((c.author && c.author.displayName) || 'User', c.author && c.author.avatarUrl, 'sm') + '</strong>';
        if (c.location === 'inline') html += '<span class="tag code">inline</span>';
        html += '<span class="spacer dim">' + bridge.escape(ui.fmtDate(c.createdAt)) + '</span></div>';
        if (c.selection) html += '<div class="cf-quote">' + bridge.escape(c.selection) + '</div>';
        html += ui.renderText(c.bodyMarkdown || '');
        html += '</div>';
      }
      html += '<textarea data-field="newComment" placeholder="Add a comment…">' + bridge.escape(form.newComment || '') + '</textarea>';
      html += '<div class="row"><button class="btn sm primary" data-act="post-comment"' + (busy ? ' disabled' : '') + '>Post comment</button></div>';
    } else if (activeTab === 'attachments') {
      const images = attachments.filter((a) => Boolean(a.previewUrl || a.previewDataUrl));
      const files = attachments.filter((a) => !(a.previewUrl || a.previewDataUrl));
      html += '<div class="row"><label class="btn sm" style="cursor:pointer;">+ Attach file<input type="file" id="cf-att-input" style="display:none;" /></label></div>';
      if (images.length) {
        html += '<div class="hk-att-grid">';
        for (const att of images) {
          const src = att.previewUrl || att.previewDataUrl;
          html += '<div class="hk-att-card">';
          html += '<img class="hk-att-thumb" src="' + bridge.escape(src) + '" alt="' + bridge.escape(att.filename) + '" data-zoom-src="' + bridge.escape(src) + '" data-zoom-title="' + bridge.escape(att.filename) + '"' + (att.downloadUrl ? ' data-zoom-download="' + bridge.escape(att.downloadUrl) + '"' : '') + ' />';
          html += '<div class="hk-att-foot"><span class="hk-att-name">' + bridge.escape(att.filename) + '</span>';
          if (att.downloadUrl) html += '<button class="btn sm ghost" data-link="' + bridge.escape(att.downloadUrl) + '">↓</button>';
          html += '</div>';
          if (att.visualDescription) {
            html += '<details class="cf-expand" style="margin:0 8px 8px;"><summary style="font-size:11px;">Diagram / image text</summary><div class="cf-expand-body" style="font-size:11.5px;">' + ui.renderText(String(att.visualDescription)) + '</div></details>';
          }
          html += '</div>';
        }
        html += '</div>';
      }
      for (const att of files) {
        html += '<div class="att-row"><span style="font-weight:500;">' + bridge.escape(att.filename) + '</span>';
        html += '<span class="dim" style="font-size:11.5px;">' + bridge.escape(att.mimeType) + ' · ' + ui.fmtBytes(att.size) + '</span>';
        if (att.downloadUrl) html += '<button class="btn sm ghost spacer" data-link="' + bridge.escape(att.downloadUrl) + '">Download ↓</button>';
        html += '</div>';
      }
      if (!attachments.length) html += '<div class="muted">No attachments.</div>';
    }

    html += '</div></div>';
    return html;
  }

  function render() {
    if (!state) return;
    if (view === 'connect') root.innerHTML = renderConnect();
    else if (editMode) root.innerHTML = renderEditor();
    else if (view === 'search' || view === 'spaces') root.innerHTML = renderSearchOrSpaces();
    else root.innerHTML = renderPage();

    const fileInput = document.getElementById('cf-att-input');
    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file || !state || !state.page) return;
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
          callConf('confluence_write', {
            action: 'attach',
            pageId: state.page.id,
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
    if (t && t.dataset && t.dataset.field) form[t.dataset.field] = t.value;
  });

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t && t.dataset && t.dataset.field) form[t.dataset.field] = t.value;
  });

  root.addEventListener('click', (e) => {
    const openPage = e.target.closest('[data-open-page]');
    if (openPage) {
      e.preventDefault();
      activeTab = 'content';
      callConf('confluence_read', { action: 'get', pageId: openPage.dataset.openPage, includeComments: true, includeChildren: true });
      return;
    }
    const spaceBtn = e.target.closest('[data-space-open]');
    if (spaceBtn) {
      e.preventDefault();
      callConf('confluence_read', { action: 'search', space: spaceBtn.dataset.spaceOpen });
      return;
    }
    const jiraBtn = e.target.closest('[data-open-jira]');
    if (jiraBtn) {
      bridge.callTool('jira_read', { action: 'get', key: jiraBtn.dataset.openJira }).catch(() => {});
      flash = 'Opened ' + jiraBtn.dataset.openJira + ' in Jira tool.';
      render();
      return;
    }
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.link) { bridge.openLink(btn.dataset.link); return; }
    if (btn.dataset.tab) { activeTab = btn.dataset.tab; render(); return; }
    if (btn.dataset.space !== undefined) {
      callConf('confluence_read', {
        action: 'search',
        ...(btn.dataset.space ? { space: btn.dataset.space } : {}),
        ...(form.searchQuery ? { query: form.searchQuery } : {})
      });
      return;
    }
    const act = btn.dataset.act;
    if (act === 'retry') callConf('confluence_read', Object.assign({ action: 'spaces' }, bridge.input || {}));
    else if (act === 'back-search') callConf('confluence_read', { action: 'search' });
    else if (act === 'list-spaces') callConf('confluence_read', { action: 'spaces' });
    else if (act === 'run-search') {
      callConf('confluence_read', {
        action: 'search',
        ...(form.searchQuery ? { query: form.searchQuery } : {}),
        ...(state && state.space ? { space: state.space } : {})
      });
    } else if (act === 'refresh-page' && state && state.page) {
      callConf('confluence_read', { action: 'get', pageId: state.page.id, includeComments: true, includeChildren: true });
    } else if (act === 'copy-md' && state && state.page) {
      navigator.clipboard?.writeText(state.page.bodyMarkdown || '').then(() => { flash = 'Copied Markdown to clipboard.'; render(); }).catch(() => {});
    } else if (act === 'edit-page' && state && state.page) {
      editMode = 'page';
      form = { title: state.page.title, body: state.page.bodyMarkdown || '', versionMessage: '' };
      render();
    } else if (act === 'edit-section' && state && state.page) {
      editMode = 'section';
      const first = state.page.headings && state.page.headings[0];
      form = { heading: first ? first.title : '', body: '', versionMessage: '' };
      render();
    } else if (act === 'start-create') {
      editMode = 'create';
      form = { space: (state && state.space) || (state && state.page && state.page.spaceKey) || '', parentId: '', title: '', labels: '', body: '' };
      render();
    } else if (act === 'new-subpage' && state && state.page) {
      editMode = 'create';
      form = { space: state.page.spaceKey || '', parentId: state.page.id, title: '', labels: '', body: '' };
      render();
    } else if (act === 'cancel-edit') {
      editMode = null;
      render();
    } else if (act === 'submit-edit') {
      if (editMode === 'create') {
        const labels = (form.labels || '').split(',').map((s) => s.trim()).filter(Boolean);
        callConf('confluence_write', {
          action: 'create',
          space: (form.space || '').trim(),
          title: (form.title || '').trim(),
          ...(form.parentId ? { parentId: form.parentId.trim() } : {}),
          ...(labels.length ? { labels } : {}),
          body: form.body || ''
        });
      } else if (editMode === 'section' && state && state.page) {
        callConf('confluence_write', {
          action: 'replace_section',
          pageId: state.page.id,
          heading: form.heading || '',
          body: form.body || '',
          expectedVersion: state.page.version,
          ...(form.versionMessage ? { versionMessage: form.versionMessage } : {})
        });
      } else if (state && state.page) {
        callConf('confluence_write', {
          action: 'update',
          pageId: state.page.id,
          title: (form.title || state.page.title).trim(),
          body: form.body || '',
          expectedVersion: state.page.version,
          ...(form.versionMessage ? { versionMessage: form.versionMessage } : {})
        });
      }
    } else if (act === 'post-comment' && state && state.page) {
      const text = (form.newComment || '').trim();
      if (!text) return;
      form.newComment = '';
      callConf('confluence_write', { action: 'comment', pageId: state.page.id, comment: text });
    }
  });

  bridge.start({
    onResult(result) {
      if (result && result.structuredContent) {
        state = result.structuredContent;
        view = state.view || 'page';
        editMode = null;
        activeTab = 'content';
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

const CONFLUENCE_RESOURCE_DOMAINS = [
  'https://*.atlassian.net',
  'https://*.atlassian.com',
  'https://*.atl-paas.net',
  'https://*.gravatar.com',
  'https://*.wp.com',
  'https://*.figma.com',
  'https://*.amazonaws.com',
]

export function confluenceAppResourceFor(publicUrl?: string): McpResource {
  return {
    name: 'holtkeeper-confluence-app',
    title: 'Holtkeeper Confluence',
    description:
      'Interactive Confluence space browser, CQL search, rich document viewer, section editor, attachments and comments.',
    uri: CONFLUENCE_APP_URI,
    mimeType: MCP_APP_MIME,
    meta: {
      ui: {
        prefersBorder: true,
        permissions: { clipboardWrite: {} },
        csp: {
          resourceDomains: withPublicResourceDomain(CONFLUENCE_RESOURCE_DOMAINS, publicUrl),
        },
      },
    },
    read: () => renderConfluenceAppHtml(),
  }
}
