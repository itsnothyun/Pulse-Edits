import type { CollageTemplate, CollageText } from './templates'

/**
 * Instagram's profile grid shows posts at 3:4, cropping a 4:5 post by 34 px on each
 * side of its 1080 px width (1080 − 1350 × 3/4 = 67.5). Captions and free text keep
 * clear of that band so they read in the grid too. Stories keep the same 34 px side
 * margin for text (the screen edge and rounded corners); square slides have none.
 */
export const SAFE_MARGIN_PX = 34
const SAFE_MARGIN = SAFE_MARGIN_PX / 1080

/** The side margin in slide widths, or 0 for formats with no side margin (square). */
export function safeMargin(template: Pick<CollageTemplate, 'format' | 'size'>): number {
  const size = template.size ?? (template.format === 'post' ? { width: 4, height: 5 } : template.format === 'story' ? { width: 9, height: 16 } : null)
  if (!size) return 0
  const aspect = size.width / size.height
  return Math.abs(aspect - 0.8) < 0.01 || Math.abs(aspect - 9 / 16) < 0.01 ? SAFE_MARGIN : 0
}

/** Stories: the band (top, bottom as fractions of the height) clear of Instagram's overlays; null otherwise. */
export function safeBand(template: Pick<CollageTemplate, 'safeBand'>): [number, number] | null {
  return template.safeBand ?? null
}

/** Each slide's safe span in fractions of the whole canvas width (what free text boxes use). */
export function safeSpans(template: Pick<CollageTemplate, 'format' | 'size' | 'slides'>): [number, number][] {
  const m = safeMargin(template)
  if (m === 0) return []
  return Array.from({ length: template.slides }, (_, k) => [(k + m) / template.slides, (k + 1 - m) / template.slides] as [number, number])
}

/** A caption's box (x from its left edge to its right edge) in slide units. */
export function captionBox(t: Pick<CollageText, 'x' | 'w' | 'align'>): [number, number] {
  const left = t.align === 'left' ? t.x : t.align === 'center' ? t.x - t.w / 2 : t.x - t.w
  return [left, left + t.w]
}

/**
 * The caption kept inside its slide's safe span. Its anchor (left edge, centre or right
 * edge by `align`, the measured position) stays put unless it lies in the margin, in which
 * case it moves inward to the margin line; a box reaching past the margin is narrowed
 * (`w` is a maximum width: text is fitted or wrapped to it). Unchanged when already inside.
 */
export function captionInSafeArea(t: CollageText, slides: number, margin: number): CollageText {
  if (margin <= 0) return t
  const k = Math.min(slides - 1, Math.max(0, Math.floor(t.x - 1e-9)))
  const lo = k + margin, hi = k + 1 - margin
  // Never narrower than 100 px (or the box itself): move the anchor instead.
  const minW = Math.min(t.w, 100 / 1080)
  let x: number, w: number
  if (t.align === 'left') {
    x = Math.min(Math.max(t.x, lo), hi - minW)
    w = Math.min(t.w, hi - x)
  } else if (t.align === 'right') {
    x = Math.max(Math.min(t.x, hi), lo + minW)
    w = Math.min(t.w, x - lo)
  } else {
    x = Math.min(Math.max(t.x, lo + minW / 2), hi - minW / 2)
    w = Math.min(t.w, 2 * Math.min(x - lo, hi - x))
  }
  const EPS = 1e-9
  if (Math.abs(x - t.x) < EPS && Math.abs(w - t.w) < EPS) return t
  return { ...t, x, w }
}

/** The template with every caption inside the safe area. */
export function withSafeCaptions(template: CollageTemplate): CollageTemplate {
  const m = safeMargin(template)
  if (m === 0 || template.texts.length === 0) return template
  const texts = template.texts.map((t) => captionInSafeArea(t, template.slides, m))
  return texts.every((t, i) => t === template.texts[i]) ? template : { ...template, texts }
}
