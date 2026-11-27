import type { PhotoPresetDefinition } from './presets'

/**
 * More Spotlight presets: relight settings plus a colour grade each
 * (spotlight-looks.ts). Flash fields follow FlashSettings: lower ambient
 * retention lifts the background (airy); higher keeps it dark (direct flash).
 */
export const SPOTLIGHT_PRESETS: readonly PhotoPresetDefinition[] = [
  {
    id: 'spot-airy-flash', name: 'Airy Flash', subtitle: 'Subject pops, airy background', category: 'flash',
    description: 'A bright compact-camera flash: the subject stands out and the background turns clear and airy instead of dark.',
    lutId: 'spot-airy-flash', lutIntensity: 80,
    flash: { enabled: true, intensity: 72, contourDepth: 50, ambientRetention: 45, edgeHarmonize: 70, warmth: -8, catchlights: 26 },
    skin: { deYellow: 26, porcelainTone: 8, highlightRollOff: 40, skinProtection: 82, skinClarity: 12, skinSmoothing: 16, underEyeLift: 12 },
    adjustments: { clarity: 10, sharpness: 14, grain: 8, halation: 12 }
  },
  {
    id: 'spot-blue-flash', name: 'Blue Flash', subtitle: 'Cool night flash', category: 'flash',
    description: 'A night flash cooled to blue: deep blue shadows and clean, cool highlights, with faces kept natural.',
    lutId: 'spot-blue-flash', lutIntensity: 70,
    flash: { enabled: true, intensity: 70, contourDepth: 55, ambientRetention: 80, edgeHarmonize: 66, warmth: -14, catchlights: 24 },
    skin: { deYellow: 30, porcelainTone: 10, highlightRollOff: 44, skinProtection: 86, skinClarity: 10, skinSmoothing: 18, underEyeLift: 14 },
    adjustments: { contrast: 8, vignette: 14 }
  },
  {
    id: 'spot-party-flash', name: 'Party Flash', subtitle: 'Direct flash, dark room', category: 'flash',
    description: 'Direct on-camera flash at a night out: punchy colour, a flat frontal light and a dark room behind.',
    lutId: 'spot-party-flash', lutIntensity: 76,
    flash: { enabled: true, intensity: 82, contourDepth: 38, ambientRetention: 92, edgeHarmonize: 58, warmth: 4, catchlights: 32 },
    skin: { deYellow: 20, porcelainTone: 0, highlightRollOff: 50, skinProtection: 80, skinClarity: 8, skinSmoothing: 14, underEyeLift: 10 },
    adjustments: { contrast: 10, vignette: 22, halation: 18, grain: 10 }
  },
  {
    id: 'spot-daylight-fill', name: 'Daylight Fill', subtitle: 'For backlit outdoor shots', category: 'flash',
    description: 'A gentle fill for faces against a bright sky or window, keeping the background exposure as it was.',
    lutId: 'spot-daylight-fill', lutIntensity: 60,
    flash: { enabled: true, intensity: 55, contourDepth: 45, ambientRetention: 60, edgeHarmonize: 72, warmth: 6, catchlights: 16 },
    skin: { deYellow: 14, porcelainTone: 0, highlightRollOff: 36, skinProtection: 84, skinClarity: 10, skinSmoothing: 12, underEyeLift: 14 },
    adjustments: { highlights: -18, shadows: 14 }
  },
  {
    id: 'spot-neon-night', name: 'Neon Night', subtitle: 'City lights, cool flash', category: 'flash',
    description: 'For portraits under city lights: cyan-blue and magenta neon around a softly flashed face.',
    lutId: 'spot-neon-night', lutIntensity: 72,
    flash: { enabled: true, intensity: 66, contourDepth: 52, ambientRetention: 85, edgeHarmonize: 74, warmth: -6, catchlights: 24 },
    skin: { deYellow: 24, porcelainTone: 6, highlightRollOff: 42, skinProtection: 88, skinClarity: 10, skinSmoothing: 18, underEyeLift: 14 },
    adjustments: { contrast: 6, halation: 20, vignette: 12 }
  },
  {
    id: 'spot-disposable', name: 'Disposable', subtitle: 'Film camera with flash', category: 'flash',
    description: 'A cheap film camera with its flash on: warm and contrasty, greenish faded shadows and heavy grain.',
    lutId: 'spot-disposable', lutIntensity: 78,
    flash: { enabled: true, intensity: 80, contourDepth: 35, ambientRetention: 88, edgeHarmonize: 60, warmth: 10, catchlights: 28 },
    skin: { deYellow: 12, porcelainTone: -4, highlightRollOff: 46, skinProtection: 78, skinClarity: 6, skinSmoothing: 10, underEyeLift: 8 },
    adjustments: { grain: 34, vignette: 20, halation: 16 }
  }
]
