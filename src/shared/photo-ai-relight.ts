/**
 * AI relighting in Stills. An image model re-imagines the light; the renderer keeps the
 * original's detail and takes only the new light from the result (see light-transfer.ts).
 */

export type AiRelightPresetId = 'soft-flash' | 'golden-hour' | 'studio-key' | 'window-light' | 'neon-night' | 'overcast'

export interface AiRelightPreset {
  id: AiRelightPresetId
  label: string
  hint: string
  /** The light to describe to the model. The keep-everything-else rules are added in main. */
  light: string
}

export const AI_RELIGHT_PRESETS: readonly AiRelightPreset[] = [
  {
    id: 'soft-flash',
    label: 'Soft flash',
    hint: 'Bright, even on-camera flash',
    light: 'a soft on-camera flash slightly above the lens: bright, even, flattering light on the face with gentle fall-off into the background, crisp catchlights, natural skin'
  },
  {
    id: 'golden-hour',
    label: 'Golden hour',
    hint: 'Low warm sun from the side',
    light: 'low golden-hour sunlight from the side and slightly behind: warm amber key light, a glowing rim on the hair and shoulders, soft warm shadows'
  },
  {
    id: 'studio-key',
    label: 'Studio key',
    hint: 'Sculpted 45° softbox',
    light: 'a large studio softbox at 45 degrees to one side and above: sculpted portrait light with a soft triangle of light on the far cheek, controlled shadows, neutral white balance'
  },
  {
    id: 'window-light',
    label: 'Window light',
    hint: 'Soft daylight from a window',
    light: 'soft diffused daylight from a large window to one side: cool-neutral light, smooth gradual shadows, calm natural look'
  },
  {
    id: 'neon-night',
    label: 'Neon night',
    hint: 'Magenta and cyan city glow',
    light: 'night city neon: a magenta light from one side and a cyan light from the other, coloured rim light on the hair and jaw, rich contrast'
  },
  {
    id: 'overcast',
    label: 'Overcast',
    hint: 'Shadowless open shade',
    light: 'bright overcast open shade: soft shadowless light, open even face, lifted shadows, true colours'
  }
] as const

export const DEFAULT_AI_RELIGHT_MODEL = 'google/gemini-nano-banana-2.1'
export const LOCAL_IC_LIGHT_MODEL_ID = 'local/ic-light'
export const LOCAL_IC_LIGHT_LICENSE_NAME = 'CreativeML OpenRAIL-M' as const

export function isLocalAiRelightModel(model: string): boolean {
  return model.startsWith('local/')
}

export type LocalRelightStage =
  | 'idle'
  | 'creating_venv'
  | 'installing_deps'
  | 'downloading_weights'
  | 'verifying'
  | 'ready'
  | 'error'
  | 'removing'

export interface LocalRelightStatus {
  installed: boolean
  installing: boolean
  /** Overall install progress in [0, 1]. */
  progress: number
  stage: LocalRelightStage
  /** Exact total weight download size in bytes from the pinned manifest. */
  totalSizeBytes: number
  /** Verified bytes currently present on disk from the pinned manifest. */
  installedSizeBytes: number
  /** Approximate additional disk footprint for the optional Python runtime venv. */
  venvEstimatedBytes: number
  /** Detected compute device ('mps' | 'cuda' | 'cpu') when probed, else null. */
  device: string | null
  licenseName: typeof LOCAL_IC_LIGHT_LICENSE_NAME
  error: string | null
}

/** The longest side sent to the provider. Light is low-frequency: more pixels only cost more. */
export const AI_RELIGHT_UPLOAD_LONG_SIDE = 1536
export const AI_RELIGHT_MAX_UPLOAD_BYTES = 8 * 1024 * 1024
export const AI_RELIGHT_MAX_MASK_BYTES = 8 * 1024 * 1024
export const AI_RELIGHT_MAX_NOTE = 240

export interface AiRelightModel {
  id: string
  name: string
}

export interface AiRelightRequest {
  /** JPEG or PNG of the photo, at most AI_RELIGHT_UPLOAD_LONG_SIDE on its long side. */
  image: Uint8Array
  width: number
  height: number
  model: string
  preset: AiRelightPresetId
  /** Optional extra direction from the user, e.g. "light from the left". */
  note?: string
  /** Optional grayscale PNG subject matte from photo:analyze (used by local IC-Light). */
  subjectMask?: Uint8Array
}

export type AiRelightResult =
  | { ok: true; image: Uint8Array; mediaType: string; model: string; cost: number | null }
  | { ok: false; error: string; needsKey?: boolean }

export function isAiRelightPresetId(value: unknown): value is AiRelightPresetId {
  return AI_RELIGHT_PRESETS.some((preset) => preset.id === value)
}

/** The full instruction sent to the model: the light, then what must not change. */
export function aiRelightPrompt(preset: AiRelightPresetId, note = ''): string {
  const light = AI_RELIGHT_PRESETS.find((p) => p.id === preset)?.light ?? AI_RELIGHT_PRESETS[0].light
  const extra = note.trim() ? ` Extra direction: ${note.trim()}.` : ''
  return (
    `Relight this photograph with ${light}.${extra} ` +
    'Change only the lighting. Keep exactly the same people, faces, identity, expressions, pose, hair, ' +
    'clothing, background, framing, camera angle and composition. Do not add, remove, move or restyle anything. ' +
    'Keep it a photorealistic photograph with the same lens and sharpness.'
  )
}

/** Concise lighting prompt tailored for foreground-conditioned IC-Light diffusion. */
export function localIcLightPrompt(preset: AiRelightPresetId, note = ''): string {
  const light = AI_RELIGHT_PRESETS.find((p) => p.id === preset)?.light ?? AI_RELIGHT_PRESETS[0].light
  const extra = note.trim() ? `, ${note.trim()}` : ''
  return `${light}${extra}, photorealistic photography, natural skin texture, detailed lighting`
}

/** Nearest aspect ratio a model accepts, or 'auto' when it can follow the input. */
export function pickAspectRatio(width: number, height: number, supported: readonly string[]): string | null {
  if (!supported.length) return null
  if (supported.includes('auto')) return 'auto'
  const target = Math.log(width / height)
  let best: string | null = null
  let bestDistance = Infinity
  for (const value of supported) {
    const [w, h] = value.split(':').map(Number)
    if (!(w > 0 && h > 0)) continue
    const distance = Math.abs(Math.log(w / h) - target)
    if (distance < bestDistance) { best = value; bestDistance = distance }
  }
  return best
}

/** The smallest resolution tier that still describes the light well. */
export function pickResolution(supported: readonly string[]): string | null {
  for (const tier of ['1K', '1.5K', '2K', '768']) if (supported.includes(tier)) return tier
  return null
}
