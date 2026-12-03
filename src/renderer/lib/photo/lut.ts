import { clamp, lerp, smoothstep, type Lut3DData } from './types'
import { rgbLuma } from './color-science'
import { LOOK_TRANSFORMS } from './looks'
import { SPOTLIGHT_TRANSFORMS } from './spotlight-looks'
import { LEGACY_LOOK_IDS, STUDIO_LOOK_TRANSFORMS } from './studio-looks'

/** Choose a compact 2D tile grid (cols x rows) for any 3D LUT cube size N. */
export function lutGridLayout(size: number): { cols: number; rows: number; width: number; height: number } {
  const cols = Math.ceil(Math.sqrt(size))
  const rows = Math.ceil(size / cols)
  return { cols, rows, width: cols * size, height: rows * size }
}

/**
 * Create a 2D-tiled 3D LUT from a procedural color transform function.
 * Defaults to size=32 (32,768 entries packed into 256x128 RGBA8, ~1.5ms generation).
 */
export function buildProceduralLut(
  title: string,
  transform: (r: number, g: number, b: number) => [number, number, number],
  size = 32
): Lut3DData {
  const { cols, rows, width, height } = lutGridLayout(size)
  const data = new Uint8Array(width * height * 4)
  // Fill unused pad tiles with neutral identity alpha
  for (let i = 3; i < data.length; i += 4) data[i] = 255

  const inv = 1 / (size - 1)
  for (let bi = 0; bi < size; bi++) {
    const tileCol = bi % cols
    const tileRow = Math.floor(bi / cols)
    const b = bi * inv
    for (let gi = 0; gi < size; gi++) {
      const g = gi * inv
      const y = tileRow * size + gi
      for (let ri = 0; ri < size; ri++) {
        const r = ri * inv
        const x = tileCol * size + ri
        const [or, og, ob] = transform(r, g, b)
        const idx = (y * width + x) * 4
        data[idx] = Math.round(clamp(or, 0, 1) * 255)
        data[idx + 1] = Math.round(clamp(og, 0, 1) * 255)
        data[idx + 2] = Math.round(clamp(ob, 0, 1) * 255)
        data[idx + 3] = 255
      }
    }
  }

  return { title, size, cols, rows, width, height, data }
}

/**
 * Sample a 2D-tiled 3D LUT with true trilinear interpolation and half-texel offset semantics.
 * Mirrors the GPU fragment shader exactly so CPU unit tests verify interpolation precision.
 */
export function sample3DLut(lut: Lut3DData, r: number, g: number, b: number): [number, number, number] {
  const { size, cols, width, data } = lut
  const maxIdx = size - 1
  const rf = clamp(r, 0, 1) * maxIdx
  const gf = clamp(g, 0, 1) * maxIdx
  const bf = clamp(b, 0, 1) * maxIdx

  const r0 = Math.floor(rf)
  const g0 = Math.floor(gf)
  const b0 = Math.floor(bf)
  const r1 = Math.min(r0 + 1, maxIdx)
  const g1 = Math.min(g0 + 1, maxIdx)
  const b1 = Math.min(b0 + 1, maxIdx)

  const dr = rf - r0
  const dg = gf - g0
  const db = bf - b0

  const fetch = (ri: number, gi: number, bi: number): [number, number, number] => {
    const tileCol = bi % cols
    const tileRow = Math.floor(bi / cols)
    const x = tileCol * size + ri
    const y = tileRow * size + gi
    const idx = (y * width + x) * 4
    return [data[idx] / 255, data[idx + 1] / 255, data[idx + 2] / 255]
  }

  const c000 = fetch(r0, g0, b0)
  const c100 = fetch(r1, g0, b0)
  const c010 = fetch(r0, g1, b0)
  const c110 = fetch(r1, g1, b0)
  const c001 = fetch(r0, g0, b1)
  const c101 = fetch(r1, g0, b1)
  const c011 = fetch(r0, g1, b1)
  const c111 = fetch(r1, g1, b1)

  const out: [number, number, number] = [0, 0, 0]
  for (let ch = 0; ch < 3; ch++) {
    const c00 = lerp(c000[ch], c100[ch], dr)
    const c10 = lerp(c010[ch], c110[ch], dr)
    const c01 = lerp(c001[ch], c101[ch], dr)
    const c11 = lerp(c011[ch], c111[ch], dr)
    const c0 = lerp(c00, c10, dg)
    const c1 = lerp(c01, c11, dg)
    out[ch] = lerp(c0, c1, db)
  }
  return out
}

