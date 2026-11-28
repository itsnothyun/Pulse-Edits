import { ipcMain, type BrowserWindow } from 'electron'
import { assertTrustedSender } from './security'
import { assertPublicWebUrl } from './network-policy'
import { readResponseText } from './http-response'
import { loadSettings } from './settings-store'
import { logger } from './logger'
import { imageExtension } from '../shared/photo-analysis'
import { isModelId } from '../shared/openrouter-models'
import {
  AI_RELIGHT_MAX_MASK_BYTES,
  AI_RELIGHT_MAX_NOTE,
  AI_RELIGHT_MAX_UPLOAD_BYTES,
  AI_RELIGHT_UPLOAD_LONG_SIDE,
  LOCAL_IC_LIGHT_MODEL_ID,
  aiRelightPrompt,
  isAiRelightPresetId,
  isLocalAiRelightModel,
  pickAspectRatio,
  pickResolution,
  type AiRelightModel,
  type AiRelightRequest,
  type AiRelightResult
} from '../shared/photo-ai-relight'
import { isLocalRelightInstalled, runLocalIcLight } from './photo-local-relight'

const OPENROUTER = 'https://openrouter.ai/api/v1'
const CATALOG_MS = 10 * 60 * 1000
const RELIGHT_TIMEOUT_MS = 150_000
const MAX_RESPONSE_BYTES = 48 * 1024 * 1024
const MAX_IMAGE_BYTES = 32 * 1024 * 1024

interface CatalogEntry extends AiRelightModel {
  aspectRatios: string[]
  resolutions: string[]
  outputFormats: string[]
}

let catalog: { models: CatalogEntry[]; at: number } | null = null
let pendingCatalog: Promise<CatalogEntry[]> | null = null

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function enumValues(param: unknown): string[] {
  const values = record(param).values
  return Array.isArray(values) ? values.filter((v): v is string => typeof v === 'string' && v.length <= 16) : []
}

function cleanName(raw: unknown, id: string): string {
  if (typeof raw !== 'string') return id
  return Array.from(raw.slice(0, 120)).filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join('') || id
}

/** Image models that take a source photo (image edit), from GET /images/models. */
export function parseRelightModels(value: unknown): CatalogEntry[] {
  const data = record(value).data
  if (!Array.isArray(data) || data.length > 5000) throw new Error('OpenRouter returned an invalid image model list.')
  const models = new Map<string, CatalogEntry>()
  for (const entry of data) {
    const raw = record(entry)
    if (!isModelId(raw.id)) continue
    const architecture = record(raw.architecture)
    const inputs = Array.isArray(architecture.input_modalities) ? architecture.input_modalities : []
    const outputs = Array.isArray(architecture.output_modalities) ? architecture.output_modalities : []
    const params = record(raw.supported_parameters)
    const refs = record(params.input_references)
    if (!inputs.includes('image') || !outputs.includes('image') || !(Number(refs.max) >= 1)) continue
    models.set(raw.id, {
      id: raw.id,
      name: cleanName(raw.name, raw.id),
      aspectRatios: enumValues(params.aspect_ratio),
      resolutions: enumValues(params.resolution),
      outputFormats: enumValues(params.output_format)
    })
  }
  return [...models.values()].sort((a, b) => a.name.localeCompare(b.name))
}

