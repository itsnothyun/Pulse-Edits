import type { PhotoAnalysis, PhotoAnalysisResult } from '../../../shared/photo-analysis'
import { photoAnalysisSize } from '../../../shared/photo-analysis'
import type { SubjectAnalysisResult } from './types'
import { clamp } from './types'

/**
 * Bridges the local face analysis (main-process Python worker) into the WebGL
 * engine's existing SubjectAnalysisResult: R = subject matte, G = fitted skin.
 * The colour-only analyzeImageSubject stays as the instant first pass and the
 * fallback when there is no face or the engine is unavailable.
 */

export interface FaceAwareAnalysis {
  subject: SubjectAnalysisResult
  analysis: PhotoAnalysis
}

/** Pixels at mask size: subject and skin (0..255 grey) plus the photo's RGBA for the background colour. */
export interface FaceMaskPixels {
  width: number
  height: number
  subject: Uint8ClampedArray | Uint8Array
  skin: Uint8ClampedArray | Uint8Array
  photo: Uint8ClampedArray | Uint8Array
}

/** Pure: build the engine's mask record from decoded masks. Exported for tests. */
export function buildFaceAwareSubject(analysis: Pick<PhotoAnalysis, 'faces' | 'width' | 'height'>, px: FaceMaskPixels): SubjectAnalysisResult {
  const n = px.width * px.height
  const maskRgba = new Uint8Array(n * 4)
  let bgR = 0, bgG = 0, bgB = 0, bgCount = 0, skinSum = 0
  for (let i = 0; i < n; i++) {
    const s = px.subject[i], k = px.skin[i], p = i * 4
    maskRgba[p] = s
    maskRgba[p + 1] = k
    maskRgba[p + 3] = 255
    skinSum += k
    if (s < 40) { bgR += px.photo[p]; bgG += px.photo[p + 1]; bgB += px.photo[p + 2]; bgCount++ }
  }
  // Flash anchor: area-weighted centre of the faces, a little below the eyes;
  // radius covers the largest face with head-and-shoulders room. Radius is in
  // image-height units, as the shader expects.
  let wx = 0, wy = 0, wsum = 0, maxH = 0
  for (const face of analysis.faces) {
    const [x, y, w, h] = face.box
    const weight = w * h
    wx += (x + w / 2) * weight
    wy += (y + h * 0.55) * weight
    wsum += weight
    maxH = Math.max(maxH, h)
  }
  const focusX = wsum > 0 ? wx / wsum : 0.5
  const focusY = wsum > 0 ? wy / wsum : 0.42
  const spread = analysis.faces.length > 1
    ? Math.max(...analysis.faces.map((f) => Math.abs(f.box[0] + f.box[2] / 2 - focusX))) * (analysis.width / analysis.height)
    : 0
  const fallback = [0.12, 0.11, 0.14]
  return {
    focusX,
    focusY,
    focusRadius: clamp(maxH * 1.7 + spread, 0.14, 0.95),
    bgMeanR: bgCount ? bgR / bgCount / 255 : fallback[0],
    bgMeanG: bgCount ? bgG / bgCount / 255 : fallback[1],
    bgMeanB: bgCount ? bgB / bgCount / 255 : fallback[2],
    skinCoverage: skinSum / Math.max(1, n) / 255,
    maskWidth: px.width,
    maskHeight: px.height,
    maskRgba
  }
}

/**
 * No faces found: keep the colour estimate of the subject (Flash still lights the
 * main object) but clear its skin channel, so warm food, wood or sand is not
 * "protected" from the grade as if it were skin.
 */
export function withoutSkin(subject: SubjectAnalysisResult): SubjectAnalysisResult {
  const maskRgba = new Uint8Array(subject.maskRgba)
  for (let i = 1; i < maskRgba.length; i += 4) maskRgba[i] = 0
  return { ...subject, maskRgba, skinCoverage: 0 }
}

async function decodeGrey(png: Uint8Array, width: number, height: number): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }))
  try {
    const rgba = drawPixels(bitmap, width, height)
    const grey = new Uint8ClampedArray(width * height)
    for (let i = 0; i < grey.length; i++) grey[i] = rgba[i * 4]
    return grey
  } finally {
    bitmap.close()
  }
}

function drawPixels(source: CanvasImageSource, width: number, height: number): Uint8ClampedArray {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas 2D unavailable')
  ctx.drawImage(source, 0, 0, width, height)
  return ctx.getImageData(0, 0, width, height).data
}

function encodeForAnalysis(image: CanvasImageSource, width: number, height: number): Promise<Uint8Array> {
  const size = photoAnalysisSize(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.reject(new Error('Canvas 2D unavailable'))
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  // JPEG at high quality: a fraction of a PNG's size, and analysis is colour statistics.
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (!blob) return reject(new Error('Could not encode the photo'))
    blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject)
  }, 'image/jpeg', 0.94))
}

export type FaceAnalysisOutcome =
  | { kind: 'faces'; result: FaceAwareAnalysis }
  | { kind: 'no-faces'; analysis: PhotoAnalysis }
  | { kind: 'unavailable'; message: string }
  | { kind: 'superseded' }

type AnalyzeFn = (bytes: Uint8Array) => Promise<PhotoAnalysisResult>

/** Run the local face analysis for an image already loaded in the editor. */
export async function runFaceAnalysis(image: CanvasImageSource, width: number, height: number, analyze: AnalyzeFn | undefined): Promise<FaceAnalysisOutcome> {
  if (!analyze) return { kind: 'unavailable', message: 'Face analysis is not available in this build.' }
  const response = await analyze(await encodeForAnalysis(image, width, height))
  if (!response.ok) return response.error === 'superseded' ? { kind: 'superseded' } : { kind: 'unavailable', message: response.message }
  const { analysis } = response
  if (!analysis.faces.length || !analysis.subjectMask) return { kind: 'no-faces', analysis }
  const [subject, skin] = await Promise.all([
    decodeGrey(analysis.subjectMask, analysis.width, analysis.height),
    decodeGrey(analysis.skinMask, analysis.width, analysis.height)
  ])
  const photo = drawPixels(image, analysis.width, analysis.height)
  return {
    kind: 'faces',
    result: { analysis, subject: buildFaceAwareSubject(analysis, { width: analysis.width, height: analysis.height, subject, skin, photo }) }
  }
}
