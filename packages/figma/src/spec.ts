export interface FigmaColor {
  r: number
  g: number
  b: number
  a?: number
}

export interface FigmaVector {
  x: number
  y: number
}

export interface FigmaPaint {
  type: string
  visible?: boolean
  opacity?: number
  color?: FigmaColor
  gradientHandlePositions?: FigmaVector[]
  gradientStops?: Array<{ position: number; color: FigmaColor }>
  imageRef?: string
  scaleMode?: string
  imageTransform?: number[][]
}

export interface FigmaEffect {
  type: string
  visible?: boolean
  radius?: number
  spread?: number
  offset?: { x: number; y: number }
  color?: FigmaColor
}

export interface FigmaTypeStyle {
  fontFamily?: string
  fontPostScriptName?: string
  fontWeight?: number
  fontSize?: number
  lineHeightPx?: number
  letterSpacing?: number
  textAlignHorizontal?: string
  textCase?: string
  textDecoration?: string
  fills?: FigmaPaint[]
}

export interface FigmaVariableAlias {
  type?: string
  id?: string
}

export interface FigmaStrokeWeights {
  top?: number
  right?: number
  bottom?: number
  left?: number
}

export interface FigmaExportSetting {
  format?: string
  suffix?: string
  constraint?: { type?: string; value?: number }
}

export interface FigmaRawNode {
  id: string
  name: string
  type: string
  visible?: boolean
  characters?: string
  characterStyleOverrides?: number[]
  styleOverrideTable?: Record<string, FigmaTypeStyle>
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number }
  layoutMode?: 'NONE' | 'HORIZONTAL' | 'VERTICAL'
  layoutSizingHorizontal?: 'FIXED' | 'HUG' | 'FILL'
  layoutSizingVertical?: 'FIXED' | 'HUG' | 'FILL'
  layoutGrow?: number
  layoutAlign?: string
  layoutPositioning?: 'AUTO' | 'ABSOLUTE'
  primaryAxisAlignItems?: string
  counterAxisAlignItems?: string
  primaryAxisSizingMode?: string
  counterAxisSizingMode?: string
  layoutWrap?: string
  itemSpacing?: number
  counterAxisSpacing?: number
  paddingTop?: number
  paddingRight?: number
  paddingBottom?: number
  paddingLeft?: number
  minWidth?: number
  maxWidth?: number
  minHeight?: number
  maxHeight?: number
  clipsContent?: boolean
  cornerRadius?: number
  rectangleCornerRadii?: [number, number, number, number]
  fills?: FigmaPaint[]
  strokes?: FigmaPaint[]
  strokeWeight?: number
  individualStrokeWeights?: FigmaStrokeWeights
  strokeDashes?: number[]
  strokeAlign?: string
  effects?: FigmaEffect[]
  opacity?: number
  style?: FigmaTypeStyle
  styles?: Record<string, string>
  boundVariables?: Record<string, FigmaVariableAlias | FigmaVariableAlias[] | undefined>
  componentId?: string
  componentProperties?: Record<string, { type?: string; value?: string | boolean }>
  exportSettings?: FigmaExportSetting[]
  children?: FigmaRawNode[]
}

export type DesignSpecAssetKind = 'svg-icon' | 'raster-image' | 'export-setting'

export interface DesignSpecTextSegment {
  text: string
  styleOverride?: number
  css: Record<string, string>
}

export interface DesignSpecImageFill {
  imageRef: string
  scaleMode?: string
  objectFit?: string
}

export interface DesignSpecAsset {
  nodeId: string
  name: string
  type: string
  assetKind: DesignSpecAssetKind
  width?: number
  height?: number
  imageRef?: string
  suggestedFormats: string[]
}

