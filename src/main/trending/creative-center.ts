import { app, BrowserWindow, net, session, type Session } from 'electron'
import { readFile } from 'fs/promises'
import { logger } from '../logger'
import {
  cleanHttpsUrl, cleanInt, cleanText, cleanUseUrl, MAX_CHART_SIZE, TIKTOK_MEDIA_HOST, TIKTOK_PAGE_HOST, TrendingError,
  type RawTrendingSound, type TrendingAdapter
} from './adapter'
import type { TrendingQuery } from '../../shared/trending-sounds'

/**
 * TikTok Creative Center "Trending Songs" (ads.tiktok.com/business/creativecenter,
 * music section), read the way its own web page loads it, without a login:
 * a hidden, sandboxed window in a throw-away session opens a Creative Center
 * page, the page signs its own API calls (timestamp, user-sign,
 * anonymous-user-id), and those headers are reused for one rank_list request.
 *
 * As of 2026-12-04 TikTok has retired this chart: the page redirects to the new
 * "Trends" app (hashtags and videos only) and rank_list answers
 * `{code: 0, data: null, msg: "deprecated"}`. That maps to the `retired`
 * code, so the panel shows the last saved chart and a calm note. The parser
 * stays tested against the last known response shape (tests/fixtures) in case
 * the endpoint returns, and as the reference for a paid source's adapter.
 */

const ORIGIN = 'https://ads.tiktok.com'
const SIGNING_PAGE = `${ORIGIN}/business/creativecenter/music/pc/en`
const REFERER = `${ORIGIN}/business/creativecenter/inspiration/popular/music/pc/en`
const RANK_LIST = `${ORIGIN}/creative_radar_api/v1/popular_trend/sound/rank_list`
const PARTITION = 'trending-creative-center'
const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36'
const SIGN_HEADERS = ['timestamp', 'user-sign', 'anonymous-user-id', 'lang'] as const
const SIGN_TIMEOUT_MS = 25_000

export const CREATIVE_CENTER_NOTE = 'Data from TikTok Creative Center'

/** rank_list query string the web page sends for one chart page. */
export function rankListUrl(query: TrendingQuery, limit = MAX_CHART_SIZE): string {
  const params = new URLSearchParams({
    period: String(query.period), page: '1', limit: String(Math.min(MAX_CHART_SIZE, Math.max(1, limit))),
    rank_type: 'popular', new_on_board: 'false', commercial_music: 'false', country_code: query.country
  })
  return `${RANK_LIST}?${params}`
}

/**
 * Parse a rank_list response into validated rows. Every field is checked and
 * capped; rows without an id or title are dropped; duplicates keep the first.
 * Throws `retired` for the "deprecated" answer and `invalid_response` for
 * anything that is not the known shape.
 */
export function parseCreativeCenterChart(body: unknown, opts: { allowFileMedia?: boolean } = {}): RawTrendingSound[] {
  const fileUrl = (v: unknown): string | null => opts.allowFileMedia && typeof v === 'string' && /^file:\/\/\/[^\0]+$/.test(v) && v.length < 2048 ? v : null
  if (!body || typeof body !== 'object') throw new TrendingError('invalid_response')
  const root = body as { code?: unknown; msg?: unknown; data?: unknown }
  const msg = typeof root.msg === 'string' ? root.msg.toLowerCase() : ''
  if (msg.includes('deprecated')) throw new TrendingError('retired')
  if (root.code === 40101 || root.code === 40100) throw new TrendingError('failed', 'Creative Center refused the request (not signed).')
  if (root.code === 40000 && /limit|frequent/.test(msg)) throw new TrendingError('rate_limited')
  if (root.code !== 0 || !root.data || typeof root.data !== 'object') throw new TrendingError(root.code === 0 ? 'retired' : 'invalid_response')
  const list = (root.data as { sound_list?: unknown }).sound_list
  if (!Array.isArray(list)) throw new TrendingError('invalid_response')
  const rows: RawTrendingSound[] = []
  const seen = new Set<string>()
  for (const item of list.slice(0, MAX_CHART_SIZE * 2)) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    const clip = typeof s.clip_id === 'string' && /^\d{6,25}$/.test(s.clip_id) ? s.clip_id
      : typeof s.song_id === 'string' && /^\d{6,25}$/.test(s.song_id) ? s.song_id : null
    const title = cleanText(s.title, 120)
    if (!clip || !title || seen.has(clip)) continue
    seen.add(clip)
    const rank = cleanInt(s.rank, 1, 10_000) ?? rows.length + 1
    const diffType = cleanInt(s.rank_diff_type, 0, 10)
    const diff = cleanInt(s.rank_diff, -10_000, 10_000)
    const related = Array.isArray(s.related_items) ? s.related_items : []
    let useUrl: string | null = null
    for (const r of related.slice(0, 5)) {
      const raw = r && typeof r === 'object' ? (r as Record<string, unknown>).item_id : null
      // Ids beyond 2^53 lose digits as JSON numbers, so only strings and safe integers count.
      const itemId = typeof raw === 'string' ? raw : typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : ''
      if (/^\d{8,25}$/.test(itemId)) { useUrl = cleanUseUrl(`https://www.tiktok.com/@_/video/${itemId}`); if (useUrl) break }
    }
    rows.push({
      id: `cc:${clip}`,
      title,
      artist: cleanText(s.author, 80),
      durationSeconds: cleanInt(s.duration, 1, 3600),
      coverUrl: cleanHttpsUrl(s.cover, TIKTOK_MEDIA_HOST) ?? fileUrl(s.cover),
      rank,
      // rank_diff is places moved since the previous period (positive = rose); type 4 marks a new entry.
      rankDelta: diffType === 4 ? null : diff,
      isNew: diffType === 4,
      pageUrl: musicPage(s.link),
      useUrl,
      previewUrl: cleanHttpsUrl(s.music_url ?? s.play_url ?? null, TIKTOK_MEDIA_HOST) ?? fileUrl(s.music_url)
    })
    if (rows.length >= MAX_CHART_SIZE) break
  }
  return rows.sort((a, b) => a.rank - b.rank)
}

