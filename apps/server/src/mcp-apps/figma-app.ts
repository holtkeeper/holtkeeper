import type { McpResource } from '@holtkeeper/agent-tools'

import {
  FIGMA_APP_URI,
  MCP_APP_BASE_CSS,
  MCP_APP_MIME,
  mcpAppBridgeScript,
  withPublicResourceDomain,
} from './bridge.ts'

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
.canvas img.zoomed { max-width: none; }
.split {
  display: grid;
  grid-template-columns: minmax(195px, 245px) 1fr;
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
  max-height: 440px;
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
.node-panel {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--sunk);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(90px, 1fr));
  gap: 6px;
}
.meta-box {
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel);
  padding: 5px 8px;
}
.meta-lbl {
  font-size: 10px;
  color: var(--dim);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.meta-val {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--fg);
  font-weight: 600;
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
.comp-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.diff-row {
  font-size: 11.5px;
  font-family: var(--mono);
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--sunk);
  border: 1px solid var(--line);
}
.comment-box {
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg);
  font-size: 12px;
  white-space: pre-wrap;
}
.chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.badge-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--chip);
  color: var(--muted);
  font-size: 10px;
  font-family: var(--mono);
  margin-left: 4px;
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
  let selectedNodeId = null;
  let componentData = null;
  let tokensData = null;
  let commentsData = null;
  let filesData = null;
  let searchData = null;

  function findNodeById(rootNode, id) {
    if (!rootNode || !id) return null;
    if (rootNode.id === id) return rootNode;
    if (Array.isArray(rootNode.children)) {
      for (const ch of rootNode.children) {
        const hit = findNodeById(ch, id);
        if (hit) return hit;
      }
    }
    return null;
  }

  function currentSpecRoot() {
    if (state && state.spec) return state.spec;
    if (componentData && componentData.baseSpec) return componentData.baseSpec;
    return null;
  }

  function currentSelectedNode() {
    const r = currentSpecRoot();
    if (!r) return null;
    return findNodeById(r, selectedNodeId) || r;
  }

  function applyResult(data) {
    if (!data || typeof data !== 'object') return;
    if (data.view === 'tokens') {
      tokensData = data;
      tab = 'tokens';
    } else if (data.view === 'comments') {
      commentsData = data;
      tab = 'comments';
    } else if (data.view === 'component') {
      componentData = data;
      tab = 'components';
    } else if (data.view === 'files') {
      filesData = data;
      tab = 'files';
    } else if (data.view === 'search') {
      searchData = data;
      tab = 'files';
    } else if (data.view === 'export') {
      if (data.svgItems && data.svgItems.length) exportedSvg = data.svgItems;
      if (data.assets && data.assets.length) exportedAssets = data.assets;
      if (data.notice) flash = data.notice;
    } else {
      state = data;
      if (data.view === 'inspect') {
        tab = 'inspect';
        selectedNodeId = data.nodeId || (data.spec && data.spec.id) || null;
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

  function renderTree(node, depth, activeId) {
    if (!node) return '';
    const pad = Math.min(depth * 11, 70);
    const active = node.id === activeId ? ' active' : '';
    const dot = node.interactions && node.interactions.length ? ' ⚡' : '';
    let html = '<button class="tree-row' + active + '" style="padding-left:' + (6 + pad) + 'px;" data-select-node="' + bridge.escape(node.id) + '">';
    html += '<span class="tree-type">' + bridge.escape((node.type || '').slice(0, 5)) + '</span>';
    html += '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + bridge.escape((node.name || node.id) + dot) + '</span>';
    html += '</button>';
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        html += renderTree(child, depth + 1, activeId);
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

  function renderSelectedNodePanel(node) {
    if (!node) return '';
    const b = node.bounds || {};
    const comp = node.componentInfo || {};
    const compProps = comp.properties || node.componentProperties || null;
    const isRef = node.type === 'INSTANCE' || node.type === 'COMPONENT' || node.type === 'COMPONENT_SET';
    let html = '<div class="node-panel">';
    html += '<div class="row">';
    html += '<strong style="font-size:12.5px;">' + bridge.escape(node.name) + '</strong>';
    html += '<span class="badge mono">' + bridge.escape(node.type) + '</span>';
    html += '<span class="mono dim">' + bridge.escape(node.id) + '</span>';
    if (state && state.fileKey && node.id !== state.nodeId) {
      html += '<button class="btn sm spacer" data-act="focus-node" data-node="' + bridge.escape(node.id) + '"' + (busy ? ' disabled' : '') + '>Focus subtree</button>';
    }
    if (isRef && state && state.fileKey) {
      html += '<button class="btn sm primary' + (node.id === state.nodeId ? ' spacer' : '') + '" data-act="inspect-component" data-file="' + bridge.escape(state.fileKey) + '" data-node="' + bridge.escape(node.id) + '"' + (busy ? ' disabled' : '') + '>Inspect Main Component & Variants</button>';
    }
    html += '</div>';

    if (b.width !== undefined || b.height !== undefined) {
      html += '<div class="meta-grid">';
      if (b.x !== undefined) html += '<div class="meta-box"><div class="meta-lbl">X</div><div class="meta-val">' + b.x + 'px</div></div>';
      if (b.y !== undefined) html += '<div class="meta-box"><div class="meta-lbl">Y</div><div class="meta-val">' + b.y + 'px</div></div>';
      if (b.width !== undefined) html += '<div class="meta-box"><div class="meta-lbl">W</div><div class="meta-val">' + b.width + 'px</div></div>';
      if (b.height !== undefined) html += '<div class="meta-box"><div class="meta-lbl">H</div><div class="meta-val">' + b.height + 'px</div></div>';
      html += '</div>';
    }

    if (comp.componentSetName || comp.componentName || (compProps && Object.keys(compProps).length)) {
      html += '<div class="chip-list">';
      if (comp.componentSetName) html += '<span class="badge info">Set: ' + bridge.escape(comp.componentSetName) + '</span>';
      else if (comp.componentName) html += '<span class="badge info">Master: ' + bridge.escape(comp.componentName) + '</span>';
      if (comp.remote) html += '<span class="badge warn">External library</span>';
      if (compProps) {
        for (const [k, v] of Object.entries(compProps)) {
          html += '<span class="badge mono">' + bridge.escape(k + '=' + String(v)) + '</span>';
        }
      }
      html += '</div>';
    }

    if (node.text) {
      html += '<div class="diff-row" style="white-space:pre-wrap;">"' + bridge.escape(node.text) + '"</div>';
    }

    if (Array.isArray(node.interactions) && node.interactions.length) {
      html += '<div class="chip-list">';
      for (const inter of node.interactions) {
        const label = inter.trigger.type + ' → ' + inter.action + (inter.transition ? ' · ' + inter.transition.durationMs + 'ms ' + inter.transition.type : '');
        html += '<span class="badge ok">⚡ ' + bridge.escape(label) + '</span>';
      }
      html += '</div>';
    }

    const cssText = formatCssBlock(node);
    html += '<div><div class="row" style="margin-bottom:3px;"><span class="muted" style="font-size:11px;">Layer CSS</span>';
    html += '<button class="btn sm spacer" data-copy="' + bridge.escape(cssText) + '">Copy CSS</button></div>';
    html += '<pre class="code" style="max-height:170px;overflow:auto;">' + bridge.escape(cssText) + '</pre></div>';
    html += '</div>';
    return html;
  }

  function renderConnect() {
    const auth = (state && state.auth) || {};
    let html = '<div class="card"><div class="card-head">';
    html += '<div><h2 class="title">Personal Figma token required</h2>';
    html += '<div class="muted" style="font-size:12px;">Inspect designs, components, variants, animations and exports under your own Figma access.</div></div>';
    html += '</div><div class="card-body">';
    if (flash) html += '<div class="notice ' + (flash.startsWith('Error:') ? 'bad' : 'ok') + '">' + bridge.escape(flash) + '</div>';
    if (state && state.reason) html += '<div class="notice warn">' + bridge.escape(state.reason) + '</div>';
    html += '<div class="notice"><div class="row"><strong>How to connect your Figma token</strong>';
    if (auth.tokenHelpUrl) html += '<button class="btn sm spacer" data-link="' + bridge.escape(auth.tokenHelpUrl) + '">Open Figma docs ↗</button>';
    html += '</div><ol style="margin:6px 0 0 18px;padding:0;">';
    html += '<li>Open Figma → <strong>Settings → Security → Personal access tokens</strong>.</li>';
    html += '<li>Grant <code>file_content:read</code>, <code>file_comments:read</code>, <code>library_content:read</code>, and optionally <code>file_variables:read</code>.</li>';
    html += '<li>Save the token in Holtkeeper <strong>Account › Connect agents</strong>, then click <strong>Retry</strong>.</li></ol></div>';
    html += '<div class="row">';
    if (auth.accountSettingsUrl) html += '<button class="btn primary" data-link="' + bridge.escape(auth.accountSettingsUrl) + '">Open Account settings ↗</button>';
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
    if (req.url) html += '<button class="btn sm primary spacer" data-link="' + bridge.escape(req.url) + '">Open in Figma ↗</button>';
    html += '</div><div class="card-body">';
    html += '<div class="notice warn">Figma REST API does not expose an automated request-access endpoint. Open the file in Figma to click <strong>Request access</strong>, or copy the message below.</div>';
    html += '<pre class="code">' + bridge.escape(msg) + '</pre>';
    html += '<div class="row"><button class="btn" data-copy="' + bridge.escape(msg) + '">Copy request message</button>';
    html += '<button class="btn" data-act="load-files">Browse accessible files</button></div></div></div>';
    return html;
  }

  function renderInspectTab() {
    const spec = state.spec;
    const sel = currentSelectedNode();
    const imgSrc = state.previewUrl || state.previewDataUrl || state.thumbnailUrl;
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
    html += '<div class="tree">' + renderTree(spec, 0, sel ? sel.id : state.nodeId) + '</div>';
    html += '<div style="display:flex;flex-direction:column;gap:8px;min-width:0;">';
    if (imgSrc) {
      html += '<div class="canvas ' + checker + '"><img class="' + (zoom === 'fit' ? '' : 'zoomed') + '" style="' + zoomStyle + '" src="' + bridge.escape(imgSrc) + '" alt="' + bridge.escape(state.nodeName || 'Preview') + '" /></div>';
    }
    if (state.visualDescription) {
      html += '<div class="notice info" style="white-space:pre-wrap;"><strong>Visual preview summary</strong>\\n' + bridge.escape(state.visualDescription) + '</div>';
    }
    html += renderSelectedNodePanel(sel);
    if (exportedAssets && exportedAssets.length) {
      for (const a of exportedAssets) {
        html += '<div class="list-item">';
        if (a.previewUrl) {
          html += '<img src="' + bridge.escape(a.previewUrl) + '" alt="' + bridge.escape(a.filename || '') + '" style="width:36px;height:36px;object-fit:contain;border-radius:4px;border:1px solid var(--line);" />';
        }
        html += '<span class="badge ok">' + bridge.escape((a.format || '').toUpperCase()) + '</span>';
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

  function renderComponentsTab() {
    let html = '<div style="display:flex;flex-direction:column;gap:10px;">';
    if (componentData) {
      const c = componentData;
      html += '<div class="comp-card">';
      html += '<div class="row"><strong style="font-size:13.5px;">' + bridge.escape(c.name) + '</strong>';
      html += '<span class="badge info">' + bridge.escape(c.type) + '</span>';
      if (c.remote) html += '<span class="badge warn">Library</span>';
      html += '<span class="mono dim">' + bridge.escape(c.fileKey + ' · ' + c.nodeId) + '</span>';
      if (c.url) html += '<button class="btn sm spacer" data-link="' + bridge.escape(c.url) + '">Open in Figma ↗</button>';
      html += '</div>';
      if (c.description) html += '<div class="muted">' + bridge.escape(c.description) + '</div>';
      if (c.libraryAccessRequired) {
        html += '<div class="notice warn">Access required (403) for library file <code>' + bridge.escape(c.fileKey) + '</code>. Open in Figma to request access.</div>';
      }
      const compImg = c.previewUrl || c.previewDataUrl || c.thumbnailUrl;
      if (compImg) {
        html += '<div class="canvas ' + checker + '"><img src="' + bridge.escape(compImg) + '" alt="' + bridge.escape(c.name) + '" /></div>';
      }
      if (c.propertyDefinitions && Object.keys(c.propertyDefinitions).length) {
        html += '<div style="display:flex;flex-direction:column;gap:4px;"><strong style="font-size:12px;">Properties</strong>';
        for (const [k, def] of Object.entries(c.propertyDefinitions)) {
          html += '<div class="diff-row"><strong>' + bridge.escape(k) + '</strong> (' + bridge.escape(def.type) + ')' +
            (def.variantOptions && def.variantOptions.length ? ' — ' + bridge.escape(def.variantOptions.join(' | ')) : '') +
            '</div>';
        }
        html += '</div>';
      }
      if (Array.isArray(c.variants) && c.variants.length) {
        html += '<div style="display:flex;flex-direction:column;gap:6px;"><strong style="font-size:12px;">Variants (' + c.variants.length + ')</strong>';
        for (const v of c.variants) {
          html += '<div class="comp-card" style="padding:8px;">';
          html += '<div class="row"><strong style="font-size:12px;">' + bridge.escape(v.name) + '</strong>';
          if (v.isBase) html += '<span class="badge ok">Base</span>';
          if (v.bounds) html += '<span class="mono dim">' + v.bounds.width + '×' + v.bounds.height + '</span>';
          html += '<button class="btn sm spacer" data-open-file="' + bridge.escape(c.fileKey) + '" data-open-node="' + bridge.escape(v.nodeId) + '">Inspect variant</button>';
          html += '</div>';
          if (v.diff) {
            if (v.diff.addedText && v.diff.addedText.length) {
              html += '<div class="diff-row" style="color:var(--ok);">+ text: ' + bridge.escape(v.diff.addedText.join(', ')) + '</div>';
            }
            if (v.diff.changedText && v.diff.changedText.length) {
              for (const ct of v.diff.changedText.slice(0, 5)) {
                html += '<div class="diff-row">' + bridge.escape(ct.layer) + ': "' + bridge.escape(ct.from) + '" → "' + bridge.escape(ct.to) + '"</div>';
              }
            }
            if (v.diff.styleChanges && v.diff.styleChanges.length) {
              for (const sc of v.diff.styleChanges.slice(0, 6)) {
                html += '<div class="diff-row">' + bridge.escape(sc.layer + ' ' + sc.prop + ': ' + (sc.from || 'none') + ' → ' + (sc.to || 'none')) + '</div>';
              }
            }
          }
          html += '</div>';
        }
        html += '</div>';
      }
      html += '</div>';
    }

    const refs = (state && Array.isArray(state.referencedComponents)) ? state.referencedComponents : [];
    if (refs.length) {
      html += '<div><strong style="font-size:12px;">Referenced in current frame (' + refs.length + ')</strong></div>';
      for (const r of refs) {
        const title = r.componentSetName || r.componentName || r.componentId || 'Component';
        const fk = r.originFileKey || (state && state.fileKey);
        const nid = r.originNodeId || r.componentSetId || r.componentId;
        html += '<div class="comp-card"><div class="row"><strong>' + bridge.escape(title) + '</strong>';
        if (r.remote) html += '<span class="badge warn">Library</span>';
        if (r.libraryAccessRequired) html += '<span class="badge bad">Access required</span>';
        if (fk && nid) {
          html += '<button class="btn sm primary spacer" data-act="inspect-component" data-file="' + bridge.escape(fk) + '" data-node="' + bridge.escape(nid) + '"' + (busy ? ' disabled' : '') + '>Inspect variants</button>';
        }
        html += '</div>';
        if (r.variantOptions && Object.keys(r.variantOptions).length) {
          html += '<div class="chip-list">';
          for (const [k, vals] of Object.entries(r.variantOptions)) {
            html += '<span class="badge mono">' + bridge.escape(k + ': ' + vals.join(' | ')) + '</span>';
          }
          html += '</div>';
        }
        if (Array.isArray(r.variants) && r.variants.length) {
          html += '<div class="chip-list">';
          for (const v of r.variants.slice(0, 12)) {
            html += '<button class="btn sm" data-open-file="' + bridge.escape(fk || '') + '" data-open-node="' + bridge.escape(v.nodeId) + '">' + bridge.escape(v.name) + '</button>';
          }
          html += '</div>';
        }
        html += '</div>';
      }
    } else if (!componentData) {
      html += '<div class="muted">No referenced components detected in this subtree.</div>';
    }
    html += '</div>';
    return html;
  }

  function renderAnimationsTab() {
    const list = (componentData && tab === 'animations' && Array.isArray(componentData.animations) && componentData.animations.length)
      ? componentData.animations
      : (state && Array.isArray(state.animations)) ? state.animations : [];
    let html = '<div style="display:flex;flex-direction:column;gap:8px;">';
    if (!list.length) {
      html += '<div class="muted">No prototype interactions or animations found in this node.</div></div>';
      return html;
    }
    for (const a of list) {
      const i = a.interaction;
      const tr = i.transition;
      html += '<div class="comp-card">';
      html += '<div class="row"><strong>' + bridge.escape(a.nodeName) + '</strong>';
      html += '<span class="badge info">' + bridge.escape(i.trigger.type) + '</span>';
      html += '<span class="badge ok">' + bridge.escape(i.action) + '</span>';
      if (a.destinationName) html += '<span class="muted">→ ' + bridge.escape(a.destinationName) + '</span>';
      else if (i.destinationId) html += '<span class="mono muted">→ ' + bridge.escape(i.destinationId) + '</span>';
      html += '</div>';
      if (tr) {
        html += '<div class="chip-list">';
        html += '<span class="badge mono">' + bridge.escape(tr.type + (tr.direction ? ' ' + tr.direction : '')) + '</span>';
        html += '<span class="badge mono">' + tr.durationMs + 'ms</span>';
        html += '<span class="badge mono">' + bridge.escape(tr.easingType) + '</span>';
        html += '</div>';
        html += '<div class="row"><code style="font-size:11px;word-break:break-all;">' + bridge.escape(tr.cssEasing) + '</code>';
        html += '<button class="btn sm spacer" data-copy="' + bridge.escape(tr.cssEasing) + '">Copy easing</button></div>';
        if (tr.spring) {
          const sp = JSON.stringify(tr.spring);
          html += '<div class="diff-row">spring: ' + bridge.escape(sp) + '</div>';
        }
      }
      if (a.smartAnimateDiff) {
        const cssRule = 'transition: ' + a.smartAnimateDiff.cssTransition + ';';
        html += '<div class="row"><pre class="code" style="flex:1;margin:0;">' + bridge.escape(cssRule) + '</pre>';
        html += '<button class="btn sm" data-copy="' + bridge.escape(cssRule) + '">Copy CSS</button></div>';
        for (const d of a.smartAnimateDiff.propertyDiffs.slice(0, 8)) {
          html += '<div class="diff-row">' + bridge.escape(d.layer + ' ' + d.prop + ': ' + (d.from || 'none') + ' → ' + (d.to || 'none')) + '</div>';
        }
      }
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderStylesTab() {
    const spec = currentSelectedNode() || state.spec;
    const tokens = state.extractedTokens || {};
    const cssNotes = Array.isArray(state.cssNotes) ? state.cssNotes : [];
    let html = '<div style="display:flex;flex-direction:column;gap:10px;">';
    html += '<div><div class="row" style="margin-bottom:4px;"><strong style="font-size:12px;">CSS for ' + bridge.escape((spec && spec.name) || state.nodeName || state.nodeId) + '</strong>';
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
    html += '</div>';
    return html;
  }

  function renderTokensTab() {
    if (!tokensData) {
      return '<div class="notice">File tokens are not loaded yet. <button class="btn sm" data-act="load-tokens"' + (busy ? ' disabled' : '') + '>Load tokens</button></div>';
    }
    let html = '<div style="display:flex;flex-direction:column;gap:8px;">';
    if (tokensData.variablesScopeError) html += '<div class="notice info">' + bridge.escape(tokensData.variablesScopeError) + '</div>';
    const styles = Array.isArray(tokensData.styles) ? tokensData.styles : [];
    html += '<div><strong style="font-size:12px;">Styles (' + styles.length + ')</strong></div>';
    if (!styles.length) html += '<div class="muted">No published styles in this file.</div>';
    for (const s of styles.slice(0, 60)) {
      html += '<div class="list-item"><span class="badge">' + bridge.escape(s.styleType) + '</span><strong>' + bridge.escape(s.name) + '</strong>' + (s.description ? '<span class="muted">' + bridge.escape(s.description) + '</span>' : '') + '</div>';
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
    if (!list.length) html += '<div class="muted">No matching comments.</div>';
    for (const c of list) {
      html += '<div class="comment-box"><div class="row" style="margin-bottom:3px;font-size:11px;color:var(--muted);"><strong style="color:var(--fg);">' + bridge.escape(c.author) + '</strong>';
      if (c.nodeId) html += '<span class="mono">node ' + bridge.escape(c.nodeId) + '</span>';
      if (c.resolvedAt) html += '<span class="badge ok">Resolved</span>';
      html += '<span class="spacer">' + bridge.escape((c.createdAt || '').slice(0, 16).replace('T', ' ')) + '</span></div>' + bridge.escape(c.message) + '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderFilesTab() {
    let html = '<div style="display:flex;flex-direction:column;gap:8px;">';
    html += '<div class="row"><input style="flex:1;min-width:180px;" data-field="query" value="' + bridge.escape(form.query) + '" placeholder="Search files, pages, frames or components…" />';
    html += '<button class="btn sm primary" data-act="search-files"' + (busy ? ' disabled' : '') + '>Search</button>';
    html += '<button class="btn sm" data-act="load-files"' + (busy ? ' disabled' : '') + '>List files</button></div>';
    if (searchData && Array.isArray(searchData.matches)) {
      html += '<div><strong style="font-size:12px;">Search matches (' + searchData.matches.length + ')</strong></div>';
      for (const m of searchData.matches) {
        html += '<div class="list-item clickable" data-open-file="' + bridge.escape(m.fileKey) + '" data-open-node="' + bridge.escape(m.nodeId || '') + '">';
        html += '<span class="badge info">' + bridge.escape(m.kind || 'file') + '</span><strong>' + bridge.escape(m.name) + '</strong>';
        if (m.path) html += '<span class="muted">' + bridge.escape(m.path) + '</span>';
        html += '<span class="mono dim spacer">' + bridge.escape(m.fileKey) + '</span></div>';
      }
    }
    if (filesData) {
      const files = Array.isArray(filesData.files) ? filesData.files : [];
      html += '<div style="margin-top:4px;"><strong style="font-size:12px;">Accessible & recent files (' + files.length + ')</strong></div>';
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

    const compCount = (state.referencedComponents && state.referencedComponents.length) || (componentData && componentData.variants ? componentData.variants.length : 0);
    const animCount = ((state.animations && state.animations.length) || 0) || ((componentData && componentData.animations && componentData.animations.length) || 0);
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
    if (state.spec || componentData) {
      html += '<button class="tab ' + (tab === 'components' ? 'active' : '') + '" data-tab="components">Components' + (compCount ? '<span class="badge-count">' + compCount + '</span>' : '') + '</button>';
      html += '<button class="tab ' + (tab === 'animations' ? 'active' : '') + '" data-tab="animations">Animations' + (animCount ? '<span class="badge-count">' + animCount + '</span>' : '') + '</button>';
    }
    if (state.fileKey) {
      html += '<button class="tab ' + (tab === 'tokens' ? 'active' : '') + '" data-tab="tokens">Tokens</button>';
      html += '<button class="tab ' + (tab === 'comments' ? 'active' : '') + '" data-tab="comments">Comments</button>';
    }
    html += '<button class="tab ' + (tab === 'files' ? 'active' : '') + '" data-tab="files">Files & Search</button>';
    html += '</div>';

    if (tab === 'inspect' && state.spec) html += renderInspectTab();
    else if (tab === 'styles' && state.spec) html += renderStylesTab();
    else if (tab === 'components') html += renderComponentsTab();
    else if (tab === 'animations') html += renderAnimationsTab();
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
    const selectBtn = e.target.closest('[data-select-node]');
    if (selectBtn) {
      selectedNodeId = selectBtn.dataset.selectNode;
      render();
      return;
    }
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
    } else if (act === 'focus-node' && state && state.fileKey) {
      callFigma('figma_inspect', { fileKey: state.fileKey, nodeId: btn.dataset.node });
    } else if (act === 'inspect-component') {
      callFigma('figma_inspect', {
        mode: 'component',
        fileKey: btn.dataset.file,
        nodeId: btn.dataset.node,
      });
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

const FIGMA_RESOURCE_DOMAINS = [
  'https://*.figma.com',
  'https://*.amazonaws.com',
  'https://*.gravatar.com',
]

export function figmaAppResourceFor(publicUrl?: string): McpResource {
  return {
    name: 'holtkeeper-figma-app',
    title: 'Holtkeeper Figma',
    description:
      'Interactive Figma design inspector, component/variant viewer, animation & Smart Animate inspector, CSS/token viewer, export and search workspace.',
    uri: FIGMA_APP_URI,
    mimeType: MCP_APP_MIME,
    meta: {
      ui: {
        prefersBorder: true,
        permissions: { clipboardWrite: {} },
        csp: {
          resourceDomains: withPublicResourceDomain(FIGMA_RESOURCE_DOMAINS, publicUrl),
        },
      },
    },
    read: () => renderFigmaAppHtml(),
  }
}
