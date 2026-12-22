import type { McpResource } from '@holtkeeper/agent-tools'

import { FIGMA_APP_URI, MCP_APP_BASE_CSS, MCP_APP_MIME, mcpAppBridgeScript } from './bridge.ts'

function renderFigmaAppHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Holtkeeper Figma</title>
<style>
${MCP_APP_BASE_CSS}
.canvas {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  padding: 16px;
  border-radius: 8px;
  border: 1px solid var(--line);
  overflow: auto;
}
.canvas.light {
  background-color: #f3f4f6;
  background-image: linear-gradient(45deg, #e5e7eb 25%, transparent 25%),
    linear-gradient(-45deg, #e5e7eb 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #e5e7eb 75%),
    linear-gradient(-45deg, transparent 75%, #e5e7eb 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
}
.canvas.dark {
  background-color: #16181f;
  background-image: linear-gradient(45deg, #1f232e 25%, transparent 25%),
    linear-gradient(-45deg, #1f232e 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #1f232e 75%),
    linear-gradient(-45deg, transparent 75%, #1f232e 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
}
.canvas img {
  display: block;
  border-radius: 4px;
  max-width: 100%;
  height: auto;
}
.canvas img.zoomed {
  max-width: none;
}
.split {
  display: grid;
  grid-template-columns: minmax(190px, 240px) 1fr;
  gap: 10px;
}
@media (max-width: 640px) {
  .split { grid-template-columns: 1fr; }
}
.tree {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg);
  padding: 6px;
  max-height: 360px;
  overflow: auto;
}
.tree-row {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  color: var(--fg);
  font-family: inherit;
  font-size: 11.5px;
  padding: 4px 6px;
  border-radius: 5px;
  cursor: pointer;
}
.tree-row:hover { background: var(--raise); }
.tree-row.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.tree-type {
  font-size: 9.5px;
  font-family: var(--mono);
  color: var(--dim);
  flex-shrink: 0;
}
.swatch-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 6px;
}
.swatch {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--bg);
  font-size: 11.5px;
}
.swatch-box {
  width: 20px;
  height: 20px;
  border-radius: 5px;
  border: 1px solid var(--line-strong);
  flex-shrink: 0;
}
.list-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg);
  font-size: 12px;
}
.list-item.clickable { cursor: pointer; }
.list-item.clickable:hover { background: var(--raise); }
.comment-box {
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg);
  font-size: 12px;
  white-space: pre-wrap;
}
.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 8px;
}
.chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
</style>
</head>
<body>
<div id="root" class="app">
  <div class="card"><div class="card-body muted">Loading Figma workspace…</div></div>
</div>
<script>
${mcpAppBridgeScript('holtkeeper-figma')}

