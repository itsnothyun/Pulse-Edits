// Posting Stills (photos, collages, carousels, stories) to Instagram through
// the user's own Zernio workspace. Shared by main (authoritative checks) and
// the renderer (inline hints).
//
// Limits from docs.zernio.com (Instagram › Media, Posts; checked November 2026):
// JPEG or PNG, 8 MB per image; carousels up to 20 items that all take the first
// item's aspect ratio; a Story is one image with contentType 'story'; feed
// images from 4:5 (tallest) to 1.91:1 (widest) — the docs also list 9:16, but
// say images outside the feed range must be Stories, so tall images go there.

import type { PostTarget, PostTiming } from './zernio-posts'

const MB = 1024 * 1024
export const INSTAGRAM_PHOTO_MAX_BYTES = 8 * MB
export const INSTAGRAM_CAROUSEL_MAX = 20
export const INSTAGRAM_FEED_MIN_ASPECT = 4 / 5
export const INSTAGRAM_FEED_MAX_ASPECT = 1.91
export const INSTAGRAM_COLLABORATORS_MAX = 3
export const INSTAGRAM_ALT_TEXT_MAX = 1000

export interface PostPhotosRequest {
  /** Chosen by the renderer; a retry with the same id reuses uploads and replays safely. */
  attemptId: string
  /** 1–20 library images (JPEG/PNG), in slide order. */
  imagePaths: string[]
  /** For the post history (e.g. the photo or collage name). */
  title: string
  caption: string
  targets: PostTarget[]
  timing: PostTiming
  instagram: {
    /** Post as a Story (one image; no caption is shown). */
    story: boolean
    /** Accessibility text for every image (feed and carousels only). */
    altText?: string
    firstComment?: string
    collaborators?: string[]
  }
}

export interface PhotoInfo { width: number; height: number; bytes: number; type: 'jpeg' | 'png' | 'other' }

/** Width/height from a JPEG (SOF) or PNG (IHDR) header; null if not one of those. */
export function imageHeaderSize(bytes: Uint8Array): { type: 'jpeg' | 'png'; width: number; height: number } | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return { type: 'png', width: v.getUint32(16), height: v.getUint32(20) }
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue }
      const marker = bytes[i + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
      const length = (bytes[i + 2] << 8) | bytes[i + 3]
      // Start-of-frame markers carry the size (not DHT c4, JPG c8, DAC cc).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'jpeg', height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] }
      }
      if (length < 2) return null
      i += 2 + length
    }
  }
  return null
}

/** What stops these images from posting to Instagram, in plain words; empty when fine. */
export function instagramPhotoProblems(images: PhotoInfo[], story: boolean): string[] {
  const problems: string[] = []
  if (images.length === 0) return ['Choose at least one photo.']
  if (story && images.length > 1) problems.push('An Instagram Story takes one photo. Post a carousel to the feed instead, or choose one photo.')
  if (images.length > INSTAGRAM_CAROUSEL_MAX) problems.push(`Instagram carousels take up to ${INSTAGRAM_CAROUSEL_MAX} photos; this has ${images.length}.`)
  images.forEach((img, i) => {
    const which = images.length > 1 ? `Slide ${i + 1}` : 'The photo'
    if (img.type === 'other') problems.push(`${which} isn’t a JPEG or PNG. Export it as JPEG to post it.`)
    if (img.bytes > INSTAGRAM_PHOTO_MAX_BYTES) problems.push(`${which} is ${(img.bytes / MB).toFixed(1)} MB; Instagram takes up to 8 MB. Export it as JPEG.`)
  })
  if (!story) {
    const first = images[0]
    const aspect = first.width / Math.max(1, first.height)
    if (aspect < INSTAGRAM_FEED_MIN_ASPECT - 0.01) problems.push('This photo is taller than 4:5, the tallest shape Instagram shows in the feed. Post it as a Story, or export a 4:5 crop.')
    if (aspect > INSTAGRAM_FEED_MAX_ASPECT + 0.01) problems.push('This photo is wider than 1.91:1, the widest shape Instagram shows in the feed. Export a 4:5 or 1:1 crop.')
    if (images.some((img) => Math.abs(img.width / Math.max(1, img.height) - aspect) > 0.01)) {
      problems.push('Every slide in a carousel takes the first slide’s shape. Use slides of the same size.')
    }
  }
  return problems
}
