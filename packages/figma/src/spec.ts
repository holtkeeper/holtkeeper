export interface FigmaColor {
  r: number
  g: number
  b: number
  a?: number
}

export interface FigmaPaint {
  type: string
  visible?: boolean
  opacity?: number
  color?: FigmaColor
  gradientStops?: Array<{ position: number; color: FigmaColor }>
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
}

export interface FigmaRawNode {
  id: string
  name: string
  type: string
  visible?: boolean
  characters?: string
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number }
  layoutMode?: 'NONE' | 'HORIZONTAL' | 'VERTICAL'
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
  cornerRadius?: number
  rectangleCornerRadii?: [number, number, number, number]
  fills?: FigmaPaint[]
  strokes?: FigmaPaint[]
  strokeWeight?: number
  effects?: FigmaEffect[]
  opacity?: number
  style?: FigmaTypeStyle
  styles?: Record<string, string>
  componentId?: string
  componentProperties?: Record<string, { type?: string; value?: string | boolean }>
  exportSettings?: Array<{ format?: string; suffix?: string }>
  children?: FigmaRawNode[]
}

export interface DesignSpecNode {
  id: string
  name: string
  type: string
  bounds?: { width: number; height: number }
  text?: string
  layout?: {
    display: 'flex'
    flexDirection: 'row' | 'column'
    justifyContent?: string
    alignItems?: string
    flexWrap?: string
    gap?: number
    padding?: string
  }
  css: Record<string, string>
  styleRefs?: Record<string, string>
  componentId?: string
  componentProperties?: Record<string, string | boolean>
  exportable?: boolean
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

function formatPaint(paint: FigmaPaint): string | undefined {
  if (paint.visible === false) return undefined
  if (paint.type === 'SOLID' && paint.color) {
    return formatFigmaColor(paint.color, paint.opacity)
  }
  if (paint.type.startsWith('GRADIENT_') && paint.gradientStops?.length) {
    const stops = paint.gradientStops
      .slice(0, 4)
      .map((s) => `${formatFigmaColor(s.color, paint.opacity)} ${Math.round(s.position * 100)}%`)
      .join(', ')
    return `linear-gradient(${stops})`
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

const ALIGN_MAP: Record<string, string> = {
  MIN: 'flex-start',
  CENTER: 'center',
  MAX: 'flex-end',
  SPACE_BETWEEN: 'space-between',
  BASELINE: 'baseline',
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

function extractCss(node: FigmaRawNode): {
  css: Record<string, string>
  layout?: DesignSpecNode['layout']
} {
  const css: Record<string, string> = {}
  let layout: DesignSpecNode['layout']

  if (node.absoluteBoundingBox) {
    css.width = `${roundPx(node.absoluteBoundingBox.width)}px`
    css.height = `${roundPx(node.absoluteBoundingBox.height)}px`
  }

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

  const fills = (node.fills ?? []).map(formatPaint).filter((v): v is string => Boolean(v))
  if (fills.length > 0) {
    if (node.type === 'TEXT') {
      css.color = fills[0]!
    } else {
      css.background = fills.join(', ')
    }
  }

  const strokes = (node.strokes ?? []).map(formatPaint).filter((v): v is string => Boolean(v))
  if (strokes.length > 0 && (node.strokeWeight ?? 0) > 0) {
    css.border = `${roundPx(node.strokeWeight ?? 1)}px solid ${strokes[0]}`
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
    const s = node.style
    if (s.fontFamily) css['font-family'] = s.fontFamily
    if (s.fontSize) css['font-size'] = `${roundPx(s.fontSize)}px`
    if (s.fontWeight) css['font-weight'] = String(s.fontWeight)
    if (s.lineHeightPx) css['line-height'] = `${roundPx(s.lineHeightPx)}px`
    if (s.letterSpacing && Math.abs(s.letterSpacing) > 0.001) {
      css['letter-spacing'] = `${roundPx(s.letterSpacing)}px`
    }
    if (s.textAlignHorizontal) css['text-align'] = s.textAlignHorizontal.toLowerCase()
    if (s.textCase === 'UPPER') css['text-transform'] = 'uppercase'
    if (s.textCase === 'LOWER') css['text-transform'] = 'lowercase'
    if (s.textCase === 'TITLE') css['text-transform'] = 'capitalize'
    if (s.textDecoration === 'UNDERLINE') css['text-decoration'] = 'underline'
    if (s.textDecoration === 'STRIKETHROUGH') css['text-decoration'] = 'line-through'
  }

  return { css, ...(layout ? { layout } : {}) }
}

export function extractDesignSpec(
  root: FigmaRawNode,
  options: { maxDepth?: number; styleNames?: Readonly<Record<string, string>> } = {},
): DesignSpecNode {
  const maxDepth = Math.max(1, Math.min(options.maxDepth ?? MAX_DEFAULT_DEPTH, 10))
  const styleNames = options.styleNames ?? {}
  let visited = 0

  const walk = (node: FigmaRawNode, depth: number): DesignSpecNode => {
    visited += 1
    const { css, layout } = extractCss(node)
    const styleRefs = node.styles
      ? Object.fromEntries(
          Object.entries(node.styles).map(([slot, id]) => [slot, styleNames[id] ?? id]),
        )
      : undefined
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
      ...(layout ? { layout } : {}),
      css,
      ...(styleRefs && Object.keys(styleRefs).length > 0 ? { styleRefs } : {}),
      ...(node.componentId ? { componentId: node.componentId } : {}),
      ...(componentProperties && Object.keys(componentProperties).length > 0
        ? { componentProperties }
        : {}),
      ...(node.exportSettings && node.exportSettings.length > 0 ? { exportable: true } : {}),
    }

    const visibleChildren = (node.children ?? []).filter((c) => c.visible !== false)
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
          mapped.push(walk(child, depth + 1))
        }
        if (mapped.length > 0) out.children = mapped
        if (skipped > 0) out.truncatedChildren = skipped
      }
    }

    return out
  }

  return walk(root, 0)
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
