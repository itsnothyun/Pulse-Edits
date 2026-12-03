/**
 * Trending sounds for Create's Sounds panel (Trending · Saved · Recent).
 * Main reads a chart through one adapter (src/main/trending/*), validates every
 * field and hands the renderer only these plain shapes.
 */

export const TRENDING_PERIODS = [7, 30, 120] as const
export type TrendingPeriod = (typeof TRENDING_PERIODS)[number]

/** Countries the chart can be read for (ISO 3166-1 alpha-2). Philippines first: the default. */
export const TRENDING_COUNTRIES: ReadonlyArray<{ code: string; name: string }> = [
  { code: 'PH', name: 'Philippines' },
  { code: 'US', name: 'United States' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'CA', name: 'Canada' },
  { code: 'AU', name: 'Australia' },
  { code: 'ID', name: 'Indonesia' },
  { code: 'MY', name: 'Malaysia' },
  { code: 'SG', name: 'Singapore' },
  { code: 'TH', name: 'Thailand' },
  { code: 'VN', name: 'Vietnam' },
  { code: 'JP', name: 'Japan' },
  { code: 'KR', name: 'South Korea' },
  { code: 'TW', name: 'Taiwan' },
  { code: 'IN', name: 'India' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'ES', name: 'Spain' },
  { code: 'IT', name: 'Italy' },
  { code: 'BR', name: 'Brazil' },
  { code: 'MX', name: 'Mexico' }
]
export const DEFAULT_TRENDING_QUERY: TrendingQuery = { country: 'PH', period: 7 }

export interface TrendingQuery {
  country: string
  period: TrendingPeriod
}

export function isTrendingQuery(value: unknown): value is TrendingQuery {
  if (!value || typeof value !== 'object') return false
  const q = value as Record<string, unknown>
  return typeof q.country === 'string' && TRENDING_COUNTRIES.some((c) => c.code === q.country) &&
    TRENDING_PERIODS.includes(q.period as TrendingPeriod)
}

/** One sound on a chart, after validation. Covers are data: URLs fetched by main. */
export interface TrendingSound {
  /** Stable id within its source, e.g. `cc:7212345678901234567`. */
  id: string
  title: string
  artist: string | null
  durationSeconds: number | null
  /** data:image/… or null. */
  cover: string | null
  rank: number
  /** Places moved since the previous period: positive = rose, negative = fell, null = unknown. */
  rankDelta: number | null
  isNew: boolean
  /** The sound's own TikTok page (https://www.tiktok.com/music/…), for reference only. */
  pageUrl: string | null
  /** A public TikTok video that uses the sound; "Use" imports its audio through the link flow. */
  useUrl: string | null
  /** True when the source offers a short preview clip. */
  hasPreview: boolean
}

export type TrendingSourceId = 'creative-center' | 'keyed'

export interface TrendingSourceInfo {
  id: TrendingSourceId
  /** Shown as the quiet source note under the chart. */
  note: string
}

/** Why the chart on screen is not a fresh one. */
export type TrendingStatus =
  | 'fresh'          // fetched within the last day
  | 'cached'         // a saved chart; refresh not due yet
  | 'stale'          // refresh failed; showing the last good chart
  | 'retired'        // the source has switched its public chart off
  | 'offline'        // no network
  | 'not_configured' // keyed source chosen but no endpoint or key
  | 'error'

export interface TrendingChart {
  source: TrendingSourceInfo
  query: TrendingQuery
  sounds: TrendingSound[]
  /** ISO time the chart was read from the source. */
  fetchedAt: string
}

export interface TrendingResult {
  /** The chart to show: fresh, or the last good one. Null only when none was ever saved. */
  chart: TrendingChart | null
  status: TrendingStatus
  /** Plain sentence for the status line; never raw upstream text. */
  message: string | null
  /** Earliest time a manual retry is allowed (rate limit), ISO. */
  retryAfter: string | null
  source: TrendingSourceInfo
}

/** A sound kept in Saved. A snapshot, so it outlives the chart it came from. */
export interface SavedSound {
  id: string
  title: string
  /** The user's own name for it; shown instead of title when set. */
  name: string | null
  artist: string | null
  durationSeconds: number | null
  cover: string | null
  useUrl: string | null
  pageUrl: string | null
  hasPreview: boolean
  tags: string[]
  source: TrendingSourceId
  savedAt: string
}

export const SAVED_TAG_SUGGESTIONS = ['fast cuts', 'slow', 'hype', 'chill', 'vlog', 'sports'] as const
export const MAX_SAVED_SOUNDS = 200
export const MAX_TAGS = 8

export type TrendingErrorCode = 'retired' | 'offline' | 'rate_limited' | 'not_configured' | 'invalid_response' | 'no_preview' | 'not_found' | 'failed'

export type TrendingIpcResult<T> = { ok: true; value: T } | { ok: false; code: TrendingErrorCode; message: string }

export const TRENDING_MESSAGES: Record<TrendingErrorCode, string> = {
  retired: 'TikTok retired its public trending-songs chart, so there is no new chart to read.',
  offline: 'You are offline.',
  rate_limited: 'Checked a moment ago. Try again in a few minutes.',
  not_configured: 'Add the sound source\'s address and key to read its chart.',
  invalid_response: 'The chart came back in a shape Pulse Edit does not understand.',
  no_preview: 'This sound has no preview.',
  not_found: 'That sound is no longer available.',
  failed: 'The chart could not be loaded right now.'
}

/** A user tag: trimmed, lower-case, short, printable. Null when nothing usable is left. */
export function cleanTag(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const tag = Array.from(value).map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('')
    .replace(/[<>{}[\]\\#]/g, '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 24).trim()
  return tag || null
}

/** A user-chosen name: printable, at most 80 characters. Null clears it. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = Array.from(value).map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('').replace(/\s+/g, ' ').trim().slice(0, 80).trim()
  return name || null
}

/** The chosen source as the renderer sees it; the key itself never leaves main. */
export interface PublicTrendingSource {
  active: TrendingSourceId
  endpoint: string
  keyConfigured: boolean
}