/**
 * Parse an industry-standard Adobe/Resolve `.cube` 3D LUT file into a GPU-ready 2D tiled texture.
 * Supports TITLE, LUT_3D_SIZE (2..65), DOMAIN_MIN, DOMAIN_MAX, and comment lines.
 */
export function parseCubeLut(sourceText: string, fallbackTitle = 'Custom LUT'): Lut3DData {
  const lines = sourceText.split(/\r?\n/)
  let title = fallbackTitle
  let size = 0
  let domainMin: [number, number, number] = [0, 0, 0]
  let domainMax: [number, number, number] = [1, 1, 1]
  const triplets: number[] = []

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    if (line.startsWith('TITLE')) {
      const match = line.match(/^TITLE\s+"?([^"]+)"?$/i)
      if (match?.[1]) title = match[1].trim()
      continue
    }
    if (line.startsWith('LUT_3D_SIZE')) {
      const parsed = Number.parseInt(line.split(/\s+/)[1] ?? '', 10)
      if (!Number.isInteger(parsed) || parsed < 2 || parsed > 65) {
        throw new Error(`Unsupported LUT_3D_SIZE "${line}". Expected an integer between 2 and 65.`)
      }
      size = parsed
      continue
    }
    if (line.startsWith('LUT_1D_SIZE')) {
      throw new Error('1D .cube LUT files are not supported yet. Please import a 3D .cube LUT.')
    }
    if (line.startsWith('DOMAIN_MIN')) {
      const parts = line.split(/\s+/).slice(1).map(Number)
      if (parts.length === 3 && parts.every(Number.isFinite)) {
        domainMin = [parts[0], parts[1], parts[2]]
      }
      continue
    }
    if (line.startsWith('DOMAIN_MAX')) {
      const parts = line.split(/\s+/).slice(1).map(Number)
      if (parts.length === 3 && parts.every(Number.isFinite)) {
        domainMax = [parts[0], parts[1], parts[2]]
      }
      continue
    }

    const parts = line.split(/\s+/)
    if (parts.length >= 3) {
      const r = Number(parts[0])
      const g = Number(parts[1])
      const b = Number(parts[2])
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        triplets.push(r, g, b)
      }
    }
  }

  if (size < 2) {
    throw new Error('Missing LUT_3D_SIZE header in .cube file.')
  }
  const expectedEntries = size * size * size
  if (triplets.length < expectedEntries * 3) {
    throw new Error(`Incomplete .cube LUT: expected ${expectedEntries} RGB entries for size ${size}³, found ${Math.floor(triplets.length / 3)}.`)
  }

  const { cols, rows, width, height } = lutGridLayout(size)
  const data = new Uint8Array(width * height * 4)
  for (let i = 3; i < data.length; i += 4) data[i] = 255

  const spanR = Math.max(1e-6, domainMax[0] - domainMin[0])
  const spanG = Math.max(1e-6, domainMax[1] - domainMin[1])
  const spanB = Math.max(1e-6, domainMax[2] - domainMin[2])

  // Standard .cube ordering: Red changes fastest, then Green, then Blue
  let cursor = 0
  for (let bi = 0; bi < size; bi++) {
    const tileCol = bi % cols
    const tileRow = Math.floor(bi / cols)
    for (let gi = 0; gi < size; gi++) {
      const y = tileRow * size + gi
      for (let ri = 0; ri < size; ri++) {
        const x = tileCol * size + ri
        const or = clamp((triplets[cursor++] - domainMin[0]) / spanR, 0, 1)
        const og = clamp((triplets[cursor++] - domainMin[1]) / spanG, 0, 1)
        const ob = clamp((triplets[cursor++] - domainMin[2]) / spanB, 0, 1)
        const idx = (y * width + x) * 4
        data[idx] = Math.round(or * 255)
        data[idx + 1] = Math.round(og * 255)
        data[idx + 2] = Math.round(ob * 255)
        data[idx + 3] = 255
      }
    }
  }

  return { title, size, cols, rows, width, height, data }
}

