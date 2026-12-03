import { SLIDE_SIZE, type CollageTemplate } from './templates'

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Source rectangle that fills a cell of `cellW`×`cellH` from an image, like
 * CSS `object-fit: cover`, centred on `focus` (normalized, e.g. the faces'
 * centre from photo analysis) and kept inside the image. `anchor` (normalized
 * in the cell, centre by default) is where the focus lands: a Story frame that
 * runs under Instagram's bars anchors it on the part of the frame clear of them.
 */
export function coverCrop(imgW: number, imgH: number, cellW: number, cellH: number, focus?: { x: number; y: number }, anchor?: { x: number; y: number }): { sx: number; sy: number; sw: number; sh: number } {
  const cellAspect = cellW / cellH
  let sw = imgW, sh = imgW / cellAspect
  if (sh > imgH) { sh = imgH; sw = imgH * cellAspect }
  const fx = focus ? focus.x * imgW : imgW / 2
  const fy = focus ? focus.y * imgH : imgH / 2
  const sx = Math.min(Math.max(0, fx - (anchor?.x ?? 0.5) * sw), imgW - sw)
  const sy = Math.min(Math.max(0, fy - (anchor?.y ?? 0.5) * sh), imgH - sh)
  return { sx, sy, sw, sh }
}

/**
 * Where in a cell (normalized) the photo's focus should land so it sits inside a
 * Story's safe band: the centre of the part of the cell inside the band, or the
 * cell's centre when the cell is inside it (or has no part in it).
 */
export function safeAnchor(cell: Rect, band?: [number, number] | null): { x: number; y: number } | undefined {
  if (!band || cell.h <= 0) return undefined
  const top = Math.max(cell.y, band[0]), bottom = Math.min(cell.y + cell.h, band[1])
  if (bottom <= top || (top <= cell.y + 1e-9 && bottom >= cell.y + cell.h - 1e-9)) return undefined
  return { x: 0.5, y: ((top + bottom) / 2 - cell.y) / cell.h }
}

/** Canvas size in pixels for a template (all slides side by side). */
export function canvasSize(template: CollageTemplate, scale = 1): { width: number; height: number; slideWidth: number } {
  const slide = template.size ?? SLIDE_SIZE[template.format]
  const slideWidth = Math.round(slide.width * scale)
  return { width: slideWidth * template.slides, height: Math.round(slide.height * scale), slideWidth }
}

/**
 * A template rectangle (slide units) in canvas pixels. Edges land on whole
 * pixels, so frames authored in pixels stay crisp and touching frames share
 * an edge exactly, at any export scale.
 */
export function toPixels(r: Rect, template: CollageTemplate, scale = 1): Rect {
  const { height, slideWidth } = canvasSize(template, scale)
  const x0 = Math.round(r.x * slideWidth), y0 = Math.round(r.y * height)
  const x1 = Math.round((r.x + r.w) * slideWidth), y1 = Math.round((r.y + r.h) * height)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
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

/**
 * How the user framed a photo inside a cell. Without one, the photo covers the cell centred on
 * its focus (coverCrop). `zoom` is relative to that cover size: 1 fills the cell, below 1 shows
 * more of the photo with the background around it.
 */
export interface CellAdjust {
  /** The photo point (normalized 0..1) at the cell's centre. */
  cx: number
  cy: number
  zoom: number
  /** Degrees, clockwise. */
  rotate: number
  flip: boolean
}

export const MIN_CELL_ZOOM = 0.1
export const MAX_CELL_ZOOM = 4

/** The cover framing as an adjustment: what a cell shows before the user touches it. */
export function defaultCellAdjust(imgW: number, imgH: number, cellW: number, cellH: number, focus?: { x: number; y: number }, anchor?: { x: number; y: number }): CellAdjust {
  const c = coverCrop(imgW, imgH, cellW, cellH, focus, anchor)
  return { cx: (c.sx + c.sw / 2) / imgW, cy: (c.sy + c.sh / 2) / imgH, zoom: 1, rotate: 0, flip: false }
}

/** Zoom at which the whole photo fits inside the cell (contain). */
export function fitZoom(imgW: number, imgH: number, cellW: number, cellH: number, rotate = 0): number {
  const quarter = Math.round(rotate / 90) % 2 !== 0
  const w = quarter ? imgH : imgW, h = quarter ? imgW : imgH
  const cover = Math.max(cellW / imgW, cellH / imgH)
  return Math.min(cellW / w, cellH / h) / cover
}

/**
 * Keep the framing sensible: zoom within limits; with no rotation and zoom ≥ 1 the photo still
 * covers the cell (no empty edges); otherwise the centre stays on the photo.
 */
export function clampCellAdjust(a: CellAdjust, imgW: number, imgH: number, cellW: number, cellH: number): CellAdjust {
  const zoom = Math.min(MAX_CELL_ZOOM, Math.max(MIN_CELL_ZOOM, a.zoom))
  const rotate = ((a.rotate % 360) + 540) % 360 - 180
  let cx = Math.min(1, Math.max(0, a.cx)), cy = Math.min(1, Math.max(0, a.cy))
  if (rotate === 0 && zoom >= 1) {
    const scale = Math.max(cellW / imgW, cellH / imgH) * zoom
    const halfW = cellW / 2 / scale / imgW, halfH = cellH / 2 / scale / imgH
    cx = halfW >= 0.5 ? 0.5 : Math.min(1 - halfW, Math.max(halfW, cx))
    cy = halfH >= 0.5 ? 0.5 : Math.min(1 - halfH, Math.max(halfH, cy))
  }
  return { cx, cy, zoom, rotate, flip: a.flip }
}

/**
 * Move the framing by a drag of (dx, dy) canvas pixels: the photo follows the pointer,
 * whatever its rotation or flip.
 */
export function panCellAdjust(a: CellAdjust, dx: number, dy: number, imgW: number, imgH: number, cellW: number, cellH: number): CellAdjust {
  const scale = Math.max(cellW / imgW, cellH / imgH) * a.zoom
  const t = (-a.rotate * Math.PI) / 180
  let ix = (dx * Math.cos(t) - dy * Math.sin(t)) / scale
  const iy = (dx * Math.sin(t) + dy * Math.cos(t)) / scale
  if (a.flip) ix = -ix
  return clampCellAdjust({ ...a, cx: a.cx - ix / imgW, cy: a.cy - iy / imgH }, imgW, imgH, cellW, cellH)
}
