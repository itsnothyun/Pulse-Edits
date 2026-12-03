import {
  clamp,
  DEFAULT_CLEAN_SKIN_SETTINGS,
  DEFAULT_FLASH_SETTINGS,
  DEFAULT_LUT_SETTINGS,
  DEFAULT_TONE_ADJUSTMENTS,
  type CleanSkinSettings,
  type FlashSettings,
  type LutSettings,
  type PhotoEditState,
  type ToneAdjustments
} from './types'

export const PHOTO_RECIPE_MAGIC = 'bridgeclip.photo.recipe' as const
export const PHOTO_RECIPE_VERSION = 1 as const
export const MAX_RECIPE_JSON_BYTES = 64 * 1024

/** Portable subset of FlashSettings (excludes per-photo focusX, focusY, focusRadius). */
export type PortableFlashRecipe = Omit<FlashSettings, 'focusX' | 'focusY' | 'focusRadius'>

export interface PhotoEditRecipe {
  type: typeof PHOTO_RECIPE_MAGIC
  version: typeof PHOTO_RECIPE_VERSION
  activePresetId: string
  flash: PortableFlashRecipe
  skin: CleanSkinSettings
  adjustments: ToneAdjustments
  lut: LutSettings
}

export type ParsePhotoRecipeResult =
  | { ok: true; recipe: PhotoEditRecipe }
  | { ok: false; error: string }

function cleanNumber(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return clamp(raw, min, max)
}

function cleanString(raw: unknown, fallback: string, maxLen = 80): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim().slice(0, maxLen)
  return trimmed || fallback
}

/**
 * Extract a portable non-destructive edit recipe from the active photo state.
 * Intentionally excludes photo-specific coordinates (focusX/Y/Radius), pixel brush masks, and crops.
 */
export function createPhotoEditRecipe(state: PhotoEditState, activePresetId: string): PhotoEditRecipe {
  return {
    type: PHOTO_RECIPE_MAGIC,
    version: PHOTO_RECIPE_VERSION,
    activePresetId: cleanString(activePresetId, 'none'),
    flash: {
      enabled: Boolean(state.flash.enabled),
      intensity: cleanNumber(state.flash.intensity, DEFAULT_FLASH_SETTINGS.intensity, 0, 100),
      contourDepth: cleanNumber(state.flash.contourDepth, DEFAULT_FLASH_SETTINGS.contourDepth, 0, 100),
      ambientRetention: cleanNumber(state.flash.ambientRetention, DEFAULT_FLASH_SETTINGS.ambientRetention, 0, 100),
      edgeHarmonize: cleanNumber(state.flash.edgeHarmonize, DEFAULT_FLASH_SETTINGS.edgeHarmonize, 0, 100),
      warmth: cleanNumber(state.flash.warmth, DEFAULT_FLASH_SETTINGS.warmth, -50, 50),
      lightX: cleanNumber(state.flash.lightX, DEFAULT_FLASH_SETTINGS.lightX, -1, 1),
      lightY: cleanNumber(state.flash.lightY, DEFAULT_FLASH_SETTINGS.lightY, -1, 1),
      lightZ: cleanNumber(state.flash.lightZ, DEFAULT_FLASH_SETTINGS.lightZ, 0.35, 1.5),
      catchlights: cleanNumber(state.flash.catchlights, DEFAULT_FLASH_SETTINGS.catchlights, 0, 100)
    },
    skin: {
      deYellow: cleanNumber(state.skin.deYellow, DEFAULT_CLEAN_SKIN_SETTINGS.deYellow, 0, 100),
      porcelainTone: cleanNumber(state.skin.porcelainTone, DEFAULT_CLEAN_SKIN_SETTINGS.porcelainTone, -50, 50),
      highlightRollOff: cleanNumber(state.skin.highlightRollOff, DEFAULT_CLEAN_SKIN_SETTINGS.highlightRollOff, 0, 100),
      skinProtection: cleanNumber(state.skin.skinProtection, DEFAULT_CLEAN_SKIN_SETTINGS.skinProtection, 0, 100),
      skinClarity: cleanNumber(state.skin.skinClarity, DEFAULT_CLEAN_SKIN_SETTINGS.skinClarity, 0, 100),
      skinSmoothing: cleanNumber(state.skin.skinSmoothing, DEFAULT_CLEAN_SKIN_SETTINGS.skinSmoothing, 0, 100),
      underEyeLift: cleanNumber(state.skin.underEyeLift, DEFAULT_CLEAN_SKIN_SETTINGS.underEyeLift, 0, 100)
    },
    adjustments: {
      exposure: cleanNumber(state.adjustments.exposure, DEFAULT_TONE_ADJUSTMENTS.exposure, -100, 100),
      contrast: cleanNumber(state.adjustments.contrast, DEFAULT_TONE_ADJUSTMENTS.contrast, -100, 100),
      highlights: cleanNumber(state.adjustments.highlights, DEFAULT_TONE_ADJUSTMENTS.highlights, -100, 100),
      shadows: cleanNumber(state.adjustments.shadows, DEFAULT_TONE_ADJUSTMENTS.shadows, -100, 100),
      whites: cleanNumber(state.adjustments.whites, DEFAULT_TONE_ADJUSTMENTS.whites, -100, 100),
      blacks: cleanNumber(state.adjustments.blacks, DEFAULT_TONE_ADJUSTMENTS.blacks, -100, 100),
      temperature: cleanNumber(state.adjustments.temperature, DEFAULT_TONE_ADJUSTMENTS.temperature, -100, 100),
      tint: cleanNumber(state.adjustments.tint, DEFAULT_TONE_ADJUSTMENTS.tint, -100, 100),
      vibrance: cleanNumber(state.adjustments.vibrance, DEFAULT_TONE_ADJUSTMENTS.vibrance, -100, 100),
      saturation: cleanNumber(state.adjustments.saturation, DEFAULT_TONE_ADJUSTMENTS.saturation, -100, 100),
      clarity: cleanNumber(state.adjustments.clarity, DEFAULT_TONE_ADJUSTMENTS.clarity, -100, 100),
      sharpness: cleanNumber(state.adjustments.sharpness, DEFAULT_TONE_ADJUSTMENTS.sharpness, 0, 100),
      grain: cleanNumber(state.adjustments.grain, DEFAULT_TONE_ADJUSTMENTS.grain, 0, 100),
      vignette: cleanNumber(state.adjustments.vignette, DEFAULT_TONE_ADJUSTMENTS.vignette, -100, 100),
      halation: cleanNumber(state.adjustments.halation, DEFAULT_TONE_ADJUSTMENTS.halation, 0, 100)
    },
    lut: {
      presetId: cleanString(state.lut.presetId, DEFAULT_LUT_SETTINGS.presetId),
      intensity: cleanNumber(state.lut.intensity, DEFAULT_LUT_SETTINGS.intensity, 0, 100),
      customCubeName: typeof state.lut.customCubeName === 'string' && state.lut.customCubeName.trim()
        ? state.lut.customCubeName.trim().slice(0, 120)
        : null
    }
  }
}

