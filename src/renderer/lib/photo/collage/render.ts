import { canvasSize, clampCellAdjust, defaultCellAdjust, frameNumber, panelTimecode, safeAnchor, toPixels, type CellAdjust } from './layout'
import type { CollageCell, CollageDecor, CollageFont, CollageTemplate, CollageText, CollageTextStyle } from './templates'
import { getTextFont, loadTextFonts, nearestWeight, textFontFamily } from '../../text/fonts'
import { drawTextLayers, type TextLayer } from '../../text/layers'

export interface CollagePhoto {
  source: CanvasImageSource
  width: number
  height: number
  /** Normalized point to keep in frame (e.g. the faces' centre); image centre by default. */
  focus?: { x: number; y: number }
}

export interface CollageInput {
  template: CollageTemplate
  photos: (CollagePhoto | null)[]
  texts?: Partial<Record<string, string>>
  /** The user's font, size, alignment and colour per text key. */
  textStyles?: Partial<Record<string, CollageTextStyle>>
  /** Paper colour in place of the template's background. */
  background?: string
  /** 1 = the template's slide size (1080 or 1440 wide); thumbnails use ~0.15, 2 exports at double size. */
  scale?: number
  /** Grain pattern seed, so re-renders and exports match. */
  seed?: number
  /** The user's framing per cell (index into template.cells); cover framing when missing. */
  adjust?: (CellAdjust | null | undefined)[]
  /** Free text boxes from the text tool, drawn over everything (first = bottom). */
  layers?: readonly TextLayer[]
  /** A free text box being typed into is drawn by the editor, not the canvas. */
  hiddenLayerId?: string | null
  /** False in the live preview, where each empty frame has its own interactive + over the canvas. */
  placeholderMarks?: boolean
}

const FONTS: Record<CollageFont, { family: string; weight: number; style: string }> = {
  title: { family: '"Instrument Serif", Georgia, serif', weight: 400, style: 'italic' },
  subtitle: { family: 'Geist, system-ui, sans-serif', weight: 600, style: 'normal' },
  mono: { family: '"Geist Mono", ui-monospace, monospace', weight: 500, style: 'normal' },
  display: { family: 'Anton, Impact, sans-serif', weight: 400, style: 'normal' },
  label: { family: 'Geist, system-ui, sans-serif', weight: 500, style: 'normal' },
  caption: { family: 'Geist, system-ui, sans-serif', weight: 400, style: 'normal' },
  grotesk: { family: '"Schibsted Grotesk", Geist, system-ui, sans-serif', weight: 600, style: 'normal' },
  serif: { family: 'Georgia, "Times New Roman", serif', weight: 400, style: 'normal' }
}

/** Fonts the caption editor offers, in menu order. */
export const COLLAGE_FONT_CHOICES: readonly { id: CollageFont; label: string }[] = [
  { id: 'caption', label: 'Sans' },
  { id: 'label', label: 'Sans medium' },
  { id: 'grotesk', label: 'Grotesk' },
  { id: 'title', label: 'Serif italic' },
  { id: 'serif', label: 'Serif' },
  { id: 'mono', label: 'Mono' },
  { id: 'display', label: 'Condensed' },
  { id: 'subtitle', label: 'Sans bold' }
]

/** Make sure the collage fonts are ready before drawing text (call before exporting). */
export async function ensureCollageFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return
  await Promise.all([
    ...Object.values(FONTS).map((f) => document.fonts.load(`${f.style} ${f.weight} 48px ${f.family}`).catch(() => [])),
    loadTextFonts()
  ])
}

/** CSS for previewing a template font's name in a menu. */
export function collageFontCss(id: CollageFont): { fontFamily: string; fontWeight: number; fontStyle: string } {
  const f = FONTS[id] ?? FONTS.caption
  return { fontFamily: f.family, fontWeight: f.weight, fontStyle: f.style }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  if (r > 0 && typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r)
  else ctx.rect(x, y, w, h)
}

function drawPlaceholder(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, mark = true): void {
  ctx.fillStyle = '#2a2b31'
  ctx.fillRect(x, y, w, h)
  if (!mark) return
  ctx.strokeStyle = 'rgba(255,255,255,0.32)'
  ctx.lineWidth = Math.max(1.5, Math.min(w, h) * 0.012)
  const s = Math.min(w, h) * 0.12, cx = x + w / 2, cy = y + h / 2
  ctx.beginPath()
  ctx.moveTo(cx - s / 2, cy); ctx.lineTo(cx + s / 2, cy)
  ctx.moveTo(cx, cy - s / 2); ctx.lineTo(cx, cy + s / 2)
  ctx.stroke()
}

