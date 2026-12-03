import { app, ipcMain, type BrowserWindow } from 'electron'
import { createHash } from 'crypto'
import { existsSync } from 'fs'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'fs/promises'
import { fileURLToPath } from 'url'
import { join } from 'path'
import { logger } from '../logger'
import { assertTrustedSender, authorizeMedia } from '../security'
import { TrendingError, type RawTrendingSound, type TrendingAdapter } from './adapter'
import { creativeCenterAdapter } from './creative-center'
import { keyedAdapter, loadSourceConfig, publicSourceConfig, saveSourceConfig, type PublicSourceConfig } from './keyed-source'
import {
  cleanName, cleanTag, DEFAULT_TRENDING_QUERY, isTrendingQuery, MAX_SAVED_SOUNDS, MAX_TAGS, TRENDING_MESSAGES,
  type SavedSound, type TrendingChart, type TrendingErrorCode, type TrendingIpcResult, type TrendingQuery, type TrendingResult,
  type TrendingSound, type TrendingStatus
} from '../../shared/trending-sounds'

/**
 * Trending chart cache, rate limits, covers, previews and the Saved list.
 *
 * - A chart is read at most once a day per source/country/period; the result
 *   (validated, covers inlined) is written to userData/trending-sounds/charts.
 * - When a read fails, the last good chart is shown with its fetched time.
 *   Automatic re-reads back off for 30 minutes; a manual Retry is allowed every
 *   2 minutes. One read runs at a time.
 * - Preview and "Use" URLs stay in main: the renderer only names a sound id.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const AUTO_BACKOFF_MS = 30 * 60 * 1000
const MANUAL_GAP_MS = 2 * 60 * 1000
const MAX_COVER_BYTES = 400 * 1024
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024
const MAX_PREVIEW_FILES = 60

type StoredSound = TrendingSound & { previewUrl: string | null }
interface StoredChart extends Omit<TrendingChart, 'sounds'> { version: 1; sounds: StoredSound[] }
type StoredSaved = SavedSound & { previewUrl: string | null }

function root(): string { return join(app.getPath('userData'), 'trending-sounds') }
function chartFile(source: string, q: TrendingQuery): string { return join(root(), 'charts', `${source}-${q.country}-${q.period}.json`) }
function savedFile(): string { return join(root(), 'saved.json') }
function previewDir(): string { return join(root(), 'previews') }

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(value), { mode: 0o600 })
  await rename(temp, path)
}

export function activeAdapter(): TrendingAdapter {
  return loadSourceConfig().active === 'keyed' ? keyedAdapter : creativeCenterAdapter
}

// ---- covers -------------------------------------------------------------

async function fetchBytes(adapter: TrendingAdapter, url: string, kind: 'cover' | 'preview', max: number, types: RegExp): Promise<{ bytes: Buffer; type: string } | null> {
  try {
    await adapter.assertMediaUrl(url, kind)
    if (url.startsWith('file:///')) {
      const path = fileURLToPath(url)
      const bytes = await readFile(path)
      if (bytes.byteLength > max) return null
      const ext = path.split('.').pop()?.toLowerCase() ?? ''
      const type = ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav' } as Record<string, string>)[ext] ?? ''
      return types.test(type) ? { bytes, type } : null
    }
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const length = Number(response.headers.get('content-length') ?? 0)
    if (!response.ok || !types.test(type) || length > max) { await response.body?.cancel(); return null }
    const bytes = Buffer.from(await response.arrayBuffer())
    return bytes.byteLength > max ? null : { bytes, type }
  } catch { return null }
}

async function coverDataUrl(adapter: TrendingAdapter, url: string | null): Promise<string | null> {
  if (!url) return null
  const got = await fetchBytes(adapter, url, 'cover', MAX_COVER_BYTES, /^image\/(jpeg|png|webp)$/)
  return got ? `data:${got.type};base64,${got.bytes.toString('base64')}` : null
}

async function withCovers(adapter: TrendingAdapter, rows: RawTrendingSound[]): Promise<StoredSound[]> {
  const out: StoredSound[] = new Array(rows.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < rows.length) {
      const i = next++
      const r = rows[i]
      out[i] = {
        id: r.id, title: r.title, artist: r.artist, durationSeconds: r.durationSeconds, cover: await coverDataUrl(adapter, r.coverUrl),
        rank: r.rank, rankDelta: r.rankDelta, isNew: r.isNew, pageUrl: r.pageUrl, useUrl: r.useUrl, hasPreview: Boolean(r.previewUrl), previewUrl: r.previewUrl
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  return out
}

// ---- chart --------------------------------------------------------------

async function readChart(source: string, q: TrendingQuery): Promise<StoredChart | null> {
  try {
    const data = JSON.parse(await readFile(chartFile(source, q), 'utf8')) as StoredChart
    if (data?.version !== 1 || !Array.isArray(data.sounds) || typeof data.fetchedAt !== 'string') return null
    return data
  } catch { return null }
}

/** Preview URLs stay in main. */
function stripPreview<T extends { previewUrl: string | null }>(value: T): Omit<T, 'previewUrl'> {
  const copy: Partial<T> = { ...value }
  delete copy.previewUrl
  return copy as Omit<T, 'previewUrl'>
}

