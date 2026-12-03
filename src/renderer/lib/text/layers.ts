/**
 * Free text boxes for Stills (Edit: text over the photo; Collage: text anywhere on the page).
 *
 * A layer lives on a "page": the photo in Edit (page pixels = photo pixels) or the collage
 * canvas at scale 1 in Collage (1080 or 1440 px wide slides side by side). Position and
 * box width are fractions of the page, size is a fraction of the page height, so a layer
 * keeps its place when the page is drawn at any scale (preview, 1×, 2×) or re-laid out.
 *
 * Rendering is plain 2D canvas, the same code for preview and export, so what you see is
 * what exports. Pixel fonts with `crisp` on are drawn at whole multiples of their pixel
 * grid and thresholded (no anti-aliasing), so their pixels stay square and hard-edged.
 */

import { getTextFont, snapCrispSize, textFontShorthand, type TextFont } from './fonts'

export type TextAlign = 'left' | 'center' | 'right'

export interface TextShadow {
  color: string
  /** Blur radius in em. */
  blur: number
  /** Offset in em. */
  x: number
  y: number
}

export interface TextOutline {
  color: string
  /** Stroke width outside the glyphs, in em. */
  width: number
}

export interface TextHighlight {
  color: string
  /** Padding around each line, in em. */
  padX: number
  padY: number
  /** Corner radius in em (0.5+ gives a pill). */
  radius: number
}

export interface TextLayer {
  id: string
  text: string
  /** Box centre as a fraction of the page width and height. */
  x: number
  y: number
  /** Box width as a fraction of the page width; text wraps inside it. */
  w: number
  /** Degrees clockwise around the box centre. */
  rotation: number
  fontId: string
  /** Font size as a fraction of the page height. */
  size: number
  weight: number
  italic: boolean
  color: string
  /** 0..1 */
  opacity: number
  align: TextAlign
  /** Letter spacing in em. */
  letterSpacing: number
  /** Line height as a multiple of the size. */
  lineHeight: number
  uppercase: boolean
  /** Pixel fonts only: draw at whole multiples of the pixel grid with no smoothing. */
  crisp: boolean
  shadow: TextShadow | null
  outline: TextOutline | null
  highlight: TextHighlight | null
}

export interface TextPage {
  /** Page size in page pixels (photo pixels, or the collage canvas at scale 1). */
  w: number
  h: number
}

export const MIN_TEXT_PX = 6
export const DEFAULT_SHADOW: TextShadow = { color: '#000000', blur: 0.18, x: 0, y: 0.06 }
export const DEFAULT_OUTLINE: TextOutline = { color: '#000000', width: 0.06 }
export const DEFAULT_HIGHLIGHT: TextHighlight = { color: '#ffffff', padX: 0.35, padY: 0.12, radius: 0.6 }

let idCounter = 0
export function newTextLayerId(): string {
  idCounter += 1
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `text-${Date.now()}-${idCounter}`
}

/** A new box in the middle of the page. */
export function createTextLayer(page: TextPage, patch: Partial<TextLayer> = {}): TextLayer {
  const aspect = page.w / page.h
  return {
    id: newTextLayerId(),
    text: 'Your text',
    x: 0.5,
    y: 0.5,
    w: Math.min(0.8, 0.6 / Math.max(0.5, aspect)),
    rotation: 0,
    fontId: 'instrument-serif',
    size: 0.06,
    weight: 400,
    italic: false,
    color: '#ffffff',
    opacity: 1,
    align: 'center',
    letterSpacing: 0,
    lineHeight: 1.15,
    uppercase: false,
    crisp: true,
    shadow: null,
    outline: null,
    highlight: null,
    ...patch
  }
}

export function duplicateTextLayer(layer: TextLayer): TextLayer {
  return { ...layer, id: newTextLayerId(), x: Math.min(0.95, layer.x + 0.03), y: Math.min(0.95, layer.y + 0.03) }
}

/** Is the layer drawn pixel-crisp (a pixel font with crisp on)? */
export function isCrisp(layer: TextLayer, font: TextFont = getTextFont(layer.fontId)): boolean {
  return layer.crisp && Boolean(font.pixelEm)
}

