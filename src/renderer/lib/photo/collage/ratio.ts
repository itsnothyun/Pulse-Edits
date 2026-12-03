/**
 * Switching a collage between its 4:5 post and its 9:16 Story version. Photos, crops
 * (cells keep their index), captions (text keys) and paper carry over as they are; the
 * two things that need mapping are sizes stored relative to the page height and the
 * user's free text boxes.
 */
import { canvasSize } from './layout'
import { safeSpans } from './safe-area'
import type { CollageTemplate, CollageTextStyle } from './templates'
import type { TextLayer } from '../../text/layers'

/**
 * Factor from `from`'s height units to `to`'s that keeps a size the same against the slide
 * width (20 px on a 1080 px post stays 20 px on a 1080 px Story).
 */
export function heightUnitScale(from: CollageTemplate, to: CollageTemplate): number {
  const a = canvasSize(from), b = canvasSize(to)
  return (a.height / a.slideWidth) / (b.height / b.slideWidth)
}

/**
 * The caption styles in `to`'s units. Styles are stored in the post template's units (the
 * session keeps one set for both ratios); `scale` is heightUnitScale(post, shown).
 */
export function scaleTextStyles(styles: Record<string, CollageTextStyle>, scale: number): Record<string, CollageTextStyle> {
  if (Math.abs(scale - 1) < 1e-9) return styles
  const out: Record<string, CollageTextStyle> = {}
  for (const [key, style] of Object.entries(styles)) out[key] = style.size === undefined ? style : { ...style, size: style.size * scale }
  return out
}

/** The safe area for free text on a template, as fractions of the whole canvas: x span per slide, y band. */
export function textSafeArea(t: CollageTemplate): { spans: [number, number][]; band: [number, number] } {
  const spans = safeSpans(t)
  return { spans: spans.length > 0 ? spans : Array.from({ length: t.slides }, (_, k) => [k / t.slides, (k + 1) / t.slides] as [number, number]), band: t.safeBand ?? [0, 1] }
}

/** Gap kept between a free text box and a Story's safe-band edges, and between it and a template caption, in px. */
export const TEXT_BAND_GAP_PX = 24
export const TEXT_CAPTION_GAP_PX = 16

export interface PxRect { x0: number; y0: number; x1: number; y1: number }

type Measure = (l: TextLayer, page: { w: number; h: number }) => { w: number; h: number }

/**
 * Where a template caption's ink sits, roughly, in canvas pixels (axis-aligned, turned
 * captions by their bounds): ~0.55 em per character (plus tracking), wrapped to `w`, lines at
 * the caption's line height. Used to keep free text boxes off template titles and captions;
 * it errs on the large side.
 */
export function captionRects(t: CollageTemplate, texts: Partial<Record<string, string>> = {}, styles: Record<string, CollageTextStyle> = {}): PxRect[] {
  const { height, slideWidth } = canvasSize(t)
  const out: PxRect[] = []
  for (const c of t.texts) {
    const value = texts[c.key] ?? c.default
    if (!value.trim()) continue
    const st = styles[c.key] ?? {}
    const align = st.align ?? c.align
    const size = (st.size ?? c.size) * height
    const em = 0.55 + (c.tracking ?? 0) + (c.uppercase ? 0.12 : 0)
    const maxW = c.w * slideWidth
    const paragraphs = value.split('\n')
    let lines = 0, widest = 0
    for (const p of paragraphs) {
      const w = p.length * em * size
      if (c.wrap) { const n = Math.max(1, Math.ceil(w / maxW)); lines += n; widest = Math.max(widest, Math.min(w, maxW)) } else { lines += 1; widest = Math.max(widest, Math.min(w, maxW)) }
    }
    const lh = size * (c.lineHeight ?? 1.25)
    const block = (lines - 1) * lh + size * 1.2
    // Anchor x from the caption's own align, then the box by the shown align (resolveText keeps the box edges).
    const left0 = c.align === 'left' ? c.x : c.align === 'center' ? c.x - c.w / 2 : c.x - c.w
    const ax = (align === 'left' ? left0 : align === 'center' ? left0 + c.w / 2 : left0 + c.w) * slideWidth
    const x0 = align === 'left' ? ax : align === 'center' ? ax - widest / 2 : ax - widest
    const y = c.y * height
    const y0 = c.anchor === 'top' ? y - size * 0.25 : y - block / 2
    let r: PxRect = { x0, y0, x1: x0 + widest, y1: y0 + block }
    if (c.angle) {
      const a = (c.angle * Math.PI) / 180, cx = ax, cy = y
      const pts = [[r.x0, r.y0], [r.x1, r.y0], [r.x0, r.y1], [r.x1, r.y1]].map(([px, py]) => [cx + (px - cx) * Math.cos(a) - (py - cy) * Math.sin(a), cy + (px - cx) * Math.sin(a) + (py - cy) * Math.cos(a)])
      r = { x0: Math.min(...pts.map((q) => q[0])), y0: Math.min(...pts.map((q) => q[1])), x1: Math.max(...pts.map((q) => q[0])), y1: Math.max(...pts.map((q) => q[1])) }
    }
    out.push(r)
  }
  return out
}

