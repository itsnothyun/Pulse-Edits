import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage } from 'electron'
import { lookup } from 'dns/promises'
import { closeSync, existsSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { assertTrustedSender, authorizeMedia, isWebUrl } from './security'
import { assertPublicWebUrl } from './network-policy'
import { logger } from './logger'
import { imageExtension } from '../shared/photo-analysis'
import type {
  PhotoRelightKeyStatus,
  PhotoRelightRequest,
  PhotoRelightResponse,
  PhotoSaveExportRequest,
  PhotoSaveExportResponse,
  PhotoSetRelightKeyResponse
} from '../shared/photo-editor'

const MAX_EXPORT_DATA_URL_BYTES = 45 * 1024 * 1024
// A full-resolution 48 MP PNG is ~60-120 MB; raw bytes travel without base64.
const MAX_EXPORT_BYTES = 256 * 1024 * 1024
const EXPORT_SIGNATURES: Record<PhotoSaveExportRequest['format'], 'png' | 'jpg' | 'webp'> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp'
}
const MAX_RELIGHT_PAYLOAD_BYTES = 20 * 1024 * 1024
const MAX_RELIGHT_RESPONSE_BYTES = 32 * 1024 * 1024
const MAX_RECIPE_CLIPBOARD_BYTES = 64 * 1024
const RELIGHT_TIMEOUT_MS = 45_000
const RELIGHT_ENV_KEY = 'BRIDGECLIP_RELIGHT_API_KEY'
const RELIGHT_KEY_FILE = 'photo-relight-key.json'

interface PersistedRelightSecret {
  version: 1
  scheme: 'safeStorage'
  value: string
}

function canUseSafeStorage(): boolean {
  return Boolean(
    app?.isReady?.() &&
    safeStorage?.isEncryptionAvailable?.() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend?.() !== 'basic_text')
  )
}

function getRelightKeyPath(): string {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
  return join(dir, RELIGHT_KEY_FILE)
}

function readSavedRelightApiKey(): string {
  if (!app?.getPath) return ''
  const path = getRelightKeyPath()
  if (!existsSync(path)) return ''
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as Partial<PersistedRelightSecret>
    if (raw.scheme !== 'safeStorage' || typeof raw.value !== 'string' || !raw.value) return ''
    if (!canUseSafeStorage()) return ''
    return safeStorage.decryptString(Buffer.from(raw.value, 'base64')).trim()
  } catch {
    return ''
  }
}

export function loadRelightApiKey(): string {
  const saved = readSavedRelightApiKey()
  if (saved) return saved
  const fromEnv = process.env[RELIGHT_ENV_KEY]
  return typeof fromEnv === 'string' ? fromEnv.trim() : ''
}

export function getRelightKeyStatus(): PhotoRelightKeyStatus {
  if (readSavedRelightApiKey()) return { hasApiKey: true, source: 'saved' }
  const fromEnv = process.env[RELIGHT_ENV_KEY]
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    return { hasApiKey: true, source: 'env' }
  }
  return { hasApiKey: false, source: 'none' }
}

export function setRelightApiKey(rawValue: unknown): PhotoSetRelightKeyResponse {
  if (typeof rawValue !== 'string' || rawValue.length > 512 || rawValue.includes('\0')) {
    return { ok: false, error: 'Invalid API key value' }
  }
  const trimmed = rawValue.trim()
  const path = getRelightKeyPath()
  if (!trimmed) {
    if (existsSync(path)) unlinkSync(path)
    return { ok: true, status: getRelightKeyStatus() }
  }
  if (!canUseSafeStorage()) {
    return {
      ok: false,
      error: 'Secure key storage is unavailable. Unlock your OS keychain or set BRIDGECLIP_RELIGHT_API_KEY in the environment.'
    }
  }
  const payload: PersistedRelightSecret = {
    version: 1,
    scheme: 'safeStorage',
    value: safeStorage.encryptString(trimmed).toString('base64')
  }
  const tempPath = `${path}.${randomUUID()}.tmp`
  let fd: number | undefined
  try {
    fd = openSync(tempPath, 'wx', 0o600)
    writeFileSync(fd, JSON.stringify(payload), { encoding: 'utf-8' })
    fchmodSync(fd, 0o600)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(tempPath, path)
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (existsSync(tempPath)) unlinkSync(tempPath)
  }
  return { ok: true, status: getRelightKeyStatus() }
}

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

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  return clean === '127.0.0.1' || clean === '::1' || clean === 'localhost'
}

function isLoopbackAddress(address: string): boolean {
  return address === '127.0.0.1' || address === '::1'
}

/**
 * Validate the external relighting endpoint against SSRF and plaintext credential exposure:
 * - Only explicit loopback workers (127.0.0.1, ::1, localhost resolving strictly to loopback) may use HTTP.
 * - Remote endpoints must use HTTPS and resolve strictly to public routable IP addresses (network-policy.ts).
 * - Embedded URL credentials are always rejected.
 */