/** Font size in page pixels, snapped to the pixel grid for crisp pixel fonts. */
export function layerFontPx(layer: TextLayer, page: TextPage): number {
  const font = getTextFont(layer.fontId)
  const px = Math.max(MIN_TEXT_PX, layer.size * page.h)
  return isCrisp(layer, font) ? snapCrispSize(font, px) : px
}

export interface TextLine { text: string; width: number }

export interface TextLayout {
  font: TextFont
  crisp: boolean
  /** Everything below is in output pixels (page pixels × scale). */
  fontPx: number
  tracking: number
  lineH: number
  ascent: number
  descent: number
  boxW: number
  boxH: number
  lines: TextLine[]
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
type Spaced = { letterSpacing?: string }

function setFont(ctx: Ctx2D, layer: TextLayer, font: TextFont, px: number, tracking: number): void {
  ctx.font = textFontShorthand(font, layer.weight, layer.italic, px)
  ;(ctx as Ctx2D & Spaced).letterSpacing = `${tracking}px`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}

/** Break text into lines that fit `maxW` (explicit line breaks kept; long words stay whole). */
function wrap(ctx: Ctx2D, text: string, maxW: number, tracking: number): TextLine[] {
  const width = (s: string): number => (s ? ctx.measureText(s).width - tracking : 0)
  const lines: TextLine[] = []
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/ +/)
    let line = ''
    for (const word of words) {
      const next = line ? `${line} ${word}` : word
      if (line && width(next) > maxW) { lines.push({ text: line, width: width(line) }); line = word } else line = next
    }
    lines.push({ text: line, width: width(line) })
  }
  return lines
}

let measureCtx: Ctx2D | null = null
function scratchCtx(): Ctx2D {
  if (!measureCtx) {
    measureCtx = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(4, 4).getContext('2d')
      : document.createElement('canvas').getContext('2d')
  }
  if (!measureCtx) throw new Error('Canvas 2D unavailable')
  return measureCtx
}

/** Lay a layer out at `scale` output pixels per page pixel. */
export function layoutTextLayer(layer: TextLayer, page: TextPage, scale = 1, ctx: Ctx2D = scratchCtx()): TextLayout {
  const font = getTextFont(layer.fontId)
  const crisp = isCrisp(layer, font)
  const fontPx = layerFontPx(layer, page) * scale
  // Crisp pixel fonts keep their spacing on the pixel grid too.
  const pixel = crisp && font.pixelEm ? fontPx / font.pixelEm : 0
  let tracking = layer.letterSpacing * fontPx
  if (pixel) tracking = Math.round(tracking / pixel) * pixel
  setFont(ctx, layer, font, fontPx, tracking)
  const text = layer.uppercase ? layer.text.toUpperCase() : layer.text
  const boxW = Math.max(fontPx, layer.w * page.w * scale)
  const lines = wrap(ctx, text, boxW, tracking)
  const m = ctx.measureText('Hg')
  const ascent = m.fontBoundingBoxAscent || fontPx * 0.8
  const descent = m.fontBoundingBoxDescent || fontPx * 0.2
  let lineH = fontPx * layer.lineHeight
  if (pixel) lineH = Math.max(pixel, Math.round(lineH / pixel) * pixel)
  const boxH = Math.max(lineH, lines.length * lineH)
  ;(ctx as Ctx2D & Spaced).letterSpacing = '0px'
  return { font, crisp, fontPx, tracking, lineH, ascent, descent, boxW, boxH, lines }
}

/** Box size in page pixels (what the on-canvas handles frame). */
export function measureTextLayer(layer: TextLayer, page: TextPage): { w: number; h: number } {
  const l = layoutTextLayer(layer, page, 1)
  return { w: l.boxW, h: l.boxH }
}

/** Left edge of a line inside the box. */
function lineLeft(l: TextLayout, line: TextLine, align: TextAlign): number {
  const x = align === 'left' ? 0 : align === 'center' ? (l.boxW - line.width) / 2 : l.boxW - line.width
  return l.crisp ? Math.round(x) : x
}

/** Baseline of line i inside the box: the glyphs sit centred in their line box. */
function lineBaseline(l: TextLayout, i: number): number {
  const y = i * l.lineH + (l.lineH - (l.ascent + l.descent)) / 2 + l.ascent
  return l.crisp ? Math.round(y) : y
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  const W = Math.max(1, Math.ceil(w)), H = Math.max(1, Math.ceil(h))
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(W, H)
  const c = document.createElement('canvas'); c.width = W; c.height = H
  return c
}