/** A free text box's turned bounds in canvas pixels. */
export function textLayerRect(layer: TextLayer, t: CollageTemplate, measure: Measure): PxRect {
  const { width, height } = canvasSize(t)
  const box = measure(layer, { w: width, h: height })
  const a = (layer.rotation * Math.PI) / 180
  const hw = (box.w * Math.abs(Math.cos(a)) + box.h * Math.abs(Math.sin(a))) / 2
  const hh = (box.w * Math.abs(Math.sin(a)) + box.h * Math.abs(Math.cos(a))) / 2
  return { x0: layer.x * width - hw, y0: layer.y * height - hh, x1: layer.x * width + hw, y1: layer.y * height + hh }
}

/** Options for fitting a free text box: template captions to keep clear of (canvas px). */
export interface FitOptions { avoid?: PxRect[] }

/**
 * A free text box moved from one ratio to the other: its centre keeps its place as a
 * fraction of the page (so it stays on the same slide, at the same relative height), its
 * size keeps its size against the slide width, and the box is then pulled inside the
 * destination's safe area (side margins; on a Story, the band clear of the bars, with a
 * 24 px gap) and, on a Story, nudged off the template's titles and captions.
 * `measure` gives the box size in page pixels on the destination page.
 */
export function mapTextLayer(layer: TextLayer, from: CollageTemplate, to: CollageTemplate, measure: Measure, options: FitOptions = {}): TextLayer {
  const scaled: TextLayer = { ...layer, size: layer.size * heightUnitScale(from, to) }
  return clampTextLayer(scaled, to, measure, options)
}

/**
 * The box (turned with its rotation) kept inside the template's text safe area. On a Story it
 * stays 24 px inside the band and, given `avoid`, moves off any caption it overlaps: the
 * nearest clear place below first, then above, else the place with the least overlap.
 */
export function clampTextLayer(layer: TextLayer, t: CollageTemplate, measure: Measure, options: FitOptions = {}): TextLayer {
  const { width, height } = canvasSize(t)
  const page = { w: width, h: height }
  const box = measure(layer, page)
  const a = (layer.rotation * Math.PI) / 180
  const halfW = (box.w * Math.abs(Math.cos(a)) + box.h * Math.abs(Math.sin(a))) / 2 / width
  const halfH = (box.w * Math.abs(Math.sin(a)) + box.h * Math.abs(Math.cos(a))) / 2 / height
  const { spans, band: rawBand } = textSafeArea(t)
  const gap = t.safeBand ? TEXT_BAND_GAP_PX / height : 0
  const band: [number, number] = [rawBand[0] + gap, rawBand[1] - gap]
  const span = spans.find(([lo, hi]) => layer.x >= lo && layer.x <= hi)
    ?? spans.reduce((best, s) => (dist(layer.x, s) < dist(layer.x, best) ? s : best))
  const fit = (v: number, lo: number, hi: number, half: number): number => (hi - lo >= half * 2 ? Math.min(Math.max(v, lo + half), hi - half) : (lo + hi) / 2)
  const x = fit(layer.x, span[0], span[1], halfW)
  let y = fit(layer.y, band[0], band[1], halfH)
  const avoid = t.safeBand ? options.avoid ?? [] : []
  if (avoid.length > 0) y = clearOf(x * width, y * height, halfW * width, halfH * height, band[0] * height, band[1] * height, avoid) / height
  return x === layer.x && y === layer.y ? layer : { ...layer, x, y }
}

/** The centre y (px) nearest `y` where the box clears every rect, below first, inside [lo, hi]. */
function clearOf(cx: number, y: number, hw: number, hh: number, lo: number, hi: number, avoid: PxRect[]): number {
  const g = TEXT_CAPTION_GAP_PX
  const hits = (cy: number): PxRect[] => avoid.filter((r) => r.x0 - g < cx + hw && r.x1 + g > cx - hw && r.y0 - g < cy + hh && r.y1 + g > cy - hh)
  const inside = (cy: number): boolean => cy - hh >= lo - 1e-6 && cy + hh <= hi + 1e-6
  if (hits(y).length === 0) return y
  const candidates = new Set<number>()
  for (const r of avoid) { candidates.add(r.y1 + g + hh); candidates.add(r.y0 - g - hh) }
  const ok = [...candidates].filter((c) => inside(c) && hits(c).length === 0)
  const below = ok.filter((c) => c >= y).sort((p, q) => p - q)
  if (below.length > 0) return below[0]
  const above = ok.filter((c) => c < y).sort((p, q) => q - p)
  if (above.length > 0) return above[0]
  // Nowhere fully clear: the in-band place with the least overlap.
  const overlap = (cy: number): number => hits(cy).reduce((s, r) => s + Math.max(0, Math.min(r.y1, cy + hh) - Math.max(r.y0, cy - hh)), 0)
  const tries = [y, ...[...candidates].filter(inside)]
  return tries.reduce((best, c) => (overlap(c) < overlap(best) ? c : best), y)
}
function dist(x: number, [lo, hi]: [number, number]): number {
  return x < lo ? lo - x : x > hi ? x - hi : 0
}
