import { mkdir, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { loadSettings } from './settings-store'
import { imageExtension } from '../shared/photo-analysis'

const MAX_IMAGES = 20
const MAX_BYTES = 64 * 1024 * 1024

export interface SaveStillsResult { paths: string[]; folder: string }

/** A file-name stem from user text: no separators, control characters or dot-only names. */
function safeStem(name: unknown): string {
  const raw = typeof name === 'string' ? name : ''
  const cleaned = Array.from(raw).filter((ch) => ch.charCodeAt(0) >= 32).join('')
    .replace(/[<>:"/\\|?*]+/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80)
  return cleaned || 'Still'
}

function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Save an exported still, or a collage's slides in order, into the library's
 * Stills folder (`<output>/Stills/<date>/`), so they show up as library media
 * and can be posted. Never overwrites: a taken name gets " 2", " 3", ...
 */
export async function saveStills(raw: unknown): Promise<SaveStillsResult> {
  const request = raw as { name?: unknown; images?: unknown } | null
  const images = request?.images
  if (!Array.isArray(images) || images.length === 0 || images.length > MAX_IMAGES) throw new Error(`Save 1 to ${MAX_IMAGES} images at a time.`)
  const files = images.map((img) => {
    if (!(img instanceof Uint8Array) || img.byteLength === 0 || img.byteLength > MAX_BYTES) throw new Error('An image is empty or too large to save.')
    const ext = imageExtension(img)
    if (ext !== 'jpg' && ext !== 'png') throw new Error('Stills are saved as JPEG or PNG.')
    return { bytes: img, ext }
  })
  const folder = join(loadSettings().outputDirectory, 'Stills', today())
  await mkdir(folder, { recursive: true })
  const stem = safeStem(request?.name)
  for (let n = 1; n < 1000; n++) {
    const base = n === 1 ? stem : `${stem} ${n}`
    const names = files.map((f, i) => (files.length > 1 ? `${base} - ${String(i + 1).padStart(2, '0')}.${f.ext}` : `${base}.${f.ext}`))
    const paths = names.map((name) => join(folder, name))
    const written: string[] = []
    try {
      // 'wx': fail rather than overwrite; on a clash try the next number.
      for (const [i, path] of paths.entries()) {
        await writeFile(path, files[i].bytes, { flag: 'wx', mode: 0o644 })
        written.push(path)
      }
      return { paths, folder }
    } catch (error) {
      // Never leave half a carousel behind.
      await Promise.all(written.map((path) => rm(path, { force: true })))
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new Error('Could not find a free file name in the Stills folder.')
}