// ─── Color grading helpers for procedural 3D LUTs ───────────────────────────

function sCurve(v: number, strength: number, pivot = 0.5): number {
  const x = clamp(v, 0, 1)
  if (Math.abs(strength) < 1e-4) return x
  const s = x < pivot
    ? pivot * Math.pow(x / Math.max(1e-4, pivot), 1 + strength)
    : 1 - (1 - pivot) * Math.pow((1 - x) / Math.max(1e-4, 1 - pivot), 1 + strength)
  return clamp(s, 0, 1)
}

function adjustSaturation(r: number, g: number, b: number, factor: number): [number, number, number] {
  const y = rgbLuma(r, g, b)
  return [
    clamp(lerp(y, r, factor), 0, 1),
    clamp(lerp(y, g, factor), 0, 1),
    clamp(lerp(y, b, factor), 0, 1)
  ]
}

function splitTone(
  r: number,
  g: number,
  b: number,
  shadowTint: [number, number, number],
  highlightTint: [number, number, number],
  shadowStrength: number,
  highlightStrength: number
): [number, number, number] {
  const y = rgbLuma(r, g, b)
  const sw = (1 - smoothstep(0.08, 0.58, y)) * shadowStrength
  const hw = smoothstep(0.42, 0.92, y) * highlightStrength
  return [
    clamp(r + sw * shadowTint[0] + hw * highlightTint[0], 0, 1),
    clamp(g + sw * shadowTint[1] + hw * highlightTint[1], 0, 1),
    clamp(b + sw * shadowTint[2] + hw * highlightTint[2], 0, 1)
  ]
}

function liftGammaGain(
  r: number,
  g: number,
  b: number,
  lift: [number, number, number],
  gamma: [number, number, number],
  gain: [number, number, number]
): [number, number, number] {
  const apply = (v: number, l: number, gm: number, gn: number): number => {
    const lifted = clamp(v * (1 - l) + l, 0, 1)
    const gained = clamp(lifted * gn, 0, 1)
    return clamp(Math.pow(Math.max(1e-5, gained), 1 / Math.max(0.1, gm)), 0, 1)
  }
  return [
    apply(r, lift[0], gamma[0], gain[0]),
    apply(g, lift[1], gamma[1], gain[1]),
    apply(b, lift[2], gamma[2], gain[2])
  ]
}

