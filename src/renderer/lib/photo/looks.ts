import { clamp, smoothstep } from './types'
import { rgbLuma } from './color-science'

/**
 * Stills "Looks": colour grades modelled on the filter families popular in
 * mobile photo apps such as Meitu (美图秀秀) — film negative, instant film, Japanese "airy" and magazine
 * styles, cream, hazy, retro summer, cool summer, food, scenery, mono and a
 * traditional-colour palette. Meitu publishes no colour data, so each look is
 * our own grade built from the published descriptions and user recipes
 * (see docs/research/meitu-filter-looks.md); names are our own.
 *
 * Every transform maps display RGB in [0, 1] to [0, 1]; they are baked into
 * 3D LUTs, and the editor's skin protection keeps faces natural on top.
 */

export type Rgb = [number, number, number]
export type LookTransform = (r: number, g: number, b: number) => Rgb

// ─── Building blocks ─────────────────────────────────────────────────────────

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max - min < 1e-6) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  h *= 60
  return [h, s, l]
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  if (s <= 1e-6) return [l, l, l]
  const hue = ((h % 360) + 360) % 360 / 360
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t: number): number => {
    let x = t
    if (x < 0) x += 1
    if (x > 1) x -= 1
    if (x < 1 / 6) return p + (q - p) * 6 * x
    if (x < 1 / 2) return q
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
    return p
  }
  return [f(hue + 1 / 3), f(hue), f(hue - 1 / 3)]
}

/** One band of a selective-colour (HSL) panel, like Meitu's HSL tool. */
export interface HueBand {
  /** Band centre in degrees (0 red, 30 orange, 55 yellow, 120 green, 185 cyan, 220 blue, 300 magenta). */
  hue: number
  /** Half-width in degrees; the weight falls off smoothly to 0 there. */
  width?: number
  /** Hue rotation in degrees for this band. */
  shift?: number
  /** Saturation multiplier. */
  sat?: number
  /** Lightness offset (-1..1). */
  light?: number
}

export function selectiveColor(r: number, g: number, b: number, bands: readonly HueBand[]): Rgb {
  const [h, s, l] = rgbToHsl(r, g, b)
  if (s < 1e-4) return [r, g, b]
  let dh = 0, ds = 0, dl = 0
  for (const band of bands) {
    const width = band.width ?? 40
    const dist = Math.abs(((h - band.hue + 540) % 360) - 180)
    if (dist >= width) continue
    // Cosine falloff; weighted by saturation so near-greys are untouched.
    const w = 0.5 * (1 + Math.cos(Math.PI * dist / width)) * smoothstep(0.02, 0.25, s)
    dh += w * (band.shift ?? 0)
    ds += w * ((band.sat ?? 1) - 1)
    dl += w * (band.light ?? 0)
  }
  if (dh === 0 && ds === 0 && dl === 0) return [r, g, b]
  // Boosts approach full saturation asymptotically (≈ ×m for muted colours) so
  // bright colours never clip into flat, posterised patches.
  const m = 1 + ds
  const sat = m > 1 ? 1 - Math.pow(1 - s, m) : s * Math.max(0, m)
  return hslToRgb(h + dh, clamp(sat, 0, 1), clamp(l + dl * (1 - Math.abs(2 * l - 1)), 0, 1))
}

/** S-curve about a pivot; negative strength flattens. Monotonic for |strength| < 1. */
export function contrast(v: number, strength: number, pivot = 0.5): number {
  const x = clamp(v, 0, 1)
  if (Math.abs(strength) < 1e-4) return x
  if (strength < 0) {
    // Flatten towards the pivot, anchored at pure black/white with a finite slope
    // (a power curve here would be near-vertical at black and amplify noise).
    return clamp(x + strength * (x - pivot) * 4 * x * (1 - x), 0, 1)
  }
  const k = 1 + strength
  const out = x < pivot
    ? pivot * Math.pow(x / pivot, k)
    : 1 - (1 - pivot) * Math.pow((1 - x) / (1 - pivot), k)
  return clamp(out, 0, 1)
}

/** Matte: blacks lift to `black`, whites settle at 1 - `whiteDrop`, tinted. */
export function fade(r: number, g: number, b: number, black: number, whiteDrop = 0, tint: Rgb = [0, 0, 0]): Rgb {
  const map = (v: number, t: number): number => {
    const lo = clamp(black + t, 0, 0.3)
    return lo + v * (1 - lo - whiteDrop)
  }
  return [map(r, tint[0]), map(g, tint[1]), map(b, tint[2])]
}

