/**
 * Soundtrack links: a TikTok or YouTube page whose audio becomes the Create
 * soundtrack. Shared by main (which validates again before any network or
 * process work) and the renderer (paste detection, button state).
 */

export type SoundPlatform = 'youtube' | 'tiktok'

export interface SoundLink {
  platform: SoundPlatform
  /** Canonical URL handed to the extractor. */
  url: string
  /** Video id when the link carries one (short TikTok links do not). */
  id: string | null
}

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'])
const TIKTOK_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'])
const TIKTOK_SHORT_HOSTS = new Set(['vm.tiktok.com', 'vt.tiktok.com'])

/** Every host a soundtrack link may name. Anything else is rejected before any request. */
export const SOUND_LINK_HOSTS: readonly string[] = [...YOUTUBE_HOSTS, 'youtu.be', ...TIKTOK_HOSTS, ...TIKTOK_SHORT_HOSTS]

/**
 * Parse a pasted TikTok or YouTube link. Accepts YouTube watch, youtu.be,
 * Shorts and music.youtube.com links, TikTok video pages and vm/vt short links.
 * Returns null for anything else, including playlists without a video,
 * channels, credentials, ports and non-web schemes.
 */
export function parseSoundLink(value: unknown): SoundLink | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > 2048 || /\s/.test(text)) return null
  let url: URL
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`) } catch { return null }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password || url.port) return null
  const host = url.hostname.toLowerCase().replace(/\.$/, '')

  if (host === 'youtu.be' || YOUTUBE_HOSTS.has(host)) {
    let id: string | null = null
    if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0] || null
    else if (url.pathname === '/watch') id = url.searchParams.get('v')
    else id = /^\/(?:shorts|embed|live)\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? null
    if (!id || !/^[\w-]{11}$/.test(id)) return null
    const canonical = host === 'music.youtube.com' ? `https://music.youtube.com/watch?v=${id}` : `https://www.youtube.com/watch?v=${id}`
    return { platform: 'youtube', url: canonical, id }
  }

  if (TIKTOK_SHORT_HOSTS.has(host)) {
    const code = /^\/([A-Za-z0-9]{5,16})\/?$/.exec(url.pathname)?.[1]
    return code ? { platform: 'tiktok', url: `https://${host}/${code}/`, id: null } : null
  }

  if (TIKTOK_HOSTS.has(host)) {
    // /@user/video/123..., /@user/photo/... is a slideshow (still a sound), /v/123.html, /t/<code>/
    const video = /^\/@([\w.-]{1,64})\/(video|photo)\/(\d{8,25})\/?$/.exec(url.pathname)
    if (video) return { platform: 'tiktok', url: `https://www.tiktok.com/@${video[1]}/${video[2]}/${video[3]}`, id: video[3] }
    const embed = /^\/(?:v|embed(?:\/v2)?)\/(\d{8,25})(?:\.html)?\/?$/.exec(url.pathname)
    if (embed) return { platform: 'tiktok', url: `https://www.tiktok.com/@_/video/${embed[1]}`, id: embed[1] }
    const short = /^\/t\/([A-Za-z0-9]{5,16})\/?$/.exec(url.pathname)
    if (short) return { platform: 'tiktok', url: `https://www.tiktok.com/t/${short[1]}/`, id: null }
    return null
  }
  return null
}

/** The first soundtrack link inside pasted text (a share sheet often adds words around it). */
export function findSoundLink(text: unknown): SoundLink | null {
  if (typeof text !== 'string' || text.length > 8192) return null
  for (const token of text.split(/\s+/)) {
    const link = parseSoundLink(token.replace(/^[<("']+|[>)"',.!]+$/g, ''))
    if (link) return link
  }
  return null
}

export interface SoundPreview {
  platform: SoundPlatform
  url: string
  title: string
  author: string | null
  durationSeconds: number | null
  /** A data: URL fetched by main, or null. */
  thumbnail: string | null
}

export interface SoundTrack {
  /** Absolute path of the audio file in the library. */
  path: string
  title: string
  author: string | null
  platform: SoundPlatform | 'file'
  sourceUrl: string | null
  durationSeconds: number
  importedAt: string
  /** Set on a trimmed copy: [startMs, endMs] of the original. */
  trim?: [number, number]
  /** Path of the untrimmed import a trim was cut from. */
  trimmedFrom?: string
  bpm?: number
}

export interface SoundAnalysis {
  durationMs: number
  /** Normalised peak per bucket, 0..1. */
  peaks: number[]
  /** Beat times in ms from the start of the file. */
  beats: number[]
  bpm: number | null
}

export type SoundImportPhase = 'tool' | 'download' | 'convert' | 'analyze' | 'done'
export interface SoundImportProgress {
  id: string
  phase: SoundImportPhase
  /** 0..100 within the phase, or null when unknown. */
  percent: number | null
  detail?: string
}

export const soundErrorCodes = ['invalid_link', 'private', 'region', 'login', 'rate_limited', 'unavailable', 'live', 'too_long',
  'network', 'tool_failed', 'tool_checksum', 'cancelled', 'busy', 'failed'] as const
export type SoundErrorCode = (typeof soundErrorCodes)[number]

export const SOUND_ERROR_MESSAGES: Record<SoundErrorCode, string> = {
  invalid_link: 'Paste a TikTok or YouTube video link (watch, youtu.be, Shorts, music.youtube.com or vm.tiktok.com).',
  private: 'This video is private. Only public videos can be imported.',
  region: 'This video is not available in your region.',
  login: 'This video needs a signed-in account (age-restricted or members-only). Pulse Edit does not use your logins.',
  rate_limited: 'The site is rate-limiting requests right now. Wait a few minutes and try again.',
  unavailable: 'This video is unavailable. It may have been removed, or the link is wrong.',
  live: 'Live streams cannot be imported. Try again once the stream has ended.',
  too_long: 'This video is longer than 20 minutes. Soundtracks have to be shorter.',
  network: 'Could not reach the site. Check your connection and try again.',
  tool_failed: 'The download tool failed. Try "Update downloader" and import again; sites change often.',
  tool_checksum: 'The downloaded tool did not match its published checksum, so it was not used.',
  cancelled: 'Import cancelled.',
  busy: 'Another sound is importing. Wait for it to finish or cancel it.',
  failed: 'The sound could not be imported. Try again, or try another link.'
}

export const SOUND_RIGHTS_NOTE = 'Use audio you have the rights to. Pulse Edit never posts a sound anywhere on its own.'

/** Longest source accepted, in seconds. */
export const SOUND_MAX_SECONDS = 20 * 60