/** A TikTok sound page (https://www.tiktok.com/music/…) or null. */
function musicPage(value: unknown): string | null {
  const url = cleanHttpsUrl(value, TIKTOK_PAGE_HOST)
  return url && new URL(url).pathname.startsWith('/music/') ? url : null
}

function fixturePath(): string | null {
  // Test builds only: a saved rank_list response stands in for the live chart.
  return !app.isPackaged && process.env.BRIDGECLIP_TRENDING_FIXTURE ? process.env.BRIDGECLIP_TRENDING_FIXTURE : null
}

function chartSession(): Session {
  const ses = session.fromPartition(PARTITION, { cache: false })
  if (!(ses as Session & { __pulseReady?: boolean }).__pulseReady) {
    ;(ses as Session & { __pulseReady?: boolean }).__pulseReady = true
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    ses.setPermissionCheckHandler(() => false)
    ses.setUserAgent(CHROME_UA, 'en-US,en')
    // The signing page only needs its scripts; skip images, media, fonts and styles.
    ses.webRequest.onBeforeRequest((details, cb) => {
      const blocked = ['image', 'media', 'font', 'stylesheet'].includes(details.resourceType) || !/^https:/.test(details.url)
      cb({ cancel: blocked })
    })
  }
  return ses
}

/** Open the Creative Center page hidden and capture the headers it signs its own API calls with. */
async function pageSignedHeaders(signal: AbortSignal): Promise<Record<string, string>> {
  const ses = chartSession()
  let win: BrowserWindow | null = null
  try {
    return await new Promise<Record<string, string>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new TrendingError('failed', 'Creative Center did not load in time.')), SIGN_TIMEOUT_MS)
      const finish = (fn: () => void): void => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); ses.webRequest.onBeforeSendHeaders(null); fn() }
      const onAbort = (): void => finish(() => reject(new TrendingError('failed', 'cancelled')))
      signal.addEventListener('abort', onAbort)
      ses.webRequest.onBeforeSendHeaders({ urls: [`${ORIGIN}/creative_radar_api/*`] }, (details, cb) => {
        cb({ requestHeaders: details.requestHeaders })
        const lower = Object.fromEntries(Object.entries(details.requestHeaders).map(([k, v]) => [k.toLowerCase(), v]))
        if (lower['user-sign'] && lower['timestamp'] && lower['anonymous-user-id']) {
          const picked: Record<string, string> = {}
          for (const key of SIGN_HEADERS) if (typeof lower[key] === 'string' && lower[key].length < 200) picked[key] = lower[key]
          finish(() => resolve(picked))
        }
      })
      win = new BrowserWindow({
        show: false, width: 1280, height: 800,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, images: false, backgroundThrottling: false, spellcheck: false }
      })
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.setAudioMuted(true)
      win.webContents.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
        if (!isMainFrame || code === -3) return
        finish(() => reject(new TrendingError(/INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|CONNECTION_/.test(description) ? 'offline' : 'failed')))
      })
      win.loadURL(SIGNING_PAGE, { userAgent: CHROME_UA }).catch(() => { /* reported by did-fail-load */ })
    })
  } finally {
    const w = win as BrowserWindow | null
    if (w && !w.isDestroyed()) w.destroy()
  }
}

function offlineError(error: unknown): boolean {
  const text = String((error as Error)?.message ?? error)
  return /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ENOTFOUND|EAI_AGAIN|ENETUNREACH/.test(text)
}

export const creativeCenterAdapter: TrendingAdapter = {
  info: { id: 'creative-center', note: CREATIVE_CENTER_NOTE },

  async fetchChart(query, signal) {
    const fixture = fixturePath()
    if (fixture) return parseCreativeCenterChart(JSON.parse(await readFile(fixture, 'utf8')), { allowFileMedia: true })
    if (!net.isOnline()) throw new TrendingError('offline')
    let headers: Record<string, string>
    try { headers = await pageSignedHeaders(signal) } catch (error) {
      if (error instanceof TrendingError) throw error
      throw new TrendingError(offlineError(error) ? 'offline' : 'failed')
    }
    let response: Response
    try {
      response = await chartSession().fetch(rankListUrl(query), {
        headers: { ...headers, accept: 'application/json, text/plain, */*', referer: REFERER },
        redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)])
      })
    } catch (error) { throw new TrendingError(offlineError(error) ? 'offline' : 'failed') }
    if (response.status === 429) throw new TrendingError('rate_limited')
    if (!response.ok) throw new TrendingError('failed')
    const text = await response.text()
    if (text.length > 4_000_000) throw new TrendingError('invalid_response')
    let body: unknown
    try { body = JSON.parse(text) } catch { throw new TrendingError('invalid_response') }
    try { return parseCreativeCenterChart(body) } catch (error) {
      logger.info('trending.creativeCenter.answer', { code: error instanceof TrendingError ? error.code : 'parse' })
      throw error
    }
  },

  async assertMediaUrl(url) {
    if (fixturePath() && url.startsWith('file:///')) return
    if (!cleanHttpsUrl(url, TIKTOK_MEDIA_HOST)) throw new TrendingError('no_preview')
  }
}