function publicChart(chart: StoredChart): TrendingChart {
  return { source: chart.source, query: chart.query, fetchedAt: chart.fetchedAt, sounds: chart.sounds.map(stripPreview) }
}

/** Last attempt per chart key (memory + file, so a restart does not hammer the source). */
interface Attempt { at: number; code: TrendingErrorCode | 'ok' }
let attempts: Record<string, Attempt> | null = null
async function attemptLog(): Promise<Record<string, Attempt>> {
  if (attempts) return attempts
  try { attempts = JSON.parse(await readFile(join(root(), 'attempts.json'), 'utf8')) as Record<string, Attempt> } catch { attempts = {} }
  return attempts
}
async function recordAttempt(key: string, code: Attempt['code']): Promise<void> {
  const log = await attemptLog()
  log[key] = { at: Date.now(), code }
  await writeJson(join(root(), 'attempts.json'), log).catch(() => {})
}

const STATUS_FOR: Partial<Record<TrendingErrorCode, TrendingStatus>> = { retired: 'retired', offline: 'offline', not_configured: 'not_configured' }

function failureResult(adapter: TrendingAdapter, cached: StoredChart | null, code: TrendingErrorCode, retryAfter: number | null, detail?: string): TrendingResult {
  const status: TrendingStatus = STATUS_FOR[code] ?? (cached ? 'stale' : 'error')
  let message = detail && code === 'not_configured' ? detail : TRENDING_MESSAGES[code]
  if (code === 'offline' && !cached) message = 'You are offline, and no chart has been saved yet.'
  return { chart: cached ? publicChart(cached) : null, status, message, retryAfter: retryAfter ? new Date(retryAfter).toISOString() : null, source: adapter.info }
}

let inflight: Promise<TrendingResult> | null = null
let inflightKey = ''

export async function getTrendingChart(rawQuery: unknown, force = false): Promise<TrendingResult> {
  const query: TrendingQuery = isTrendingQuery(rawQuery) ? { country: rawQuery.country, period: rawQuery.period } : DEFAULT_TRENDING_QUERY
  const adapter = activeAdapter()
  const key = `${adapter.info.id}-${query.country}-${query.period}`
  if (inflight && inflightKey === key) return inflight
  if (inflight) await inflight.catch(() => {})
  const cached = await readChart(adapter.info.id, query)
  const log = await attemptLog()
  const last = log[key]
  const now = Date.now()
  const age = cached ? now - Date.parse(cached.fetchedAt) : Infinity

  if (!force && cached && age < DAY_MS) return { chart: publicChart(cached), status: 'fresh', message: null, retryAfter: null, source: adapter.info }
  if (last && force && now - last.at < MANUAL_GAP_MS) {
    // A manual Retry too soon: keep showing what the last attempt showed.
    const shown = last.code === 'ok' ? null : failureResult(adapter, cached, last.code, null)
    return {
      chart: cached ? publicChart(cached) : null, status: shown?.status ?? (cached ? 'fresh' : 'error'),
      message: TRENDING_MESSAGES.rate_limited, retryAfter: new Date(last.at + MANUAL_GAP_MS).toISOString(), source: adapter.info
    }
  }
  if (last && !force && last.code !== 'ok' && now - last.at < AUTO_BACKOFF_MS) {
    return failureResult(adapter, cached, last.code, last.at + MANUAL_GAP_MS)
  }

  inflightKey = key
  inflight = (async (): Promise<TrendingResult> => {
    const controller = new AbortController()
    try {
      const rows = await adapter.fetchChart(query, controller.signal)
      if (!rows.length) throw new TrendingError('invalid_response')
      const chart: StoredChart = { version: 1, source: adapter.info, query, fetchedAt: new Date().toISOString(), sounds: await withCovers(adapter, rows) }
      await writeJson(chartFile(adapter.info.id, query), chart)
      await recordAttempt(key, 'ok')
      logger.info('trending.chart.loaded', { source: adapter.info.id, country: query.country, period: query.period, sounds: rows.length })
      return { chart: publicChart(chart), status: 'fresh', message: null, retryAfter: null, source: adapter.info }
    } catch (error) {
      const code: TrendingErrorCode = error instanceof TrendingError ? error.code : 'failed'
      await recordAttempt(key, code)
      logger.warn('trending.chart.failed', { source: adapter.info.id, code })
      return failureResult(adapter, cached, code, Date.now() + MANUAL_GAP_MS, error instanceof TrendingError ? error.message : undefined)
    } finally { inflight = null; inflightKey = '' }
  })()
  return inflight
}