/** Hard-edge the alpha: every pixel fully on or off (pixel fonts at crisp sizes). */
function threshold(ctx: Ctx2D, w: number, h: number): void {
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  for (let i = 3; i < d.length; i += 4) d[i] = d[i] >= 128 ? 255 : 0
  ctx.putImageData(img, 0, 0)
}

function roundRectPath(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, rr)
  else ctx.rect(x, y, w, h)
}

/** Render one layer into its own canvas (unrotated), with room around it for effects. */
export function renderTextLayerBitmap(layer: TextLayer, page: TextPage, scale: number): { canvas: HTMLCanvasElement | OffscreenCanvas; layout: TextLayout; pad: number } {
  const probe = scratchCtx()
  const l = layoutTextLayer(layer, page, scale, probe)
  const px = l.fontPx
  const outline = layer.outline ? Math.max(0, layer.outline.width * px) : 0
  const hl = layer.highlight
  const hlPadX = hl ? hl.padX * px : 0, hlPadY = hl ? hl.padY * px : 0
  const sh = layer.shadow
  const shadowReach = sh ? sh.blur * px * 2 + Math.max(Math.abs(sh.x), Math.abs(sh.y)) * px : 0
  const pad = Math.ceil(Math.max(outline, hlPadX, hlPadY) + shadowReach + px * 0.35 + 2)
  const W = Math.ceil(l.boxW + pad * 2), H = Math.ceil(l.boxH + pad * 2)

  // Glyphs (with their outline) on their own canvas, so crisp fonts can be hard-edged first.
  const glyphs = makeCanvas(W, H)
  const g = glyphs.getContext('2d') as Ctx2D
  setFont(g, layer, l.font, px, l.tracking)
  l.lines.forEach((line, i) => {
    if (!line.text) return
    const x = pad + lineLeft(l, line, layer.align), y = pad + lineBaseline(l, i)
    if (outline > 0 && layer.outline) {
      g.strokeStyle = layer.outline.color
      g.lineWidth = outline * 2
      g.lineJoin = l.crisp ? 'miter' : 'round'
      g.miterLimit = 2
      g.strokeText(line.text, x, y)
    }
    g.fillStyle = layer.color
    g.fillText(line.text, x, y)
  })
  if (l.crisp) threshold(g, W, H)

  const out = makeCanvas(W, H)
  const o = out.getContext('2d') as Ctx2D
  if (hl) {
    o.fillStyle = hl.color
    l.lines.forEach((line, i) => {
      if (!line.text) return
      const x = pad + lineLeft(l, line, layer.align) - hlPadX
      const top = pad + lineBaseline(l, i) - l.ascent - hlPadY
      const h = l.ascent + l.descent + hlPadY * 2
      roundRectPath(o, x, top, line.width + hlPadX * 2, h, hl.radius * px)
      o.fill()
    })
  }
  if (sh) {
    o.shadowColor = sh.color
    o.shadowBlur = sh.blur * px
    o.shadowOffsetX = sh.x * px
    o.shadowOffsetY = sh.y * px
  }
  o.imageSmoothingEnabled = false
  o.drawImage(glyphs as CanvasImageSource, 0, 0)
  return { canvas: out, layout: l, pad }
}

export interface DrawTextOptions {
  page: TextPage
  /** Output pixels per page pixel. */
  scale: number
  /** Where the page's origin sits on the target, in output pixels (crop offsets in Edit). */
  offsetX?: number
  offsetY?: number
  /** A layer being edited in place is drawn by the editor, not here. */
  hiddenId?: string | null
}

/** Draw layers in order (first = bottom) onto a canvas. */
export function drawTextLayers(ctx: CanvasRenderingContext2D, layers: readonly TextLayer[], opts: DrawTextOptions): void {
  const { page, scale, offsetX = 0, offsetY = 0, hiddenId = null } = opts
  for (const layer of layers) {
    if (layer.id === hiddenId || !layer.text.trim() || layer.opacity <= 0) continue
    const { canvas, layout } = renderTextLayerBitmap(layer, page, scale)
    const cx = offsetX + layer.x * page.w * scale
    const cy = offsetY + layer.y * page.h * scale
    const w = canvas.width, h = canvas.height
    ctx.save()
    ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity))
    const straight = ((layer.rotation % 360) + 360) % 360 === 0
    if (layout.crisp && straight) {
      // Whole-pixel placement: the thresholded glyphs land on the output grid unchanged.
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(canvas as CanvasImageSource, Math.round(cx - w / 2), Math.round(cy - h / 2))
    } else {
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.translate(cx, cy)
      if (!straight) ctx.rotate((layer.rotation * Math.PI) / 180)
      ctx.drawImage(canvas as CanvasImageSource, -w / 2, -h / 2)
    }
    ctx.restore()
  }
}

