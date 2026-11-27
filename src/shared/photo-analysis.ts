/**
 * Face-aware analysis for the photo editor (local Python worker, no network).
 *
 * The renderer sends a downscaled copy of the photo (photoAnalysisSize: about
 * 1.1 MP is plenty, masks are scaled up with linear filtering) and receives faces with
 * five landmarks plus two 8-bit grey PNG masks at the analysis size:
 * - skin: skin probability from a skin-tone model fitted to the detected faces,
 *   already limited to the subject and to smooth (non-hair) texture.
 * - subject: a soft person matte (null when no face was found).
 * Coordinates are normalized to [0, 1] of the analysed image.
 */

export const PHOTO_ANALYSIS_MAX_BYTES = 12 * 1024 * 1024
export const PHOTO_ANALYSIS_PIXELS = 1_100_000
export const PHOTO_ANALYSIS_MAX_SIDE = 4096

/** Size to send for analysis: about 1.1 MP, by pixel count so panoramas keep usable face sizes. */
export function photoAnalysisSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, Math.sqrt(PHOTO_ANALYSIS_PIXELS / Math.max(1, width * height)), PHOTO_ANALYSIS_MAX_SIDE / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export const photoAnalysisErrorCodes = ['invalid', 'unsupported_image', 'image_too_large', 'write_failed', 'engine_unavailable'] as const
export type PhotoAnalysisErrorCode = (typeof photoAnalysisErrorCodes)[number] | 'timeout' | 'superseded'

export type PhotoLandmarkName = 'right_eye' | 'left_eye' | 'nose' | 'mouth_right' | 'mouth_left'
export const PHOTO_LANDMARK_NAMES: readonly PhotoLandmarkName[] = ['right_eye', 'left_eye', 'nose', 'mouth_right', 'mouth_left']

export interface PhotoFace {
  /** [x, y, width, height], normalized. */
  box: [number, number, number, number]
  score: number
  /** Head roll from the eye line, degrees; positive is clockwise on screen. */
  roll: number
  /** The subject's right eye is on the viewer's left. */
  landmarks: Record<PhotoLandmarkName, [number, number]>
}

export type PhotoCropAspect = '9:16' | '4:5' | '1:1' | '16:9'
export const PHOTO_CROP_ASPECTS: readonly PhotoCropAspect[] = ['9:16', '4:5', '1:1', '16:9']

export interface PhotoSmartCrops {
  /** What the crops were composed around. */
  basis: 'faces' | 'subject' | 'center'
  /** Largest crop per aspect, eyes on the upper third; boxes normalized [x, y, w, h]. */
  crops: Record<PhotoCropAspect, { box: [number, number, number, number]; allFacesInside: boolean }>
}

/** Auto-correct suggestions in editor slider units (-100..100), applied before any look. */
export interface PhotoAutoAdjust {
  basis: 'faces' | 'scene'
  exposure: number
  temperature: number
  tint: number
  shadows: number
  blacks: number
  whites: number
  /** Plain-language summary, e.g. ["brighter", "cooler"]. */
  notes: string[]
}
export const PHOTO_AUTO_NOTES = ['brighter', 'darker', 'warmer', 'cooler', 'less green', 'less magenta', 'lift backlit faces', 'deeper blacks', 'brighter whites'] as const

export interface PhotoAnalysis {
  width: number
  height: number
  faces: PhotoFace[]
  /** 'faces' when the skin model was fitted to detected faces, else a generic skin range. */
  skinModel: 'faces' | 'generic'
  /** PNG bytes, 8-bit grey, width x height. */
  skinMask: Uint8Array
  /** PNG bytes, 8-bit grey, width x height; null without a detected face. */
  subjectMask: Uint8Array | null
  smartCrops: PhotoSmartCrops
  autoAdjust: PhotoAutoAdjust | null
}

export type PhotoAnalysisResult = { ok: true; analysis: PhotoAnalysis } | { ok: false; error: PhotoAnalysisErrorCode; message: string }

const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
const point = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(unit)

