import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { assertPublicWebUrl } from '../network-policy'
import {
  cleanHttpsUrl, cleanInt, cleanText, cleanUseUrl, MAX_CHART_SIZE, TrendingError,
  type RawTrendingSound, type TrendingAdapter
} from './adapter'
import type { PublicTrendingSource, TrendingSourceId } from '../../shared/trending-sounds'

export type PublicSourceConfig = PublicTrendingSource

/**
 * A keyed (paid) trending-sounds source, with no provider hard-coded. The
 * owner points it at an HTTPS endpoint and an API key (Sounds panel → Source).
 * Pulse Edit calls `GET <endpoint>?country=PH&period=7&limit=50` with
 * `Authorization: Bearer <key>` and expects the documented JSON shape
 * (docs/trending-sounds.md):
 *
 *   { "sounds": [ { "id", "title", "artist", "durationSeconds", "coverUrl",
 *       "rank", "rankDelta", "isNew", "pageUrl", "useUrl", "previewUrl" } ] }
 *
 * A provider whose API differs gets either a tiny proxy that maps to this
 * shape, or its own adapter next to this one. The key is stored encrypted with
 * the OS keychain (safeStorage) and never reaches the renderer.
 */

export interface SourceConfig {
  active: TrendingSourceId
  endpoint: string
  apiKey: string
}


function configPath(): string {
  const dir = join(app.getPath('userData'), 'trending-sounds')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
  return join(dir, 'source.json')
}

export function loadSourceConfig(): SourceConfig {
  try {
    const raw = JSON.parse(readFileSync(configPath(), 'utf8')) as Record<string, unknown>
    let apiKey = ''
    if (typeof raw.apiKey === 'string' && raw.apiKey && safeStorage.isEncryptionAvailable()) {
      try { apiKey = safeStorage.decryptString(Buffer.from(raw.apiKey, 'base64')) } catch { apiKey = '' }
    }
    return {
      active: raw.active === 'keyed' ? 'keyed' : 'creative-center',
      endpoint: typeof raw.endpoint === 'string' ? cleanEndpoint(raw.endpoint) ?? '' : '',
      apiKey
    }
  } catch { return { active: 'creative-center', endpoint: '', apiKey: '' } }
}

export function publicSourceConfig(config = loadSourceConfig()): PublicSourceConfig {
  return { active: config.active, endpoint: config.endpoint, keyConfigured: Boolean(config.apiKey) }
}

/** https only, no credentials in the URL, no fragment; query parameters are added per call. */
export function cleanEndpoint(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > 1024 || /\s/.test(text)) return null
  try {
    const url = new URL(text)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null
    return url.toString()
  } catch { return null }
}

/** Save the source choice. `apiKey` undefined keeps the stored key, '' clears it. */
export function saveSourceConfig(update: { active?: unknown; endpoint?: unknown; apiKey?: unknown }): PublicSourceConfig {
  const current = loadSourceConfig()
  const active: TrendingSourceId = update.active === 'keyed' ? 'keyed' : update.active === 'creative-center' ? 'creative-center' : current.active
  let endpoint = current.endpoint
  if (update.endpoint !== undefined) {
    if (update.endpoint === '') endpoint = ''
    else {
      const clean = cleanEndpoint(update.endpoint)
      if (!clean) throw new TrendingError('not_configured', 'Use an https:// address without a user name or password.')
      endpoint = clean
    }
  }
  let apiKey = current.apiKey
  if (update.apiKey !== undefined) {
    if (typeof update.apiKey !== 'string' || update.apiKey.length > 4096 || /[\0\r\n]/.test(update.apiKey)) throw new TrendingError('not_configured', 'That key is not valid.')
    apiKey = update.apiKey.trim()
  }
  if (apiKey && !safeStorage.isEncryptionAvailable()) throw new TrendingError('not_configured', 'Secure key storage is unavailable. Unlock the keychain and try again.')
  const path = configPath()
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify({ version: 1, active, endpoint, apiKey: apiKey ? safeStorage.encryptString(apiKey).toString('base64') : '' }, null, 2), { mode: 0o600 })
  renameSync(temp, path)
  return publicSourceConfig({ active, endpoint, apiKey })
}