// ---- saved --------------------------------------------------------------

async function readSaved(): Promise<StoredSaved[]> {
  try {
    const data = JSON.parse(await readFile(savedFile(), 'utf8')) as { version?: number; items?: unknown }
    if (data.version !== 1 || !Array.isArray(data.items)) return []
    return data.items.filter((s): s is StoredSaved => !!s && typeof s === 'object' && typeof (s as StoredSaved).id === 'string' && typeof (s as StoredSaved).title === 'string')
      .map((s) => ({ ...s, tags: Array.isArray(s.tags) ? s.tags.map(cleanTag).filter((t): t is string => !!t).slice(0, MAX_TAGS) : [], name: cleanName(s.name) }))
      .slice(0, MAX_SAVED_SOUNDS)
  } catch { return [] }
}
async function writeSaved(items: StoredSaved[]): Promise<SavedSound[]> {
  await writeJson(savedFile(), { version: 1, items })
  return items.map(publicSaved)
}
function publicSaved(s: StoredSaved): SavedSound { return stripPreview(s) }

export async function listSaved(): Promise<SavedSound[]> { return (await readSaved()).map(publicSaved) }

/** Every chart file on disk, newest first (a saved sound may come from any country/period). */
async function findChartSound(id: string): Promise<StoredSound | null> {
  let names: string[] = []
  try { names = await readdir(join(root(), 'charts')) } catch { return null }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      const chart = JSON.parse(await readFile(join(root(), 'charts', name), 'utf8')) as StoredChart
      const hit = chart.sounds?.find((s) => s.id === id)
      if (hit) return hit
    } catch { /* skip */ }
  }
  return null
}

function validId(id: unknown): id is string { return typeof id === 'string' && /^(cc|keyed):[\w.:-]{1,80}$/.test(id) }

export async function saveSound(id: unknown): Promise<SavedSound[]> {
  if (!validId(id)) throw new TrendingError('not_found')
  const items = await readSaved()
  if (items.some((s) => s.id === id)) return items.map(publicSaved)
  const sound = await findChartSound(id)
  if (!sound) throw new TrendingError('not_found')
  if (items.length >= MAX_SAVED_SOUNDS) throw new TrendingError('failed', `Saved holds up to ${MAX_SAVED_SOUNDS} sounds. Remove some first.`)
  const saved: StoredSaved = {
    id: sound.id, title: sound.title, name: null, artist: sound.artist, durationSeconds: sound.durationSeconds, cover: sound.cover,
    useUrl: sound.useUrl, pageUrl: sound.pageUrl, hasPreview: sound.hasPreview, previewUrl: sound.previewUrl, tags: [],
    source: id.startsWith('keyed:') ? 'keyed' : 'creative-center', savedAt: new Date().toISOString()
  }
  return writeSaved([saved, ...items])
}

export async function updateSaved(id: unknown, patch: unknown): Promise<SavedSound[]> {
  if (!validId(id) || !patch || typeof patch !== 'object') throw new TrendingError('not_found')
  const p = patch as { name?: unknown; tags?: unknown }
  const items = await readSaved()
  const item = items.find((s) => s.id === id)
  if (!item) throw new TrendingError('not_found')
  if ('name' in p) item.name = cleanName(p.name)
  if ('tags' in p) {
    if (!Array.isArray(p.tags)) throw new TrendingError('failed')
    item.tags = [...new Set(p.tags.map(cleanTag).filter((t): t is string => !!t))].slice(0, MAX_TAGS)
  }
  return writeSaved(items)
}

export async function removeSaved(id: unknown): Promise<SavedSound[]> {
  if (!validId(id)) throw new TrendingError('not_found')
  return writeSaved((await readSaved()).filter((s) => s.id !== id))
}

/** Reorder to `ids` (a permutation of the saved ids); unknown ids are ignored, missing ones keep their order at the end. */
export async function reorderSaved(ids: unknown): Promise<SavedSound[]> {
  if (!Array.isArray(ids) || ids.length > MAX_SAVED_SOUNDS) throw new TrendingError('failed')
  const items = await readSaved()
  const byId = new Map(items.map((s) => [s.id, s]))
  const ordered: StoredSaved[] = []
  for (const id of ids) { const s = typeof id === 'string' ? byId.get(id) : undefined; if (s) { ordered.push(s); byId.delete(id as string) } }
  return writeSaved([...ordered, ...byId.values()])
}

// ---- previews -----------------------------------------------------------

const PREVIEW_EXT: Record<string, string> = { 'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.m4a', 'audio/wav': '.wav', 'audio/x-wav': '.wav' }

