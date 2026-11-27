import { canvasSize, clampCellAdjust, defaultCellAdjust, frameNumber, panelTimecode, toPixels, type CellAdjust } from './layout'
import type { CollageDecor, CollageFont, CollageTemplate, CollageText } from './templates'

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
  texts?: Partial<Record<CollageText['key'], string>>
  /** 1 = SLIDE_SIZE (1440 wide); thumbnails use ~0.12. */
  scale?: number
  /** Grain pattern seed, so re-renders and exports match. */
  seed?: number
  /** The user's framing per cell (index into template.cells); cover framing when missing. */
  adjust?: (CellAdjust | null | undefined)[]
}

const FONTS: Record<CollageFont, { family: string; weight: number; style: string }> = {
  title: { family: '"Instrument Serif", Georgia, serif', weight: 400, style: 'italic' },
  subtitle: { family: 'Geist, system-ui, sans-serif', weight: 600, style: 'normal' },
  mono: { family: '"Geist Mono", ui-monospace, monospace', weight: 500, style: 'normal' },
  display: { family: 'Anton, Impact, sans-serif', weight: 400, style: 'normal' },
  label: { family: 'Geist, system-ui, sans-serif', weight: 500, style: 'normal' }
}

/** Make sure the collage fonts are ready before drawing text (call before exporting). */
export async function ensureCollageFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return
  await Promise.all(Object.values(FONTS).map((f) => document.fonts.load(`${f.style} ${f.weight} 48px ${f.family}`).catch(() => [])))
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  if (r > 0 && typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r)
  else ctx.rect(x, y, w, h)
}

function drawPlaceholder(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = '#2a2b31'
  ctx.fillRect(x, y, w, h)
  ctx.strokeStyle = 'rgba(255,255,255,0.32)'
  ctx.lineWidth = Math.max(1.5, Math.min(w, h) * 0.012)
  const s = Math.min(w, h) * 0.12, cx = x + w / 2, cy = y + h / 2
  ctx.beginPath()
  ctx.moveTo(cx - s / 2, cy); ctx.lineTo(cx + s / 2, cy)
  ctx.moveTo(cx, cy - s / 2); ctx.lineTo(cx, cy + s / 2)
  ctx.stroke()
}

function drawText(ctx: CanvasRenderingContext2D, t: CollageText, value: string, template: CollageTemplate, scale: number): void {
  if (!value.trim()) return
  const { height, slideWidth } = canvasSize(template, scale)
  const font = FONTS[t.font]
  const text = t.uppercase ? value.toUpperCase() : value
  const maxW = t.w * slideWidth
  let size = t.size * height
  const tracking = t.tracking ?? 0
  const apply = (): void => {
    ctx.font = `${font.style} ${font.weight} ${size}px ${font.family}`
    ;(ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${tracking * size}px`
  }
  apply()
  // Shrink to fit the text box rather than overflow it.
  while (ctx.measureText(text).width > maxW && size > 6) { size *= 0.94; apply() }
  ctx.textAlign = t.align
  ctx.textBaseline = 'middle'
  const x = t.x * slideWidth, y = t.y * height
  if (t.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = size * 0.35; ctx.shadowOffsetY = size * 0.05 }
  ctx.fillStyle = t.color
  ctx.fillText(text, x, y)
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0
  ;(ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '0px'
}

function drawDecor(ctx: CanvasRenderingContext2D, d: CollageDecor, template: CollageTemplate, scale: number): void {
  const r = toPixels(d, template, scale)
  if (d.kind === 'sprockets') {
    const hole = r.w * 0.62, gap = hole * 0.9
    ctx.fillStyle = 'rgba(236, 230, 216, 0.82)'
    for (let y = r.y + gap * 0.5; y + hole * 0.72 < r.y + r.h; y += hole * 0.72 + gap) {
      roundRect(ctx, r.x + (r.w - hole) / 2, y, hole, hole * 0.72, hole * 0.16)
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
    ctx.fillStyle = '#e39a3b'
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
    : defaultCellAdjust(photo.width, photo.height, r.w, r.h, photo.focus)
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

/** Render the whole collage (all slides side by side) to a canvas. */
export function renderCollage(input: CollageInput, target?: HTMLCanvasElement): HTMLCanvasElement {
  const { template, photos, texts = {}, scale = 1, seed = 7, adjust = [] } = input
  const { width, height } = canvasSize(template, scale)
  const canvas = target ?? document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D unavailable')
  ctx.imageSmoothingQuality = 'high'
  ctx.fillStyle = template.background
  ctx.fillRect(0, 0, width, height)

  template.cells.forEach((cell, index) => {
    const r = toPixels(cell, template, scale)
    const radius = (cell.radius ?? 0) * canvasSize(template, scale).slideWidth
    const photo = photos[cell.photo] ?? null
    ctx.save()
    roundRect(ctx, r.x, r.y, r.w, r.h, radius)
    ctx.clip()
    if (photo) {
      drawCellPhoto(ctx, photo, r, cellAdjust(photo, cell, template, adjust[index]), template.background)
    } else {
      drawPlaceholder(ctx, r.x, r.y, r.w, r.h)
    }
    ctx.restore()
  })
  drawGrain(ctx, width, height, template.grain ?? 0, seed)
  for (const d of template.decor ?? []) drawDecor(ctx, d, template, scale)
  for (const t of template.texts) drawText(ctx, t, texts[t.key] ?? t.default, template, scale)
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