export interface DesignSpecNode {
  id: string
  name: string
  type: string
  bounds?: { width: number; height: number }
  text?: string
  textSegments?: DesignSpecTextSegment[]
  layout?: {
    display?: 'flex'
    flexDirection?: 'row' | 'column'
    justifyContent?: string
    alignItems?: string
    flexWrap?: string
    gap?: number
    padding?: string
    position?: 'relative' | 'absolute'
    flexGrow?: number
    alignSelf?: string
    sizing?: {
      horizontal?: 'FIXED' | 'HUG' | 'FILL'
      vertical?: 'FIXED' | 'HUG' | 'FILL'
    }
  }
  css: Record<string, string>
  styleRefs?: Record<string, string>
  variableRefs?: Record<string, string | string[]>
  imageRef?: string
  imageFills?: DesignSpecImageFill[]
  assetKind?: DesignSpecAssetKind
  componentId?: string
  componentProperties?: Record<string, string | boolean>
  exportable?: boolean
  exportSettings?: FigmaExportSetting[]
  children?: DesignSpecNode[]
  truncatedChildren?: number
}

export interface FileSearchEntry {
  nodeId: string
  name: string
  type: string
  pageName: string
  path: string
  textSnippet?: string
}

const MAX_NODES_IN_SPEC = 140
const MAX_DEFAULT_DEPTH = 5
const MAX_ICON_DIMENSION = 96

const VECTOR_TYPES = new Set([
  'VECTOR',
  'BOOLEAN_OPERATION',
  'STAR',
  'LINE',
  'ELLIPSE',
  'REGULAR_POLYGON',
  'RECTANGLE',
])

const VECTOR_CONTAINER_TYPES = new Set(['FRAME', 'GROUP', 'COMPONENT', 'INSTANCE'])

const ALIGN_MAP: Record<string, string> = {
  MIN: 'flex-start',
  CENTER: 'center',
  MAX: 'flex-end',
  SPACE_BETWEEN: 'space-between',
  BASELINE: 'baseline',
}

const SCALE_MODE_TO_OBJECT_FIT: Record<string, string> = {
  FILL: 'cover',
  FIT: 'contain',
  STRETCH: 'fill',
  TILE: 'none',
}

const clamp255 = (n: number): number => Math.max(0, Math.min(255, Math.round(n * 255)))
const hex2 = (n: number): string => clamp255(n).toString(16).padStart(2, '0')
const roundPx = (n: number): number => Math.round(n * 100) / 100

export function formatFigmaColor(color: FigmaColor, paintOpacity?: number): string {
  const alpha = (color.a ?? 1) * (paintOpacity ?? 1)
  if (alpha >= 0.995) {
    return `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}`
  }
  const roundedAlpha = Math.round(alpha * 100) / 100
  return `rgba(${clamp255(color.r)}, ${clamp255(color.g)}, ${clamp255(color.b)}, ${roundedAlpha})`
}

