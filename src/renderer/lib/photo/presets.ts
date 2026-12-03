import {
  createDefaultEditState,
  type CleanSkinSettings,
  type FlashSettings,
  type PhotoEditState,
  type PhotoPresetCategory,
  type ToneAdjustments
} from './types'
import { LOOK_PRESETS } from './look-presets'
import { SPOTLIGHT_PRESETS } from './spotlight-presets'
import { LEGACY_LOOK_IDS } from './studio-looks'

export interface PhotoPresetDefinition {
  id: string
  name: string
  /** Optional secondary style tag displayed beneath the preset name. */
  subtitle: string
  category: Exclude<PhotoPresetCategory, 'custom'>
  description: string
  lutId: string
  lutIntensity: number
  flash?: Partial<FlashSettings>
  skin?: Partial<CleanSkinSettings>
  adjustments?: Partial<ToneAdjustments>
}

export const PHOTO_PRESETS: readonly PhotoPresetDefinition[] = [
  // ─── Spotlight Category ───────────────────────────────────────────────────
  {
    id: 'ai-flash',
    name: 'Spotlight',
    subtitle: 'Subject relight',
    category: 'flash',
    description: 'Balanced frontal relighting at the 70% sweet spot with preserved dim ambient background.',
    lutId: 'ai-flash',
    lutIntensity: 68,
    flash: {
      enabled: true,
      intensity: 70,
      contourDepth: 58,
      ambientRetention: 78,
      edgeHarmonize: 68,
      warmth: 0,
      catchlights: 24
    },
    skin: {
      deYellow: 22,
      porcelainTone: 4,
      highlightRollOff: 38,
      skinProtection: 82,
      skinClarity: 14,
      skinSmoothing: 18,
      underEyeLift: 14
    },
    adjustments: {
      contrast: 8,
      shadows: 6,
      clarity: 8
    }
  },
  {
    id: 'flash-pro',
    name: 'Key Light',
    subtitle: 'Sculpted contour',
    category: 'flash',
    description: 'Stronger 3D-inspired facial relief, specular oil control, and crisp studio clarity.',
    lutId: 'flash-pro',
    lutIntensity: 78,
    flash: {
      enabled: true,
      intensity: 78,
      contourDepth: 72,
      ambientRetention: 82,
      edgeHarmonize: 72,
      warmth: -4,
      catchlights: 32
    },
    skin: {
      deYellow: 34,
      porcelainTone: 10,
      highlightRollOff: 54,
      skinProtection: 84,
      skinClarity: 22,
      skinSmoothing: 24,
      underEyeLift: 18
    },
    adjustments: {
      contrast: 14,
      clarity: 16,
      sharpness: 22
    }
  },
  {
    id: 'cool-white-flash',
    name: 'Clear Light',
    subtitle: 'Cool, clean skin',
    category: 'flash',
    description: 'Neutralizes muddy yellow-green casts for clean luminous cool-porcelain skin and crisp highlights.',
    lutId: 'cool-white-flash',
    lutIntensity: 80,
    flash: {
      enabled: true,
      intensity: 72,
      contourDepth: 60,
      ambientRetention: 76,
      edgeHarmonize: 70,
      warmth: -18,
      catchlights: 28
    },
    skin: {
      deYellow: 64,
      porcelainTone: 36,
      highlightRollOff: 48,
      skinProtection: 84,
      skinClarity: 24,
      skinSmoothing: 26,
      underEyeLift: 20
    },
    adjustments: {
      exposure: 6,
      contrast: 10,
      temperature: -8,
      tint: 6,
      sharpness: 14
    }
  },
  {
    id: 'canon-flash',
    name: 'Pocket Flash',
    subtitle: 'Warm compact flash',
    category: 'flash',
    description: 'Translucent rosy warmth, balanced saturation, and nostalgic Y2K digital-camera direct flash bloom.',
    lutId: 'canon-flash',
    lutIntensity: 84,
    flash: {
      enabled: true,
      intensity: 70,
      contourDepth: 56,
      ambientRetention: 74,
      edgeHarmonize: 65,
      warmth: 14,
      catchlights: 24
    },
    skin: {
      deYellow: 26,
      porcelainTone: -18,
      highlightRollOff: 42,
      skinProtection: 80,
      skinClarity: 16,
      skinSmoothing: 20,
      underEyeLift: 14
    },
    adjustments: {
      contrast: 10,
      vibrance: 10,
      halation: 24,
      grain: 8
    }
  },
  {
    id: 'ricoh-flash',
    name: 'Street Flash',
    subtitle: 'Hard flash, deep blacks',
    category: 'flash',
    description: 'High tonal contrast, deep nocturnal blacks, crisp micro-contrast, and fine street-flash grain.',
    lutId: 'ricoh-flash',
    lutIntensity: 86,
    flash: {
      enabled: true,
      intensity: 74,
      contourDepth: 66,
      ambientRetention: 88,
      edgeHarmonize: 62,
      warmth: -6
    },
    skin: {
      deYellow: 24,
      porcelainTone: 4,
      highlightRollOff: 46,
      skinProtection: 76,
      skinClarity: 10
    },
    adjustments: {
      contrast: 26,
      blacks: -22,
      clarity: 28,
      sharpness: 24,
      grain: 26,
      vignette: 18
    }
  },
  {
    id: 'night-fill',
    name: 'Night Fill',
    subtitle: 'Ambient Fill',
    category: 'flash',
    description: 'Subtle frontal fill recovery for dim indoor and restaurant portraits without harsh flash glare.',
    lutId: 'night-fill',
    lutIntensity: 58,
    flash: {
      enabled: true,
      intensity: 58,
      contourDepth: 44,
      ambientRetention: 70,
      edgeHarmonize: 78,
      warmth: 8,
      catchlights: 18
    },
    skin: {
      deYellow: 28,
      porcelainTone: 0,
      highlightRollOff: 34,
      skinProtection: 82,
      skinClarity: 14,
      skinSmoothing: 16,
      underEyeLift: 16
    },
    adjustments: {
      exposure: 8,
      shadows: 24,
      highlights: -10
    }
  },

  // ─── Clean / Editorial Category ──────────────────────────────────────────
  {
    id: 'untouched-clean',
    name: 'Untouched Clean',
    subtitle: 'Optical Natural',
    category: 'editorial',
    description: 'Subtle cast neutralization and soft specular roll-off that reads like clean natural lighting.',
    lutId: 'untouched-clean',
    lutIntensity: 62,
    flash: { enabled: false },
    skin: {
      deYellow: 22,
      porcelainTone: 4,
      highlightRollOff: 28,
      skinProtection: 86,
      skinClarity: 10,
      skinSmoothing: 10,
      underEyeLift: 8
    },
    adjustments: {
      contrast: 6,
      clarity: 6,
      sharpness: 10
    }
  },
  {
    id: 'porcelain-dew',
    name: 'Porcelain Dew',
    subtitle: 'Luminous Soft',
    category: 'editorial',
    description: 'Dewy translucent highlights, clean cool-porcelain skin, and delicate pastel shadow roll-off.',
    lutId: 'porcelain-dew',
    lutIntensity: 78,
    flash: { enabled: false },
    skin: {
      deYellow: 50,
      porcelainTone: 30,
      highlightRollOff: 44,
      skinProtection: 86,
      skinClarity: 22,
      skinSmoothing: 28,
      underEyeLift: 20
    },
    adjustments: {
      exposure: 8,
      highlights: -8,
      shadows: 12,
      halation: 14
    }
  },
  {
    id: 'soft-studio',
    name: 'Soft Studio',
    subtitle: 'Editorial Key',
    category: 'editorial',
    description: 'Refined editorial contrast with velvety blacks and neutral-warm magazine key light.',
    lutId: 'soft-studio',
    lutIntensity: 74,
    flash: { enabled: false },
    skin: {
      deYellow: 20,
      porcelainTone: -4,
      highlightRollOff: 36,
      skinProtection: 82,
      skinClarity: 12,
      skinSmoothing: 18,
      underEyeLift: 14
    },
    adjustments: {
      contrast: 10,
      blacks: 8,
      clarity: 10
    }
  },
  {
    id: 'warm-night',
    name: 'Warm Night',
    subtitle: 'Golden Ambient',
    category: 'editorial',
    description: 'Rich amber evening atmosphere with protected clean skin highlights.',
    lutId: 'warm-night',
    lutIntensity: 80,
    flash: { enabled: false },
    skin: {
      deYellow: 24,
      porcelainTone: -10,
      highlightRollOff: 38,
      skinProtection: 84,
      skinClarity: 12
    },
    adjustments: {
      temperature: 12,
      contrast: 12,
      shadows: -8,
      halation: 18,
      vignette: 16
    }
  },
  {
    id: 'ccd-2004',
    name: 'CCD 2004',
    subtitle: 'Digicam Flash',
    category: 'editorial',
    description: 'Early-2000s compact CCD sensor palette with crisp cyan shadows, punchy reds, and gentle glow.',
    lutId: 'ccd-2004',
    lutIntensity: 84,
    flash: { enabled: false },
    skin: {
      deYellow: 18,
      porcelainTone: -6,
      highlightRollOff: 34,
      skinProtection: 74,
      skinClarity: 10
    },
    adjustments: {
      contrast: 14,
      vibrance: 14,
      halation: 26,
      grain: 16
    }
  },
  {
    id: 'film-glow',
    name: 'Film Glow',
    subtitle: 'Analog Halation',
    category: 'editorial',
    description: 'Soft olive-teal shadows, creamy warm highlights, halation bloom, and fine analog grain.',
    lutId: 'film-glow',
    lutIntensity: 82,
    flash: { enabled: false },
    skin: {
      deYellow: 16,
      porcelainTone: -8,
      highlightRollOff: 40,
      skinProtection: 80,
      skinClarity: 8
    },
    adjustments: {
      contrast: 8,
      highlights: -10,
      halation: 32,
      grain: 22,
      vignette: 14
    }
  },
  {
    id: 'cinema-cool',
    name: 'Cinema Cool',
    subtitle: 'Slate & Skin',
    category: 'editorial',
    description: 'Moody teal-slate shadows and crisp editorial contrast with protected natural skin tones.',
    lutId: 'cinema-cool',
    lutIntensity: 84,
    flash: { enabled: false },
    skin: {
      deYellow: 28,
      porcelainTone: 8,
      highlightRollOff: 36,
      skinProtection: 88,
      skinClarity: 10
    },
    adjustments: {
      contrast: 18,
      temperature: -6,
      clarity: 12,
      vignette: 18
    }
  },
  // ─── Studio looks (studio-looks.ts) ───────────────────────────────────────
  {
    id: 'bare-bulb',
    name: 'Bare Bulb',
    subtitle: 'Clean direct flash',
    category: 'flash',
    description: 'A clean, neutral on-camera flash: firm blacks, crisp midtones and a long highlight roll-off so lit skin never clips.',
    lutId: 'bare-bulb',
    lutIntensity: 72,
    flash: {
      enabled: true,
      intensity: 72,
      contourDepth: 60,
      ambientRetention: 78,
      edgeHarmonize: 66,
      warmth: -2,
      catchlights: 24
    },
    skin: {
      deYellow: 24,
      porcelainTone: 4,
      highlightRollOff: 44,
      skinProtection: 82,
      skinClarity: 14,
      skinSmoothing: 16,
      underEyeLift: 14
    },
    adjustments: {
      contrast: 10,
      shadows: -4,
      clarity: 14,
      grain: 8
    }
  },
  {
    id: 'dusk-fill',
    name: 'Dusk Fill',
    subtitle: 'Blue-hour flash',
    category: 'flash',
    description: 'Flash at blue hour: the background falls cool and softly lifted while the subject keeps its warm, flash-lit skin.',
    lutId: 'dusk-fill',
    lutIntensity: 70,
    flash: {
      enabled: true,
      intensity: 66,
      contourDepth: 56,
      ambientRetention: 86,
      edgeHarmonize: 72,
      warmth: 8,
      catchlights: 20
    },
    skin: {
      deYellow: 18,
      porcelainTone: 6,
      highlightRollOff: 36,
      skinProtection: 88,
      skinClarity: 12,
      skinSmoothing: 18,
      underEyeLift: 12
    },
    adjustments: {
      contrast: 8,
      shadows: 8,
      vignette: 12
    }
  },
  {
    id: 'petal-light',
    name: 'Petal Light',
    subtitle: 'Soft-skin flash',
    category: 'flash',
    description: 'Gentle flash with luminous highlights that glow instead of glare, and skin lifted a touch brighter and pinker.',
    lutId: 'petal-light',
    lutIntensity: 74,
    flash: {
      enabled: true,
      intensity: 64,
      contourDepth: 48,
      ambientRetention: 82,
      edgeHarmonize: 72,
      warmth: 8,
      catchlights: 26
    },
    skin: {
      deYellow: 30,
      porcelainTone: 14,
      highlightRollOff: 50,
      skinProtection: 84,
      skinClarity: 8,
      skinSmoothing: 30,
      underEyeLift: 18
    },
    adjustments: {
      exposure: 4,
      highlights: -10,
      halation: 18
    }
  },
  {
    id: 'darkroom',
    name: 'Darkroom',
    subtitle: 'Fibre-print mono',
    category: 'editorial',
    description: 'Black and white printed on warm fibre paper: deep, smooth tones, luminous skin and a lightly lifted print toe.',
    lutId: 'darkroom',
    lutIntensity: 100,
    flash: { enabled: false },
    skin: {
      highlightRollOff: 26,
      skinProtection: 0,
      skinClarity: 12
    },
    adjustments: {
      contrast: 10,
      clarity: 8,
      grain: 18
    }
  },
  {
    id: 'expired-roll',
    name: 'Expired Roll',
    subtitle: 'Faded film',
    category: 'editorial',
    description: 'A film roll left in the glovebox: plum-tinted milky blacks, creamy yellow whites and greens drifting toward teal.',
    lutId: 'expired-roll',
    lutIntensity: 86,
    flash: { enabled: false },
    skin: {
      highlightRollOff: 30,
      skinProtection: 70,
      skinClarity: 6
    },
    adjustments: {
      contrast: 4,
      halation: 22,
      grain: 26,
      vignette: 16
    }
  },
  ...SPOTLIGHT_PRESETS,
  ...LOOK_PRESETS
] as const

export function getPresetById(id: string): PhotoPresetDefinition | undefined {
  const resolved = LEGACY_LOOK_IDS[id] ?? id
  return PHOTO_PRESETS.find((preset) => preset.id === resolved)
}

/**
 * Materialize a full non-destructive PhotoEditState from a preset while preserving
 * the current photo's detected subject focus anchor (focusX, focusY, focusRadius).
 */
export function buildStateFromPreset(
  preset: PhotoPresetDefinition,
  preserveFocus?: Pick<FlashSettings, 'focusX' | 'focusY' | 'focusRadius'>
): PhotoEditState {
  const base = createDefaultEditState()
  return {
    flash: {
      ...base.flash,
      ...(preserveFocus ?? {}),
      ...(preset.flash ?? {})
    },
    skin: {
      ...base.skin,
      ...(preset.skin ?? {})
    },
    adjustments: {
      ...base.adjustments,
      ...(preset.adjustments ?? {})
    },
    lut: {
      presetId: preset.lutId,
      intensity: preset.lutIntensity,
      customCubeName: null
    }
  }
}
