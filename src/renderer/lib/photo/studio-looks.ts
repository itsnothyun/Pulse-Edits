import { clamp, smoothstep } from './types'
import {
  contrast,
  each,
  fade,
  gamma,
  saturate,
  selectiveColor,
  shoulder,
  splitTone,
  whiteBalance,
  type LookTransform
} from './looks'

/**
 * Stills "studio" looks: three flash grades and two film grades, designed from
 * scratch for this editor and tuned by eye on our own sample photos.
 *
 * They are colour grades only. The flash relight, skin smoothing and tone
 * sliders of each preset (see presets.ts) run on top, and skin protection keeps
 * faces natural, so these curves stay gentle around skin tones.
 */
export const STUDIO_LOOK_TRANSFORMS: Record<string, LookTransform> = {
  // Bare Bulb: a clean, neutral on-camera flash. Firm blacks, a little extra
  // midtone snap, and a long highlight shoulder so lit skin never clips flat.
  'bare-bulb': (r, g, b) => {
    let c = each([r, g, b], (v) => shoulder(contrast(v, 0.16, 0.44), 0.74, 0.55))
    c = whiteBalance(...c, -0.025)
    c = splitTone(...c, [-0.008, 0.0, 0.012], [0.004, 0.004, 0.0])
    return saturate(...c, 1.03)
  },

  // Dusk Fill: flash fired at blue hour. The ambient falls cool and slightly
  // lifted, while warm subject tones are left where the flash put them.
  'dusk-fill': (r, g, b) => {
    let c = whiteBalance(r, g, b, -0.06)
    c = each(c, (v) => contrast(v, 0.17, 0.5))
    c = fade(...c, 0.03, 0.012, [-0.008, 0.004, 0.022])
    c = splitTone(...c, [-0.022, 0.006, 0.034], [0.012, 0.006, -0.006])
    c = selectiveColor(...c, [
      { hue: 25, width: 30, shift: -2, sat: 1.1, light: 0.02 },
      { hue: 215, width: 50, shift: -6, sat: 1.12 },
      { hue: 120, width: 55, shift: 14, sat: 0.78 }
    ])
    return saturate(...c, 0.94)
  },

  // Petal Light: soft-skin flash. Brighter, gentler midtones, highlights that
  // glow instead of glare, and skin nudged a touch pinker and lighter.
  'petal-light': (r, g, b) => {
    let c = each([r, g, b], (v) => shoulder(contrast(gamma(v, 1.12), -0.1, 0.5), 0.6, 0.6))
    c = whiteBalance(...c, 0.04, 0.05)
    c = selectiveColor(...c, [
      { hue: 24, width: 26, shift: -5, sat: 0.94, light: 0.035 },
      { hue: 345, width: 30, sat: 1.08 },
      { hue: 120, width: 55, shift: 8, sat: 0.82 }
    ])
    c = splitTone(...c, [0.006, 0.0, 0.01], [0.016, 0.008, 0.004])
    return saturate(...c, 0.92)
  },

  // Darkroom: black and white printed on a warm fibre paper. A green-leaning
  // mix keeps skin luminous, the toe is lifted a hair like a real print.
  darkroom: (r, g, b) => {
    const y = clamp(0.4 * r + 0.48 * g + 0.12 * b, 0, 1)
    const v = shoulder(contrast(y, 0.28, 0.47), 0.82, 0.5)
    const [m] = fade(v, v, v, 0.022, 0.012)
    const warm = smoothstep(0.35, 1, m)
    const cool = 1 - smoothstep(0, 0.35, m)
    return [clamp(m + 0.014 * warm, 0, 1), clamp(m + 0.004 * warm, 0, 1), clamp(m - 0.012 * warm + 0.008 * cool, 0, 1)]
  },

  // Expired Roll: a film stock left in a glovebox. Plum-tinted milky blacks,
  // creamy yellow whites, greens drifted toward teal, everything a bit tired.
  'expired-roll': (r, g, b) => {
    let c = whiteBalance(r, g, b, 0.05, 0.04)
    c = each(c, (v) => contrast(v, 0.22, 0.48))
    c = selectiveColor(...c, [
      { hue: 115, width: 60, shift: 22, sat: 0.72 },
      { hue: 210, width: 50, shift: 10, sat: 0.85 },
      { hue: 5, width: 25, sat: 1.06 }
    ])
    c = fade(...c, 0.09, 0.05, [0.016, -0.008, 0.026])
    c = splitTone(...c, [0.006, -0.006, 0.016], [0.028, 0.024, -0.045])
    return saturate(...c, 0.84)
  }
}

/** Preset/LUT ids that earlier builds stored in saved edits, mapped to the look that now fills that slot. */
export const LEGACY_LOOK_IDS: Record<string, string> = {
  'extracted-flash': 'bare-bulb',
  'extracted-shadow': 'dusk-fill',
  'extracted-highlight': 'petal-light',
  'extracted-mono': 'darkroom',
  'extracted-invert': 'expired-roll'
}
