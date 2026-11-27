/**
 * Lighting transfer: keep every pixel of detail from the original photo and take only the
 * light (the low-frequency colour and brightness field) from an AI-relit version of it.
 *
 *   out = original × smooth(relit / original)        (per channel, in linear light)
 *
 * Image models redraw faces, hair and texture at a lower resolution and drift slightly. Their
 * light is what we want, not their pixels, so the gain is measured on a coarse grid
 * where small redraws and shifts average out, then applied to the full-resolution original.
 * Identity, sharpness and grain stay the original's.
 */

/**
 * Grid cells along the long side, and the averaging window in cells. Tuned on photos relit with
 * a known light and then redrawn at 1024 px, blurred, shifted 0.6% and noised (as an image model
 * would): a plain smoothed ratio beat an edge-aware (guided) fit, which ghosted the redraw.
 */
export const LIGHT_GRID_LONG_SIDE = 128
const RADIUS = 3
/** Most a channel can be brightened or darkened, so a bad redraw can't paint a blotch. */
export const MAX_LIGHT_GAIN = 4
const EPS = 0.004

const SRGB_TO_LINEAR = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const c = i / 255
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}
const LINEAR_STEPS = 4096
const LINEAR_TO_SRGB = new Uint8ClampedArray(LINEAR_STEPS + 1)
for (let i = 0; i <= LINEAR_STEPS; i++) {
  const v = i / LINEAR_STEPS
  LINEAR_TO_SRGB[i] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055))
}

/** Soft shoulder so a brightened highlight rolls off instead of clipping flat. */
function shoulder(v: number): number {
  if (v <= 0.8) return v
  return 0.8 + 0.2 * (1 - Math.exp(-(v - 0.8) / 0.2))
}

export function gridSize(width: number, height: number, longSide = LIGHT_GRID_LONG_SIDE): { gw: number; gh: number } {
  const scale = Math.min(1, longSide / Math.max(width, height))
  return { gw: Math.max(2, Math.round(width * scale)), gh: Math.max(2, Math.round(height * scale)) }
}

/** Mean over a (2r+1)² window, clamped at the borders, via an integral image. */
function boxMean(src: Float64Array, w: number, h: number, r: number): Float64Array {
  const integral = new Float64Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      row += src[y * w + x]
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row
    }
  }
  const out = new Float64Array(w * h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1)
      const sum = integral[y1 * (w + 1) + x1] - integral[y0 * (w + 1) + x1] - integral[y1 * (w + 1) + x0] + integral[y0 * (w + 1) + x0]
      out[y * w + x] = sum / ((y1 - y0) * (x1 - x0))
    }
  }
  return out
}

export interface LightFit {
  /** Per grid cell and channel: how much the relit image brightens the original, in linear light. */
  gain: Float32Array
  gw: number
  gh: number
}

/**
 * The relit image's light relative to the original, per channel, on a gw×gh grid. Both inputs
 * are RGBA area-averaged downscales of the same size.
 */
export function fitLight(original: Uint8ClampedArray, relit: Uint8ClampedArray, gw: number, gh: number, radius = RADIUS): LightFit {
  const n = gw * gh
  if (original.length !== n * 4 || relit.length !== n * 4) throw new Error('Light grids must match')
  const gain = new Float32Array(n * 3)
  const I = new Float64Array(n), P = new Float64Array(n)
  const ratios = [new Float64Array(n), new Float64Array(n), new Float64Array(n)]
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) { I[i] = SRGB_TO_LINEAR[original[i * 4 + c]]; P[i] = SRGB_TO_LINEAR[relit[i * 4 + c]] }
    const mI = boxMean(I, gw, gh, radius), mP = boxMean(P, gw, gh, radius)
    for (let i = 0; i < n; i++) ratios[c][i] = (mP[i] + EPS) / (mI[i] + EPS)
  }
  // Cap all three channels together, so a capped light keeps its colour (warm stays warm).
  for (let i = 0; i < n; i++) {
    const hi = Math.max(ratios[0][i], ratios[1][i], ratios[2][i]), lo = Math.min(ratios[0][i], ratios[1][i], ratios[2][i])
    let k = 1
    if (hi > MAX_LIGHT_GAIN) k = MAX_LIGHT_GAIN / hi
    else if (lo < 1 / MAX_LIGHT_GAIN) k = 1 / (MAX_LIGHT_GAIN * lo)
    for (let c = 0; c < 3; c++) ratios[c][i] = Math.min(MAX_LIGHT_GAIN, Math.max(1 / (MAX_LIGHT_GAIN * MAX_LIGHT_GAIN), ratios[c][i] * k))
  }
  for (let c = 0; c < 3; c++) {
    const smooth = boxMean(ratios[c], gw, gh, radius)
    for (let i = 0; i < n; i++) gain[i * 3 + c] = smooth[i]
  }
  return { gain, gw, gh }
}