/** Download (once) a short preview into userData and authorize it for the local-file protocol. Returns the path. */
export async function previewSound(id: unknown): Promise<string> {
  if (!validId(id)) throw new TrendingError('not_found')
  const sound = (await findChartSound(id)) ?? (await readSaved()).find((s) => s.id === id) ?? null
  if (!sound) throw new TrendingError('not_found')
  if (!sound.previewUrl) throw new TrendingError('no_preview')
  const stem = createHash('sha256').update(`${id}\n${sound.previewUrl}`).digest('hex').slice(0, 24)
  await mkdir(previewDir(), { recursive: true, mode: 0o700 })
  for (const ext of ['.mp3', '.m4a', '.wav']) {
    const path = join(previewDir(), stem + ext)
    if (existsSync(path)) return authorizeMedia(path)
  }
  const adapter = id.startsWith('keyed:') ? keyedAdapter : creativeCenterAdapter
  let got: { bytes: Buffer; type: string } | null
  if (sound.previewUrl.startsWith('file:///')) {
    await adapter.assertMediaUrl(sound.previewUrl, 'preview')
    const src = fileURLToPath(sound.previewUrl)
    const ext = src.slice(src.lastIndexOf('.')).toLowerCase()
    if (!['.mp3', '.m4a', '.wav'].includes(ext) || (await stat(src)).size > MAX_PREVIEW_BYTES) throw new TrendingError('no_preview')
    const dest = join(previewDir(), stem + ext)
    await copyFile(src, dest)
    await prunePreviews()
    return authorizeMedia(dest)
  } else got = await fetchBytes(adapter, sound.previewUrl, 'preview', MAX_PREVIEW_BYTES, /^audio\/(mpeg|mp3|mp4|x-m4a|aac|wav|x-wav)$/)
  if (!got) throw new TrendingError('no_preview')
  const dest = join(previewDir(), stem + (PREVIEW_EXT[got.type] ?? '.mp3'))
  await writeFile(dest, got.bytes, { mode: 0o600 })
  await prunePreviews()
  return authorizeMedia(dest)
}

async function prunePreviews(): Promise<void> {
  try {
    const names = await readdir(previewDir())
    if (names.length <= MAX_PREVIEW_FILES) return
    const files = await Promise.all(names.map(async (n) => ({ n, t: (await stat(join(previewDir(), n))).mtimeMs })))
    files.sort((a, b) => a.t - b.t)
    for (const f of files.slice(0, files.length - MAX_PREVIEW_FILES)) await rm(join(previewDir(), f.n), { force: true })
  } catch { /* best effort */ }
}

/** The video link "Use" sends through the link import; it comes from main's copy, not the renderer. */
export async function resolveUseLink(id: unknown): Promise<string> {
  if (!validId(id)) throw new TrendingError('not_found')
  const sound = (await findChartSound(id)) ?? (await readSaved()).find((s) => s.id === id) ?? null
  if (!sound?.useUrl) throw new TrendingError('not_found', 'This sound has no public video to take the audio from.')
  return sound.useUrl
}

// ---- IPC ----------------------------------------------------------------

async function wrap<T>(fn: () => Promise<T> | T): Promise<TrendingIpcResult<T>> {
  try { return { ok: true, value: await fn() } } catch (error) {
    if (error instanceof TrendingError) return { ok: false, code: error.code, message: error.message !== error.code ? error.message : TRENDING_MESSAGES[error.code] }
    logger.warn('trending.ipc.error', { name: (error as Error)?.name ?? 'unknown' })
    return { ok: false, code: 'failed', message: TRENDING_MESSAGES.failed }
  }
}

export function registerTrendingIpc(getMainWindow: () => BrowserWindow | null): void {
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => { assertTrustedSender(event, getMainWindow()); return listener(event, ...args) })
  handle('trending:chart', (_e, query: unknown, force: unknown) => getTrendingChart(query, force === true))
  handle('trending:preview', (_e, id: unknown) => wrap(() => previewSound(id)))
  handle('trending:useLink', (_e, id: unknown) => wrap(() => resolveUseLink(id)))
  handle('trending:saved', () => listSaved())
  handle('trending:save', (_e, id: unknown) => wrap(() => saveSound(id)))
  handle('trending:updateSaved', (_e, id: unknown, patch: unknown) => wrap(() => updateSaved(id, patch)))
  handle('trending:removeSaved', (_e, id: unknown) => wrap(() => removeSaved(id)))
  handle('trending:reorderSaved', (_e, ids: unknown) => wrap(() => reorderSaved(ids)))
  handle('trending:source', () => publicSourceConfig())
  handle('trending:setSource', (_e, update: unknown) => wrap((): PublicSourceConfig => saveSourceConfig((update && typeof update === 'object' ? update : {}) as Record<string, unknown>)))
}