async function relightCatalog(fetchImpl: typeof fetch, refresh = false): Promise<CatalogEntry[]> {
  if (!refresh && catalog && Date.now() - catalog.at < CATALOG_MS) return catalog.models
  if (pendingCatalog) return pendingCatalog
  pendingCatalog = (async () => {
    // Public, read-only list: no key leaves the main process for it.
    const response = await fetchImpl(`${OPENROUTER}/images/models`, {
      redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' }
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Could not load the AI relight models. Check your connection and try again.')
    }
    const models = parseRelightModels(JSON.parse(await readResponseText(response, 4 * 1024 * 1024)))
    if (!models.length) throw new Error('OpenRouter lists no image editing models right now.')
    catalog = { models, at: Date.now() }
    return models
  })()
  try { return await pendingCatalog } finally { pendingCatalog = null }
}

export function localIcLightModelOption(platform: NodeJS.Platform = process.platform): AiRelightModel {
  return {
    id: LOCAL_IC_LIGHT_MODEL_ID,
    name: platform === 'darwin' ? 'IC-Light (on this Mac)' : 'IC-Light (local)'
  }
}

export interface ListAiRelightModelsOptions {
  isLocalInstalled?: () => boolean
  platform?: NodeJS.Platform
}

export async function listAiRelightModels(
  refresh: unknown = false,
  fetchImpl: typeof fetch = fetch,
  options: ListAiRelightModelsOptions = {}
): Promise<AiRelightModel[]> {
  const localInstalled = (options.isLocalInstalled ?? isLocalRelightInstalled)()
  const localModels = localInstalled ? [localIcLightModelOption(options.platform)] : []
  try {
    const models = await relightCatalog(fetchImpl, refresh === true)
    return [...localModels, ...models.map(({ id, name }) => ({ id, name }))]
  } catch (error) {
    if (localModels.length > 0) return localModels
    throw error
  }
}

function parseRequest(raw: unknown): AiRelightRequest {
  const req = record(raw)
  if (!(req.image instanceof Uint8Array) || req.image.byteLength === 0 || req.image.byteLength > AI_RELIGHT_MAX_UPLOAD_BYTES) {
    throw new Error('The photo to relight is missing or too large.')
  }
  const kind = imageExtension(Buffer.from(req.image.buffer, req.image.byteOffset, req.image.byteLength))
  if (kind !== 'jpg' && kind !== 'png') throw new Error('Send the photo as JPEG or PNG.')
  const width = Number(req.width), height = Number(req.height)
  const longSide = Math.max(width, height)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 16 || longSide > AI_RELIGHT_UPLOAD_LONG_SIDE) {
    throw new Error('Invalid photo size for AI relighting.')
  }
  if (!isModelId(req.model)) throw new Error('Choose an AI relight model.')
  if (!isAiRelightPresetId(req.preset)) throw new Error('Choose a lighting look.')
  if (req.note !== undefined && (typeof req.note !== 'string' || req.note.length > AI_RELIGHT_MAX_NOTE)) {
    throw new Error(`Keep the light direction under ${AI_RELIGHT_MAX_NOTE} characters.`)
  }
  let subjectMask: Uint8Array | undefined
  if (req.subjectMask !== undefined) {
    if (!(req.subjectMask instanceof Uint8Array) || req.subjectMask.byteLength === 0 || req.subjectMask.byteLength > AI_RELIGHT_MAX_MASK_BYTES) {
      throw new Error('Invalid subject mask for AI relighting.')
    }
    const maskKind = imageExtension(Buffer.from(req.subjectMask.buffer, req.subjectMask.byteOffset, req.subjectMask.byteLength))
    if (maskKind !== 'png') throw new Error('Subject mask must be PNG.')
    subjectMask = req.subjectMask
  }
  const note = typeof req.note === 'string' ? Array.from(req.note).filter((ch) => ch.charCodeAt(0) >= 32).join('') : ''
  return { image: req.image, width, height, model: req.model, preset: req.preset, note, subjectMask }
}

function providerError(status: number, body: string): string {
  let message = ''
  try { message = String(record(record(JSON.parse(body)).error).message ?? '') } catch { /* not JSON */ }
  message = message.replace(/\s+/g, ' ').slice(0, 200)
  if (status === 401) return 'OpenRouter rejected the API key. Check it in Settings.'
  if (status === 402) return 'Your OpenRouter balance is too low for this image model.'
  if (status === 429) return 'OpenRouter is rate limiting. Try again in a moment.'
  if (status === 400 && message) return `The model refused the request: ${message}`
  return message ? `AI relight failed (HTTP ${status}): ${message}` : `AI relight failed (HTTP ${status}).`
}

async function downloadResultUrl(url: string, fetchImpl: typeof fetch, signal: AbortSignal): Promise<Buffer> {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('The model returned an unusable image link.')
  await assertPublicWebUrl(url)
  const response = await fetchImpl(url, { redirect: 'error', signal })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Could not download the relit image.')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Could not download the relit image.')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_IMAGE_BYTES) { await reader.cancel(); throw new Error('The relit image is too large.') }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  return Buffer.concat(chunks)
}

export interface AiRelightOptions {
  fetchImpl?: typeof fetch
  getApiKey?: () => string
  runLocalRelight?: (request: AiRelightRequest) => Promise<AiRelightResult>
}

