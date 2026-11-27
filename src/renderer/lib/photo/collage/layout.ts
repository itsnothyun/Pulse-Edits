import { SLIDE_SIZE, type CollageTemplate } from './templates'

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Source rectangle that fills a cell of `cellW`×`cellH` from an image, like
 * CSS `object-fit: cover`, centred on `focus` (normalized, e.g. the faces'
 * centre from photo analysis) and kept inside the image.
 */
export function coverCrop(imgW: number, imgH: number, cellW: number, cellH: number, focus?: { x: number; y: number }): { sx: number; sy: number; sw: number; sh: number } {
  const cellAspect = cellW / cellH
  let sw = imgW, sh = imgW / cellAspect
  if (sh > imgH) { sh = imgH; sw = imgH * cellAspect }
  const fx = focus ? focus.x * imgW : imgW / 2
  const fy = focus ? focus.y * imgH : imgH / 2
  const sx = Math.min(Math.max(0, fx - sw / 2), imgW - sw)
  const sy = Math.min(Math.max(0, fy - sh / 2), imgH - sh)
  return { sx, sy, sw, sh }
}

/** Canvas size in pixels for a template (all slides side by side). */
export function canvasSize(template: CollageTemplate, scale = 1): { width: number; height: number; slideWidth: number } {
  const slide = SLIDE_SIZE[template.format]
  const slideWidth = Math.round(slide.width * scale)
  return { width: slideWidth * template.slides, height: Math.round(slide.height * scale), slideWidth }
}

/** A template rectangle (slide units) in canvas pixels. */
export function toPixels(r: Rect, template: CollageTemplate, scale = 1): Rect {
  const { height, slideWidth } = canvasSize(template, scale)
  return { x: r.x * slideWidth, y: r.y * height, w: r.w * slideWidth, h: r.h * height }
}

/** Plausible film timecode for the n-th panel of a storyboard. */
export function panelTimecode(index: number): string {
  const total = 3600 * 24 + index * (3 * 24 + 7) // 01:00:00:00 at 24 fps, ~3 s apart
  const f = total % 24, s = Math.floor(total / 24) % 60, m = Math.floor(total / 24 / 60) % 60, h = Math.floor(total / 24 / 3600)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(h)}:${p(m)}:${p(s)}:${p(f)}`
}

/** Edge-print style frame number for the n-th frame on a strip. */
export function frameNumber(index: number): string {
  const n = 12 + index * 2
  return `${n}  ▸  ${n}A`
}