/** Validate a keyed source's response; same rules as every other adapter. */
export function parseKeyedChart(body: unknown): RawTrendingSound[] {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { sounds?: unknown }).sounds)) throw new TrendingError('invalid_response')
  const rows: RawTrendingSound[] = []
  const seen = new Set<string>()
  const anyHttps = /^[a-z0-9.-]+$/
  for (const item of ((body as { sounds: unknown[] }).sounds).slice(0, MAX_CHART_SIZE * 2)) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    const rawId = typeof s.id === 'string' || typeof s.id === 'number' ? String(s.id) : ''
    const title = cleanText(s.title, 120)
    if (!/^[\w.:-]{1,80}$/.test(rawId) || !title || seen.has(rawId)) continue
    seen.add(rawId)
    rows.push({
      id: `keyed:${rawId}`,
      title,
      artist: cleanText(s.artist, 80),
      durationSeconds: cleanInt(typeof s.durationSeconds === 'number' ? Math.round(s.durationSeconds) : s.durationSeconds, 1, 3600),
      coverUrl: cleanHttpsUrl(s.coverUrl, anyHttps),
      rank: cleanInt(s.rank, 1, 10_000) ?? rows.length + 1,
      rankDelta: s.isNew === true ? null : cleanInt(s.rankDelta, -10_000, 10_000),
      isNew: s.isNew === true,
      pageUrl: cleanHttpsUrl(s.pageUrl, /^(www\.)?tiktok\.com$/),
      useUrl: cleanUseUrl(s.useUrl),
      previewUrl: cleanHttpsUrl(s.previewUrl, anyHttps)
    })
    if (rows.length >= MAX_CHART_SIZE) break
  }
  return rows.sort((a, b) => a.rank - b.rank)
}

export const keyedAdapter: TrendingAdapter = {
  info: { id: 'keyed', note: 'Data from your sound source' },

  async fetchChart(query, signal) {
    const config = loadSourceConfig()
    if (!config.endpoint || !config.apiKey) throw new TrendingError('not_configured')
    const url = new URL(config.endpoint)
    url.searchParams.set('country', query.country)
    url.searchParams.set('period', String(query.period))
    url.searchParams.set('limit', String(MAX_CHART_SIZE))
    try { await assertPublicWebUrl(url.toString()) } catch { throw new TrendingError('not_configured', 'The source address must be a public https:// address.') }
    let response: Response
    try {
      response = await fetch(url, {
        headers: { authorization: `Bearer ${config.apiKey}`, accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)])
      })
    } catch (error) {
      throw new TrendingError(/ENOTFOUND|EAI_AGAIN|ENETUNREACH|ECONNREFUSED/.test(String((error as { cause?: { code?: string } })?.cause?.code ?? '')) ? 'offline' : 'failed')
    }
    if (response.status === 429) throw new TrendingError('rate_limited')
    if (response.status === 401 || response.status === 403) throw new TrendingError('not_configured', 'The source refused the key. Check it under Source.')
    if (!response.ok) throw new TrendingError('failed')
    const text = await response.text()
    if (text.length > 4_000_000) throw new TrendingError('invalid_response')
    try { return parseKeyedChart(JSON.parse(text)) } catch (error) { throw error instanceof TrendingError ? error : new TrendingError('invalid_response') }
  },

  async assertMediaUrl(url) {
    if (!cleanHttpsUrl(url, /^[a-z0-9.-]+$/)) throw new TrendingError('no_preview')
    await assertPublicWebUrl(url).catch(() => { throw new TrendingError('no_preview') })
  }
}