/** Accept only the bounded shape the worker documents. */
export function parseWorkerSummary(raw: unknown): Omit<PhotoAnalysis, 'skinMask' | 'subjectMask'> & { hasSubject: boolean } {
  const value = raw as Record<string, unknown> | null
  const width = value?.width, height = value?.height
  if (!value || !Number.isInteger(width) || !Number.isInteger(height) || (width as number) < 1 || (height as number) < 1 ||
      (width as number) > 4096 || (height as number) > 4096 || !Array.isArray(value.faces) || value.faces.length > 16 ||
      (value.skin_model !== 'faces' && value.skin_model !== 'generic') || typeof value.has_subject !== 'boolean') {
    throw new Error('Invalid photo analysis')
  }
  const faces = value.faces.map((rawFace): PhotoFace => {
    const face = rawFace as Record<string, unknown> | null
    const box = face?.box, landmarks = face?.landmarks as Record<string, unknown> | undefined
    if (!face || !Array.isArray(box) || box.length !== 4 || !box.every(unit) || !unit(face.score) ||
        typeof face.roll !== 'number' || !Number.isFinite(face.roll) || Math.abs(face.roll) > 180 ||
        !landmarks || typeof landmarks !== 'object' || !PHOTO_LANDMARK_NAMES.every((name) => point(landmarks[name]))) {
      throw new Error('Invalid photo analysis')
    }
    return {
      box: box as [number, number, number, number],
      score: face.score,
      roll: face.roll,
      landmarks: Object.fromEntries(PHOTO_LANDMARK_NAMES.map((name) => [name, landmarks[name]])) as PhotoFace['landmarks']
    }
  })
  const rawCrops = value.smart_crops as Record<string, unknown> | null
  const cropMap = rawCrops?.crops as Record<string, unknown> | undefined
  if (!rawCrops || !['faces', 'subject', 'center'].includes(rawCrops.basis as string) || !cropMap || typeof cropMap !== 'object') {
    throw new Error('Invalid photo analysis')
  }
  const crops = Object.fromEntries(PHOTO_CROP_ASPECTS.map((aspect) => {
    const crop = cropMap[aspect] as Record<string, unknown> | undefined
    const box = crop?.box
    if (!crop || !Array.isArray(box) || box.length !== 4 || !box.every(unit) || (box[2] as number) <= 0 || (box[3] as number) <= 0 ||
        typeof crop.all_faces_inside !== 'boolean') {
      throw new Error('Invalid photo analysis')
    }
    return [aspect, { box: box as [number, number, number, number], allFacesInside: crop.all_faces_inside }]
  })) as PhotoSmartCrops['crops']
  return {
    width: width as number, height: height as number, faces, skinModel: value.skin_model, hasSubject: value.has_subject,
    smartCrops: { basis: rawCrops.basis as PhotoSmartCrops['basis'], crops },
    autoAdjust: parseAutoAdjust(value.auto_adjust)
  }
}

const slider = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= -100 && (v as number) <= 100

/** Optional: older engines send none. Anything malformed is dropped, not trusted. */
function parseAutoAdjust(raw: unknown): PhotoAutoAdjust | null {
  const v = raw as Record<string, unknown> | null | undefined
  if (!v || typeof v !== 'object') return null
  const keys = ['exposure', 'temperature', 'tint', 'shadows', 'blacks', 'whites'] as const
  if ((v.basis !== 'faces' && v.basis !== 'scene') || !keys.every((k) => slider(v[k])) || !Array.isArray(v.notes)) return null
  const notes = v.notes.filter((n): n is string => (PHOTO_AUTO_NOTES as readonly unknown[]).includes(n)).slice(0, 9)
  return {
    basis: v.basis, notes,
    exposure: v.exposure as number, temperature: v.temperature as number, tint: v.tint as number,
    shadows: v.shadows as number, blacks: v.blacks as number, whites: v.whites as number
  }
}

/** PNG, JPEG or WebP by signature; the worker decodes nothing else. */
export function imageExtension(bytes: Uint8Array): 'png' | 'jpg' | 'webp' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'webp'
  return null
}

export function photoAnalysisMessage(code: PhotoAnalysisErrorCode): string {
  switch (code) {
    case 'unsupported_image': return 'This image could not be read. Try a PNG or JPEG.'
    case 'image_too_large': return 'This image is too large to analyze.'
    case 'engine_unavailable': return 'The photo engine is unavailable. Open Settings and run System check.'
    case 'timeout': return 'Face analysis took too long and was stopped.'
    case 'superseded': return 'A newer analysis replaced this one.'
    default: return 'Face analysis failed. Effects still work without it.'
  }
}