/** Send the photo and a lighting brief to a local IC-Light worker or OpenRouter image model. */
export async function aiRelight(raw: unknown, options: AiRelightOptions = {}): Promise<AiRelightResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  let req: AiRelightRequest
  try { req = parseRequest(raw) } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid AI relight request.' }
  }

  if (isLocalAiRelightModel(req.model)) {
    if (req.model !== LOCAL_IC_LIGHT_MODEL_ID) {
      return { ok: false, error: 'Unsupported local relighting model.' }
    }
    return (options.runLocalRelight ?? runLocalIcLight)(req)
  }

  const apiKey = (options.getApiKey ?? (() => loadSettings().openrouterApiKey))().trim()
  if (!apiKey) return { ok: false, needsKey: true, error: 'Add your OpenRouter API key in Settings to use AI relighting.' }

  let model: CatalogEntry | undefined
  try {
    model = (await relightCatalog(fetchImpl)).find((m) => m.id === req.model)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Could not load the AI relight models.' }
  }
  if (!model) return { ok: false, error: 'That model no longer edits photos on OpenRouter. Pick another one.' }

  const mime = imageExtension(Buffer.from(req.image.buffer, req.image.byteOffset, req.image.byteLength)) === 'png' ? 'image/png' : 'image/jpeg'
  const body: Record<string, unknown> = {
    model: model.id,
    prompt: aiRelightPrompt(req.preset, req.note),
    input_references: [{ type: 'image_url', image_url: { url: `data:${mime};base64,${Buffer.from(req.image).toString('base64')}` } }],
    n: 1,
    response_format: 'b64_json'
  }
  const aspect = pickAspectRatio(req.width, req.height, model.aspectRatios)
  if (aspect) body.aspect_ratio = aspect
  const resolution = pickResolution(model.resolutions)
  if (resolution) body.resolution = resolution
  if (model.outputFormats.includes('png')) body.output_format = 'png'

  const signal = AbortSignal.timeout(RELIGHT_TIMEOUT_MS)
  try {
    const response = await fetchImpl(`${OPENROUTER}/images`, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'HTTP-Referer': 'https://github.com/bridge-mind/bridgeclip',
        'X-Title': 'BridgeClip'
      },
      body: JSON.stringify(body)
    })
    const text = await readResponseText(response, MAX_RESPONSE_BYTES, 'The relit image is too large.')
    if (!response.ok) return { ok: false, needsKey: response.status === 401, error: providerError(response.status, text) }
    const parsed = record(JSON.parse(text))
    const first = record(Array.isArray(parsed.data) ? parsed.data[0] : undefined)
    let image: Buffer
    if (typeof first.b64_json === 'string' && first.b64_json) {
      const b64 = first.b64_json.replace(/^data:image\/[a-z]+;base64,/, '')
      if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new Error('The model returned an unreadable image.')
      image = Buffer.from(b64, 'base64')
    } else if (typeof first.url === 'string' && first.url) {
      image = await downloadResultUrl(first.url, fetchImpl, signal)
    } else {
      return { ok: false, error: 'The model returned no image. Try another model or look.' }
    }
    const kind = imageExtension(image)
    if (image.byteLength === 0 || image.byteLength > MAX_IMAGE_BYTES || (kind !== 'png' && kind !== 'jpg' && kind !== 'webp')) {
      return { ok: false, error: 'The model returned an unreadable image.' }
    }
    const usage = record(parsed.usage)
    const cost = typeof usage.cost === 'number' && Number.isFinite(usage.cost) ? usage.cost : null
    const mediaType = kind === 'png' ? 'image/png' : kind === 'jpg' ? 'image/jpeg' : 'image/webp'
    return { ok: true, image: new Uint8Array(image), mediaType, model: model.id, cost }
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return { ok: false, error: 'The AI relight took too long. Try again or pick a faster model.' }
    }
    if (error instanceof Error && /too large|unreadable|unusable|download the relit/.test(error.message)) {
      return { ok: false, error: error.message }
    }
    logger.warn('photo.aiRelight.failed', { model: req.model })
    return { ok: false, error: 'Could not reach OpenRouter. Check your connection.' }
  }
}

export function registerAiRelightIpc(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('photo:aiRelightModels', (event, refresh: unknown) => {
    assertTrustedSender(event, getMainWindow())
    return listAiRelightModels(refresh)
  })
  ipcMain.handle('photo:aiRelight', (event, request: unknown) => {
    assertTrustedSender(event, getMainWindow())
    return aiRelight(request)
  })
}

/** Test hook: forget the cached model list. */
export function resetAiRelightCatalog(): void {
  catalog = null
  pendingCatalog = null
}