export async function assertSafeRelightUrl(rawUrl: string): Promise<void> {
  if (!isWebUrl(rawUrl)) {
    throw new Error('Enter a valid HTTP or HTTPS relighting endpoint URL')
  }
  const parsed = new URL(rawUrl)
  if (parsed.username || parsed.password) {
    throw new Error('Relighting endpoint URL must not contain embedded credentials')
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if (isLoopbackHost(host)) {
    if (host === 'localhost') {
      const addresses = await lookup(host, { all: true })
      if (!addresses.length || addresses.some(({ address }) => !isLoopbackAddress(address))) {
        throw new Error('Localhost relighting endpoint must resolve strictly to loopback')
      }
    }
    return
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Remote relighting endpoints must use HTTPS')
  }
  await assertPublicWebUrl(rawUrl)
}

async function readBoundedResponseJson(response: Response, maxBytes: number): Promise<Record<string, unknown>> {
  const contentLengthHeader = response.headers?.get?.('content-length')
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel?.().catch(() => {})
      throw new Error('Relighting response exceeded the maximum allowed size')
    }
  }

  let text: string
  const reader = response.body?.getReader?.()
  if (reader) {
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          throw new Error('Relighting response exceeded the maximum allowed size')
        }
        chunks.push(value)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    text = Buffer.concat(chunks, totalBytes).toString('utf8')
  } else if (typeof response.arrayBuffer === 'function') {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      throw new Error('Relighting response exceeded the maximum allowed size')
    }
    text = buf.toString('utf8')
  } else if (typeof response.text === 'function') {
    text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Relighting response exceeded the maximum allowed size')
    }
  } else {
    throw new Error('Relighting server returned an unreadable response')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Relighting server returned invalid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Relighting server returned an unexpected response shape')
  }
  return parsed as Record<string, unknown>
}

function validateRelightRequest(raw: unknown): PhotoRelightRequest {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid relight request')
  const req = raw as Record<string, unknown>
  if (Object.hasOwn(req, 'apiKey') && req.apiKey !== undefined && req.apiKey !== '') {
    throw new Error('Relighting API keys must be stored in the main process, not sent from the renderer')
  }
  if (!isWebUrl(req.endpointUrl)) {
    throw new Error('Enter a valid HTTP or HTTPS relighting endpoint URL')
  }
  if (typeof req.imageDataUrl !== 'string' || !req.imageDataUrl.startsWith('data:image/')) {
    throw new Error('Invalid source image for relighting')
  }
  if (req.imageDataUrl.length > MAX_RELIGHT_PAYLOAD_BYTES) {
    throw new Error('Source image is too large for external relighting')
  }
  const model = req.model === 'cft' || req.model === 'ic-light' || req.model === 'custom' ? req.model : 'ic-light'
  const strength = typeof req.strength === 'number' && Number.isFinite(req.strength) ? Math.min(1, Math.max(0, req.strength)) : 0.7
  const preserveBackground =
    typeof req.preserveBackground === 'number' && Number.isFinite(req.preserveBackground)
      ? Math.min(1, Math.max(0, req.preserveBackground))
      : 0.78

  return {
    endpointUrl: req.endpointUrl,
    model,
    imageDataUrl: req.imageDataUrl,
    strength,
    preserveBackground
  }
}

export interface RelightCallOptions {
  fetchImpl?: typeof fetch
  getApiKey?: () => string
  maxResponseBytes?: number
  validateUrl?: (url: string) => Promise<void>
}

export async function callExternalRelightEndpoint(
  raw: unknown,
  options: RelightCallOptions = {}
): Promise<PhotoRelightResponse> {
  let req: PhotoRelightRequest
  try {
    req = validateRelightRequest(raw)
    await (options.validateUrl ?? assertSafeRelightUrl)(req.endpointUrl)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid relighting configuration' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), RELIGHT_TIMEOUT_MS)
  const fetchFn = options.fetchImpl ?? fetch
  const maxBytes = options.maxResponseBytes ?? MAX_RELIGHT_RESPONSE_BYTES

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    }
    const apiKey = (options.getApiKey ?? loadRelightApiKey)().trim()
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

    const response = await fetchFn(req.endpointUrl, {
      method: 'POST',
      headers,
      redirect: 'error',
      body: JSON.stringify({
        image: req.imageDataUrl,
        model: req.model,
        strength: req.strength,
        preserve_background: req.preserveBackground
      }),
      signal: controller.signal
    })

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel?.().catch(() => {})
      return { ok: false, error: 'Relighting endpoint redirects are not allowed' }
    }

    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {})
      return { ok: false, error: `Relighting server returned HTTP ${response.status}` }
    }

    const body = await readBoundedResponseJson(response, maxBytes)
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
    if (error instanceof Error && /exceeded the maximum allowed size|invalid JSON|unexpected response shape|unreadable response/i.test(error.message)) {
      return { ok: false, error: error.message }
    }
    if (error instanceof Error && /redirect/i.test(error.message)) {
      return { ok: false, error: 'Relighting endpoint redirects are not allowed' }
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
  handle('photo:relightKeyStatus', () => getRelightKeyStatus())
  handle('photo:setRelightApiKey', (_event, value: unknown) => setRelightApiKey(value))
  handle('photo:copyRecipeText', async (_event, rawText: unknown): Promise<boolean> => {
    if (typeof rawText !== 'string' || Buffer.byteLength(rawText, 'utf8') > MAX_RECIPE_CLIPBOARD_BYTES) {
      return false
    }
    await clipboard.writeText(rawText)
    return true
  })
  handle('photo:readRecipeText', async (): Promise<string | null> => {
    const text = await clipboard.readText()
    if (!text || Buffer.byteLength(text, 'utf8') > MAX_RECIPE_CLIPBOARD_BYTES) return null
    return text
  })
}