/**
 * Light full-resolution RGBA rows in place. `rowStart` is the first row of `pixels` within the
 * whole `width`×`height` image, so a large photo can be done in strips.
 */
export function applyLight(pixels: Uint8ClampedArray, width: number, height: number, rowStart: number, fit: LightFit): void {
  const { gain, gw, gh } = fit
  const rows = pixels.length / (width * 4)
  const sx = gw / width, sy = gh / height
  for (let row = 0; row < rows; row++) {
    const gy = Math.min(gh - 1, Math.max(0, (rowStart + row + 0.5) * sy - 0.5))
    const y0 = Math.floor(gy), y1 = Math.min(gh - 1, y0 + 1), fy = gy - y0
    let p = row * width * 4
    for (let x = 0; x < width; x++, p += 4) {
      const gx = Math.min(gw - 1, Math.max(0, (x + 0.5) * sx - 0.5))
      const x0 = Math.floor(gx), x1 = Math.min(gw - 1, x0 + 1), fx = gx - x0
      const a = (y0 * gw + x0) * 3, b = (y0 * gw + x1) * 3, c = (y1 * gw + x0) * 3, d = (y1 * gw + x1) * 3
      const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy
      for (let ch = 0; ch < 3; ch++) {
        const k = gain[a + ch] * wa + gain[b + ch] * wb + gain[c + ch] * wc + gain[d + ch] * wd
        const v = shoulder(Math.max(0, SRGB_TO_LINEAR[pixels[p + ch]] * k))
        pixels[p + ch] = LINEAR_TO_SRGB[Math.round(Math.min(1, v) * LINEAR_STEPS)]
      }
    }
  }
}

function drawDownscaled(source: CanvasImageSource, sw: number, sh: number, gw: number, gh: number): Uint8ClampedArray {
  // Halve step by step so the small grid is a true area average, not a few sampled pixels.
  let current: CanvasImageSource = source
  let cw = sw, ch = sh
  while (cw / 2 >= gw * 2 && ch / 2 >= gh * 2) {
    const next = document.createElement('canvas')
    next.width = Math.round(cw / 2); next.height = Math.round(ch / 2)
    const ctx = next.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(current, 0, 0, cw, ch, 0, 0, next.width, next.height)
    current = next; cw = next.width; ch = next.height
  }
  const out = document.createElement('canvas')
  out.width = gw; out.height = gh
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(current, 0, 0, cw, ch, 0, 0, gw, gh)
  return ctx.getImageData(0, 0, gw, gh).data
}

const STRIP_ROWS = 256

/**
 * The original at `width`×`height` lit by `relit`'s light. Works in strips and yields between
 * them so a large photo doesn't freeze the editor.
 */
export async function transferLight(
  original: CanvasImageSource, originalWidth: number, originalHeight: number,
  relit: CanvasImageSource, relitWidth: number, relitHeight: number,
  width: number, height: number
): Promise<HTMLCanvasElement> {
  const { gw, gh } = gridSize(width, height)
  const fit = fitLight(
    drawDownscaled(original, originalWidth, originalHeight, gw, gh),
    drawDownscaled(relit, relitWidth, relitHeight, gw, gh),
    gw, gh
  )
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas 2D unavailable')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(original, 0, 0, originalWidth, originalHeight, 0, 0, width, height)
  for (let y = 0; y < height; y += STRIP_ROWS) {
    const rows = Math.min(STRIP_ROWS, height - y)
    const strip = ctx.getImageData(0, y, width, rows)
    applyLight(strip.data, width, height, y, fit)
    ctx.putImageData(strip, 0, y)
    if (y + STRIP_ROWS < height) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return canvas
}
