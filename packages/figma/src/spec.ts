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
  blendMode?: string
  color?: FigmaColor
  gradientHandlePositions?: FigmaVector[]
  gradientStops?: Array<{ position: number; color: FigmaColor }>
  imageRef?: string
  scaleMode?: string
  imageTransform?: number[][]
  filters?: Record<string, number>
}

export interface FigmaEffect {
  type: string
  visible?: boolean
  radius?: number
  spread?: number
  offset?: { x: number; y: number }
  color?: FigmaColor
  blendMode?: string
}

export interface FigmaTypeStyle {
  fontFamily?: string
  fontPostScriptName?: string
  fontWeight?: number
  fontSize?: number
  lineHeightPx?: number
  lineHeightUnit?: string
  lineHeightPercentFontSize?: number
  letterSpacing?: number
  textAlignHorizontal?: string
  textAlignVertical?: string
  textAutoResize?: string
  paragraphSpacing?: number
  paragraphIndent?: number
  textCase?: string
  textDecoration?: string
  opentypeFlags?: Record<string, number>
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

export interface FigmaComponentMeta {
  key: string
  name: string
  description?: string
  remote?: boolean
  componentSetId?: string
}

export interface FigmaComponentSetMeta {
  key: string
  name: string
  description?: string
  remote?: boolean
}

export interface FigmaComponentPropertyDef {
  type?: string
  defaultValue?: string | boolean
  variantOptions?: string[]
  preferredValues?: Array<{ type?: string; key?: string }>
}

export interface FigmaEasing {
  type: string
  easingFunctionCubicBezier?: { x1: number; y1: number; x2: number; y2: number }
  easingFunctionSpring?: { mass: number; stiffness: number; damping: number }
}

export interface FigmaTransition {
  type?: string
  direction?: string
  duration?: number
  easing?: FigmaEasing
  matchLayers?: boolean
}

export interface FigmaInteractionAction {
  type?: string
  navigation?: string
  destinationId?: string | null
  transition?: FigmaTransition | null
  url?: string
}

export interface FigmaRawInteraction {
  trigger?: { type?: string; timeout?: number; delay?: number } | null
  actions?: FigmaInteractionAction[] | null
  action?: FigmaInteractionAction | null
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
  cornerSmoothing?: number
  blendMode?: string
  isMask?: boolean
  maskType?: string
  isMaskOutline?: boolean
  rotation?: number
  relativeTransform?: number[][]
  constraints?: { vertical?: string; horizontal?: string }
  fills?: FigmaPaint[]
  strokes?: FigmaPaint[]
  strokeWeight?: number
  individualStrokeWeights?: FigmaStrokeWeights
  strokeDashes?: number[]
  strokeAlign?: string
  strokeCap?: string
  strokeJoin?: string
  strokeMiterAngle?: number
  strokesIncludedInLayout?: boolean
  itemReverseZIndex?: boolean
  counterAxisAlignContent?: string
  textTruncation?: string
  maxLines?: number | null
  effects?: FigmaEffect[]
  opacity?: number
  style?: FigmaTypeStyle
  styles?: Record<string, string>
  boundVariables?: Record<string, FigmaVariableAlias | FigmaVariableAlias[] | undefined>
  componentId?: string
  componentProperties?: Record<string, { type?: string; value?: string | boolean }>
  componentPropertyDefinitions?: Record<string, FigmaComponentPropertyDef>
  interactions?: FigmaRawInteraction[]
  transitionNodeID?: string | null
  transitionDuration?: number
  transitionEasing?: string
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
  animated?: boolean
}

export interface DesignSpecComponentPropertyDef {
  type: string
  defaultValue?: string | boolean
  variantOptions?: string[]
}

export interface DesignSpecComponentInfo {
  componentId?: string
  componentKey?: string
  componentName?: string
  description?: string
  remote?: boolean
  componentSetId?: string
  componentSetKey?: string
  componentSetName?: string
  properties?: Record<string, string | boolean>
  propertyDefinitions?: Record<string, DesignSpecComponentPropertyDef>
}

export interface DesignSpecInteraction {
  trigger: { type: string; timeoutMs?: number; delayMs?: number }
  action: 'NAVIGATE' | 'SWAP' | 'OVERLAY' | 'CHANGE_TO' | 'SCROLL_TO' | 'BACK' | 'CLOSE' | 'URL'
  destinationId?: string
  url?: string
  transition?: {
    type: string
    direction?: string
    durationMs: number
    easingType: string
    cssEasing: string
    spring?: { mass: number; stiffness: number; damping: number }
  }
}

export interface DesignSpecReferencedComponent {
  componentId?: string
  componentKey?: string
  componentName?: string
  componentSetId?: string
  componentSetKey?: string
  componentSetName?: string
  description?: string
  remote?: boolean
  instanceNodeIds: string[]
  seenVariants: Array<Record<string, string | boolean>>
  propertyDefinitions?: Record<string, DesignSpecComponentPropertyDef>
}

export interface DesignSpecVariantDiff {
  addedText: string[]
  changedText: Array<{ layer: string; from: string; to: string }>
  addedLayers: string[]
  removedLayers: string[]
  styleChanges: Array<{ layer: string; prop: string; from?: string; to?: string }>
}

export interface DesignSpecSmartAnimateDiff {
  propertyDiffs: Array<{ layer: string; prop: string; from?: string; to?: string }>
  cssTransition: string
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

export interface DesignSpecFigmaProps {
  fills?: Array<{
    type: string
    color?: string
    opacity?: number
    blendMode?: string
    gradientAngleDeg?: number
    gradientStops?: Array<{ position: number; color: string }>
    imageRef?: string
    scaleMode?: string
    filters?: Record<string, number>
  }>
  strokes?: {
    paints: Array<{ type: string; color?: string; opacity?: number; imageRef?: string }>
    weight?: number
    individualWeights?: FigmaStrokeWeights
    align?: string
    dashes?: number[]
    cap?: string
    join?: string
    miterAngle?: number
    includedInLayout?: boolean
  }
  corners?: {
    radius?: number
    radii?: [number, number, number, number]
    smoothing?: number
  }
  blendMode?: string
  mask?: { isMask: true; maskType: string }
  transform?: {
    rotationDeg?: number
    flippedHorizontal?: boolean
    flippedVertical?: boolean
  }
  constraints?: { horizontal?: string; vertical?: string }
  autoLayout?: {
    mode: 'HORIZONTAL' | 'VERTICAL'
    primaryAxisSizing?: string
    counterAxisSizing?: string
    sizingHorizontal?: string
    sizingVertical?: string
    primaryAxisAlign?: string
    counterAxisAlign?: string
    counterAxisAlignContent?: string
    itemSpacing?: number
    counterAxisSpacing?: number
    wrap?: string
    itemReverseZIndex?: boolean
    strokesIncludedInLayout?: boolean
    clipsContent?: boolean
  }
  text?: {
    autoResize?: string
    truncation?: string
    maxLines?: number
    alignHorizontal?: string
    alignVertical?: string
    paragraphSpacing?: number
    paragraphIndent?: number
    lineHeightUnit?: string
    postScriptName?: string
    openTypeFlags?: Record<string, number>
  }
  effects?: Array<{
    type: string
    radius?: number
    spread?: number
    offset?: { x: number; y: number }
    color?: string
    blendMode?: string
  }>
}

export interface DesignSpecNode {
  id: string
  name: string
  type: string
  bounds?: { x?: number; y?: number; width: number; height: number }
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
  figma?: DesignSpecFigmaProps
  cssNotes?: string[]
  styleRefs?: Record<string, string>
  variableRefs?: Record<string, string | string[]>
  imageRef?: string
  imageFills?: DesignSpecImageFill[]
  assetKind?: DesignSpecAssetKind
  componentId?: string
  componentProperties?: Record<string, string | boolean>
  componentInfo?: DesignSpecComponentInfo
  interactions?: DesignSpecInteraction[]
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

const MAX_NODES_IN_SPEC = 220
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

const CSS_BLEND_MODES: Record<string, string> = {
  MULTIPLY: 'multiply',
  SCREEN: 'screen',
  OVERLAY: 'overlay',
  DARKEN: 'darken',
  LIGHTEN: 'lighten',
  COLOR_DODGE: 'color-dodge',
  COLOR_BURN: 'color-burn',
  HARD_LIGHT: 'hard-light',
  SOFT_LIGHT: 'soft-light',
  DIFFERENCE: 'difference',
  EXCLUSION: 'exclusion',
  HUE: 'hue',
  SATURATION: 'saturation',
  COLOR: 'color',
  LUMINOSITY: 'luminosity',
}

const NON_CSS_BLEND_MODES = new Set(['LINEAR_DODGE', 'PLUS_LIGHTER', 'LINEAR_BURN', 'PLUS_DARKER'])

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
    if (
      paint.visible === false ||
      (paint.type !== 'IMAGE' && paint.type !== 'GIF') ||
      !paint.imageRef
    ) {
      continue
    }
    const objectFit = paint.scaleMode ? SCALE_MODE_TO_OBJECT_FIT[paint.scaleMode] : undefined
    fills.push({
      imageRef: paint.imageRef,
      ...(paint.scaleMode ? { scaleMode: paint.scaleMode } : {}),
      ...(objectFit ? { objectFit } : {}),
      ...(paint.type === 'GIF' ? { animated: true } : {}),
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
  return (node.fills ?? []).some(
    (p) => p.visible !== false && (p.type === 'IMAGE' || p.type === 'GIF') && p.imageRef,
  )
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

function extractTransform(node: FigmaRawNode): DesignSpecFigmaProps['transform'] | undefined {
  const mat = node.relativeTransform
  if (mat && mat.length >= 2 && mat[0] && mat[1] && mat[0].length >= 2 && mat[1].length >= 2) {
    const m00 = mat[0][0] ?? 1
    const m01 = mat[0][1] ?? 0
    const m10 = mat[1][0] ?? 0
    const m11 = mat[1][1] ?? 1
    const angle = Math.round(((Math.atan2(m10, m00) * 180) / Math.PI) * 100) / 100
    const det = m00 * m11 - m01 * m10
    const flippedHorizontal = det < 0 && m00 < 0
    const flippedVertical = det < 0 && m11 < 0 && !flippedHorizontal
    const hasRotation = Math.abs(angle) > 0.05
    if (hasRotation || flippedHorizontal || flippedVertical) {
      return {
        ...(hasRotation ? { rotationDeg: angle } : {}),
        ...(flippedHorizontal ? { flippedHorizontal: true } : {}),
        ...(flippedVertical ? { flippedVertical: true } : {}),
      }
    }
    return undefined
  }
  if (node.rotation !== undefined && Math.abs(node.rotation) > 0.05) {
    return { rotationDeg: Math.round(node.rotation * 100) / 100 }
  }
  return undefined
}

function extractFigmaProps(
  node: FigmaRawNode,
  parent?: FigmaRawNode,
  transform?: DesignSpecFigmaProps['transform'],
): DesignSpecFigmaProps | undefined {
  const out: DesignSpecFigmaProps = {}

  const visibleFills = (node.fills ?? []).filter((p) => p.visible !== false)
  if (visibleFills.length > 0) {
    out.fills = visibleFills.map((p) => {
      const angle = p.type.startsWith('GRADIENT_')
        ? gradientAngleDeg(p.gradientHandlePositions)
        : undefined
      return {
        type: p.type,
        ...(p.color ? { color: formatFigmaColor(p.color, p.opacity) } : {}),
        ...(p.opacity !== undefined && p.opacity < 0.995
          ? { opacity: Math.round(p.opacity * 100) / 100 }
          : {}),
        ...(p.blendMode && p.blendMode !== 'NORMAL' ? { blendMode: p.blendMode } : {}),
        ...(angle !== undefined ? { gradientAngleDeg: angle } : {}),
        ...(p.gradientStops?.length
          ? {
              gradientStops: p.gradientStops.slice(0, 8).map((s) => ({
                position: Math.round(s.position * 100) / 100,
                color: formatFigmaColor(s.color, p.opacity),
              })),
            }
          : {}),
        ...(p.imageRef ? { imageRef: p.imageRef } : {}),
        ...(p.scaleMode ? { scaleMode: p.scaleMode } : {}),
        ...(p.filters && Object.keys(p.filters).length > 0 ? { filters: p.filters } : {}),
      }
    })
  }

  const visibleStrokes = (node.strokes ?? []).filter((p) => p.visible !== false)
  if (visibleStrokes.length > 0) {
    out.strokes = {
      paints: visibleStrokes.map((p) => ({
        type: p.type,
        ...(p.color ? { color: formatFigmaColor(p.color, p.opacity) } : {}),
        ...(p.opacity !== undefined && p.opacity < 0.995
          ? { opacity: Math.round(p.opacity * 100) / 100 }
          : {}),
        ...(p.imageRef ? { imageRef: p.imageRef } : {}),
      })),
      ...(node.strokeWeight !== undefined ? { weight: roundPx(node.strokeWeight) } : {}),
      ...(node.individualStrokeWeights ? { individualWeights: node.individualStrokeWeights } : {}),
      ...(node.strokeAlign ? { align: node.strokeAlign } : {}),
      ...(node.strokeDashes?.length ? { dashes: node.strokeDashes.map(roundPx) } : {}),
      ...(node.strokeCap ? { cap: node.strokeCap } : {}),
      ...(node.strokeJoin ? { join: node.strokeJoin } : {}),
      ...(node.strokeMiterAngle !== undefined
        ? { miterAngle: roundPx(node.strokeMiterAngle) }
        : {}),
      ...(node.strokesIncludedInLayout !== undefined
        ? { includedInLayout: node.strokesIncludedInLayout }
        : {}),
    }
  }

  const hasRadius =
    (node.cornerRadius !== undefined && node.cornerRadius > 0) ||
    Boolean(node.rectangleCornerRadii?.some((r) => r > 0))
  const hasSmoothing = node.cornerSmoothing !== undefined && node.cornerSmoothing > 0
  if (hasRadius || hasSmoothing) {
    out.corners = {
      ...(node.cornerRadius !== undefined && node.cornerRadius > 0
        ? { radius: roundPx(node.cornerRadius) }
        : {}),
      ...(node.rectangleCornerRadii?.some((r) => r > 0)
        ? {
            radii: [
              roundPx(node.rectangleCornerRadii[0]),
              roundPx(node.rectangleCornerRadii[1]),
              roundPx(node.rectangleCornerRadii[2]),
              roundPx(node.rectangleCornerRadii[3]),
            ],
          }
        : {}),
      ...(hasSmoothing ? { smoothing: Math.round(node.cornerSmoothing! * 100) / 100 } : {}),
    }
  }

  if (node.blendMode && node.blendMode !== 'PASS_THROUGH' && node.blendMode !== 'NORMAL') {
    out.blendMode = node.blendMode
  }

  if (node.isMask) {
    out.mask = {
      isMask: true,
      maskType: node.maskType ?? (node.isMaskOutline ? 'VECTOR' : 'ALPHA'),
    }
  }

  if (transform) out.transform = transform

  if (
    node.constraints &&
    (node.layoutPositioning === 'ABSOLUTE' || !parent?.layoutMode || parent.layoutMode === 'NONE')
  ) {
    out.constraints = {
      ...(node.constraints.horizontal ? { horizontal: node.constraints.horizontal } : {}),
      ...(node.constraints.vertical ? { vertical: node.constraints.vertical } : {}),
    }
  }

  if (node.layoutMode === 'HORIZONTAL' || node.layoutMode === 'VERTICAL') {
    out.autoLayout = {
      mode: node.layoutMode,
      ...(node.primaryAxisSizingMode ? { primaryAxisSizing: node.primaryAxisSizingMode } : {}),
      ...(node.counterAxisSizingMode ? { counterAxisSizing: node.counterAxisSizingMode } : {}),
      ...(node.layoutSizingHorizontal ? { sizingHorizontal: node.layoutSizingHorizontal } : {}),
      ...(node.layoutSizingVertical ? { sizingVertical: node.layoutSizingVertical } : {}),
      ...(node.primaryAxisAlignItems ? { primaryAxisAlign: node.primaryAxisAlignItems } : {}),
      ...(node.counterAxisAlignItems ? { counterAxisAlign: node.counterAxisAlignItems } : {}),
      ...(node.counterAxisAlignContent
        ? { counterAxisAlignContent: node.counterAxisAlignContent }
        : {}),
      ...(node.itemSpacing !== undefined && node.itemSpacing > 0
        ? { itemSpacing: roundPx(node.itemSpacing) }
        : {}),
      ...(node.counterAxisSpacing !== undefined && node.counterAxisSpacing > 0
        ? { counterAxisSpacing: roundPx(node.counterAxisSpacing) }
        : {}),
      ...(node.layoutWrap === 'WRAP' ? { wrap: node.layoutWrap } : {}),
      ...(node.itemReverseZIndex ? { itemReverseZIndex: true } : {}),
      ...(node.strokesIncludedInLayout ? { strokesIncludedInLayout: true } : {}),
      ...(node.clipsContent ? { clipsContent: true } : {}),
    }
  }

  if (node.type === 'TEXT') {
    const s = node.style
    const textProps: NonNullable<DesignSpecFigmaProps['text']> = {
      ...(s?.textAutoResize ? { autoResize: s.textAutoResize } : {}),
      ...(node.textTruncation && node.textTruncation !== 'DISABLED'
        ? { truncation: node.textTruncation }
        : {}),
      ...(node.maxLines !== undefined && node.maxLines !== null ? { maxLines: node.maxLines } : {}),
      ...(s?.textAlignHorizontal ? { alignHorizontal: s.textAlignHorizontal } : {}),
      ...(s?.textAlignVertical ? { alignVertical: s.textAlignVertical } : {}),
      ...(s?.paragraphSpacing !== undefined && s.paragraphSpacing > 0
        ? { paragraphSpacing: roundPx(s.paragraphSpacing) }
        : {}),
      ...(s?.paragraphIndent !== undefined && s.paragraphIndent > 0
        ? { paragraphIndent: roundPx(s.paragraphIndent) }
        : {}),
      ...(s?.lineHeightUnit ? { lineHeightUnit: s.lineHeightUnit } : {}),
      ...(s?.fontPostScriptName ? { postScriptName: s.fontPostScriptName } : {}),
      ...(s?.opentypeFlags && Object.keys(s.opentypeFlags).length > 0
        ? { openTypeFlags: s.opentypeFlags }
        : {}),
    }
    if (Object.keys(textProps).length > 0) out.text = textProps
  }

  const visibleEffects = (node.effects ?? []).filter((e) => e.visible !== false)
  if (visibleEffects.length > 0) {
    out.effects = visibleEffects.map((e) => ({
      type: e.type,
      ...(e.radius !== undefined ? { radius: roundPx(e.radius) } : {}),
      ...(e.spread !== undefined ? { spread: roundPx(e.spread) } : {}),
      ...(e.offset ? { offset: { x: roundPx(e.offset.x), y: roundPx(e.offset.y) } } : {}),
      ...(e.color ? { color: formatFigmaColor(e.color) } : {}),
      ...(e.blendMode && e.blendMode !== 'NORMAL' ? { blendMode: e.blendMode } : {}),
    }))
  }

  return Object.keys(out).length > 0 ? out : undefined
}

function extractCss(
  node: FigmaRawNode,
  parent?: FigmaRawNode,
  hasAbsoluteChild?: boolean,
): {
  css: Record<string, string>
  layout?: DesignSpecNode['layout']
  imageFills: DesignSpecImageFill[]
  figma?: DesignSpecFigmaProps
  cssNotes: string[]
} {
  const css: Record<string, string> = {}
  const cssNotes: string[] = []
  const imageFills = extractImageFills(node)
  const transform = extractTransform(node)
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
    if (
      node.layoutWrap === 'WRAP' &&
      node.counterAxisSpacing !== undefined &&
      node.counterAxisSpacing > 0
    ) {
      const mainGap = `${gap ?? 0}px`
      const crossGap = `${roundPx(node.counterAxisSpacing)}px`
      if (node.layoutMode === 'HORIZONTAL') {
        css['column-gap'] = mainGap
        css['row-gap'] = crossGap
      } else {
        css['row-gap'] = mainGap
        css['column-gap'] = crossGap
      }
    } else if (gap !== undefined) {
      css.gap = `${gap}px`
    }
    if (padding) css.padding = padding
    if (node.itemReverseZIndex) {
      cssNotes.push(
        'Auto Layout itemReverseZIndex=true (first child stacks visually above later siblings).',
      )
    }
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

  const isFreePositioned =
    node.layoutPositioning === 'ABSOLUTE' ||
    (Boolean(parent?.absoluteBoundingBox) && (!parent?.layoutMode || parent.layoutMode === 'NONE'))

  if (isFreePositioned) {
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

  const visibleFills = (node.fills ?? []).filter((p) => p.visible !== false)
  const fills = visibleFills.map(formatPaint).filter((v): v is string => Boolean(v))
  const primaryImageFill = imageFills[0]

  for (const fill of visibleFills) {
    if (fill.type === 'GIF') {
      cssNotes.push(
        `Animated GIF fill${fill.imageRef ? ` (imageRef "${fill.imageRef}")` : ''}; export raw file via figma_export format="original".`,
      )
    } else if (fill.type === 'VIDEO') {
      cssNotes.push(
        'Figma VIDEO fill; render as <video autoplay loop muted playsInline> with the source media asset.',
      )
    }
  }

  if (node.type === 'TEXT') {
    if (primaryImageFill) {
      css['background-size'] =
        primaryImageFill.scaleMode === 'FIT'
          ? 'contain'
          : primaryImageFill.scaleMode === 'STRETCH'
            ? '100% 100%'
            : 'cover'
      css['background-position'] = 'center'
      css['-webkit-background-clip'] = 'text'
      css['background-clip'] = 'text'
      css['-webkit-text-fill-color'] = 'transparent'
      css.color = 'transparent'
      cssNotes.push(
        `Text uses a Figma IMAGE fill (imageRef "${primaryImageFill.imageRef}"); export the image via figma_export and apply background-image with background-clip: text and transparent text fill.`,
      )
    } else if (
      visibleFills.some((p) => p.type.startsWith('GRADIENT_')) ||
      visibleFills.length > 1
    ) {
      if (fills.length > 0) css.background = fills.join(', ')
      css['-webkit-background-clip'] = 'text'
      css['background-clip'] = 'text'
      css['-webkit-text-fill-color'] = 'transparent'
      css.color = 'transparent'
      cssNotes.push(
        'Text uses gradient/multi-layer fill; CSS color only supports solid colors, so background-clip: text is required.',
      )
    } else if (fills.length > 0) {
      css.color = fills[0]!
    }
  } else {
    if (fills.length > 0) {
      css.background = fills.join(', ')
    }
    if (primaryImageFill?.objectFit) {
      css['object-fit'] = primaryImageFill.objectFit
    }
  }

  const strokes = (node.strokes ?? []).map(formatPaint).filter((v): v is string => Boolean(v))
  let hasVisibleStroke = false
  if (strokes.length > 0) {
    const borderStyle = node.strokeDashes?.length ? 'dashed' : 'solid'
    const sideWeights = node.individualStrokeWeights
    if (sideWeights) {
      const t = roundPx(sideWeights.top ?? 0)
      const r = roundPx(sideWeights.right ?? 0)
      const b = roundPx(sideWeights.bottom ?? 0)
      const l = roundPx(sideWeights.left ?? 0)
      if (t > 0 || r > 0 || b > 0 || l > 0) {
        hasVisibleStroke = true
        if (t === r && r === b && b === l) {
          css.border = `${t}px ${borderStyle} ${strokes[0]}`
        } else {
          css['border-style'] = borderStyle
          css['border-color'] = strokes[0]!
          css['border-width'] = `${t}px ${r}px ${b}px ${l}px`
        }
      }
    } else if ((node.strokeWeight ?? 0) > 0) {
      hasVisibleStroke = true
      css.border = `${roundPx(node.strokeWeight ?? 1)}px ${borderStyle} ${strokes[0]}`
    }
  }
  if (hasVisibleStroke && (node.strokeAlign === 'OUTSIDE' || node.strokeAlign === 'CENTER')) {
    cssNotes.push(
      `Figma strokeAlign="${node.strokeAlign}"${node.strokesIncludedInLayout ? ' (strokesIncludedInLayout=true)' : ''}; CSS border sits inside border-box (consider outline or box-shadow spread so inner box sizing matches Figma).`,
    )
  }

  const radius = formatRadius(node)
  if (radius) css['border-radius'] = radius
  if (node.cornerSmoothing !== undefined && node.cornerSmoothing > 0) {
    const kind =
      Math.abs(node.cornerSmoothing - 0.6) < 0.02 ? 'iOS squircle' : 'continuous superellipse'
    cssNotes.push(
      `Figma cornerSmoothing=${Math.round(node.cornerSmoothing * 100)}% (${kind}); standard CSS border-radius draws circular arcs (use SVG clipPath/mask or squircle utility if exact curvature is required).`,
    )
  }

  if (node.isMask) {
    const maskType = node.maskType ?? (node.isMaskOutline ? 'VECTOR' : 'ALPHA')
    cssNotes.push(
      `Acts as a Figma ${maskType} mask clipping subsequent sibling layers in its parent.`,
    )
  }

  if (node.blendMode && node.blendMode !== 'PASS_THROUGH' && node.blendMode !== 'NORMAL') {
    const cssBlend = CSS_BLEND_MODES[node.blendMode]
    if (cssBlend) {
      css['mix-blend-mode'] = cssBlend
    } else if (NON_CSS_BLEND_MODES.has(node.blendMode)) {
      cssNotes.push(
        `Figma blendMode="${node.blendMode}" has no exact CSS mix-blend-mode equivalent.`,
      )
    }
  }

  if (transform) {
    const parts: string[] = []
    if (transform.rotationDeg !== undefined) parts.push(`rotate(${transform.rotationDeg}deg)`)
    if (transform.flippedHorizontal) parts.push('scaleX(-1)')
    if (transform.flippedVertical) parts.push('scaleY(-1)')
    if (parts.length > 0) css.transform = parts.join(' ')
  }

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

  if (node.type === 'TEXT') {
    if (node.style) Object.assign(css, extractTypeCss(node.style))
    if (node.textTruncation === 'ENDING') {
      css.overflow = 'hidden'
      css['text-overflow'] = 'ellipsis'
      if (node.maxLines === 1) {
        css['white-space'] = 'nowrap'
      } else if (node.maxLines && node.maxLines > 1) {
        css.display = '-webkit-box'
        css['-webkit-box-orient'] = 'vertical'
        css['-webkit-line-clamp'] = String(node.maxLines)
      }
    }
    if (node.style?.paragraphSpacing && node.style.paragraphSpacing > 0) {
      cssNotes.push(
        `Figma paragraphSpacing=${roundPx(node.style.paragraphSpacing)}px between paragraphs.`,
      )
    }
  }

  const figma = extractFigmaProps(node, parent, transform)
  return {
    css,
    ...(layout ? { layout } : {}),
    imageFills,
    ...(figma ? { figma } : {}),
    cssNotes,
  }
}

const SPRING_PRESETS: Readonly<
  Record<string, { mass: number; stiffness: number; damping: number }>
> = {
  GENTLE: { mass: 1, stiffness: 100, damping: 15 },
  QUICK: { mass: 1, stiffness: 300, damping: 20 },
  BOUNCY: { mass: 1, stiffness: 600, damping: 15 },
  SLOW: { mass: 1, stiffness: 80, damping: 20 },
}

const BEZIER_PRESETS: Readonly<Record<string, string>> = {
  EASE_IN: 'cubic-bezier(0.42, 0, 1, 1)',
  EASE_OUT: 'cubic-bezier(0, 0, 0.58, 1)',
  EASE_IN_AND_OUT: 'cubic-bezier(0.42, 0, 0.58, 1)',
  LINEAR: 'linear',
  EASE_IN_BACK: 'cubic-bezier(0.3, -0.05, 0.7, -0.5)',
  EASE_OUT_BACK: 'cubic-bezier(0.45, 1.45, 0.8, 1)',
  EASE_IN_AND_OUT_BACK: 'cubic-bezier(0.7, -0.4, 0.4, 1.4)',
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000

function springToCssLinear(spring: { mass: number; stiffness: number; damping: number }): string {
  const mass = Math.max(spring.mass, 0.01)
  const stiffness = Math.max(spring.stiffness, 1)
  const damping = Math.max(spring.damping, 0.1)
  const totalSec = 0.8
  const steps = 240
  const dt = totalSec / steps
  const samples = 12
  let x = 0
  let v = 0
  const values: number[] = []
  for (let i = 0; i <= steps; i += 1) {
    if (i % Math.round(steps / samples) === 0) values.push(round3(x))
    const a = (stiffness * (1 - x) - damping * v) / mass
    v += a * dt
    x += v * dt
  }
  values[0] = 0
  values[values.length - 1] = 1
  return `linear(${values.join(', ')})`
}

function resolveEasing(easing: FigmaEasing | string | undefined): {
  easingType: string
  cssEasing: string
  spring?: { mass: number; stiffness: number; damping: number }
} {
  if (!easing) return { easingType: 'EASE_OUT', cssEasing: BEZIER_PRESETS.EASE_OUT! }
  if (typeof easing === 'string') {
    const preset = BEZIER_PRESETS[easing]
    if (preset) return { easingType: easing, cssEasing: preset }
    const spring = SPRING_PRESETS[easing]
    if (spring) return { easingType: easing, cssEasing: springToCssLinear(spring), spring }
    return { easingType: easing, cssEasing: BEZIER_PRESETS.EASE_OUT! }
  }
  const type = easing.type || 'EASE_OUT'
  if (easing.easingFunctionCubicBezier) {
    const { x1, y1, x2, y2 } = easing.easingFunctionCubicBezier
    return {
      easingType: type,
      cssEasing: `cubic-bezier(${round3(x1)}, ${round3(y1)}, ${round3(x2)}, ${round3(y2)})`,
    }
  }
  if (easing.easingFunctionSpring) {
    const s = {
      mass: round3(easing.easingFunctionSpring.mass),
      stiffness: round3(easing.easingFunctionSpring.stiffness),
      damping: round3(easing.easingFunctionSpring.damping),
    }
    return { easingType: type, cssEasing: springToCssLinear(s), spring: s }
  }
  const springPreset = SPRING_PRESETS[type]
  if (springPreset) {
    return { easingType: type, cssEasing: springToCssLinear(springPreset), spring: springPreset }
  }
  return { easingType: type, cssEasing: BEZIER_PRESETS[type] ?? BEZIER_PRESETS.EASE_OUT! }
}

const INTERACTION_ACTION_MAP: Readonly<Record<string, DesignSpecInteraction['action']>> = {
  NAVIGATE: 'NAVIGATE',
  SWAP: 'SWAP',
  OVERLAY: 'OVERLAY',
  CHANGE_TO: 'CHANGE_TO',
  SCROLL_TO: 'SCROLL_TO',
  BACK: 'BACK',
  CLOSE: 'CLOSE',
  URL: 'URL',
}

function extractInteractions(node: FigmaRawNode): DesignSpecInteraction[] | undefined {
  const out: DesignSpecInteraction[] = []
  for (const raw of node.interactions ?? []) {
    const triggerType = raw.trigger?.type
    if (!triggerType) continue
    const actions = raw.actions?.length ? raw.actions : raw.action ? [raw.action] : []
    for (const act of actions) {
      let actionKind: DesignSpecInteraction['action'] | undefined
      if (act.type === 'URL') actionKind = 'URL'
      else if (act.type === 'BACK') actionKind = 'BACK'
      else if (act.type === 'CLOSE') actionKind = 'CLOSE'
      else if (act.type === 'NODE' && act.navigation) {
        actionKind = INTERACTION_ACTION_MAP[act.navigation.toUpperCase()]
      }
      if (!actionKind) continue
      const t = act.transition
      const transition = t?.type
        ? (() => {
            const ease = resolveEasing(t.easing)
            return {
              type: t.type,
              ...(t.direction ? { direction: t.direction } : {}),
              durationMs: Math.round((t.duration ?? 0.3) * 1000),
              easingType: ease.easingType,
              cssEasing: ease.cssEasing,
              ...(ease.spring ? { spring: ease.spring } : {}),
            }
          })()
        : undefined
      out.push({
        trigger: {
          type: triggerType,
          ...(raw.trigger?.timeout !== undefined
            ? { timeoutMs: Math.round(raw.trigger.timeout * 1000) }
            : {}),
          ...(raw.trigger?.delay !== undefined
            ? { delayMs: Math.round(raw.trigger.delay * 1000) }
            : {}),
        },
        action: actionKind,
        ...(act.destinationId ? { destinationId: act.destinationId } : {}),
        ...(act.url ? { url: act.url } : {}),
        ...(transition ? { transition } : {}),
      })
    }
  }
  if (out.length === 0 && node.transitionNodeID) {
    const ease = resolveEasing(node.transitionEasing)
    out.push({
      trigger: { type: 'ON_CLICK' },
      action: 'NAVIGATE',
      destinationId: node.transitionNodeID,
      transition: {
        type: 'DISSOLVE',
        durationMs: Math.round((node.transitionDuration ?? 0.3) * 1000),
        easingType: ease.easingType,
        cssEasing: ease.cssEasing,
        ...(ease.spring ? { spring: ease.spring } : {}),
      },
    })
  }
  return out.length > 0 ? out : undefined
}

const cleanComponentPropName = (key: string): string => key.replace(/#[^#]+$/u, '').trim() || key

function extractComponentProperties(
  node: FigmaRawNode,
): Record<string, string | boolean> | undefined {
  if (!node.componentProperties) return undefined
  const out: Record<string, string | boolean> = {}
  for (const [key, prop] of Object.entries(node.componentProperties)) {
    if (prop.value === undefined) continue
    out[cleanComponentPropName(key)] = prop.value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function extractComponentPropertyDefs(
  node: FigmaRawNode,
): Record<string, DesignSpecComponentPropertyDef> | undefined {
  if (!node.componentPropertyDefinitions) return undefined
  const out: Record<string, DesignSpecComponentPropertyDef> = {}
  for (const [key, def] of Object.entries(node.componentPropertyDefinitions)) {
    out[cleanComponentPropName(key)] = {
      type: def.type ?? 'TEXT',
      ...(def.defaultValue !== undefined ? { defaultValue: def.defaultValue } : {}),
      ...(def.variantOptions?.length ? { variantOptions: [...def.variantOptions] } : {}),
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function extractComponentInfo(
  node: FigmaRawNode,
  components: Readonly<Record<string, FigmaComponentMeta>>,
  componentSets: Readonly<Record<string, FigmaComponentSetMeta>>,
  properties: Record<string, string | boolean> | undefined,
): DesignSpecComponentInfo | undefined {
  const isComponentNode =
    node.type === 'INSTANCE' || node.type === 'COMPONENT' || node.type === 'COMPONENT_SET'
  if (!isComponentNode) return undefined

  const lookupId = node.type === 'INSTANCE' ? node.componentId : node.id
  const compMeta = lookupId ? components[lookupId] : undefined
  const setId = node.type === 'COMPONENT_SET' ? node.id : compMeta?.componentSetId
  const setMeta = setId ? componentSets[setId] : undefined
  const propertyDefinitions = extractComponentPropertyDefs(node)

  const info: DesignSpecComponentInfo = {
    ...(lookupId && node.type !== 'COMPONENT_SET' ? { componentId: lookupId } : {}),
    ...(compMeta?.key ? { componentKey: compMeta.key } : {}),
    ...(compMeta?.name ? { componentName: compMeta.name } : {}),
    ...(compMeta?.description || setMeta?.description
      ? { description: compMeta?.description || setMeta?.description }
      : {}),
    ...(compMeta?.remote !== undefined || setMeta?.remote !== undefined
      ? { remote: compMeta?.remote ?? setMeta?.remote }
      : {}),
    ...(setId ? { componentSetId: setId } : {}),
    ...(setMeta?.key ? { componentSetKey: setMeta.key } : {}),
    ...(setMeta?.name ? { componentSetName: setMeta.name } : {}),
    ...(properties ? { properties } : {}),
    ...(propertyDefinitions ? { propertyDefinitions } : {}),
  }

  return Object.keys(info).length > 0 ? info : undefined
}

export function extractDesignSpec(
  root: FigmaRawNode,
  options: {
    maxDepth?: number
    styleNames?: Readonly<Record<string, string>>
    components?: Readonly<Record<string, FigmaComponentMeta>>
    componentSets?: Readonly<Record<string, FigmaComponentSetMeta>>
  } = {},
): DesignSpecNode {
  const maxDepth = Math.max(1, Math.min(options.maxDepth ?? MAX_DEFAULT_DEPTH, 10))
  const styleNames = options.styleNames ?? {}
  const components = options.components ?? {}
  const componentSets = options.componentSets ?? {}
  let visited = 0

  const walk = (node: FigmaRawNode, depth: number, parent?: FigmaRawNode): DesignSpecNode => {
    visited += 1
    const visibleChildren = (node.children ?? []).filter((c) => c.visible !== false)
    const hasAbsoluteChild = visibleChildren.some(
      (c) =>
        c.layoutPositioning === 'ABSOLUTE' ||
        ((!node.layoutMode || node.layoutMode === 'NONE') && Boolean(c.absoluteBoundingBox)),
    )
    const { css, layout, imageFills, figma, cssNotes } = extractCss(node, parent, hasAbsoluteChild)
    const styleRefs = node.styles
      ? Object.fromEntries(
          Object.entries(node.styles).map(([slot, id]) => [slot, styleNames[id] ?? id]),
        )
      : undefined
    const variableRefs = extractVariableRefs(node)
    const textSegments = extractTextSegments(node)
    const assetKind = classifyAssetKind(node, imageFills)
    const componentProperties = extractComponentProperties(node)
    const componentInfo = extractComponentInfo(node, components, componentSets, componentProperties)
    const interactions = extractInteractions(node)

    const bounds = node.absoluteBoundingBox
      ? {
          ...(parent?.absoluteBoundingBox
            ? {
                x: roundPx(node.absoluteBoundingBox.x - parent.absoluteBoundingBox.x),
                y: roundPx(node.absoluteBoundingBox.y - parent.absoluteBoundingBox.y),
              }
            : {}),
          width: roundPx(node.absoluteBoundingBox.width),
          height: roundPx(node.absoluteBoundingBox.height),
        }
      : undefined

    const out: DesignSpecNode = {
      id: node.id,
      name: node.name,
      type: node.type,
      ...(bounds ? { bounds } : {}),
      ...(node.characters !== undefined ? { text: node.characters.slice(0, 400) } : {}),
      ...(textSegments ? { textSegments } : {}),
      ...(layout ? { layout } : {}),
      css,
      ...(figma ? { figma } : {}),
      ...(cssNotes.length > 0 ? { cssNotes } : {}),
      ...(styleRefs && Object.keys(styleRefs).length > 0 ? { styleRefs } : {}),
      ...(variableRefs ? { variableRefs } : {}),
      ...(imageFills.length > 0 ? { imageRef: imageFills[0]!.imageRef, imageFills } : {}),
      ...(assetKind ? { assetKind } : {}),
      ...(node.componentId ? { componentId: node.componentId } : {}),
      ...(componentProperties ? { componentProperties } : {}),
      ...(componentInfo ? { componentInfo } : {}),
      ...(interactions ? { interactions } : {}),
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

export function collectSpecComponents(root: DesignSpecNode): DesignSpecReferencedComponent[] {
  const byKey = new Map<string, DesignSpecReferencedComponent>()

  const walk = (node: DesignSpecNode) => {
    const info = node.componentInfo
    if (
      info &&
      (node.type === 'INSTANCE' || node.type === 'COMPONENT_SET' || node.type === 'COMPONENT')
    ) {
      const groupKey =
        info.componentSetKey ??
        info.componentSetId ??
        info.componentKey ??
        info.componentId ??
        undefined
      if (groupKey) {
        let entry = byKey.get(groupKey)
        if (!entry) {
          entry = {
            ...(info.componentId ? { componentId: info.componentId } : {}),
            ...(info.componentKey ? { componentKey: info.componentKey } : {}),
            ...(info.componentName ? { componentName: info.componentName } : {}),
            ...(info.componentSetId ? { componentSetId: info.componentSetId } : {}),
            ...(info.componentSetKey ? { componentSetKey: info.componentSetKey } : {}),
            ...(info.componentSetName ? { componentSetName: info.componentSetName } : {}),
            ...(info.description ? { description: info.description } : {}),
            ...(info.remote !== undefined ? { remote: info.remote } : {}),
            instanceNodeIds: [],
            seenVariants: [],
            ...(info.propertyDefinitions ? { propertyDefinitions: info.propertyDefinitions } : {}),
          }
          byKey.set(groupKey, entry)
        } else if (!entry.propertyDefinitions && info.propertyDefinitions) {
          entry.propertyDefinitions = info.propertyDefinitions
        }
        if (node.type === 'INSTANCE' && entry.instanceNodeIds.length < 12) {
          entry.instanceNodeIds.push(node.id)
        }
        if (info.properties && Object.keys(info.properties).length > 0) {
          const sig = JSON.stringify(info.properties)
          if (
            entry.seenVariants.length < 16 &&
            !entry.seenVariants.some((v) => JSON.stringify(v) === sig)
          ) {
            entry.seenVariants.push(info.properties)
          }
        }
      }
    }
    for (const child of node.children ?? []) walk(child)
  }

  walk(root)
  return [...byKey.values()]
}

export function parseVariantNameProps(name: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of name.split(',')) {
    const eq = part.indexOf('=')
    if (eq < 1) continue
    const k = part.slice(0, eq).trim()
    const v = part.slice(eq + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}

const ANIMATABLE_PROPS = [
  'opacity',
  'transform',
  'background',
  'color',
  'border',
  'border-radius',
  'box-shadow',
  'width',
  'height',
  'gap',
  'padding',
  'left',
  'top',
  'font-size',
  'font-weight',
] as const

function flattenSpecByPath(root: DesignSpecNode): Map<string, DesignSpecNode> {
  const map = new Map<string, DesignSpecNode>()
  const counts = new Map<string, number>()

  const visit = (node: DesignSpecNode, path: string) => {
    const idx = counts.get(path) ?? 0
    counts.set(path, idx + 1)
    const key = idx === 0 ? path : `${path}#${idx}`
    map.set(key, node)
    for (const child of node.children ?? []) {
      visit(child, path ? `${path}/${child.name}` : child.name)
    }
  }

  visit(root, '')
  return map
}

export function diffVariantSpecs(
  base: DesignSpecNode,
  variant: DesignSpecNode,
): DesignSpecVariantDiff {
  const baseMap = flattenSpecByPath(base)
  const varMap = flattenSpecByPath(variant)
  const addedText: string[] = []
  const changedText: Array<{ layer: string; from: string; to: string }> = []
  const addedLayers: string[] = []
  const removedLayers: string[] = []
  const styleChanges: Array<{ layer: string; prop: string; from?: string; to?: string }> = []

  for (const [path, vNode] of varMap.entries()) {
    const label = path || 'root'
    const bNode = baseMap.get(path)
    if (!bNode) {
      if (addedLayers.length < 20) addedLayers.push(label)
      if (vNode.text?.trim() && addedText.length < 20) {
        addedText.push(vNode.text.trim().slice(0, 120))
      }
      continue
    }
    const bText = bNode.text?.trim() ?? ''
    const vText = vNode.text?.trim() ?? ''
    if (bText !== vText && (bText || vText) && changedText.length < 20) {
      changedText.push({ layer: label, from: bText.slice(0, 80), to: vText.slice(0, 80) })
    }
    for (const prop of ANIMATABLE_PROPS) {
      const fromVal = bNode.css[prop]
      const toVal = vNode.css[prop]
      if (fromVal !== toVal && styleChanges.length < 30) {
        styleChanges.push({
          layer: label,
          prop,
          ...(fromVal !== undefined ? { from: fromVal } : {}),
          ...(toVal !== undefined ? { to: toVal } : {}),
        })
      }
    }
  }

  for (const path of baseMap.keys()) {
    if (!varMap.has(path) && removedLayers.length < 20) {
      removedLayers.push(path || 'root')
    }
  }

  return { addedText, changedText, addedLayers, removedLayers, styleChanges }
}

export function diffSmartAnimateNodes(
  source: DesignSpecNode,
  destination: DesignSpecNode,
  transition: { durationMs: number; cssEasing: string },
): DesignSpecSmartAnimateDiff {
  const diff = diffVariantSpecs(source, destination)
  const changedProps = [...new Set(diff.styleChanges.map((c) => c.prop))]
  const propsList = changedProps.length ? changedProps : ['all']
  const cssTransition = propsList
    .slice(0, 6)
    .map((p) => `${p} ${transition.durationMs}ms ${transition.cssEasing}`)
    .join(', ')
  return {
    propertyDiffs: diff.styleChanges,
    cssTransition,
  }
}

export function collectSpecInteractions(
  root: DesignSpecNode,
): Array<{ nodeId: string; nodeName: string; interaction: DesignSpecInteraction }> {
  const out: Array<{ nodeId: string; nodeName: string; interaction: DesignSpecInteraction }> = []
  const walk = (node: DesignSpecNode) => {
    for (const interaction of node.interactions ?? []) {
      if (out.length >= 40) return
      out.push({ nodeId: node.id, nodeName: node.name, interaction })
    }
    for (const child of node.children ?? []) {
      if (out.length >= 40) return
      walk(child)
    }
  }
  walk(root)
  return out
}

export function collectSpecCssNotes(
  root: DesignSpecNode,
): Array<{ nodeId: string; name: string; note: string }> {
  const notes: Array<{ nodeId: string; name: string; note: string }> = []
  const walk = (node: DesignSpecNode) => {
    for (const note of node.cssNotes ?? []) {
      if (notes.length >= 40) return
      notes.push({ nodeId: node.id, name: node.name, note })
    }
    for (const child of node.children ?? []) {
      if (notes.length >= 40) return
      walk(child)
    }
  }
  walk(root)
  return notes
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