/** A text with the user's style applied; changing the alignment keeps the text in its box. */
export function resolveText(t: CollageText, style?: CollageTextStyle): CollageText {
  if (!style) return t
  const align = style.align ?? t.align
  let x = t.x
  if (align !== t.align) {
    const left = t.align === 'left' ? t.x : t.align === 'center' ? t.x - t.w / 2 : t.x - t.w
    x = align === 'left' ? left : align === 'center' ? left + t.w / 2 : left + t.w
  }
  // A template font chosen after a library font clears it (fontId: null).
  const fontId = style.fontId === null ? undefined : style.fontId ?? (style.font ? undefined : t.fontId)
  return { ...t, x, align, font: style.font ?? t.font, fontId, size: style.size ?? t.size, color: style.color ?? t.color }
}

/** Break text into lines that fit `maxW` (explicit line breaks are kept). */
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean)
    let line = ''
    for (const word of words) {
      const next = line ? `${line} ${word}` : word
      if (line && ctx.measureText(next).width > maxW) { lines.push(line); line = word } else line = next
    }
    lines.push(line)
  }
  return lines
}

function drawText(ctx: CanvasRenderingContext2D, t: CollageText, value: string, template: CollageTemplate, scale: number): void {
  if (!value.trim()) return
  const { height, slideWidth } = canvasSize(template, scale)
  const lib = t.fontId ? getTextFont(t.fontId) : null
  const font = lib
    ? { family: textFontFamily(lib), weight: nearestWeight(lib, FONTS[t.font]?.weight ?? 400), style: 'normal' }
    : FONTS[t.font] ?? FONTS.caption
  const text = t.uppercase ? value.toUpperCase() : value
  const maxW = t.w * slideWidth
  let size = t.size * height
  const tracking = t.tracking ?? 0
  const apply = (): void => {
    ctx.font = `${font.style} ${font.weight} ${size}px ${font.family}`
    ;(ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${tracking * size}px`
  }
  apply()
  let lines: string[]
  if (t.wrap) lines = wrapLines(ctx, text, maxW)
  else {
    lines = text.split('\n')
    // Shrink to fit the text box rather than overflow it.
    const widest = (): number => Math.max(...lines.map((l) => ctx.measureText(l).width))
    while (widest() > maxW && size > 6) { size *= 0.94; apply() }
  }
  const lineHeight = size * (t.lineHeight ?? 1.25)
  ctx.textAlign = t.align
  const x = t.x * slideWidth, y = t.y * height
  ctx.save()
  if (t.angle) { ctx.translate(x, y); ctx.rotate((t.angle * Math.PI) / 180); ctx.translate(-x, -y) }
  if (t.shadow === 'soft') { ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = Math.max(1, size * 0.25); ctx.shadowOffsetY = Math.max(0.5, size * 0.04) }
  else if (t.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = size * 0.35; ctx.shadowOffsetY = size * 0.05 }
  ctx.fillStyle = t.color
  if (t.anchor === 'top') {
    // y is where the capitals start: put the first baseline one cap height below it.
    ctx.textBaseline = 'alphabetic'
    const capHeight = ctx.measureText('H').actualBoundingBoxAscent || size * 0.7
    lines.forEach((line, i) => ctx.fillText(line, x, y + capHeight + i * lineHeight))
  } else {
    ctx.textBaseline = 'middle'
    const top = y - ((lines.length - 1) * lineHeight) / 2
    lines.forEach((line, i) => ctx.fillText(line, x, top + i * lineHeight))
  }
  ctx.restore()
  ;(ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '0px'
}

function drawDecor(ctx: CanvasRenderingContext2D, d: CollageDecor, template: CollageTemplate, scale: number): void {
  const r = toPixels(d, template, scale)
  if (d.kind === 'panel') {
    ctx.save()
    if (d.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.28)'; ctx.shadowBlur = r.h * 0.02 + 6 * scale; ctx.shadowOffsetY = 4 * scale }
    ctx.fillStyle = d.color ?? '#ffffff'
    ctx.fillRect(r.x, r.y, r.w, r.h)
    ctx.restore()
    return
  }
  if (d.kind === 'sprockets') {
    // Holes along the strip's long side.
    const across = r.w <= r.h
    const thick = across ? r.w : r.h, length = across ? r.h : r.w
    const hole = thick * 0.62, gap = hole * 0.9
    ctx.fillStyle = d.color ?? 'rgba(236, 230, 216, 0.82)'
    for (let p = gap * 0.5; p + hole * 0.72 < length; p += hole * 0.72 + gap) {
      if (across) roundRect(ctx, r.x + (r.w - hole) / 2, r.y + p, hole, hole * 0.72, hole * 0.16)
      else roundRect(ctx, r.x + p, r.y + (r.h - hole) / 2, hole * 0.72, hole, hole * 0.16)
      ctx.fill()
    }
    return
  }
  const size = r.h * 0.9
  ctx.font = `500 ${size}px "Geist Mono", ui-monospace, monospace`
  ctx.textBaseline = 'middle'
  if (d.kind === 'timecode') {
    ctx.fillStyle = '#3a3a3a'
    ctx.textAlign = 'left'
    ctx.fillText(`${String((d.cell ?? 0) + 1).padStart(2, '0')}   TC ${panelTimecode(d.cell ?? 0)}`, r.x, r.y + r.h / 2)
  } else if (d.kind === 'frame-number') {
    ctx.fillStyle = d.color ?? '#e39a3b'
    ctx.textAlign = 'left'
    ctx.fillText(frameNumber(d.cell ?? 0), r.x, r.y + r.h / 2)
  } else if (d.kind === 'edge-print') {
    ctx.fillStyle = '#e39a3b'
    ctx.textAlign = 'left'
    ctx.fillText('STILLS 400  ▸  ROLL 01  ▸  ', r.x, r.y + r.h / 2)
  }
}

/** A cell's framing: the user's, kept sensible, or the cover framing around the photo's focus. */
export function cellAdjust(photo: CollagePhoto, cell: CollageTemplate['cells'][number], template: CollageTemplate, adjust?: CellAdjust | null): CellAdjust {
  // Framing is resolution independent: measure the cell at full size.
  const r = toPixels(cell, template, 1)
  return adjust
    ? clampCellAdjust(adjust, photo.width, photo.height, r.w, r.h)
    : defaultCellAdjust(photo.width, photo.height, r.w, r.h, photo.focus, cell.angle ? undefined : safeAnchor(cell, template.safeBand))
}

/** Draw a photo into a (clipped) cell with its framing: centre point, zoom, rotation, flip. */
function drawCellPhoto(ctx: CanvasRenderingContext2D, photo: CollagePhoto, r: { x: number; y: number; w: number; h: number }, a: CellAdjust, background: string): void {
  const scale = Math.max(r.w / photo.width, r.h / photo.height) * a.zoom
  if (a.zoom < 1 || a.rotate !== 0) { ctx.fillStyle = background; ctx.fillRect(r.x, r.y, r.w, r.h) }
  ctx.translate(r.x + r.w / 2, r.y + r.h / 2)
  if (a.rotate) ctx.rotate((a.rotate * Math.PI) / 180)
  ctx.scale(a.flip ? -scale : scale, scale)
  ctx.drawImage(photo.source, -a.cx * photo.width, -a.cy * photo.height)
}

/** Seeded film grain: a small noise tile blended over the whole canvas. */
function drawGrain(ctx: CanvasRenderingContext2D, width: number, height: number, amount: number, seed: number): void {
  if (amount <= 0) return
  const tile = document.createElement('canvas')
  tile.width = tile.height = 256
  const t = tile.getContext('2d')
  if (!t) return
  const img = t.createImageData(256, 256)
  let s = (seed * 2654435761) >>> 0 || 1
  for (let i = 0; i < img.data.length; i += 4) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5
    const v = 128 + (((s >>> 0) % 256) - 128) * 0.9
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v
    img.data[i + 3] = 255
  }
  t.putImageData(img, 0, 0)
  const pattern = ctx.createPattern(tile, 'repeat')
  if (!pattern) return
  ctx.save()
  ctx.globalCompositeOperation = 'overlay'
  ctx.globalAlpha = Math.min(1, amount) * 0.5
  ctx.fillStyle = pattern
  ctx.fillRect(0, 0, width, height)
  ctx.restore()
}

/** Draw one cell: its mat (card), its photo or a placeholder, then its frame line. */
function drawCell(ctx: CanvasRenderingContext2D, cell: CollageCell, index: number, input: CollageInput, background: string): void {
  const { template, photos, scale = 1, adjust = [] } = input
  const { height, slideWidth } = canvasSize(template, scale)
  const r = toPixels(cell, template, scale)
  const radius = (cell.radius ?? 0) * slideWidth
  const photo = photos[cell.photo] ?? null
  ctx.save()
  if (cell.angle) {
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2
    ctx.translate(cx, cy); ctx.rotate((cell.angle * Math.PI) / 180); ctx.translate(-cx, -cy)
  }
  if (cell.mat) {
    const m = cell.mat
    ctx.save()
    if (m.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.22)'; ctx.shadowBlur = 18 * (height / 1350); ctx.shadowOffsetY = 6 * (height / 1350) }
    ctx.fillStyle = m.color
    ctx.fillRect(r.x - m.left * height, r.y - m.top * height, r.w + (m.left + m.right) * height, r.h + (m.top + m.bottom) * height)
    ctx.restore()
  }
  ctx.save()
  roundRect(ctx, r.x, r.y, r.w, r.h, radius)
  ctx.clip()
  if (photo) drawCellPhoto(ctx, photo, r, cellAdjust(photo, cell, template, adjust[index]), background)
  else drawPlaceholder(ctx, r.x, r.y, r.w, r.h, input.placeholderMarks !== false)
  ctx.restore()
  if (cell.outline) {
    // Centred on the edge, so frames that touch share one line of the same weight.
    ctx.strokeStyle = cell.outline.color
    ctx.lineWidth = Math.max(1, cell.outline.width * height)
    roundRect(ctx, r.x, r.y, r.w, r.h, radius)
    ctx.stroke()
  }
  ctx.restore()
}

/** The page free text boxes live on: the whole canvas (all slides) at scale 1. */
export function collagePage(template: CollageTemplate): { w: number; h: number } {
  const { width, height } = canvasSize(template, 1)
  return { w: width, h: height }
}

/** Render the whole collage (all slides side by side) to a canvas. */
export function renderCollage(input: CollageInput, target?: HTMLCanvasElement): HTMLCanvasElement {
  const { template, texts = {}, textStyles = {}, scale = 1, seed = 7 } = input
  const background = input.background ?? template.background
  const { width, height } = canvasSize(template, scale)
  const canvas = target ?? document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D unavailable')
  ctx.imageSmoothingQuality = 'high'
  ctx.fillStyle = background
  ctx.fillRect(0, 0, width, height)

  // Full-bleed background photos first, then panels (paper strips), then the framed photos on top.
  const order = template.cells.map((cell, index) => ({ cell, index }))
  for (const { cell, index } of order) if (cell.layer === 'background') drawCell(ctx, cell, index, input, background)
  for (const d of template.decor ?? []) if (d.kind === 'panel' || d.kind === 'sprockets') drawDecor(ctx, d, template, scale)
  for (const { cell, index } of order) if (cell.layer !== 'background') drawCell(ctx, cell, index, input, background)
  drawGrain(ctx, width, height, template.grain ?? 0, seed)
  for (const d of template.decor ?? []) if (d.kind !== 'panel' && d.kind !== 'sprockets') drawDecor(ctx, d, template, scale)
  for (const t of template.texts) drawText(ctx, resolveText(t, textStyles[t.key]), texts[t.key] ?? t.default, template, scale)
  if (input.layers?.length) {
    drawTextLayers(ctx, input.layers, { page: collagePage(template), scale: width / canvasSize(template, 1).width, hiddenId: input.hiddenLayerId })
  }
  return canvas
}

/** Render and cut into equally sized slides (Instagram carousels need one shape). */
export async function renderCollageSlides(input: CollageInput, options: { type: 'image/jpeg' | 'image/png'; quality?: number }): Promise<Blob[]> {
  await ensureCollageFonts()
  const full = renderCollage(input)
  const { height, slideWidth } = canvasSize(input.template, input.scale ?? 1)
  const slides: Blob[] = []
  for (let i = 0; i < input.template.slides; i++) {
    const slide = document.createElement('canvas')
    slide.width = slideWidth
    slide.height = height
    const ctx = slide.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D unavailable')
    ctx.drawImage(full, i * slideWidth, 0, slideWidth, height, 0, 0, slideWidth, height)
    const blob = await new Promise<Blob | null>((resolve) => slide.toBlob(resolve, options.type, options.quality ?? 0.92))
    if (!blob) throw new Error('Could not encode the collage')
    slides.push(blob)
  }
  return slides
}