/** White balance: warm > 0 (amber) / < 0 (blue); tint > 0 magenta / < 0 green. Keeps luminance. */
export function whiteBalance(r: number, g: number, b: number, warm: number, tint = 0): Rgb {
  const y0 = rgbLuma(r, g, b)
  let cr = r * (1 + 0.5 * warm + 0.15 * tint)
  let cg = g * (1 - 0.3 * tint)
  let cb = b * (1 - 0.6 * warm + 0.15 * tint)
  const y1 = rgbLuma(cr, cg, cb)
  if (y1 > 1e-5) { cr *= y0 / y1; cg *= y0 / y1; cb *= y0 / y1 }
  return [clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1)]
}

/** Toward luma by (1 - factor). */
export function saturate(r: number, g: number, b: number, factor: number): Rgb {
  const y = rgbLuma(r, g, b)
  return [clamp(y + (r - y) * factor, 0, 1), clamp(y + (g - y) * factor, 0, 1), clamp(y + (b - y) * factor, 0, 1)]
}

/** Tints shadows and highlights separately (additive, luminance-weighted). */
export function splitTone(r: number, g: number, b: number, shadow: Rgb, highlight: Rgb): Rgb {
  const y = rgbLuma(r, g, b)
  const sw = 1 - smoothstep(0.05, 0.55, y)
  const hw = smoothstep(0.45, 0.95, y)
  return [
    clamp(r + sw * shadow[0] + hw * highlight[0], 0, 1),
    clamp(g + sw * shadow[1] + hw * highlight[1], 0, 1),
    clamp(b + sw * shadow[2] + hw * highlight[2], 0, 1)
  ]
}

/** Soft shoulder above `knee`: highlights compress instead of clipping (Meitu "高光" pull). */
export function shoulder(v: number, knee: number, amount: number): number {
  if (v <= knee) return v
  const t = (v - knee) / (1 - knee)
  return knee + (1 - knee) * (t - amount * t * t * 0.5) / (1 - amount * 0.5)
}

/** Gamma brighten with a linear toe: a pure power curve is near-vertical at black and amplifies shadow noise. */
export const gamma = (v: number, g: number): number => {
  const x = clamp(v, 0, 1), toe = 0.06
  return x < toe ? x * Math.pow(toe, 1 / g) / toe : Math.pow(x, 1 / g)
}
export const each = (c: Rgb, fn: (v: number) => number): Rgb => [fn(c[0]), fn(c[1]), fn(c[2])]

// ─── Looks ───────────────────────────────────────────────────────────────────

