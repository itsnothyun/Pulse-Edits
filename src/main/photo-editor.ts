import { BrowserWindow, dialog, ipcMain } from 'electron'
import { writeFile } from 'fs/promises'
import { assertTrustedSender, authorizeMedia, isWebUrl } from './security'
import { logger } from './logger'
import { imageExtension } from '../shared/photo-analysis'
import type {
  PhotoRelightRequest,
  PhotoRelightResponse,
  PhotoSaveExportRequest,
  PhotoSaveExportResponse
} from '../shared/photo-editor'

const MAX_EXPORT_DATA_URL_BYTES = 45 * 1024 * 1024
// A full-resolution 48 MP PNG is ~60-120 MB; raw bytes travel without base64.
const MAX_EXPORT_BYTES = 256 * 1024 * 1024
const EXPORT_SIGNATURES: Record<PhotoSaveExportRequest['format'], 'png' | 'jpg' | 'webp'> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp'
}
const MAX_RELIGHT_PAYLOAD_BYTES = 20 * 1024 * 1024
const RELIGHT_TIMEOUT_MS = 45_000

const FORMAT_FILTERS: Record<PhotoSaveExportRequest['format'], { name: string; extensions: string[] }> = {
  'image/png': { name: 'PNG Image', extensions: ['png'] },
  'image/jpeg': { name: 'JPEG Image', extensions: ['jpg', 'jpeg'] },
  'image/webp': { name: 'WebP Image', extensions: ['webp'] }
}

function decodeImageDataUrl(dataUrl: string, maxBytes: number): Buffer {
  const match = dataUrl.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/)
  if (!match) {
    throw new Error('Invalid encoded image payload')
  }
  const buffer = Buffer.from(match[2], 'base64')
  if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) {
    throw new Error('Exported image exceeds the supported size limit')
  }
  return buffer
}

function sanitizeFileName(name: string): string {
  const cleaned = Array.from(name)
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join('')
    .replace(/[<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return cleaned || 'bridgeclip-photo'
}

function validateRelightRequest(raw: unknown): PhotoRelightRequest {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid relight request')
  const req = raw as Record<string, unknown>
  if (!isWebUrl(req.endpointUrl)) {
    throw new Error('Enter a valid HTTP or HTTPS relighting endpoint URL')
  }
  if (typeof req.imageDataUrl !== 'string' || !req.imageDataUrl.startsWith('data:image/')) {
    throw new Error('Invalid source image for relighting')
  }
  if (req.imageDataUrl.length > MAX_RELIGHT_PAYLOAD_BYTES) {
    throw new Error('Source image is too large for external relighting')
  }
  const model = req.model === 'cft' || req.model === 'ic-light' || req.model === 'custom' ? req.model : 'cft'
  const strength = typeof req.strength === 'number' && Number.isFinite(req.strength) ? Math.min(1, Math.max(0, req.strength)) : 0.7
  const preserveBackground =
    typeof req.preserveBackground === 'number' && Number.isFinite(req.preserveBackground)
      ? Math.min(1, Math.max(0, req.preserveBackground))
      : 0.78
  const apiKey = typeof req.apiKey === 'string' && req.apiKey.trim().length > 0 ? req.apiKey.trim().slice(0, 512) : undefined

  return {
    endpointUrl: req.endpointUrl,
    apiKey,
    model,
    imageDataUrl: req.imageDataUrl,
    strength,
    preserveBackground
  }
}

export async function callExternalRelightEndpoint(raw: unknown): Promise<PhotoRelightResponse> {
  let req: PhotoRelightRequest
  try {
    req = validateRelightRequest(raw)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid relighting configuration' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), RELIGHT_TIMEOUT_MS)

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    }
    if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`

    const response = await fetch(req.endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        image: req.imageDataUrl,
        model: req.model,
        strength: req.strength,
        preserve_background: req.preserveBackground
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      return { ok: false, error: `Relighting server returned HTTP ${response.status}` }
    }

    const body = (await response.json()) as Record<string, unknown>
    const rawImage =
      typeof body.image === 'string'
        ? body.image
        : typeof body.image_base64 === 'string'
          ? body.image_base64.startsWith('data:image/')
            ? body.image_base64
            : `data:image/png;base64,${body.image_base64}`
          : null

    if (!rawImage || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(rawImage)) {
      return { ok: false, error: 'Relighting server did not return a valid base64 image' }
    }

    return { ok: true, relitImageDataUrl: rawImage.replace(/\s+/g, '') }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, error: 'Relighting server timed out' }
    }
    logger.warn('photo.relight.failed', { model: req.model })
    return { ok: false, error: 'Could not reach the relighting endpoint' }
  } finally {
    clearTimeout(timer)
  }
}

export function registerPhotoEditorIpc(getMainWindow: () => BrowserWindow | null): void {
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedSender(event, getMainWindow())
      return listener(event, ...args)
    })

  handle('photo:selectImage', async () => {
    const window = getMainWindow()
    if (!window) return null
    const result = await dialog.showOpenDialog(window, {
      properties: ['openFile'],
      title: 'Open Photo',
      filters: [
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return authorizeMedia(result.filePaths[0])
  })

  handle('photo:saveExport', async (_event, raw: unknown): Promise<PhotoSaveExportResponse> => {
    const window = getMainWindow()
    if (!window) return { saved: false, error: 'Window unavailable' }
    if (!raw || typeof raw !== 'object') return { saved: false, error: 'Invalid export payload' }
    const req = raw as PhotoSaveExportRequest
    const filter = FORMAT_FILTERS[req.format]
    if (!filter || (typeof req.dataUrl !== 'string' && !(req.bytes instanceof Uint8Array)) || typeof req.defaultFileName !== 'string') {
      return { saved: false, error: 'Unsupported export format' }
    }

    let bytes: Buffer
    try {
      if (req.bytes instanceof Uint8Array) {
        if (req.bytes.byteLength === 0 || req.bytes.byteLength > MAX_EXPORT_BYTES) throw new Error('Exported image exceeds the supported size limit')
        bytes = Buffer.from(req.bytes.buffer, req.bytes.byteOffset, req.bytes.byteLength)
      } else {
        bytes = decodeImageDataUrl(req.dataUrl as string, MAX_EXPORT_DATA_URL_BYTES)
      }
      // The file must be what its extension says.
      if (imageExtension(bytes) !== EXPORT_SIGNATURES[req.format]) throw new Error('Exported image does not match the chosen format')
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : 'Invalid image data' }
    }

    const safeName = sanitizeFileName(req.defaultFileName)
    const result = await dialog.showSaveDialog(window, {
      title: 'Export Full-Resolution Photo',
      defaultPath: `${safeName}.${filter.extensions[0]}`,
      filters: [filter]
    })
    if (result.canceled || !result.filePath) {
      return { saved: false, canceled: true }
    }

    await writeFile(result.filePath, bytes)
    return { saved: true, path: result.filePath }
  })

  handle('photo:relight', (_event, raw: unknown) => callExternalRelightEndpoint(raw))
}