export function serializePhotoEditRecipe(recipe: PhotoEditRecipe): string {
  return JSON.stringify(recipe)
}

/**
 * Validate and sanitize a serialized clipboard JSON envelope into a safe PhotoEditRecipe.
 */
export function parsePhotoEditRecipe(rawText: string): ParsePhotoRecipeResult {
  if (typeof rawText !== 'string') {
    return { ok: false, error: 'Clipboard does not contain a valid photo recipe.' }
  }
  const trimmed = rawText.trim()
  if (!trimmed || trimmed.length > MAX_RECIPE_JSON_BYTES || !trimmed.startsWith('{')) {
    return { ok: false, error: 'Clipboard does not contain a valid photo recipe.' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { ok: false, error: 'Clipboard JSON could not be parsed as a photo recipe.' }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Clipboard does not contain a valid photo recipe.' }
  }

  const obj = parsed as Record<string, unknown>
  if (obj.type !== PHOTO_RECIPE_MAGIC || obj.version !== PHOTO_RECIPE_VERSION) {
    return { ok: false, error: 'Clipboard JSON is not a supported Pulse Edit photo recipe.' }
  }

  const flash = obj.flash
  const skin = obj.skin
  const adjustments = obj.adjustments
  const lut = obj.lut
  if (
    !flash || typeof flash !== 'object' || Array.isArray(flash) ||
    !skin || typeof skin !== 'object' || Array.isArray(skin) ||
    !adjustments || typeof adjustments !== 'object' || Array.isArray(adjustments) ||
    !lut || typeof lut !== 'object' || Array.isArray(lut)
  ) {
    return { ok: false, error: 'Photo recipe is missing required sections.' }
  }

  const f = flash as Record<string, unknown>
  const s = skin as Record<string, unknown>
  const a = adjustments as Record<string, unknown>
  const l = lut as Record<string, unknown>

  const recipe: PhotoEditRecipe = {
    type: PHOTO_RECIPE_MAGIC,
    version: PHOTO_RECIPE_VERSION,
    activePresetId: cleanString(obj.activePresetId, 'none'),
    flash: {
      enabled: typeof f.enabled === 'boolean' ? f.enabled : DEFAULT_FLASH_SETTINGS.enabled,
      intensity: cleanNumber(f.intensity, DEFAULT_FLASH_SETTINGS.intensity, 0, 100),
      contourDepth: cleanNumber(f.contourDepth, DEFAULT_FLASH_SETTINGS.contourDepth, 0, 100),
      ambientRetention: cleanNumber(f.ambientRetention, DEFAULT_FLASH_SETTINGS.ambientRetention, 0, 100),
      edgeHarmonize: cleanNumber(f.edgeHarmonize, DEFAULT_FLASH_SETTINGS.edgeHarmonize, 0, 100),
      warmth: cleanNumber(f.warmth, DEFAULT_FLASH_SETTINGS.warmth, -50, 50),
      lightX: cleanNumber(f.lightX, DEFAULT_FLASH_SETTINGS.lightX, -1, 1),
      lightY: cleanNumber(f.lightY, DEFAULT_FLASH_SETTINGS.lightY, -1, 1),
      lightZ: cleanNumber(f.lightZ, DEFAULT_FLASH_SETTINGS.lightZ, 0.35, 1.5),
      catchlights: cleanNumber(f.catchlights, DEFAULT_FLASH_SETTINGS.catchlights, 0, 100)
    },
    skin: {
      deYellow: cleanNumber(s.deYellow, DEFAULT_CLEAN_SKIN_SETTINGS.deYellow, 0, 100),
      porcelainTone: cleanNumber(s.porcelainTone, DEFAULT_CLEAN_SKIN_SETTINGS.porcelainTone, -50, 50),
      highlightRollOff: cleanNumber(s.highlightRollOff, DEFAULT_CLEAN_SKIN_SETTINGS.highlightRollOff, 0, 100),
      skinProtection: cleanNumber(s.skinProtection, DEFAULT_CLEAN_SKIN_SETTINGS.skinProtection, 0, 100),
      skinClarity: cleanNumber(s.skinClarity, DEFAULT_CLEAN_SKIN_SETTINGS.skinClarity, 0, 100),
      skinSmoothing: cleanNumber(s.skinSmoothing, DEFAULT_CLEAN_SKIN_SETTINGS.skinSmoothing, 0, 100),
      underEyeLift: cleanNumber(s.underEyeLift, DEFAULT_CLEAN_SKIN_SETTINGS.underEyeLift, 0, 100)
    },
    adjustments: {
      exposure: cleanNumber(a.exposure, DEFAULT_TONE_ADJUSTMENTS.exposure, -100, 100),
      contrast: cleanNumber(a.contrast, DEFAULT_TONE_ADJUSTMENTS.contrast, -100, 100),
      highlights: cleanNumber(a.highlights, DEFAULT_TONE_ADJUSTMENTS.highlights, -100, 100),
      shadows: cleanNumber(a.shadows, DEFAULT_TONE_ADJUSTMENTS.shadows, -100, 100),
      whites: cleanNumber(a.whites, DEFAULT_TONE_ADJUSTMENTS.whites, -100, 100),
      blacks: cleanNumber(a.blacks, DEFAULT_TONE_ADJUSTMENTS.blacks, -100, 100),
      temperature: cleanNumber(a.temperature, DEFAULT_TONE_ADJUSTMENTS.temperature, -100, 100),
      tint: cleanNumber(a.tint, DEFAULT_TONE_ADJUSTMENTS.tint, -100, 100),
      vibrance: cleanNumber(a.vibrance, DEFAULT_TONE_ADJUSTMENTS.vibrance, -100, 100),
      saturation: cleanNumber(a.saturation, DEFAULT_TONE_ADJUSTMENTS.saturation, -100, 100),
      clarity: cleanNumber(a.clarity, DEFAULT_TONE_ADJUSTMENTS.clarity, -100, 100),
      sharpness: cleanNumber(a.sharpness, DEFAULT_TONE_ADJUSTMENTS.sharpness, 0, 100),
      grain: cleanNumber(a.grain, DEFAULT_TONE_ADJUSTMENTS.grain, 0, 100),
      vignette: cleanNumber(a.vignette, DEFAULT_TONE_ADJUSTMENTS.vignette, -100, 100),
      halation: cleanNumber(a.halation, DEFAULT_TONE_ADJUSTMENTS.halation, 0, 100)
    },
    lut: {
      presetId: cleanString(l.presetId, DEFAULT_LUT_SETTINGS.presetId),
      intensity: cleanNumber(l.intensity, DEFAULT_LUT_SETTINGS.intensity, 0, 100),
      customCubeName: typeof l.customCubeName === 'string' && l.customCubeName.trim()
        ? l.customCubeName.trim().slice(0, 120)
        : null
    }
  }

  return { ok: true, recipe }
}

/**
 * Apply a portable PhotoEditRecipe onto the current photo while preserving the
 * target photo's subject/face focus anchor (focusX, focusY, focusRadius).
 */
export function applyPhotoEditRecipe(current: PhotoEditState, recipe: PhotoEditRecipe): PhotoEditState {
  return {
    flash: {
      ...recipe.flash,
      focusX: current.flash.focusX,
      focusY: current.flash.focusY,
      focusRadius: current.flash.focusRadius
    },
    skin: { ...recipe.skin },
    adjustments: { ...recipe.adjustments },
    lut: { ...recipe.lut }
  }
}
