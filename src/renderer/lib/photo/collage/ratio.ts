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

/**
 * A free text box moved from one ratio to the other: its centre keeps its place as a
 * fraction of the page (so it stays on the same slide, at the same relative height), its
 * size keeps its size against the slide width, and the box is then pulled inside the
 * destination's safe area (side margins; on a Story, the band clear of the bars).
 * `measure` gives the box size in page pixels on the destination page.
 */
export function mapTextLayer(layer: TextLayer, from: CollageTemplate, to: CollageTemplate, measure: (l: TextLayer, page: { w: number; h: number }) => { w: number; h: number }): TextLayer {
  const scaled: TextLayer = { ...layer, size: layer.size * heightUnitScale(from, to) }
  return clampTextLayer(scaled, to, measure)
}

/** The box (turned with its rotation) kept inside the template's text safe area. */
export function clampTextLayer(layer: TextLayer, t: CollageTemplate, measure: (l: TextLayer, page: { w: number; h: number }) => { w: number; h: number }): TextLayer {
  const { width, height } = canvasSize(t)
  const page = { w: width, h: height }
  const box = measure(layer, page)
  const a = (layer.rotation * Math.PI) / 180
  const halfW = (box.w * Math.abs(Math.cos(a)) + box.h * Math.abs(Math.sin(a))) / 2 / width
  const halfH = (box.w * Math.abs(Math.sin(a)) + box.h * Math.abs(Math.cos(a))) / 2 / height
  const { spans, band } = textSafeArea(t)
  const span = spans.find(([lo, hi]) => layer.x >= lo && layer.x <= hi)
    ?? spans.reduce((best, s) => (dist(layer.x, s) < dist(layer.x, best) ? s : best))
  const fit = (v: number, lo: number, hi: number, half: number): number => (hi - lo >= half * 2 ? Math.min(Math.max(v, lo + half), hi - half) : (lo + hi) / 2)
  const x = fit(layer.x, span[0], span[1], halfW)
  const y = fit(layer.y, band[0], band[1], halfH)
  return x === layer.x && y === layer.y ? layer : { ...layer, x, y }
}

function dist(x: number, [lo, hi]: [number, number]): number {
  return x < lo ? lo - x : x > hi ? x - hi : 0
}
