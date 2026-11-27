import { PHOTO_CROP_ASPECTS, type PhotoCropAspect, type PhotoSmartCrops } from '../../../shared/photo-analysis'

export type ExportFrame = 'original' | PhotoCropAspect

export interface FramePlan {
  frame: ExportFrame
  label: string
  /** Normalized [x, y, w, h] of the photo; null for the whole photo. */
  box: [number, number, number, number] | null
  width: number
  height: number
  allFacesInside: boolean
  /** File-name suffix, e.g. "-9x16". */
  suffix: string
}

const LABELS: Record<ExportFrame, string> = {
  original: 'Original', '9:16': '9:16 Story', '4:5': '4:5 Post', '1:1': '1:1 Square', '16:9': '16:9 Wide'
}
const RATIO: Record<PhotoCropAspect, number> = { '9:16': 9 / 16, '4:5': 4 / 5, '1:1': 1, '16:9': 16 / 9 }

/** Largest centred crop at an aspect: the fallback when the photo was not analysed. */
function centred(aspect: number, width: number, height: number): [number, number, number, number] {
  const cw = Math.min(width, height * aspect), ch = cw / aspect
  return [(width - cw) / 2 / width, (height - ch) / 2 / height, cw / width, ch / height]
}

/** Every export frame for a photo, with its output size in pixels. */
export function exportFrames(width: number, height: number, smart: PhotoSmartCrops | null): FramePlan[] {
  const plans: FramePlan[] = [{ frame: 'original', label: LABELS.original, box: null, width, height, allFacesInside: true, suffix: '' }]
  for (const aspect of PHOTO_CROP_ASPECTS) {
    const crop = smart?.crops[aspect]
    const box = crop?.box ?? centred(RATIO[aspect], width, height)
    const px = cropPixels(box, width, height)
    plans.push({ frame: aspect, label: LABELS[aspect], box, width: px.w, height: px.h, allFacesInside: crop?.allFacesInside ?? true, suffix: `-${aspect.replace(':', 'x')}` })
  }
  return plans
}

/** Integer pixel rectangle of a normalized box, clamped to the photo. */
export function cropPixels(box: [number, number, number, number], width: number, height: number): { x: number; y: number; w: number; h: number } {
  const x = Math.max(0, Math.min(width - 1, Math.round(box[0] * width)))
  const y = Math.max(0, Math.min(height - 1, Math.round(box[1] * height)))
  const w = Math.max(1, Math.min(width - x, Math.round(box[2] * width)))
  const h = Math.max(1, Math.min(height - y, Math.round(box[3] * height)))
  return { x, y, w, h }
}