/* ─── Snapping ──────────────────────────────────────────────────────────── */

export interface SnapResult {
  x: number
  y: number
  /** Guides that caught, as page fractions, for drawing. */
  guidesX: number[]
  guidesY: number[]
}

/**
 * Snap a box (centre x, y; size w, h — all page fractions) to guide lines: its centre or
 * either edge within `tolerance` (page fraction per axis) of a guide moves onto it.
 */
export function snapBox(x: number, y: number, w: number, h: number, guides: { x: number[]; y: number[] }, tolerance: { x: number; y: number }): SnapResult {
  const axis = (c: number, size: number, lines: number[], tol: number): { v: number; hit: number[] } => {
    let best: { d: number; v: number; line: number } | null = null
    for (const line of lines) {
      for (const offset of [0, -size / 2, size / 2]) {
        const d = line - (c + offset)
        if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, v: c + d, line }
      }
    }
    if (!best) return { v: c, hit: [] }
    const v = best.v
    // Every guide the snapped box now touches (centre or edges), for drawing.
    const hit = lines.filter((line) => [v, v - size / 2, v + size / 2].some((p) => Math.abs(p - line) < 1e-6))
    return { v, hit }
  }
  const ax = axis(x, w, guides.x, tolerance.x)
  const ay = axis(y, h, guides.y, tolerance.y)
  return { x: ax.v, y: ay.v, guidesX: ax.hit, guidesY: ay.hit }
}

/** Snap an angle to the nearest quarter turn when it is within `within` degrees of it. */
export function snapAngle(deg: number, within = 4, step?: number): number {
  if (step) return Math.round(deg / step) * step
  const q = Math.round(deg / 90) * 90
  return Math.abs(deg - q) <= within ? q : deg
}

/** Normalise an angle into (-180, 180]. */
export function normAngle(deg: number): number {
  let a = ((deg % 360) + 360) % 360
  if (a > 180) a -= 360
  return Math.round(a * 10) / 10
}

/* ─── Presets ───────────────────────────────────────────────────────────── */

export interface TextPreset {
  id: string
  name: string
  /** What a new box from this preset says. */
  sample: string
  style: Partial<Omit<TextLayer, 'id' | 'x' | 'y'>>
}

