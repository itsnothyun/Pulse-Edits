import { contrast, each, fade, gamma, saturate, selectiveColor, shoulder, splitTone, whiteBalance, type LookTransform } from './looks'

/**
 * Colour grades for the second set of Spotlight (flash) presets, modelled on the
 * flash-filter category popular in mobile photo apps (an airy CCD-style flash,
 * a blue-toned flash, a warm party flash, daylight fill, neon night and a
 * disposable camera). Our own grades and names; the relight itself comes from
 * each preset's Spotlight settings, these only colour it.
 */
export const SPOTLIGHT_TRANSFORMS: Record<string, LookTransform> = {
  // Airy flash: the subject pops and the background turns clear and airy rather
  // than dark — a bright CCD compact with a faint cyan cast in the shadows.
  'spot-airy-flash': (r, g, b) => {
    let c = each([r, g, b], (v) => contrast(gamma(v, 1.06), 0.1, 0.5))
    c = whiteBalance(...c, -0.04)
    c = fade(...c, 0.03, 0.0, [-0.006, 0.004, 0.012])
    c = selectiveColor(...c, [{ hue: 200, width: 45, sat: 1.1 }, { hue: 25, width: 25, sat: 0.95, light: 0.01 }])
    return saturate(...c, 1.04)
  },

  // Blue flash: a night flash cooled to blue; deep blue shadows, clean cool highlights.
  'spot-blue-flash': (r, g, b) => {
    let c = whiteBalance(r, g, b, -0.12)
    c = splitTone(...c, [-0.02, 0.0, 0.05], [-0.006, 0.004, 0.02])
    c = selectiveColor(...c, [{ hue: 215, width: 50, sat: 1.2 }, { hue: 30, width: 30, sat: 0.88 }])
    return each(c, (v) => contrast(v, 0.15, 0.48))
  },

  // Party flash: direct on-camera flash at night; punchy, saturated, dark room.
  'spot-party-flash': (r, g, b) => {
    let c = whiteBalance(r, g, b, 0.04)
    c = each(c, (v) => shoulder(contrast(v, 0.3, 0.46), 0.85, 0.3))
    return saturate(...c, 1.12)
  },

  // Daylight fill: clean and neutral; keeps the sky while faces are filled in.
  'spot-daylight-fill': (r, g, b) => {
    const c = each([r, g, b], (v) => shoulder(contrast(v, 0.06, 0.5), 0.72, 0.4))
    return saturate(...c, 1.04)
  },

  // Neon night: a violet-and-pink night (distinct from the teal/magenta Neon City
  // look): blues pulled towards violet, pink signage, plum shadows.
  'spot-neon-night': (r, g, b) => {
    let c = whiteBalance(r, g, b, -0.03, 0.05)
    c = splitTone(...c, [0.016, -0.008, 0.04], [0.034, -0.006, 0.024])
    c = selectiveColor(...c, [
      { hue: 225, width: 40, shift: 14, sat: 1.12 },
      { hue: 320, width: 40, sat: 1.4, light: 0.02 },
      { hue: 120, width: 60, sat: 0.6 }
    ])
    return each(c, (v) => contrast(v, 0.22, 0.45))
  },

  // Disposable: a cheap film camera with flash; warm, contrasty, greenish faded shadows.
  'spot-disposable': (r, g, b) => {
    let c = whiteBalance(r, g, b, 0.1)
    c = selectiveColor(...c, [{ hue: 115, width: 55, shift: -10, sat: 0.85 }])
    c = splitTone(...c, [-0.006, 0.016, 0.0], [0.024, 0.014, -0.016])
    c = each(c, (v) => contrast(v, 0.22, 0.48))
    c = fade(...c, 0.04, 0.02)
    return saturate(...c, 1.05)
  }
}