/** Procedural color transforms for every built-in Stills preset (ids are stable; names live in presets). */
export const BUILTIN_LUT_TRANSFORMS: Record<string, (r: number, g: number, b: number) => [number, number, number]> = {
  none: (r, g, b) => [r, g, b],
  ...LOOK_TRANSFORMS,
  ...SPOTLIGHT_TRANSFORMS,
  ...STUDIO_LOOK_TRANSFORMS,

  // Balanced studio AI Flash LUT: crisp shadow anchor, clean luminous upper midtones
  'ai-flash': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [-0.015, -0.014, -0.010], [1.04, 1.035, 1.05], [1.03, 1.025, 1.035])
    cr = sCurve(cr, 0.12, 0.46)
    cg = sCurve(cg, 0.12, 0.46)
    cb = sCurve(cb, 0.10, 0.46)
    return adjustSaturation(cr, cg, cb, 1.03)
  },

  // Flash Pro: studio-grade crisp contrast, cool-neutral specular sheen, sculpted depth
  'flash-pro': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [-0.025, -0.024, -0.018], [1.05, 1.04, 1.06], [1.04, 1.035, 1.05])
    cr = sCurve(cr, 0.22, 0.48)
    cg = sCurve(cg, 0.22, 0.48)
    cb = sCurve(cb, 0.20, 0.48)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [-0.01, 0.0, 0.025], [0.012, 0.012, 0.024], 0.35, 0.35)
    return adjustSaturation(cr, cg, cb, 1.04)
  },

  // Clear Light: removes yellow/green cast, clean cool-porcelain skin clarity
  'cool-white-flash': (r, g, b) => {
    const yellow = Math.max(0, 0.5 * (r + g) - b)
    let cr = clamp(r + 0.02 * yellow, 0, 1)
    let cg = clamp(g - 0.11 * yellow, 0, 1)
    let cb = clamp(b + 0.22 * yellow, 0, 1)
    ;[cr, cg, cb] = liftGammaGain(cr, cg, cb, [-0.012, -0.010, 0.008], [1.07, 1.06, 1.11], [1.035, 1.03, 1.065])
    cr = sCurve(cr, 0.14, 0.44)
    cg = sCurve(cg, 0.14, 0.44)
    cb = sCurve(cb, 0.11, 0.44)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [-0.015, 0.004, 0.038], [0.024, 0.010, 0.036], 0.48, 0.45)
    return adjustSaturation(cr, cg, cb, 0.94)
  },

  // Pocket Flash: translucent rosy warmth, nostalgic Y2K compact-camera direct flash
  'canon-flash': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [-0.010, -0.012, -0.004], [1.07, 1.035, 1.02], [1.05, 1.02, 1.00])
    cr = sCurve(cr, 0.16, 0.47)
    cg = sCurve(cg, 0.15, 0.47)
    cb = sCurve(cb, 0.13, 0.47)
    // Gentle rosy midtone blood-tone glow + creamy highlights
    const y = rgbLuma(cr, cg, cb)
    const mid = smoothstep(0.18, 0.48, y) * (1 - smoothstep(0.75, 0.97, y))
    cr = clamp(cr + mid * 0.032, 0, 1)
    cg = clamp(cg - mid * 0.008, 0, 1)
    cb = clamp(cb + mid * 0.012, 0, 1)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [0.010, -0.005, 0.018], [0.032, 0.014, -0.008], 0.35, 0.45)
    return adjustSaturation(cr, cg, cb, 1.08)
  },

  // Street Flash: high-contrast street flash, deep blacks, crisp positive-film bite
  'ricoh-flash': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [-0.045, -0.042, -0.036], [0.98, 0.99, 1.02], [1.06, 1.055, 1.065])
    cr = sCurve(cr, 0.38, 0.50)
    cg = sCurve(cg, 0.38, 0.50)
    cb = sCurve(cb, 0.34, 0.50)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [-0.022, -0.008, 0.026], [0.022, 0.020, 0.016], 0.55, 0.35)
    return adjustSaturation(cr, cg, cb, 0.96)
  },

  // Night Fill: smooth low-light lift that keeps nocturnal shadows grounded
  'night-fill': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [0.010, 0.010, 0.014], [1.10, 1.09, 1.08], [1.01, 1.01, 1.02])
    cr = sCurve(cr, 0.08, 0.44)
    cg = sCurve(cg, 0.08, 0.44)
    cb = sCurve(cb, 0.08, 0.44)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [0.008, 0.002, 0.016], [0.018, 0.012, 0.004], 0.32, 0.25)
    return adjustSaturation(cr, cg, cb, 1.02)
  },

  // Editorial: Untouched Clean — subtle optical clarity & cast neutrality
  'untouched-clean': (r, g, b) => {
    const yellow = Math.max(0, 0.5 * (r + g) - b)
    let cr = clamp(r, 0, 1)
    let cg = clamp(g - 0.035 * yellow, 0, 1)
    let cb = clamp(b + 0.06 * yellow, 0, 1)
    cr = sCurve(cr, 0.07, 0.48)
    cg = sCurve(cg, 0.07, 0.48)
    cb = sCurve(cb, 0.07, 0.48)
    return adjustSaturation(cr, cg, cb, 1.02)
  },

  // Editorial: Porcelain Dew — translucent pastel luminance, dewy cool highlights
  'porcelain-dew': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [0.014, 0.016, 0.026], [1.08, 1.07, 1.10], [1.02, 1.02, 1.04])
    cr = sCurve(cr, 0.06, 0.46)
    cg = sCurve(cg, 0.06, 0.46)
    cb = sCurve(cb, 0.05, 0.46)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [-0.008, 0.008, 0.032], [0.025, 0.014, 0.026], 0.45, 0.45)
    return adjustSaturation(cr, cg, cb, 0.90)
  },

  // Editorial: Soft Studio — velvety shadow roll-off, refined magazine neutral key
  'soft-studio': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [0.020, 0.019, 0.018], [1.03, 1.02, 1.01], [0.99, 0.99, 0.985])
    cr = sCurve(cr, 0.12, 0.50)
    cg = sCurve(cg, 0.12, 0.50)
    cb = sCurve(cb, 0.11, 0.50)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [0.010, 0.006, 0.002], [0.016, 0.012, 0.006], 0.30, 0.25)
    return adjustSaturation(cr, cg, cb, 0.95)
  },

  // Editorial: Warm Night — rich golden tungsten ambiance with clean midtones
  'warm-night': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [-0.012, -0.015, -0.022], [1.06, 1.02, 0.95], [1.05, 1.01, 0.94])
    cr = sCurve(cr, 0.18, 0.48)
    cg = sCurve(cg, 0.18, 0.48)
    cb = sCurve(cb, 0.16, 0.48)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [0.024, 0.008, -0.018], [0.042, 0.024, -0.016], 0.45, 0.50)
    return adjustSaturation(cr, cg, cb, 1.07)
  },

  // Editorial: CCD 2004 — early digital compact camera cyan shadows + crisp warm highs
  'ccd-2004': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [-0.018, 0.006, 0.024], [1.04, 1.05, 1.07], [1.05, 1.02, 0.99])
    cr = sCurve(cr, 0.22, 0.49)
    cg = sCurve(cg, 0.20, 0.49)
    cb = sCurve(cb, 0.18, 0.49)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [-0.026, 0.014, 0.042], [0.036, 0.018, -0.012], 0.55, 0.45)
    return adjustSaturation(cr, cg, cb, 1.12)
  },

  // Editorial: Film Glow — soft olive-teal shadow depth + warm creamy highlight bloom
  'film-glow': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [0.018, 0.024, 0.020], [1.03, 1.02, 0.98], [1.02, 1.00, 0.95])
    cr = sCurve(cr, 0.15, 0.52)
    cg = sCurve(cg, 0.15, 0.52)
    cb = sCurve(cb, 0.12, 0.52)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [-0.016, 0.014, 0.008], [0.038, 0.022, -0.014], 0.50, 0.48)
    return adjustSaturation(cr, cg, cb, 0.96)
  },

  // Editorial: Cinema Cool — editorial slate-teal shadows paired with protected natural skin
  'cinema-cool': (r, g, b) => {
    let [cr, cg, cb] = liftGammaGain(r, g, b, [-0.022, -0.006, 0.016], [0.99, 1.01, 1.04], [1.03, 1.02, 1.02])
    cr = sCurve(cr, 0.24, 0.50)
    cg = sCurve(cg, 0.24, 0.50)
    cb = sCurve(cb, 0.22, 0.50)
    ;[cr, cg, cb] = splitTone(cr, cg, cb, [-0.034, 0.008, 0.040], [0.028, 0.012, -0.008], 0.62, 0.42)
    return adjustSaturation(cr, cg, cb, 0.98)
  }
}

const lutCache = new Map<string, Lut3DData>()

/** Resolve ids saved by earlier builds to the look that now fills their slot. */
export function resolveLutId(lutId: string): string {
  return LEGACY_LOOK_IDS[lutId] ?? lutId
}

export function getBuiltinLut(requestedId: string, size = 32): Lut3DData {
  const lutId = resolveLutId(requestedId)
  const key = `${lutId}:${size}`
  const cached = lutCache.get(key)
  if (cached) return cached
  const fn = BUILTIN_LUT_TRANSFORMS[lutId] ?? BUILTIN_LUT_TRANSFORMS.none
  const built = buildProceduralLut(lutId, fn, size)
  lutCache.set(key, built)
  return built
}