(function() {
  const root = document.getElementById('root');
  let state = null;
  let tab = 'inspect';
  let checker = 'dark';
  let zoom = 'fit';
  let unresolvedOnly = true;
  let busy = false;
  let flash = '';
  let form = { query: '' };
  let exportedSvg = null;
  let exportedAssets = null;
  let lastCall = null;
  let tokensData = null;
  let commentsData = null;
  let filesData = null;
  let searchData = null;

  function applyResult(data) {
    if (!data || typeof data !== 'object') return;
    if (data.view === 'tokens') {
      tokensData = data;
      tab = 'tokens';
    } else if (data.view === 'comments') {
      commentsData = data;
      tab = 'comments';
    } else if (data.view === 'files') {
      filesData = data;
      tab = 'files';
    } else if (data.view === 'search') {
      searchData = data;
      tab = 'files';
    } else if (data.view === 'export') {
      if (data.svgItems && data.svgItems.length) {
        exportedSvg = data.svgItems;
      }
      if (data.assets && data.assets.length) {
        exportedAssets = data.assets;
      }
      if (data.notice) flash = data.notice;
    } else {
      state = data;
      if (data.view === 'inspect') {
        tab = 'inspect';
        exportedSvg = null;
        exportedAssets = null;
      }
    }
    if (!state) state = data;
    if (data.notice) flash = data.notice;
  }

  async function callFigma(tool, args, keepTab) {
    if (busy) return;
    busy = true;
    flash = '';
    lastCall = { tool, args };
    render();
    try {
      const res = await bridge.callTool(tool, args);
      if (res && res.structuredContent) {
        const prevTab = tab;
        applyResult(res.structuredContent);
        if (keepTab) tab = prevTab;
      }
    } catch (err) {
      flash = 'Error: ' + (err && err.message ? err.message : String(err));
    } finally {
      busy = false;
      render();
    }
  }

  function renderTree(node, depth, selectedId) {
    if (!node) return '';
    const pad = Math.min(depth * 12, 72);
    const active = node.id === selectedId ? ' active' : '';
    let html = '<button class="tree-row' + active + '" style="padding-left:' + (6 + pad) + 'px;" data-act="inspect-node" data-node="' + bridge.escape(node.id) + '">';
    html += '<span class="tree-type">' + bridge.escape((node.type || '').slice(0, 5)) + '</span>';
    html += '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + bridge.escape(node.name || node.id) + '</span>';
    html += '</button>';
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        html += renderTree(child, depth + 1, selectedId);
      }
    }
    return html;
  }

  function formatCssBlock(node) {
    if (!node || !node.css) return '/* No CSS properties extracted */';
    const entries = Object.entries(node.css);
    if (!entries.length) return '/* No CSS properties extracted */';
    return entries.map(([k, v]) => k + ': ' + v + ';').join('\\n');
  }

  function renderConnect() {
    const auth = (state && state.auth) || {};
    let html = '<div class="card"><div class="card-head">';
    html += '<div><h2 class="title">Personal Figma token required</h2>';
    html += '<div class="muted" style="font-size:12px;">Inspect designs, styles, tokens, previews and optimized SVG/WebP/AVIF exports under your own Figma access.</div></div>';
    html += '</div><div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    if (state && state.reason) html += '<div class="notice warn">' + bridge.escape(state.reason) + '</div>';
    html += '<div class="notice"><div class="row"><strong>How to connect your Figma token</strong>';
    if (auth.tokenHelpUrl) {
      html += '<button class="btn sm spacer" data-link="' + bridge.escape(auth.tokenHelpUrl) + '">Open Figma docs ↗</button>';
    }
    html += '</div><ol style="margin:6px 0 0 18px;padding:0;">';
    html += '<li>Open Figma → <strong>Settings → Security → Personal access tokens</strong>.</li>';
    html += '<li>Grant <code>file_content:read</code>, <code>file_comments:read</code>, and optionally <code>file_variables:read</code>.</li>';
    html += '<li>Save the token (and optional team/project URLs) in Holtkeeper <strong>Account › Connect agents</strong>, then click <strong>Retry</strong>.</li></ol></div>';
    html += '<div class="row">';
    if (auth.accountSettingsUrl) {
      html += '<button class="btn primary" data-link="' + bridge.escape(auth.accountSettingsUrl) + '">Open Account settings ↗</button>';
    }
    html += '<button class="btn" data-act="retry"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Checking…' : 'Retry') + '</button>';
    html += '</div></div></div>';
    return html;
  }

  function renderAccessRequest() {
    const req = state;
    const msg = req.requestMessage || ('Hi! Could you grant me view access to Figma file ' + (req.fileName || req.fileKey) + ' (' + req.url + ')?');
    let html = '<div class="card"><div class="card-head">';
    html += '<div><div class="row"><span class="badge warn">Access required (403)</span><span class="mono muted">' + bridge.escape(req.fileKey || '') + '</span></div>';
    html += '<h2 class="title" style="margin-top:4px;">' + bridge.escape(req.fileName || 'Figma file requires access') + '</h2></div>';
    if (req.url) {
      html += '<button class="btn sm primary spacer" data-link="' + bridge.escape(req.url) + '">Open in Figma to request access ↗</button>';
    }
    html += '</div><div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    html += '<div class="notice warn">Figma REST API does not expose an automated request-access endpoint. Open the file in Figma to click its native <strong>Request access</strong> button, or copy the message below.</div>';
    if (req.knownContext) {
      const k = req.knownContext;
      const parts = [];
      if (k.projectName) parts.push('Project: ' + k.projectName);
      if (k.seenByHandle) parts.push('Previously accessed by: ' + k.seenByHandle);
      if (Array.isArray(k.jiraKeys) && k.jiraKeys.length) parts.push('Linked Jira: ' + k.jiraKeys.join(', '));
      if (parts.length) html += '<div class="notice info">' + bridge.escape(parts.join(' · ')) + '</div>';
    }
    html += '<pre class="code">' + bridge.escape(msg) + '</pre>';
    html += '<div class="row">';
    html += '<button class="btn" data-copy="' + bridge.escape(msg) + '">Copy request message</button>';
    html += '<button class="btn" data-act="load-files">Browse accessible files</button>';
    html += '</div></div></div>';
    return html;
  }

  function renderInspectTab() {
    const spec = state.spec;
    const imgSrc = state.previewDataUrl || state.thumbnailUrl;
    const zoomStyle = zoom === 'fit' ? '' : 'width:' + zoom + '%;max-width:none;';
    let html = '<div class="row">';
    html += '<div class="tabs">';
    for (const z of ['fit', '50', '100', '150']) {
      html += '<button class="tab ' + (zoom === z ? 'active' : '') + '" data-zoom="' + z + '">' + (z === 'fit' ? 'Fit' : z + '%') + '</button>';
    }
    html += '</div>';
    html += '<button class="btn sm" data-act="toggle-checker">' + (checker === 'dark' ? 'Light grid' : 'Dark grid') + '</button>';
    html += '<button class="btn sm spacer" data-act="export-svg"' + (busy ? ' disabled' : '') + '>SVG (SVGO)</button>';
    html += '<button class="btn sm" data-act="export-webp"' + (busy ? ' disabled' : '') + '>WebP 2x</button>';
    html += '<button class="btn sm" data-act="export-avif"' + (busy ? ' disabled' : '') + '>AVIF 2x</button>';
    html += '<button class="btn sm" data-act="export-png"' + (busy ? ' disabled' : '') + '>PNG 2x</button>';
    if (spec && spec.imageRef) {
      html += '<button class="btn sm primary" data-act="export-original"' + (busy ? ' disabled' : '') + '>Original</button>';
    }
    html += '</div>';

    html += '<div class="split">';
    html += '<div class="tree">' + renderTree(spec, 0, state.nodeId) + '</div>';
    html += '<div style="display:flex;flex-direction:column;gap:8px;min-width:0;">';
    if (imgSrc) {
      html += '<div class="canvas ' + checker + '"><img class="' + (zoom === 'fit' ? '' : 'zoomed') + '" style="' + zoomStyle + '" src="' + bridge.escape(imgSrc) + '" alt="' + bridge.escape(state.nodeName || 'Preview') + '" /></div>';
    } else {
      html += '<div class="notice muted">No raster preview available for this node.</div>';
    }
    if (exportedAssets && exportedAssets.length) {
      for (const a of exportedAssets) {
        html += '<div class="list-item"><span class="badge ok">' + bridge.escape((a.format || '').toUpperCase()) + '</span>';
        html += '<span class="mono">' + bridge.escape((a.width && a.height ? a.width + '×' + a.height : a.sizeLabel || '')) + '</span>';
        if (a.outputBytes) html += '<span class="muted">' + Math.round(a.outputBytes / 1024 * 10) / 10 + ' KB</span>';
        if (a.filename) html += '<span class="mono muted">' + bridge.escape(a.filename) + '</span>';
        if (a.downloadUrl) html += '<button class="btn sm primary spacer" data-link="' + bridge.escape(a.downloadUrl) + '">Download ↗</button>';
        html += '</div>';
      }
    }
    if (exportedSvg && exportedSvg.length) {
      for (const item of exportedSvg) {
        if (item.svg) {
          html += '<div class="card"><div class="card-head"><span class="mono">' + bridge.escape(item.nodeId) + '.svg</span>';
          if (item.savedPercent) html += '<span class="badge ok">-' + item.savedPercent + '% SVGO</span>';
          if (item.downloadUrl) html += '<button class="btn sm" data-link="' + bridge.escape(item.downloadUrl) + '">Download ↗</button>';
          html += '<button class="btn sm spacer" data-copy="' + bridge.escape(item.svg) + '">Copy SVG</button></div>';
          html += '<div class="card-body">';
          if (item.rasterSuggestion) html += '<div class="notice warn">' + bridge.escape(item.rasterSuggestion) + '</div>';
          html += '<pre class="code">' + bridge.escape(item.svg.slice(0, 4000)) + '</pre></div></div>';
        }
      }
    }
    html += '</div></div>';
    return html;
  }

  function renderStylesTab() {
    const spec = state.spec;
    const tokens = state.extractedTokens || {};
    const cssNotes = Array.isArray(state.cssNotes) ? state.cssNotes : [];
    let html = '<div style="display:flex;flex-direction:column;gap:10px;">';
    html += '<div><div class="row" style="margin-bottom:4px;"><strong style="font-size:12px;">CSS for ' + bridge.escape(state.nodeName || state.nodeId) + '</strong>';
    html += '<button class="btn sm spacer" data-copy="' + bridge.escape(formatCssBlock(spec)) + '">Copy CSS</button></div>';
    html += '<pre class="code">' + bridge.escape(formatCssBlock(spec)) + '</pre></div>';
    if (cssNotes.length) {
      html += '<div style="display:flex;flex-direction:column;gap:4px;"><strong style="font-size:12px;">CSS Fidelity Notes (' + cssNotes.length + ')</strong>';
      for (const n of cssNotes) {
        html += '<div class="notice warn"><span class="mono">' + bridge.escape(n.nodeId) + '</span> <strong>' + bridge.escape(n.name) + '</strong>: ' + bridge.escape(n.note) + '</div>';
      }
      html += '</div>';
    }
    if (spec && spec.figma && Object.keys(spec.figma).length) {
      const figmaJson = JSON.stringify(spec.figma, null, 2);
      html += '<div><div class="row" style="margin-bottom:4px;"><strong style="font-size:12px;">Native Figma Properties</strong>';
      html += '<button class="btn sm spacer" data-copy="' + bridge.escape(figmaJson) + '">Copy Figma JSON</button></div>';
      html += '<pre class="code">' + bridge.escape(figmaJson) + '</pre></div>';
    }
    if (Array.isArray(tokens.colors) && tokens.colors.length) {
      html += '<div><strong style="font-size:12px;display:block;margin-bottom:5px;">Colors (' + tokens.colors.length + ')</strong><div class="swatch-grid">';
      for (const c of tokens.colors) {
        html += '<div class="swatch"><span class="swatch-box" style="background:' + bridge.escape(c) + ';"></span><span class="mono" style="overflow:hidden;text-overflow:ellipsis;">' + bridge.escape(c) + '</span></div>';
      }
      html += '</div></div>';
    }
    if (Array.isArray(tokens.typography) && tokens.typography.length) {
      html += '<div><strong style="font-size:12px;display:block;margin-bottom:5px;">Typography</strong><div class="chip-list">';
      for (const t of tokens.typography) html += '<span class="badge">' + bridge.escape(t) + '</span>';
      html += '</div></div>';
    }
    if (Array.isArray(tokens.spacings) && tokens.spacings.length) {
      html += '<div><strong style="font-size:12px;display:block;margin-bottom:5px;">Spacing</strong><div class="chip-list">';
      for (const s of tokens.spacings) html += '<span class="badge mono">' + bridge.escape(s) + '</span>';
      html += '</div></div>';
    }
    if (Array.isArray(tokens.radii) && tokens.radii.length) {
      html += '<div><strong style="font-size:12px;display:block;margin-bottom:5px;">Radii</strong><div class="chip-list">';
      for (const r of tokens.radii) html += '<span class="badge mono">' + bridge.escape(r) + '</span>';
      html += '</div></div>';
    }
    html += '</div>';
    return html;
  }

  function renderTokensTab() {
    if (!tokensData) {
      return '<div class="notice">File tokens are not loaded yet. <button class="btn sm" data-act="load-tokens"' + (busy ? ' disabled' : '') + '>Load tokens</button></div>';
    }
    let html = '<div style="display:flex;flex-direction:column;gap:8px;">';
    if (tokensData.variablesScopeError) {
      html += '<div class="notice info">' + bridge.escape(tokensData.variablesScopeError) + '</div>';
    }
    const styles = Array.isArray(tokensData.styles) ? tokensData.styles : [];
    html += '<div><strong style="font-size:12px;">Styles (' + styles.length + ')</strong></div>';
    if (!styles.length) {
      html += '<div class="muted">No published styles in this file.</div>';
    } else {
      for (const s of styles.slice(0, 60)) {
        html += '<div class="list-item"><span class="badge">' + bridge.escape(s.styleType) + '</span><strong>' + bridge.escape(s.name) + '</strong>' + (s.description ? '<span class="muted">' + bridge.escape(s.description) + '</span>' : '') + '</div>';
      }
    }
    const vars = Array.isArray(tokensData.variables) ? tokensData.variables : [];
    if (vars.length) {
      html += '<div style="margin-top:6px;"><strong style="font-size:12px;">Variables (' + vars.length + ')</strong></div>';
      for (const v of vars.slice(0, 60)) {
        html += '<div class="list-item"><span class="badge info">' + bridge.escape(v.resolvedType) + '</span><span class="mono">' + bridge.escape(v.name) + '</span>' + (v.collectionName ? '<span class="muted">' + bridge.escape(v.collectionName) + '</span>' : '') + '</div>';
      }
    }
    html += '</div>';
    return html;
  }

  function renderCommentsTab() {
    if (!commentsData) {
      return '<div class="notice">Comments are not loaded yet. <button class="btn sm" data-act="load-comments"' + (busy ? ' disabled' : '') + '>Load comments</button></div>';
    }
    const list = (Array.isArray(commentsData.comments) ? commentsData.comments : []).filter((c) => !unresolvedOnly || !c.resolvedAt);
    let html = '<div style="display:flex;flex-direction:column;gap:8px;">';
    html += '<div class="row"><button class="btn sm" data-act="toggle-unresolved">' + (unresolvedOnly ? 'Show resolved too' : 'Unresolved only') + '</button></div>';
    if (!list.length) {
      html += '<div class="muted">No matching comments.</div>';
    } else {
      for (const c of list) {
        html += '<div class="comment-box"><div class="row" style="margin-bottom:3px;font-size:11px;color:var(--muted);"><strong style="color:var(--fg);">' + bridge.escape(c.author) + '</strong>';
        if (c.nodeId) html += '<span class="mono">node ' + bridge.escape(c.nodeId) + '</span>';
        if (c.resolvedAt) html += '<span class="badge ok">Resolved</span>';
        html += '<span class="spacer">' + bridge.escape((c.createdAt || '').slice(0, 16).replace('T', ' ')) + '</span></div>' + bridge.escape(c.message) + '</div>';
      }
    }
    html += '</div>';
    return html;
  }

  function renderFilesTab() {
    let html = '<div style="display:flex;flex-direction:column;gap:8px;">';
    html += '<div class="row"><input style="flex:1;min-width:180px;" data-field="query" value="' + bridge.escape(form.query) + '" placeholder="Search files, pages, frames or components (e.g. mobile baccarat)…" />';
    html += '<button class="btn sm primary" data-act="search-files"' + (busy ? ' disabled' : '') + '>Search</button>';
    html += '<button class="btn sm" data-act="load-files"' + (busy ? ' disabled' : '') + '>List files</button></div>';

    if (searchData && Array.isArray(searchData.matches)) {
      html += '<div><strong style="font-size:12px;">Search matches (' + searchData.matches.length + ')</strong></div>';
      if (!searchData.matches.length) html += '<div class="muted">No matching files or layers found.</div>';
      for (const m of searchData.matches) {
        html += '<div class="list-item clickable" data-open-file="' + bridge.escape(m.fileKey) + '" data-open-node="' + bridge.escape(m.nodeId || '') + '">';
        html += '<span class="badge info">' + bridge.escape(m.kind || 'file') + '</span>';
        html += '<strong>' + bridge.escape(m.name) + '</strong>';
        if (m.path) html += '<span class="muted">' + bridge.escape(m.path) + '</span>';
        html += '<span class="mono dim spacer">' + bridge.escape(m.fileKey) + '</span></div>';
      }
    }

    if (filesData) {
      const files = Array.isArray(filesData.files) ? filesData.files : [];
      html += '<div style="margin-top:4px;"><strong style="font-size:12px;">Accessible & recent files (' + files.length + ')</strong></div>';
      if (!files.length) html += '<div class="muted">No files yet. Configure team/project URLs in Account settings or inspect a Figma link.</div>';
      for (const f of files) {
        html += '<div class="list-item clickable" data-open-file="' + bridge.escape(f.key || f.fileKey) + '" data-open-node="">';
        html += '<strong>' + bridge.escape(f.name) + '</strong>';
        if (f.projectName) html += '<span class="badge">' + bridge.escape(f.projectName) + '</span>';
        html += '<span class="mono dim spacer">' + bridge.escape(f.key || f.fileKey) + '</span></div>';
      }
    }
    html += '</div>';
    return html;
  }

  function render() {
    if (!state) return;
    if (state.view === 'connect') {
      root.innerHTML = renderConnect();
      return;
    }
    if (state.view === 'request_access') {
      root.innerHTML = renderAccessRequest();
      return;
    }

    const fileTitle = state.fileName || (filesData ? 'Figma Workspace' : 'Figma');
    let html = '<div class="card"><div class="card-head">';
    html += '<div><div class="row">';
    html += '<strong style="font-size:14px;">' + bridge.escape(fileTitle) + '</strong>';
    if (state.nodeName && tab !== 'files') html += '<span class="muted">/ ' + bridge.escape(state.nodeName) + '</span>';
    if (state.version) html += '<span class="badge mono">v' + bridge.escape(state.version) + '</span>';
    if (state.cached) html += '<span class="badge ok">cached</span>';
    html += '</div></div>';
    html += '<div class="spacer row">';
    if (state.fileKey) html += '<button class="btn sm" data-act="refresh"' + (busy ? ' disabled' : '') + '>Refresh</button>';
    if (state.url) html += '<button class="btn sm" data-link="' + bridge.escape(state.url) + '">Figma ↗</button>';
    html += '</div></div>';

    html += '<div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    html += '<div class="tabs">';
    if (state.spec) {
      html += '<button class="tab ' + (tab === 'inspect' ? 'active' : '') + '" data-tab="inspect">Inspect</button>';
      html += '<button class="tab ' + (tab === 'styles' ? 'active' : '') + '" data-tab="styles">Styles & CSS</button>';
    }
    if (state.fileKey) {
      html += '<button class="tab ' + (tab === 'tokens' ? 'active' : '') + '" data-tab="tokens">Tokens</button>';
      html += '<button class="tab ' + (tab === 'comments' ? 'active' : '') + '" data-tab="comments">Comments</button>';
    }
    html += '<button class="tab ' + (tab === 'files' ? 'active' : '') + '" data-tab="files">Files & Search</button>';
    html += '</div>';

    if (tab === 'inspect' && state.spec) html += renderInspectTab();
    else if (tab === 'styles' && state.spec) html += renderStylesTab();
    else if (tab === 'tokens') html += renderTokensTab();
    else if (tab === 'comments') html += renderCommentsTab();
    else html += renderFilesTab();

    html += '</div></div>';
    root.innerHTML = html;
  }

  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t && t.dataset && t.dataset.field) form[t.dataset.field] = t.value;
  });

  root.addEventListener('click', (e) => {
    const fileItem = e.target.closest('[data-open-file]');
    if (fileItem) {
      const fk = fileItem.dataset.openFile;
      const nid = fileItem.dataset.openNode || undefined;
      callFigma('figma_inspect', { fileKey: fk, ...(nid ? { nodeId: nid } : {}) });
      return;
    }
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.link) {
      bridge.openLink(btn.dataset.link);
      return;
    }
    if (btn.dataset.copy !== undefined) {
      navigator.clipboard?.writeText(btn.dataset.copy).catch(() => {});
      flash = 'Copied to clipboard.';
      render();
      return;
    }
    if (btn.dataset.zoom) {
      zoom = btn.dataset.zoom;
      render();
      return;
    }
    if (btn.dataset.tab) {
      tab = btn.dataset.tab;
      if (tab === 'tokens' && !tokensData && state && state.fileKey) {
        callFigma('figma_inspect', { mode: 'tokens', fileKey: state.fileKey });
        return;
      }
      if (tab === 'comments' && !commentsData && state && state.fileKey) {
        callFigma('figma_inspect', { mode: 'comments', fileKey: state.fileKey });
        return;
      }
      if (tab === 'files' && !filesData && !searchData) {
        callFigma('figma_find', {});
        return;
      }
      render();
      return;
    }
    const act = btn.dataset.act;
    if (act === 'toggle-checker') {
      checker = checker === 'dark' ? 'light' : 'dark';
      render();
    } else if (act === 'toggle-unresolved') {
      unresolvedOnly = !unresolvedOnly;
      render();
    } else if (act === 'retry') {
      if (lastCall) callFigma(lastCall.tool, lastCall.args);
      else callFigma('figma_find', {});
    } else if (act === 'inspect-node' && state && state.fileKey) {
      callFigma('figma_inspect', { fileKey: state.fileKey, nodeId: btn.dataset.node });
    } else if (act === 'refresh' && state && state.fileKey) {
      callFigma('figma_inspect', { fileKey: state.fileKey, nodeId: state.nodeId, refresh: true });
    } else if (act === 'export-svg' && state && state.fileKey) {
      callFigma('figma_export', { fileKey: state.fileKey, nodeIds: [state.nodeId], format: 'svg' }, true);
    } else if (act === 'export-webp' && state && state.fileKey) {
      callFigma('figma_export', { fileKey: state.fileKey, nodeIds: [state.nodeId], format: 'webp', size: '2x' }, true);
    } else if (act === 'export-avif' && state && state.fileKey) {
      callFigma('figma_export', { fileKey: state.fileKey, nodeIds: [state.nodeId], format: 'avif', size: '2x' }, true);
    } else if (act === 'export-png' && state && state.fileKey) {
      callFigma('figma_export', { fileKey: state.fileKey, nodeIds: [state.nodeId], format: 'png', size: '2x' }, true);
    } else if (act === 'export-original' && state && state.fileKey && state.spec && state.spec.imageRef) {
      callFigma('figma_export', { fileKey: state.fileKey, imageRef: state.spec.imageRef, format: 'original' }, true);
    } else if (act === 'load-tokens' && state && state.fileKey) {
      callFigma('figma_inspect', { mode: 'tokens', fileKey: state.fileKey });
    } else if (act === 'load-comments' && state && state.fileKey) {
      callFigma('figma_inspect', { mode: 'comments', fileKey: state.fileKey });
    } else if (act === 'load-files') {
      callFigma('figma_find', {});
    } else if (act === 'search-files') {
      callFigma('figma_find', { query: (form.query || '').trim() });
    }
  });

  bridge.start({
    onResult(result) {
      if (result && result.structuredContent) {
        applyResult(result.structuredContent);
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

export const figmaAppResource: McpResource = {
  name: 'holtkeeper-figma-app',
  title: 'Holtkeeper Figma',
  description: 'Interactive Figma design inspector, CSS/token viewer, export and search workspace.',
  uri: FIGMA_APP_URI,
  mimeType: MCP_APP_MIME,
  meta: {
    ui: {
      prefersBorder: true,
      permissions: { clipboardWrite: {} },
      csp: { imageDomains: ['https://*.figma.com', 'https://*.amazonaws.com'] },
    },
  },
  read: () => renderFigmaAppHtml(),
}