export const TEXT_PRESETS: readonly TextPreset[] = [
  {
    id: 'film-caption', name: 'Film caption', sample: 'and then the lights went out',
    style: { fontId: 'ibm-plex-mono', size: 0.026, weight: 400, color: '#f5e7a1', align: 'center', letterSpacing: 0.02, lineHeight: 1.3, w: 0.8, shadow: { color: '#000000', blur: 0.25, x: 0, y: 0.06 } }
  },
  {
    id: 'magazine-title', name: 'Magazine title', sample: 'Late Summer',
    style: { fontId: 'bodoni-moda', size: 0.11, weight: 500, italic: true, color: '#ffffff', align: 'center', letterSpacing: -0.02, lineHeight: 0.95, w: 0.9 }
  },
  {
    id: 'pixel-tag', name: 'Pixel tag', sample: 'SAVE POINT',
    style: { fontId: 'silkscreen', size: 0.024, weight: 400, color: '#111111', align: 'center', letterSpacing: 0.125, lineHeight: 1.25, uppercase: true, crisp: true, w: 0.5, highlight: { color: '#d7ff3a', padX: 0.5, padY: 0.25, radius: 0 } }
  },
  {
    id: 'handwritten-note', name: 'Handwritten note', sample: 'wish you were here',
    style: { fontId: 'reenie-beanie', size: 0.06, weight: 400, color: '#1d2a6b', align: 'left', letterSpacing: 0, lineHeight: 1, rotation: -4, w: 0.5 }
  },
  {
    id: 'date-stamp', name: 'Date stamp', sample: "'26 12 03",
    style: { fontId: 'vt323', size: 0.04, weight: 400, color: '#ff8a1f', align: 'right', letterSpacing: 0.04, lineHeight: 1, w: 0.4, opacity: 0.92, shadow: { color: '#ff5a00', blur: 0.35, x: 0, y: 0 } }
  },
  {
    id: 'poster-shout', name: 'Poster', sample: 'LOUD',
    style: { fontId: 'climate-crisis', size: 0.1, weight: 400, color: '#ff3d2e', align: 'center', letterSpacing: 0, lineHeight: 0.95, uppercase: true, w: 0.9, outline: { color: '#111111', width: 0.04 } }
  },
  {
    id: 'sticker', name: 'Sticker', sample: 'new drop',
    style: { fontId: 'bagel-fat-one', size: 0.05, weight: 400, color: '#ffffff', align: 'center', lineHeight: 1.05, w: 0.6, rotation: 6, outline: { color: '#e8336d', width: 0.12 } }
  },
  {
    id: 'editorial-label', name: 'Editorial label', sample: 'Chapter 02 — Coast',
    style: { fontId: 'space-grotesk', size: 0.018, weight: 500, color: '#ffffff', align: 'left', letterSpacing: 0.14, lineHeight: 1.3, uppercase: true, w: 0.5, highlight: { color: '#111111', padX: 0.7, padY: 0.45, radius: 1 } }
  }
]

/** A new layer from a preset, centred on the page (x, y may be overridden). */
export function layerFromPreset(preset: TextPreset, page: TextPage, at?: { x: number; y: number }): TextLayer {
  const { w, ...style } = preset.style
  const aspect = page.w / page.h
  // Preset widths are for a portrait page; keep them proportionate on wide pages (carousels, landscape photos).
  const width = w !== undefined ? Math.min(0.95, w / Math.max(1, aspect / 0.8)) : undefined
  return createTextLayer(page, { text: preset.sample, ...style, ...(width !== undefined && { w: width }), ...(at ?? {}) })
}

/** Apply a preset's style to an existing layer, keeping its text and place. */
export function applyPresetStyle(layer: TextLayer, preset: TextPreset): TextLayer {
  const { w: _w, ...style } = preset.style
  void _w
  return {
    ...layer,
    rotation: 0, italic: false, uppercase: false, opacity: 1, letterSpacing: 0,
    shadow: null, outline: null, highlight: null,
    ...style
  }
}

/** Keep a layer's numbers sane (after loading, or from sliders). */
export function sanitizeTextLayer(l: TextLayer): TextLayer {
  const clamp = (v: number, a: number, b: number): number => (Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : a)
  return {
    ...l,
    x: clamp(l.x, -0.5, 1.5), y: clamp(l.y, -0.5, 1.5), w: clamp(l.w, 0.02, 3),
    size: clamp(l.size, 0.002, 1), opacity: clamp(l.opacity, 0, 1),
    letterSpacing: clamp(l.letterSpacing, -0.2, 1), lineHeight: clamp(l.lineHeight, 0.6, 3),
    rotation: normAngle(l.rotation)
  }
}

/** Move a layer in the stack (array order: first = bottom). */
export function reorderLayer(layers: readonly TextLayer[], id: string, order: 'front' | 'forward' | 'backward' | 'back'): TextLayer[] {
  const i = layers.findIndex((l) => l.id === id)
  if (i < 0) return [...layers]
  const next = [...layers]
  const [layer] = next.splice(i, 1)
  const to = order === 'front' ? next.length : order === 'back' ? 0 : order === 'forward' ? Math.min(next.length, i + 1) : Math.max(0, i - 1)
  next.splice(to, 0, layer)
  return next
}

/** Guide lines for snapping on a page of `slides` equal slides: page edges and centre, each slide's edges and centre. */
export function pageGuides(slides = 1): { x: number[]; y: number[] } {
  const x = new Set<number>()
  for (let k = 0; k <= slides; k++) x.add(k / slides)
  for (let k = 0; k < slides; k++) x.add((k + 0.5) / slides)
  x.add(0.5)
  return { x: [...x].sort((a, b) => a - b), y: [0, 0.5, 1] }
}