export const LOOK_TRANSFORMS: Record<string, LookTransform> = {
  // Film negative (Meitu's most-recommended "classic negative" family): teal
  // shadows, amber highlights, olive greens, deep reds, cyan-leaning blues.
  'look-street-negative': (r, g, b) => {
    let c = selectiveColor(r, g, b, [
      { hue: 120, width: 60, shift: -18, sat: 0.68, light: -0.03 },
      { hue: 55, width: 30, sat: 0.82 },
      { hue: 220, width: 45, shift: -12, sat: 0.85 },
      { hue: 0, width: 25, sat: 1.08, light: -0.03 }
    ])
    c = each(c, (v) => contrast(v, 0.2, 0.46))
    c = splitTone(...c, [-0.025, 0.008, 0.03], [0.03, 0.014, -0.02])
    c = fade(...c, 0.03, 0.02)
    return saturate(...c, 0.9)
  },

  // Instant film ("mini" family): punchy mids, faded milky blacks with a green
  // cast, creamy warm whites; "a bit aged, cinematic".
  'look-instant-fade': (r, g, b) => {
    let c = each([r, g, b], (v) => contrast(v, 0.24, 0.5))
    c = fade(...c, 0.065, 0.045, [-0.01, 0.012, 0.0])
    c = splitTone(...c, [-0.006, 0.014, 0.004], [0.028, 0.022, -0.018])
    c = selectiveColor(...c, [{ hue: 120, width: 55, shift: 10, sat: 0.8 }, { hue: 30, width: 30, sat: 1.06 }])
    return saturate(...c, 0.9)
  },

  // Japanese airy ("日系轻透", the phone-camera look): bright, low contrast,
  // clean cool whites, soft pastel colour, slightly pink skin.
  'look-airy-daylight': (r, g, b) => {
    let c = each([r, g, b], (v) => contrast(gamma(v, 1.13), -0.14, 0.55))
    c = whiteBalance(...c, -0.06, 0.02)
    c = fade(...c, 0.035, 0, [-0.008, 0.004, 0.014])
    c = selectiveColor(...c, [
      { hue: 22, width: 25, shift: -3, sat: 0.92, light: 0.02 },
      { hue: 120, width: 55, shift: 8, sat: 0.8 },
      { hue: 200, width: 40, sat: 0.9, light: 0.03 }
    ])
    return saturate(...c, 0.88)
  },

  // Japanese magazine ("日杂"): faded, desaturated, green-cyan shadows, warm paper whites.
  'look-magazine': (r, g, b) => {
    let c = each([r, g, b], (v) => gamma(v, 1.08))
    c = fade(...c, 0.06, 0.03, [-0.012, 0.018, 0.012])
    c = splitTone(...c, [-0.012, 0.016, 0.012], [0.02, 0.012, -0.012])
    c = selectiveColor(...c, [
      { hue: 120, width: 55, shift: 18, sat: 0.7 },
      { hue: 55, width: 28, sat: 0.7 },
      { hue: 210, width: 45, sat: 0.85 }
    ])
    return saturate(...c, 0.78)
  },

  // Cream ("奶油"): milky ivory lift, soft contrast, peach skin, muted greens.
  'look-cream': (r, g, b) => {
    let c = each([r, g, b], (v) => contrast(v, -0.1, 0.5))
    c = fade(...c, 0.07, 0.02, [0.012, 0.008, -0.004])
    c = splitTone(...c, [0.01, 0.006, 0.0], [0.024, 0.014, -0.02])
    c = selectiveColor(...c, [
      { hue: 25, width: 28, shift: -2, sat: 0.95, light: 0.03 },
      { hue: 120, width: 60, shift: 12, sat: 0.65 },
      { hue: 220, width: 50, sat: 0.8 }
    ])
    return saturate(...c, 0.86)
  },

  // Hazy afternoon (user recipe: brightness -10, contrast -5, saturation -8,
  // soft film light 60%, noise +6): warm haze over lowered contrast.
  'look-hazy-afternoon': (r, g, b) => {
    let c = each([r, g, b], (v) => contrast(v * 0.94, -0.08, 0.5))
    c = whiteBalance(...c, 0.06)
    c = fade(...c, 0.05, 0.03, [0.018, 0.01, -0.004])
    c = each(c, (v) => shoulder(v, 0.7, 0.4))
    return saturate(...c, 0.9)
  },

  // Retro summer film (user recipe: warmth +21, contrast +22, saturation -50,
  // grain +55, sharpen +20): warm, punchy, heavily desaturated orange-teal.
  'look-retro-summer': (r, g, b) => {
    let c = whiteBalance(r, g, b, 0.21)
    c = each(c, (v) => contrast(v, 0.22, 0.48))
    c = selectiveColor(...c, [{ hue: 55, width: 30, shift: -10, sat: 1.1 }, { hue: 200, width: 45, shift: -8, sat: 1.2 }])
    c = saturate(...c, 0.55)
    return fade(...c, 0.03, 0.01, [0.01, 0.004, 0])
  },

  // Soft glow (user recipe: contrast -38, highlights -58, saturation -28,
  // warmth +6, reds/magentas up, film soft-light +45): luminous and gentle.
  'look-soft-glow': (r, g, b) => {
    let c = each([r, g, b], (v) => shoulder(contrast(v, -0.3, 0.5), 0.55, 0.58))
    c = whiteBalance(...c, 0.06)
    c = selectiveColor(...c, [{ hue: 350, width: 35, sat: 1.25 }, { hue: 315, width: 30, sat: 1.2 }])
    return saturate(...c, 0.72)
  },

  // Autumn field ("秋野": warm film for autumn portraits): amber, olive-orange foliage.
  'look-autumn-field': (r, g, b) => {
    let c = whiteBalance(r, g, b, 0.12)
    c = selectiveColor(...c, [
      { hue: 110, width: 60, shift: -28, sat: 0.75 },
      { hue: 35, width: 30, sat: 1.14 },
      { hue: 215, width: 50, sat: 0.75 }
    ])
    c = each(c, (v) => contrast(v, 0.12, 0.48))
    c = splitTone(...c, [0.03, 0.014, -0.004], [0.02, 0.01, -0.02])
    return fade(...c, 0.035, 0.015)
  },

  // Blue summer ("蓝调夏日": fresh cool tones for sea and sky).
  'look-blue-summer': (r, g, b) => {
    let c = whiteBalance(r, g, b, -0.1)
    c = each(c, (v) => contrast(gamma(v, 1.05), 0.08, 0.5))
    c = selectiveColor(...c, [
      { hue: 205, width: 50, shift: -8, sat: 1.2, light: 0.03 },
      { hue: 120, width: 55, shift: 16, sat: 0.9 },
      { hue: 45, width: 35, sat: 0.85 }
    ])
    return fade(...c, 0.02, 0, [-0.006, 0.002, 0.012])
  },

  // Fresh ("清新/元气"): bright, clean whites, lively spring greens and skies.
  'look-fresh': (r, g, b) => {
    let c = each([r, g, b], (v) => contrast(gamma(v, 1.07), 0.06, 0.5))
    c = whiteBalance(...c, -0.03)
    c = selectiveColor(...c, [
      { hue: 115, width: 55, shift: 6, sat: 1.15, light: 0.02 },
      { hue: 205, width: 45, sat: 1.12 },
      { hue: 25, width: 25, sat: 0.97, light: 0.015 }
    ])
    return saturate(...c, 1.05)
  },

  // Food ("美食"): warm, appetising reds/oranges/yellows, more depth.
  'look-tasty': (r, g, b) => {
    let c = whiteBalance(r, g, b, 0.08)
    c = selectiveColor(...c, [
      { hue: 10, width: 30, sat: 1.22, light: 0.01 },
      { hue: 38, width: 28, sat: 1.25, light: 0.02 },
      { hue: 95, width: 40, sat: 1.12 },
      { hue: 220, width: 50, sat: 0.8 }
    ])
    return each(c, (v) => contrast(v, 0.15, 0.47))
  },

  // Scenery ("风景"): deeper skies, vivid foliage, crisp contrast.
  'look-vivid-scenery': (r, g, b) => {
    const c = selectiveColor(r, g, b, [
      { hue: 215, width: 45, sat: 1.25, light: -0.05 },
      { hue: 185, width: 30, sat: 1.15 },
      { hue: 105, width: 55, sat: 1.2 },
      { hue: 40, width: 30, sat: 1.08 }
    ])
    return each(c, (v) => contrast(v, 0.18, 0.48))
  },

  // Noir (black & white with a red-filter mix: darker skies, lighter skin).
  'look-noir': (r, g, b) => {
    const y = clamp(0.55 * r + 0.38 * g + 0.07 * b, 0, 1)
    const v = contrast(y, 0.32, 0.46)
    const [cr, cg, cb] = fade(v, v, v, 0.02, 0.01)
    return [cr, cg, cb + 0.004 * (1 - cb)]
  },

  // Vermilion & ink (the "traditional colours" family): muted ink-jade world,
  // vermilion reds kept alive, warm rice-paper highlights.
  'look-vermilion-ink': (r, g, b) => {
    let c = selectiveColor(r, g, b, [
      { hue: 6, width: 22, shift: 2, sat: 1.15 },
      { hue: 30, width: 20, sat: 0.8 },
      { hue: 120, width: 70, shift: 25, sat: 0.45 },
      { hue: 220, width: 60, shift: -15, sat: 0.4 }
    ])
    c = splitTone(...c, [-0.004, 0.008, 0.01], [0.03, 0.022, 0.0])
    c = each(c, (v) => contrast(v, 0.1, 0.5))
    return fade(...c, 0.035, 0.02)
  },
  // ─── Second wave: more of the popular families ───────────────────────────

  // Peach (蜜桃): rosy-peach highlights, soft contrast, pastel greens.
  'look-peach': (r, g, b) => {
    let c = each([r, g, b], (v) => contrast(v, -0.08, 0.5))
    c = whiteBalance(...c, 0.05, 0.06)
    c = splitTone(...c, [0.008, 0.0, 0.006], [0.03, 0.01, 0.012])
    c = selectiveColor(...c, [
      { hue: 18, width: 30, sat: 1.05, light: 0.02 },
      { hue: 115, width: 55, shift: 10, sat: 0.72 },
      { hue: 215, width: 50, sat: 0.8 }
    ])
    c = fade(...c, 0.04, 0.01, [0.006, 0.0, 0.004])
    return saturate(...c, 0.92)
  },

  // Matcha: muted olive-to-matcha greens, cream highlights, soft and quiet.
  'look-matcha': (r, g, b) => {
    let c = selectiveColor(r, g, b, [
      { hue: 110, width: 55, shift: -6, sat: 0.8, light: 0.03 },
      { hue: 55, width: 30, shift: 8, sat: 0.85 },
      { hue: 215, width: 55, sat: 0.65 },
      { hue: 0, width: 25, sat: 0.85 }
    ])
    c = splitTone(...c, [-0.004, 0.012, 0.0], [0.02, 0.018, -0.012])
    c = each(c, (v) => contrast(v, -0.05, 0.5))
    c = fade(...c, 0.05, 0.02, [0.0, 0.01, -0.004])
    return saturate(...c, 0.85)
  },

  // Golden hour: amber sun, warm brown shadows, teal-leaning skies, gentle highlights.
  'look-golden-hour': (r, g, b) => {
    let c = whiteBalance(r, g, b, 0.18)
    c = splitTone(...c, [0.02, 0.008, -0.01], [0.04, 0.02, -0.03])
    c = selectiveColor(...c, [{ hue: 32, width: 30, sat: 1.12 }, { hue: 210, width: 45, shift: -10, sat: 0.8 }])
    return each(c, (v) => shoulder(contrast(v, 0.1, 0.48), 0.75, 0.35))
  },

  // Pastel (马卡龙): bright, soft, every colour lightened towards candy tones.
  'look-pastel': (r, g, b) => {
    let c = each([r, g, b], (v) => contrast(gamma(v, 1.1), -0.2, 0.55))
    c = selectiveColor(...c, [
      { hue: 0, width: 40, sat: 0.85, light: 0.04 },
      { hue: 120, width: 60, shift: 12, sat: 0.7, light: 0.05 },
      { hue: 210, width: 60, shift: -6, sat: 0.8, light: 0.05 },
      { hue: 300, width: 40, sat: 0.9, light: 0.04 }
    ])
    c = fade(...c, 0.07, 0.0, [0.006, 0.0, 0.01])
    return saturate(...c, 0.78)
  },

  // Neon city (夜景): teal shadows, magenta highlights, electric blues; skin kept by protection.
  'look-neon-city': (r, g, b) => {
    let c = whiteBalance(r, g, b, -0.08)
    c = splitTone(...c, [-0.03, 0.01, 0.04], [0.03, -0.01, 0.03])
    c = selectiveColor(...c, [
      { hue: 215, width: 45, shift: -15, sat: 1.2 },
      { hue: 300, width: 35, sat: 1.3 },
      { hue: 0, width: 20, sat: 1.1 }
    ])
    return each(c, (v) => contrast(v, 0.2, 0.45))
  },

  // Sepia (复古棕): warm brown monochrome with cream paper highlights.
  'look-sepia': (r, g, b) => {
    const y = contrast(clamp(0.3 * r + 0.59 * g + 0.11 * b, 0, 1), 0.12, 0.48)
    const c: Rgb = [clamp(y * 1.07 + 0.02, 0, 1), clamp(y * 0.97 + 0.01, 0, 1), clamp(y * 0.82 + 0.01, 0, 1)]
    return fade(...c, 0.04, 0.02, [0.008, 0.004, 0.0])
  },

  // Sakura (樱花): pink blossom highlights, minty greens, bright and fresh.
  'look-sakura': (r, g, b) => {
    let c = each([r, g, b], (v) => gamma(v, 1.06))
    c = splitTone(...c, [-0.004, 0.004, 0.012], [0.026, 0.0, 0.016])
    c = selectiveColor(...c, [
      { hue: 340, width: 35, sat: 1.15, light: 0.02 },
      { hue: 120, width: 55, shift: 20, sat: 0.7 },
      { hue: 50, width: 30, sat: 0.8 }
    ])
    return fade(...c, 0.03, 0.0)
  },

  // Winter clear: cool, bright and crisp; clean whites, clear blues, quiet warm tones.
  'look-winter-clear': (r, g, b) => {
    let c = whiteBalance(r, g, b, -0.12)
    c = each(c, (v) => contrast(gamma(v, 1.08), 0.06, 0.52))
    c = selectiveColor(...c, [
      { hue: 210, width: 45, sat: 1.1, light: 0.03 },
      { hue: 115, width: 55, sat: 0.7 },
      { hue: 30, width: 30, sat: 0.9 }
    ])
    return saturate(...c, 0.92)
  }
}
