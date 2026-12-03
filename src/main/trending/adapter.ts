import type { TrendingErrorCode, TrendingQuery, TrendingSourceInfo } from '../../shared/trending-sounds'
import { parseSoundLink } from '../../shared/sound-link'

/**
 * The one seam between the Sounds panel and wherever a trending chart comes
 * from. An adapter reads a chart and returns RawTrendingSound rows; the service
 * (service.ts) caches, rate-limits, fetches covers/previews and validates
 * again. Swapping the source (e.g. for a paid API) means adding an adapter,
 * nothing else.
 */
export interface RawTrendingSound {
  /** Source-prefixed id, e.g. `cc:7212…`. */
  id: string
  title: string
  artist: string | null
  durationSeconds: number | null
  coverUrl: string | null
  rank: number
  rankDelta: number | null
  isNew: boolean
  pageUrl: string | null
  useUrl: string | null
  previewUrl: string | null
}

export interface TrendingAdapter {
  info: TrendingSourceInfo
  /** Read one chart. Throw TrendingError with a fixed code; never leak upstream text. */
  fetchChart(query: TrendingQuery, signal: AbortSignal): Promise<RawTrendingSound[]>
  /** Throws unless main may download this cover or preview URL for this source. */
  assertMediaUrl(url: string, kind: 'cover' | 'preview'): Promise<void>
}

export class TrendingError extends Error {
  constructor(readonly code: TrendingErrorCode, detail?: string) { super(detail ?? code) }
}

export const MAX_CHART_SIZE = 50

/** Printable text with control characters removed, trimmed and capped; null when empty. */
export function cleanText(value: unknown, max = 160): string | null {
  if (typeof value !== 'string') return null
  const text = Array.from(value).map((c) => { const n = c.charCodeAt(0); return n < 32 || n === 127 || (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069) ? ' ' : c }).join('')
    .replace(/\s+/g, ' ').trim()
  return text ? Array.from(text).slice(0, max).join('').trim() : null
}

/** A finite integer within [min, max], from a number or a numeric string. */
export function cleanInt(value: unknown, min: number, max: number): number | null {
  const n = typeof value === 'string' && /^-?\d{1,12}$/.test(value.trim()) ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) && Number.isInteger(n) && n >= min && n <= max ? n : null
}

/** An https URL whose host matches, without credentials or ports; otherwise null. */
export function cleanHttpsUrl(value: unknown, host: RegExp, maxLength = 2048): string | null {
  if (typeof value !== 'string' || value.length > maxLength || /\s/.test(value)) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    return host.test(url.hostname.toLowerCase()) ? url.toString() : null
  } catch { return null }
}

/** A TikTok/YouTube video link the link-import flow accepts, in its canonical form. */
export function cleanUseUrl(value: unknown): string | null {
  const link = parseSoundLink(value)
  return link ? link.url : null
}

export const TIKTOK_MEDIA_HOST = /(^|\.)(tiktokcdn(-[a-z]+)?\.com|tiktokcdn\.[a-z]+|ibyteimg\.com|ibytedtos\.com|muscdn\.com|tiktokv\.com|byteoversea\.com|ttwstatic\.com)$/
export const TIKTOK_PAGE_HOST = /^(www\.)?tiktok\.com$/
