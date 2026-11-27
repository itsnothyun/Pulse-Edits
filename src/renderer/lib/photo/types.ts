export type PhotoPresetCategory = 'flash' | 'editorial' | 'looks' | 'custom'

export type RelightEngineMode = 'local-gpu' | 'external-api'

export type RelightModelKind = 'cft' | 'ic-light' | 'custom'

export interface FlashSettings {
  enabled: boolean
  /** Overall original-vs-relit blend (0–100). Defaults to 70 for balanced natural depth. */
  intensity: number
  /** 3D-inspired directional facial contour relief (0–100). */
  contourDepth: number
  /** Background darkness/ambient light preservation (0–100). */
  ambientRetention: number
  /** Rim color harmonization along foreground/background edges (0–100). */
  edgeHarmonize: number
  /** Flash color temperature bias (-50 cool xenon to +50 warm bounce). */
  warmth: number
  /** Normalized horizontal subject/face focus anchor (0–1). */
  focusX: number
  /** Normalized vertical subject/face focus anchor (0–1). */
  focusY: number
  /** Normalized inverse-square flash spread radius (0.15–0.9). */
  focusRadius: number
  /** Controllable 3D flash light horizontal direction (-1 left to +1 right). */
  lightX: number
  /** Controllable 3D flash light vertical direction (-1 below to +1 above lens). */
  lightY: number
  /** Controllable 3D flash frontal distance bias (0.35–1.5). */
  lightZ: number
  /** Subtle specular eye catchlights intensity (0–100, gated on detected faces). */
  catchlights: number
}

export interface CleanSkinSettings {
  /** Anti-yellowing / de-yellowing strength in skin midtones (0–100). */
  deYellow: number
  /** Undertone balance: negative = warm rosy glow, positive = cool porcelain (-50 to +50). */
  porcelainTone: number
  /** Soft-knee HDR highlight roll-off / specular oil control on skin (0–100). */
  highlightRollOff: number
  /** Skin-tone gamut protection when stylized 3D LUTs are applied (0–100). */
  skinProtection: number
  /** Gentle luminous clarity lift on skin midtones (0–100). */
  skinClarity: number
  /** Frequency-separated edge-preserving skin smoothing (0–100). Preserves pores & eyes/brows/lips. */
  skinSmoothing: number
  /** Landmark-guided crescent lift under eyes preserving natural skin texture (0–100). */
  underEyeLift: number
}

export interface ToneAdjustments {
  exposure: number    // -100 to 100 (-2EV to +2EV)
  contrast: number    // -100 to 100
  highlights: number  // -100 to 100
  shadows: number     // -100 to 100
  whites: number      // -100 to 100
  blacks: number      // -100 to 100
  temperature: number // -100 to 100
  tint: number        // -100 to 100
  vibrance: number    // -100 to 100
  saturation: number  // -100 to 100
  clarity: number     // -100 to 100
  sharpness: number   // 0 to 100
  grain: number       // 0 to 100
  vignette: number    // -100 to 100
  halation: number    // 0 to 100
}

export interface LutSettings {
  presetId: string
  /** 3D LUT blend intensity (0–100). */
  intensity: number
  /** Name of an imported .cube file if active. */
  customCubeName: string | null
}

export interface PhotoEditState {
  flash: FlashSettings
  skin: CleanSkinSettings
  adjustments: ToneAdjustments
  lut: LutSettings
}

export interface MaskBrushSettings {
  active: boolean
  mode: 'erase' | 'restore'
  /** Brush radius in normalized image-min-dimension percentage (1–25). */
  size: number
  /** Edge feather softness (0–100). */
  softness: number
  /** Render translucent mask visualization overlay over the preview. */
  showOverlay: boolean
}

export interface RelightProviderConfig {
  mode: RelightEngineMode
  endpointUrl: string
  model: RelightModelKind
  /** User acknowledged that external neural relighting uploads a downscaled photo to endpointUrl. */
  uploadConsent: boolean
}

export interface CustomPhotoPreset {
  id: string
  name: string
  createdAt: string
  state: PhotoEditState
}

export interface SubjectAnalysisResult {
  focusX: number
  focusY: number
  focusRadius: number
  bgMeanR: number
  bgMeanG: number
  bgMeanB: number
  skinCoverage: number
  maskWidth: number
  maskHeight: number
  /** Single-channel RGBA mask buffer (R = subject probability 0..255, G = skin prob, B = 0, A = 255). */
  maskRgba: Uint8Array
}

export interface Lut3DData {
  title: string
  size: number
  cols: number
  rows: number
  width: number
  height: number
  /** RGBA8 2D-tiled texture buffer for WebGL upload. */
  data: Uint8Array
}

export interface ExportOptions {
  format: 'image/png' | 'image/jpeg' | 'image/webp'
  quality: number // 0.5 to 1.0
  fileName: string
  /** Normalized [x, y, w, h] crop of the photo (social formats); whole photo when absent. */
  crop?: [number, number, number, number]
}

export const DEFAULT_FLASH_SETTINGS: FlashSettings = {
  enabled: false,
  intensity: 70,
  contourDepth: 55,
  ambientRetention: 78,
  edgeHarmonize: 65,
  warmth: 0,
  focusX: 0.5,
  focusY: 0.42,
  focusRadius: 0.48,
  lightX: 0,
  lightY: 0.18,
  lightZ: 1.0,
  catchlights: 0
}

export const DEFAULT_CLEAN_SKIN_SETTINGS: CleanSkinSettings = {
  deYellow: 0,
  porcelainTone: 0,
  highlightRollOff: 0,
  skinProtection: 75,
  skinClarity: 0,
  skinSmoothing: 0,
  underEyeLift: 0
}

export const DEFAULT_TONE_ADJUSTMENTS: ToneAdjustments = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  clarity: 0,
  sharpness: 0,
  grain: 0,
  vignette: 0,
  halation: 0
}

export const DEFAULT_LUT_SETTINGS: LutSettings = {
  presetId: 'none',
  intensity: 75,
  customCubeName: null
}

export function createDefaultEditState(): PhotoEditState {
  return {
    flash: { ...DEFAULT_FLASH_SETTINGS },
    skin: { ...DEFAULT_CLEAN_SKIN_SETTINGS },
    adjustments: { ...DEFAULT_TONE_ADJUSTMENTS },
    lut: { ...DEFAULT_LUT_SETTINGS }
  }
}

export function cloneEditState(state: PhotoEditState): PhotoEditState {
  return {
    flash: { ...state.flash },
    skin: { ...state.skin },
    adjustments: { ...state.adjustments },
    lut: { ...state.lut }
  }
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}