function gradientAngleDeg(handles: FigmaVector[] | undefined): number | undefined {
  const start = handles?.[0]
  const end = handles?.[1]
  if (!start || !end) return undefined
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return undefined
  return Math.round(((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360)
}

function formatPaint(paint: FigmaPaint): string | undefined {
  if (paint.visible === false) return undefined
  if (paint.type === 'SOLID' && paint.color) {
    return formatFigmaColor(paint.color, paint.opacity)
  }
  if (paint.type.startsWith('GRADIENT_') && paint.gradientStops?.length) {
    const stops = paint.gradientStops
      .slice(0, 6)
      .map((s) => `${formatFigmaColor(s.color, paint.opacity)} ${Math.round(s.position * 100)}%`)
      .join(', ')
    if (paint.type === 'GRADIENT_RADIAL') {
      return `radial-gradient(${stops})`
    }
    const angle = gradientAngleDeg(paint.gradientHandlePositions)
    return angle !== undefined
      ? `linear-gradient(${angle}deg, ${stops})`
      : `linear-gradient(${stops})`
  }
  return undefined
}

function formatEffect(effect: FigmaEffect): string | undefined {
  if (effect.visible === false) return undefined
  if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') {
    const x = roundPx(effect.offset?.x ?? 0)
    const y = roundPx(effect.offset?.y ?? 0)
    const blur = roundPx(effect.radius ?? 0)
    const spread = roundPx(effect.spread ?? 0)
    const color = effect.color ? formatFigmaColor(effect.color) : 'rgba(0, 0, 0, 0.25)'
    const inset = effect.type === 'INNER_SHADOW' ? 'inset ' : ''
    return `${inset}${x}px ${y}px ${blur}px ${spread}px ${color}`
  }
  return undefined
}

function formatPadding(node: FigmaRawNode): string | undefined {
  const t = roundPx(node.paddingTop ?? 0)
  const r = roundPx(node.paddingRight ?? 0)
  const b = roundPx(node.paddingBottom ?? 0)
  const l = roundPx(node.paddingLeft ?? 0)
  if (t === 0 && r === 0 && b === 0 && l === 0) return undefined
  if (t === r && r === b && b === l) return `${t}px`
  if (t === b && r === l) return `${t}px ${r}px`
  return `${t}px ${r}px ${b}px ${l}px`
}

function formatRadius(node: FigmaRawNode): string | undefined {
  if (node.rectangleCornerRadii?.length === 4) {
    const [tl, tr, br, bl] = node.rectangleCornerRadii.map(roundPx)
    if (tl === 0 && tr === 0 && br === 0 && bl === 0) return undefined
    if (tl === tr && tr === br && br === bl) return `${tl}px`
    return `${tl}px ${tr}px ${br}px ${bl}px`
  }
  if (node.cornerRadius && node.cornerRadius > 0) {
    return `${roundPx(node.cornerRadius)}px`
  }
  return undefined
}

function extractImageFills(node: FigmaRawNode): DesignSpecImageFill[] {
  const fills: DesignSpecImageFill[] = []
  for (const paint of node.fills ?? []) {
    if (paint.visible === false || paint.type !== 'IMAGE' || !paint.imageRef) continue
    const objectFit = paint.scaleMode ? SCALE_MODE_TO_OBJECT_FIT[paint.scaleMode] : undefined
    fills.push({
      imageRef: paint.imageRef,
      ...(paint.scaleMode ? { scaleMode: paint.scaleMode } : {}),
      ...(objectFit ? { objectFit } : {}),
    })
  }
  return fills
}

function extractVariableRefs(node: FigmaRawNode): Record<string, string | string[]> | undefined {
  if (!node.boundVariables) return undefined
  const out: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(node.boundVariables)) {
    if (!value) continue
    if (Array.isArray(value)) {
      const ids = value.map((v) => v.id).filter((id): id is string => Boolean(id))
      if (ids.length > 0) out[key] = ids
    } else if (value.id) {
      out[key] = value.id
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function extractTypeCss(style: FigmaTypeStyle): Record<string, string> {
  const css: Record<string, string> = {}
  if (style.fontFamily) css['font-family'] = style.fontFamily
  if (style.fontSize) css['font-size'] = `${roundPx(style.fontSize)}px`
  if (style.fontWeight) css['font-weight'] = String(style.fontWeight)
  if (style.lineHeightPx) css['line-height'] = `${roundPx(style.lineHeightPx)}px`
  if (style.letterSpacing && Math.abs(style.letterSpacing) > 0.001) {
    css['letter-spacing'] = `${roundPx(style.letterSpacing)}px`
  }
  if (style.textAlignHorizontal) css['text-align'] = style.textAlignHorizontal.toLowerCase()
  if (style.textCase === 'UPPER') css['text-transform'] = 'uppercase'
  if (style.textCase === 'LOWER') css['text-transform'] = 'lowercase'
  if (style.textCase === 'TITLE') css['text-transform'] = 'capitalize'
  if (style.textDecoration === 'UNDERLINE') css['text-decoration'] = 'underline'
  if (style.textDecoration === 'STRIKETHROUGH') css['text-decoration'] = 'line-through'
  const fillColors = (style.fills ?? []).map(formatPaint).filter((v): v is string => Boolean(v))
  if (fillColors[0]) css.color = fillColors[0]
  return css
}

function extractTextSegments(node: FigmaRawNode): DesignSpecTextSegment[] | undefined {
  if (node.type !== 'TEXT' || !node.characters) return undefined
  const overrides = node.characterStyleOverrides
  const table = node.styleOverrideTable
  if (!overrides?.length || !table) return undefined
  const hasOverride = overrides.some((id) => id !== 0 && Boolean(table[String(id)]))
  if (!hasOverride) return undefined

  const text = node.characters.slice(0, 400)
  const segments: DesignSpecTextSegment[] = []
  let currentId = overrides[0] ?? 0
  let buffer = ''

  const flush = () => {
    if (!buffer) return
    const style = currentId !== 0 ? table[String(currentId)] : undefined
    segments.push({
      text: buffer,
      ...(currentId !== 0 && style ? { styleOverride: currentId } : {}),
      css: style ? extractTypeCss(style) : {},
    })
    buffer = ''
  }

  for (let i = 0; i < text.length; i += 1) {
    const id = overrides[i] ?? 0
    if (id !== currentId && buffer) {
      flush()
      currentId = id
    }
    buffer += text[i]
  }
  flush()
  return segments.length > 0 ? segments : undefined
}

function hasImageFill(node: FigmaRawNode): boolean {
  return (node.fills ?? []).some((p) => p.visible !== false && p.type === 'IMAGE' && p.imageRef)
}

function containsOnlyVectors(node: FigmaRawNode, depth = 0): boolean {
  if (depth > 4) return false
  if (node.visible === false) return true
  if (hasImageFill(node) || node.type === 'TEXT') return false
  if (VECTOR_TYPES.has(node.type)) {
    return (node.children ?? []).every((c) => containsOnlyVectors(c, depth + 1))
  }
  if (!VECTOR_CONTAINER_TYPES.has(node.type)) return false
  const visible = (node.children ?? []).filter((c) => c.visible !== false)
  if (visible.length === 0) return false
  return visible.every((c) => containsOnlyVectors(c, depth + 1))
}

function classifyAssetKind(
  node: FigmaRawNode,
  imageFills: DesignSpecImageFill[],
): DesignSpecAssetKind | undefined {
  if (imageFills.length > 0) return 'raster-image'
  if (node.exportSettings && node.exportSettings.length > 0) return 'export-setting'
  const box = node.absoluteBoundingBox
  const maxDim = box ? Math.max(box.width, box.height) : undefined
  if (maxDim !== undefined && maxDim > 0 && maxDim <= MAX_ICON_DIMENSION) {
    if (VECTOR_TYPES.has(node.type) && node.type !== 'RECTANGLE') return 'svg-icon'
    if (VECTOR_CONTAINER_TYPES.has(node.type) && containsOnlyVectors(node)) return 'svg-icon'
  }
  return undefined
}

function extractCss(
  node: FigmaRawNode,
  parent?: FigmaRawNode,
  hasAbsoluteChild?: boolean,
): {
  css: Record<string, string>
  layout?: DesignSpecNode['layout']
  imageFills: DesignSpecImageFill[]
} {
  const css: Record<string, string> = {}
  const imageFills = extractImageFills(node)
  let layout: DesignSpecNode['layout']

  if (node.absoluteBoundingBox) {
    css.width = `${roundPx(node.absoluteBoundingBox.width)}px`
    css.height = `${roundPx(node.absoluteBoundingBox.height)}px`
  }

  if (node.minWidth !== undefined) css['min-width'] = `${roundPx(node.minWidth)}px`
  if (node.maxWidth !== undefined) css['max-width'] = `${roundPx(node.maxWidth)}px`
  if (node.minHeight !== undefined) css['min-height'] = `${roundPx(node.minHeight)}px`
  if (node.maxHeight !== undefined) css['max-height'] = `${roundPx(node.maxHeight)}px`
  if (node.clipsContent) css.overflow = 'hidden'

  if (node.layoutMode === 'HORIZONTAL' || node.layoutMode === 'VERTICAL') {
    const flexDirection = node.layoutMode === 'HORIZONTAL' ? 'row' : 'column'
    const justifyContent = node.primaryAxisAlignItems
      ? ALIGN_MAP[node.primaryAxisAlignItems]
      : undefined
    const alignItems = node.counterAxisAlignItems
      ? ALIGN_MAP[node.counterAxisAlignItems]
      : undefined
    const flexWrap = node.layoutWrap === 'WRAP' ? 'wrap' : undefined
    const gap = node.itemSpacing && node.itemSpacing > 0 ? roundPx(node.itemSpacing) : undefined
    const padding = formatPadding(node)

    layout = {
      display: 'flex',
      flexDirection,
      ...(justifyContent ? { justifyContent } : {}),
      ...(alignItems ? { alignItems } : {}),
      ...(flexWrap ? { flexWrap } : {}),
      ...(gap !== undefined ? { gap } : {}),
      ...(padding ? { padding } : {}),
    }

    css.display = 'flex'
    css['flex-direction'] = flexDirection
    if (justifyContent) css['justify-content'] = justifyContent
    if (alignItems) css['align-items'] = alignItems
    if (flexWrap) css['flex-wrap'] = flexWrap
    if (gap !== undefined) css.gap = `${gap}px`
    if (padding) css.padding = padding
  }

  const sizingH = node.layoutSizingHorizontal
  const sizingV = node.layoutSizingVertical
  if (sizingH || sizingV) {
    layout = {
      ...layout,
      sizing: {
        ...(sizingH ? { horizontal: sizingH } : {}),
        ...(sizingV ? { vertical: sizingV } : {}),
      },
    }
    if (sizingH === 'HUG') {
      css.width = 'fit-content'
    } else if (sizingH === 'FILL') {
      if (parent?.layoutMode === 'HORIZONTAL') {
        css['flex-grow'] = '1'
        layout.flexGrow = 1
      } else if (parent?.layoutMode === 'VERTICAL') {
        css['align-self'] = 'stretch'
        css.width = '100%'
        layout.alignSelf = 'stretch'
      } else {
        css.width = '100%'
      }
    }
    if (sizingV === 'HUG') {
      css.height = 'fit-content'
    } else if (sizingV === 'FILL') {
      if (parent?.layoutMode === 'VERTICAL') {
        css['flex-grow'] = '1'
        layout.flexGrow = 1
      } else if (parent?.layoutMode === 'HORIZONTAL') {
        css['align-self'] = 'stretch'
        css.height = '100%'
        layout.alignSelf = 'stretch'
      } else {
        css.height = '100%'
      }
    }
  }

  if (node.layoutGrow !== undefined && node.layoutGrow > 0) {
    const grow = roundPx(node.layoutGrow)
    css['flex-grow'] = String(grow)
    layout = { ...layout, flexGrow: grow }
  }
  if (node.layoutAlign === 'STRETCH') {
    css['align-self'] = 'stretch'
    layout = { ...layout, alignSelf: 'stretch' }
  }

  if (node.layoutPositioning === 'ABSOLUTE') {
    css.position = 'absolute'
    layout = { ...layout, position: 'absolute' }
    if (node.absoluteBoundingBox && parent?.absoluteBoundingBox) {
      css.left = `${roundPx(node.absoluteBoundingBox.x - parent.absoluteBoundingBox.x)}px`
      css.top = `${roundPx(node.absoluteBoundingBox.y - parent.absoluteBoundingBox.y)}px`
    }
  } else if (hasAbsoluteChild) {
    css.position = 'relative'
    layout = { ...layout, position: 'relative' }
  }

  const fills = (node.fills ?? []).map(formatPaint).filter((v): v is string => Boolean(v))
  if (fills.length > 0) {
    if (node.type === 'TEXT') {
      css.color = fills[0]!
    } else {
      css.background = fills.join(', ')
    }
  }

  const primaryImageFill = imageFills[0]
  if (primaryImageFill?.objectFit) {
    css['object-fit'] = primaryImageFill.objectFit
  }

  const strokes = (node.strokes ?? []).map(formatPaint).filter((v): v is string => Boolean(v))
  if (strokes.length > 0) {
    const borderStyle = node.strokeDashes?.length ? 'dashed' : 'solid'
    const sideWeights = node.individualStrokeWeights
    if (sideWeights) {
      const t = roundPx(sideWeights.top ?? 0)
      const r = roundPx(sideWeights.right ?? 0)
      const b = roundPx(sideWeights.bottom ?? 0)
      const l = roundPx(sideWeights.left ?? 0)
      if (t > 0 || r > 0 || b > 0 || l > 0) {
        if (t === r && r === b && b === l) {
          css.border = `${t}px ${borderStyle} ${strokes[0]}`
        } else {
          css['border-style'] = borderStyle
          css['border-color'] = strokes[0]!
          css['border-width'] = `${t}px ${r}px ${b}px ${l}px`
        }
      }
    } else if ((node.strokeWeight ?? 0) > 0) {
      css.border = `${roundPx(node.strokeWeight ?? 1)}px ${borderStyle} ${strokes[0]}`
    }
  }

  const radius = formatRadius(node)
  if (radius) css['border-radius'] = radius

  const shadows = (node.effects ?? []).map(formatEffect).filter((v): v is string => Boolean(v))
  if (shadows.length > 0) css['box-shadow'] = shadows.join(', ')

  const blur = (node.effects ?? []).find(
    (e) => e.visible !== false && (e.type === 'LAYER_BLUR' || e.type === 'BACKGROUND_BLUR'),
  )
  if (blur?.radius) {
    css[blur.type === 'BACKGROUND_BLUR' ? 'backdrop-filter' : 'filter'] =
      `blur(${roundPx(blur.radius)}px)`
  }

  if (node.opacity !== undefined && node.opacity < 0.995) {
    css.opacity = String(Math.round(node.opacity * 100) / 100)
  }

  if (node.type === 'TEXT' && node.style) {
    Object.assign(css, extractTypeCss(node.style))
  }

  return { css, ...(layout ? { layout } : {}), imageFills }
}

export function extractDesignSpec(
  root: FigmaRawNode,
  options: { maxDepth?: number; styleNames?: Readonly<Record<string, string>> } = {},
): DesignSpecNode {
  const maxDepth = Math.max(1, Math.min(options.maxDepth ?? MAX_DEFAULT_DEPTH, 10))
  const styleNames = options.styleNames ?? {}
  let visited = 0

  const walk = (node: FigmaRawNode, depth: number, parent?: FigmaRawNode): DesignSpecNode => {
    visited += 1
    const visibleChildren = (node.children ?? []).filter((c) => c.visible !== false)
    const hasAbsoluteChild = visibleChildren.some((c) => c.layoutPositioning === 'ABSOLUTE')
    const { css, layout, imageFills } = extractCss(node, parent, hasAbsoluteChild)
    const styleRefs = node.styles
      ? Object.fromEntries(
          Object.entries(node.styles).map(([slot, id]) => [slot, styleNames[id] ?? id]),
        )
      : undefined
    const variableRefs = extractVariableRefs(node)
    const textSegments = extractTextSegments(node)
    const assetKind = classifyAssetKind(node, imageFills)
    const componentProperties = node.componentProperties
      ? Object.fromEntries(
          Object.entries(node.componentProperties)
            .filter(([, prop]) => prop.value !== undefined)
            .map(([key, prop]) => [key, prop.value!]),
        )
      : undefined

    const out: DesignSpecNode = {
      id: node.id,
      name: node.name,
      type: node.type,
      ...(node.absoluteBoundingBox
        ? {
            bounds: {
              width: roundPx(node.absoluteBoundingBox.width),
              height: roundPx(node.absoluteBoundingBox.height),
            },
          }
        : {}),
      ...(node.characters !== undefined ? { text: node.characters.slice(0, 400) } : {}),
      ...(textSegments ? { textSegments } : {}),
      ...(layout ? { layout } : {}),
      css,
      ...(styleRefs && Object.keys(styleRefs).length > 0 ? { styleRefs } : {}),
      ...(variableRefs ? { variableRefs } : {}),
      ...(imageFills.length > 0 ? { imageRef: imageFills[0]!.imageRef, imageFills } : {}),
      ...(assetKind ? { assetKind } : {}),
      ...(node.componentId ? { componentId: node.componentId } : {}),
      ...(componentProperties && Object.keys(componentProperties).length > 0
        ? { componentProperties }
        : {}),
      ...(node.exportSettings && node.exportSettings.length > 0
        ? { exportable: true, exportSettings: node.exportSettings }
        : {}),
    }

    if (visibleChildren.length > 0) {
      if (depth >= maxDepth || visited >= MAX_NODES_IN_SPEC) {
        out.truncatedChildren = visibleChildren.length
      } else {
        const mapped: DesignSpecNode[] = []
        let skipped = 0
        for (const child of visibleChildren) {
          if (visited >= MAX_NODES_IN_SPEC) {
            skipped += 1
            continue
          }
          mapped.push(walk(child, depth + 1, node))
        }
        if (mapped.length > 0) out.children = mapped
        if (skipped > 0) out.truncatedChildren = skipped
      }
    }

    return out
  }

  return walk(root, 0)
}

export function collectSpecAssets(root: DesignSpecNode): DesignSpecAsset[] {
  const seen = new Set<string>()
  const assets: DesignSpecAsset[] = []

  const walk = (node: DesignSpecNode) => {
    if (node.assetKind && !seen.has(node.id)) {
      seen.add(node.id)
      const suggestedFormats =
        node.assetKind === 'svg-icon'
          ? ['svg', 'png']
          : node.assetKind === 'raster-image'
            ? ['original', 'webp', 'avif', 'png']
            : ['svg', 'webp', 'png']
      assets.push({
        nodeId: node.id,
        name: node.name,
        type: node.type,
        assetKind: node.assetKind,
        ...(node.bounds ? { width: node.bounds.width, height: node.bounds.height } : {}),
        ...(node.imageRef ? { imageRef: node.imageRef } : {}),
        suggestedFormats,
      })
    }
    for (const child of node.children ?? []) walk(child)
  }

  walk(root)
  return assets
}

export function buildFileSearchIndex(documentNode: FigmaRawNode): FileSearchEntry[] {
  const entries: FileSearchEntry[] = []
  const pages = documentNode.children ?? []

  for (const page of pages) {
    if (page.visible === false) continue
    const pageName = page.name
    entries.push({
      nodeId: page.id,
      name: page.name,
      type: page.type,
      pageName,
      path: pageName,
    })

    const visit = (node: FigmaRawNode, depth: number, parentPath: string) => {
      if (node.visible === false || depth > 3 || entries.length >= 1200) return
      const currentPath = `${parentPath} / ${node.name}`
      const keep =
        depth <= 2 ||
        node.type === 'FRAME' ||
        node.type === 'SECTION' ||
        node.type === 'COMPONENT' ||
        node.type === 'COMPONENT_SET' ||
        (node.type === 'TEXT' && Boolean(node.characters?.trim()))
      if (keep) {
        entries.push({
          nodeId: node.id,
          name: node.name,
          type: node.type,
          pageName,
          path: currentPath,
          ...(node.characters?.trim() ? { textSnippet: node.characters.trim().slice(0, 120) } : {}),
        })
      }
      for (const child of node.children ?? []) {
        visit(child, depth + 1, currentPath)
      }
    }

    for (const child of page.children ?? []) {
      visit(child, 1, pageName)
    }
  }

  return entries
}

export function collectSpecTokens(root: DesignSpecNode): {
  colors: string[]
  typography: string[]
  radii: string[]
  spacings: string[]
} {
  const colors = new Set<string>()
  const typography = new Set<string>()
  const radii = new Set<string>()
  const spacings = new Set<string>()

  const walk = (node: DesignSpecNode) => {
    if (node.css.color) colors.add(node.css.color)
    if (node.css.background) colors.add(node.css.background)
    if (node.css['border-radius']) radii.add(node.css['border-radius'])
    if (node.css.gap) spacings.add(`gap: ${node.css.gap}`)
    if (node.css.padding) spacings.add(`padding: ${node.css.padding}`)
    if (node.css['font-family'] || node.css['font-size']) {
      typography.add(
        [
          node.css['font-family'],
          node.css['font-weight'],
          node.css['font-size'],
          node.css['line-height'] ? `/ ${node.css['line-height']}` : undefined,
        ]
          .filter(Boolean)
          .join(' '),
      )
    }
    for (const child of node.children ?? []) walk(child)
  }

  walk(root)
  return {
    colors: [...colors].slice(0, 40),
    typography: [...typography].slice(0, 30),
    radii: [...radii].slice(0, 20),
    spacings: [...spacings].slice(0, 25),
  }
}
