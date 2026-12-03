import { app, ipcMain, type BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { existsSync, realpathSync } from 'fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'fs/promises'
import { basename, dirname, extname, join, relative } from 'path'
import { logger } from './logger'
import { loadSettings } from './settings-store'
import { getBridgeRunnerPath, getEnginePath, resolvePythonPath, runtimeEnvironment } from './pipeline-runner'
import { resolveBinary } from './tools'
import { assertTrustedSender, isWithinDirectory } from './security'
import { ensureYtDlp, ToolError, updateYtDlp, ytDlpStatus } from './ytdlp-binary'
import {
  parseSoundLink, SOUND_ERROR_MESSAGES, SOUND_MAX_SECONDS,
  type SoundAnalysis, type SoundErrorCode, type SoundImportProgress, type SoundLink, type SoundPreview, type SoundTrack
} from '../shared/sound-link'

/**
 * Soundtrack links: yt-dlp (downloaded on first use, see ytdlp-binary.ts) reads
 * public TikTok/YouTube pages and the bundled FFmpeg writes the audio into the
 * library's Soundtracks folder. Every process runs from an argument array, the
 * link is validated against the allowed hosts first, and no cookies, browser
 * logins or user config are ever used.
 */

export class SoundError extends Error {
  constructor(readonly code: SoundErrorCode, detail?: string) { super(detail ?? SOUND_ERROR_MESSAGES[code]) }
}

const SOUND_FOLDER = 'Soundtracks'
const AUDIO_EXTENSIONS = new Set(['.m4a', '.wav'])
const MAX_THUMB_BYTES = 600 * 1024
const PREVIEW_TTL_MS = 30 * 60 * 1000

/** Flags every yt-dlp call shares: no config files, cookies, cache or playlists. */
export function baseYtDlpArgs(link: SoundLink): string[] {
  return [
    '--ignore-config', '--no-cookies', '--no-cache-dir', '--no-playlist', '--no-warnings',
    '--use-extractors', link.platform === 'youtube' ? 'youtube' : 'tiktok,vm.tiktok',
    '--socket-timeout', '20', '--retries', '2', '--extractor-retries', '1'
  ]
}

/** Arguments for the metadata probe (no download). */
export function previewArgs(link: SoundLink): string[] {
  return [...baseYtDlpArgs(link), '--skip-download', '--print',
    '%(.{id,title,track,artist,uploader,channel,creator,duration,thumbnail,is_live,webpage_url})j',
    '--', link.url]
}

/** Arguments for the audio download into `dir` (best audio-only stream, else the smallest muxed one). */
export function downloadArgs(link: SoundLink, dir: string): string[] {
  return [...baseYtDlpArgs(link),
    '--format', 'bestaudio[acodec!=none]/best[acodec!=none]',
    '--match-filters', `!is_live & duration <=? ${SOUND_MAX_SECONDS}`,
    '--no-part', '--no-mtime', '--newline', '--progress',
    '--progress-template', 'download:PULSE %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s',
    '--print', 'after_move:FILE %(filepath)s',
    '--max-filesize', '400M',
    '--paths', dir, '--output', 'source.%(ext)s',
    '--', link.url]
}

/** A fixed error code from yt-dlp's stderr; never shown raw (it can hold URLs). */
export function classifyYtDlpError(stderr: string): SoundErrorCode {
  const text = stderr.toLowerCase()
  if (/private video|this video is private|video is private|account is private|is a private/.test(text)) return 'private'
  if (/not a bot|http error 429|too many requests|rate.?limit|temporarily blocked/.test(text)) return 'rate_limited'
  if (/available in your country|geo.?restrict|available in your region|blocked it in your country|region/.test(text)) return 'region'
  if (/sign in|log ?in|login required|age.?restrict|confirm your age|members.?only|join this channel|cookies/.test(text)) return 'login'
  if (/does not pass filter|live event|is live|premieres in|is_live/.test(text)) return /duration/.test(text) ? 'too_long' : 'live'
  if (/video unavailable|not available|does not exist|has been removed|http error 404|no video formats|unable to extract|not found/.test(text)) return 'unavailable'
  if (/unable to download webpage|timed out|getaddrinfo|connection|network is unreachable|ssl|name or service/.test(text)) return 'network'
  return 'failed'
}

function text(value: unknown, max = 300): string | null {
  return typeof value === 'string' ? Array.from(value).map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('').trim().slice(0, max) || null : null
}

/** Parse the probe line; TikTok titles are captions, so the sound name wins when present. */
export function parsePreview(raw: string, link: SoundLink): Omit<SoundPreview, 'thumbnail'> & { thumbnailUrl: string | null; live: boolean } {
  const line = raw.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('{'))
  if (!line) throw new SoundError('failed')
  const info = JSON.parse(line) as Record<string, unknown>
  const track = text(info.track), artist = text(info.artist)
  const title = (link.platform === 'tiktok' && track ? track : text(info.title)) ?? track ?? 'Untitled sound'
  const author = (link.platform === 'tiktok' && track ? artist : null) ?? text(info.channel) ?? text(info.uploader) ?? text(info.creator) ?? artist
  const duration = typeof info.duration === 'number' && Number.isFinite(info.duration) && info.duration > 0 ? info.duration : null
  const thumb = typeof info.thumbnail === 'string' && /^https:\/\//.test(info.thumbnail) && info.thumbnail.length < 4096 ? info.thumbnail : null
  const page = typeof info.webpage_url === 'string' ? parseSoundLink(info.webpage_url) : null
  return { platform: link.platform, url: page?.url ?? link.url, title, author, durationSeconds: duration, thumbnailUrl: thumb, live: info.is_live === true }
}

/** Fetch a thumbnail as a data: URL. https only, public CDNs only, size and type capped. */
async function fetchThumbnail(url: string | null): Promise<string | null> {
  if (!url) return null
  try {
    const host = new URL(url).hostname
    const allowed = /(^|\.)ytimg\.com$|(^|\.)ggpht\.com$|(^|\.)googleusercontent\.com$|(^|\.)tiktokcdn(-[a-z]+)?\.com$|(^|\.)tiktokcdn\.[a-z]+$|(^|\.)ibyteimg\.com$|(^|\.)muscdn\.com$/
    if (!allowed.test(host)) return null
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) })
    const type = response.headers.get('content-type') ?? ''
    if (!response.ok || !/^image\/(jpeg|png|webp)$/.test(type.split(';')[0].trim())) { await response.body?.cancel(); return null }
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.byteLength > MAX_THUMB_BYTES) return null
    return `data:${type.split(';')[0].trim()};base64,${bytes.toString('base64')}`
  } catch { return null }
}

interface RunResult { code: number | null; stdout: string; stderr: string }

/** Run a tool from an argument array (never a shell), tracking it so cancel can stop it. */
function run(command: string, args: string[], opts: { timeoutMs: number; onLine?: (line: string) => void; signal?: AbortSignal; env?: NodeJS.ProcessEnv; cwd?: string }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new SoundError('cancelled'))
    let child: ChildProcess
    try {
      child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: opts.env ?? runtimeEnvironment(), cwd: opts.cwd })
    } catch (error) { return reject(error) }
    let stdout = '', stderr = '', partial = '', done = false
    const kill = (): void => { try { child.kill('SIGKILL') } catch { /* gone */ } }
    const timer = setTimeout(kill, opts.timeoutMs)
    const onAbort = (): void => kill()
    opts.signal?.addEventListener('abort', onAbort)
    child.stdout!.on('data', (chunk: Buffer) => {
      const s = chunk.toString('utf8')
      stdout = (stdout + s).slice(-256 * 1024)
      if (!opts.onLine) return
      partial += s
      let nl: number
      while ((nl = partial.search(/[\r\n]/)) >= 0) { const line = partial.slice(0, nl); partial = partial.slice(nl + 1); if (line.trim()) opts.onLine(line) }
    })
    child.stderr!.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-32 * 1024) })
    child.on('error', (error) => { if (done) return; done = true; clearTimeout(timer); opts.signal?.removeEventListener('abort', onAbort); reject(error) })
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      if (partial.trim() && opts.onLine) opts.onLine(partial)
      if (opts.signal?.aborted) return reject(new SoundError('cancelled'))
      resolve({ code, stdout, stderr })
    })
  })
}

function toolError(error: unknown): SoundError {
  if (error instanceof SoundError) return error
  if (error instanceof ToolError) return new SoundError(error.code === 'network' ? 'network' : error.code)
  if ((error as { name?: string })?.name === 'AbortError') return new SoundError('cancelled')
  return new SoundError('tool_failed')
}

const previews = new Map<string, { at: number; value: SoundPreview & { live: boolean } }>()

export async function previewSoundLink(raw: unknown, signal?: AbortSignal): Promise<SoundPreview> {
  const link = parseSoundLink(raw)
  if (!link) throw new SoundError('invalid_link')
  const cached = previews.get(link.url)
  if (cached && Date.now() - cached.at < PREVIEW_TTL_MS) return stripLive(cached.value)
  let binary: string
  try { binary = await ensureYtDlp(undefined, signal) } catch (error) { throw toolError(error) }
  const result = await run(binary, previewArgs(link), { timeoutMs: 60_000, signal })
  if (result.code !== 0) {
    const code = classifyYtDlpError(result.stderr)
    logger.warn('sound.preview.failed', { platform: link.platform, code })
    throw new SoundError(code === 'failed' ? 'unavailable' : code)
  }
  const parsed = parsePreview(result.stdout, link)
  const value = { platform: parsed.platform, url: parsed.url, title: parsed.title, author: parsed.author, durationSeconds: parsed.durationSeconds,
    thumbnail: await fetchThumbnail(parsed.thumbnailUrl), live: parsed.live }
  if (previews.size > 50) previews.delete(previews.keys().next().value!)
  previews.set(link.url, { at: Date.now(), value })
  return stripLive(value)
}

function stripLive(value: SoundPreview & { live: boolean }): SoundPreview {
  if (value.live) throw new SoundError('live')
  if (value.durationSeconds !== null && value.durationSeconds > SOUND_MAX_SECONDS) throw new SoundError('too_long')
  return { platform: value.platform, url: value.url, title: value.title, author: value.author, durationSeconds: value.durationSeconds, thumbnail: value.thumbnail }
}

export function soundFolder(): string { return join(loadSettings().outputDirectory, SOUND_FOLDER) }

/** A file-name stem from a title: no separators, control characters or dot-only names. */
export function safeStem(name: string): string {
  const cleaned = Array.from(name).filter((ch) => ch.charCodeAt(0) >= 32).join('')
    .replace(/[<>:"/\\|?*#%]+/g, '-').replace(/\s+/g, ' ').trim().replace(/^[.\s-]+/, '').slice(0, 80).trim()
  return cleaned || 'Sound'
}

async function freePath(folder: string, stem: string, ext: string): Promise<string> {
  for (let n = 1; n < 1000; n++) {
    const path = join(folder, `${n === 1 ? stem : `${stem} ${n}`}${ext}`)
    if (!existsSync(path) && !existsSync(`${path}.json`)) return path
  }
  throw new SoundError('failed')
}

let active: { id: string; controller: AbortController } | null = null

export function cancelSoundImport(id: unknown): boolean {
  if (!active || active.id !== id) return false
  active.controller.abort()
  return true
}

/** Probe the audio duration (ms) with the bundled ffprobe. */
async function probeMs(path: string, signal?: AbortSignal): Promise<number> {
  const result = await run(resolveBinary('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', '--', path], { timeoutMs: 30_000, signal })
  const seconds = Number(result.stdout.trim())
  if (result.code !== 0 || !Number.isFinite(seconds) || seconds <= 0) throw new SoundError('failed')
  return Math.round(seconds * 1000)
}

/** FFmpeg argument array: audio only, AAC 256k in .m4a, metadata tags, optional trim with click-free fades. */
export function encodeArgs(input: string, output: string, meta: { title: string; author: string | null; sourceUrl: string | null }, trim?: [number, number]): string[] {
  const args = ['-nostdin', '-hide_banner', '-v', 'error', '-y']
  if (trim) args.push('-ss', (trim[0] / 1000).toFixed(3), '-to', (trim[1] / 1000).toFixed(3))
  args.push('-i', input, '-map', '0:a:0', '-vn', '-sn', '-dn')
  if (trim) {
    const len = (trim[1] - trim[0]) / 1000
    const fade = Math.min(0.012, len / 4)
    args.push('-af', `afade=t=in:st=0:d=${fade.toFixed(3)},afade=t=out:st=${Math.max(0, len - fade).toFixed(3)}:d=${fade.toFixed(3)}`)
  }
  args.push('-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2',
    '-metadata', `title=${meta.title}`, ...(meta.author ? ['-metadata', `artist=${meta.author}`] : []),
    ...(meta.sourceUrl ? ['-metadata', `comment=Source: ${meta.sourceUrl}`] : []),
    '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', output)
  return args
}

async function encode(input: string, output: string, meta: Parameters<typeof encodeArgs>[2], durationMs: number, trim: [number, number] | undefined, onPercent: (p: number) => void, signal?: AbortSignal): Promise<void> {
  const total = trim ? trim[1] - trim[0] : durationMs
  const result = await run(resolveBinary('ffmpeg'), encodeArgs(input, output, meta, trim), {
    timeoutMs: 15 * 60_000, signal,
    onLine: (line) => {
      const m = /^out_time_us=(\d+)/.exec(line)
      if (m && total > 0) onPercent(Math.min(99, Math.floor(Number(m[1]) / 1000 / total * 100)))
    }
  })
  if (result.code !== 0 || !existsSync(output)) {
    logger.warn('sound.encode.failed', { code: result.code })
    throw new SoundError('failed', 'Could not convert the audio. Try another link.')
  }
}

function withoutThumbnail(track: SoundTrack & { thumbnail?: string | null }): SoundTrack {
  const plain: SoundTrack & { thumbnail?: string | null } = { ...track }
  delete plain.thumbnail
  return plain
}

async function writeSidecar(track: SoundTrack & { thumbnail?: string | null }): Promise<void> {
  await writeFile(`${track.path}.json`, JSON.stringify({ version: 1, ...track, path: basename(track.path) }, null, 2), { mode: 0o644 })
}

export async function importSoundLink(raw: unknown, id: unknown, onProgress: (p: SoundImportProgress) => void): Promise<SoundTrack> {
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) throw new SoundError('failed')
  const link = parseSoundLink(raw)
  if (!link) throw new SoundError('invalid_link')
  if (active) throw new SoundError('busy')
  const controller = new AbortController()
  active = { id, controller }
  const { signal } = controller
  const emit = (phase: SoundImportProgress['phase'], percent: number | null, detail?: string): void => onProgress({ id, phase, percent, ...(detail ? { detail } : {}) })
  let temp: string | null = null
  try {
    emit('tool', null, 'Preparing the downloader')
    let binary: string
    try { binary = await ensureYtDlp((p) => emit('tool', p, 'Downloading the downloader (first use only)'), signal) } catch (error) { throw toolError(error) }
    const preview = await previewSoundLink(link.url, signal)
    temp = await mkdtemp(join(app.getPath('temp'), 'pulse-sound-'))
    emit('download', 0)
    let file: string | null = null
    const result = await run(binary, downloadArgs(link, temp), {
      timeoutMs: 20 * 60_000, signal,
      onLine: (line) => {
        const m = /^PULSE (\S+) (\S+) (\S+)/.exec(line)
        if (m) {
          const got = Number(m[1]), total = Number(m[2]) || Number(m[3])
          emit('download', Number.isFinite(got) && total > 0 ? Math.min(99, Math.floor(got / total * 100)) : null)
        }
        const f = /^FILE (.+)$/.exec(line)
        if (f) file = f[1].trim()
      }
    })
    if (result.code !== 0) {
      const code = classifyYtDlpError(result.stderr)
      logger.warn('sound.download.failed', { platform: link.platform, code, exit: result.code })
      throw new SoundError(code)
    }
    const downloaded: string | null = file
    if (!downloaded || !isWithinDirectory(realpathSync(downloaded), realpathSync(temp))) {
      // --match-filters skips quietly (exit 0, nothing written) when a video is live or too long.
      throw new SoundError(/does not pass filter/i.test(result.stdout + result.stderr) ? 'too_long' : 'failed')
    }
    emit('convert', 0)
    const sourceMs = await probeMs(downloaded, signal)
    if (sourceMs > SOUND_MAX_SECONDS * 1000 + 5000) throw new SoundError('too_long')
    const folder = soundFolder()
    await mkdir(folder, { recursive: true })
    const stem = safeStem(preview.author && link.platform === 'tiktok' && !preview.title.includes(preview.author) ? `${preview.title} - ${preview.author}` : preview.title)
    const out = await freePath(folder, stem, '.m4a')
    const tempOut = join(temp, 'sound.m4a')
    await encode(downloaded, tempOut, { title: preview.title, author: preview.author, sourceUrl: preview.url }, sourceMs, undefined, (p) => emit('convert', p), signal)
    const durationMs = await probeMs(tempOut, signal)
    await rename(tempOut, out).catch(async () => { await writeFile(out, await readFile(tempOut)) })
    const track: SoundTrack & { thumbnail?: string | null } = {
      path: out, title: preview.title, author: preview.author, platform: link.platform, sourceUrl: preview.url,
      durationSeconds: Math.round(durationMs) / 1000, importedAt: new Date().toISOString(), thumbnail: preview.thumbnail
    }
    await writeSidecar(track)
    logger.info('sound.imported', { platform: link.platform, seconds: Math.round(durationMs / 1000) })
    emit('done', 100)
    return withoutThumbnail(track)
  } catch (error) {
    if (signal.aborted) throw new SoundError('cancelled')
    if (error instanceof SoundError) throw error
    logger.warn('sound.import.error', { name: (error as Error)?.name ?? 'unknown' })
    throw toolError(error)
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {})
    if (active?.id === id) active = null
  }
}

/** A path that must be an audio file inside the Soundtracks folder (symlinks resolved). */
async function soundPath(raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || raw.includes('\0') || !AUDIO_EXTENSIONS.has(extname(raw).toLowerCase())) throw new SoundError('failed', 'Choose a sound from the Soundtracks folder.')
  let canonical: string, folder: string
  try { canonical = realpathSync(raw); folder = realpathSync(soundFolder()) } catch { throw new SoundError('failed', 'That sound is no longer in the library.') }
  if (!isWithinDirectory(canonical, folder) || !(await stat(canonical)).isFile()) throw new SoundError('failed', 'Choose a sound from the Soundtracks folder.')
  // Keep the library's own spelling of the path (it may sit behind a symlink) so it matches Recent sounds.
  return join(soundFolder(), relative(folder, canonical))
}

async function readSidecar(path: string): Promise<(SoundTrack & { thumbnail?: string | null }) | null> {
  try {
    const data = JSON.parse(await readFile(`${path}.json`, 'utf8')) as Record<string, unknown>
    if (typeof data.title !== 'string') return null
    return {
      path, title: data.title.slice(0, 300), author: typeof data.author === 'string' ? data.author.slice(0, 300) : null,
      platform: data.platform === 'youtube' || data.platform === 'tiktok' ? data.platform : 'file',
      sourceUrl: typeof data.sourceUrl === 'string' && parseSoundLink(data.sourceUrl) ? data.sourceUrl : null,
      durationSeconds: typeof data.durationSeconds === 'number' ? data.durationSeconds : 0,
      importedAt: typeof data.importedAt === 'string' ? data.importedAt : new Date(0).toISOString(),
      ...(Array.isArray(data.trim) && data.trim.length === 2 && data.trim.every((n) => typeof n === 'number') ? { trim: [data.trim[0], data.trim[1]] as [number, number] } : {}),
      ...(typeof data.trimmedFrom === 'string' ? { trimmedFrom: join(dirname(path), basename(data.trimmedFrom)) } : {}),
      ...(typeof data.bpm === 'number' ? { bpm: data.bpm } : {}),
      thumbnail: typeof data.thumbnail === 'string' && data.thumbnail.startsWith('data:image/') ? data.thumbnail : null
    }
  } catch { return null }
}

/** Imported and trimmed sounds, newest first, for the "Recent sounds" list. */
export async function listRecentSounds(limit = 24): Promise<Array<SoundTrack & { thumbnail: string | null }>> {
  let names: string[]
  try { names = await readdir(soundFolder()) } catch { return [] }
  const tracks: Array<SoundTrack & { thumbnail: string | null }> = []
  for (const name of names) {
    if (!AUDIO_EXTENSIONS.has(extname(name).toLowerCase())) continue
    const path = join(soundFolder(), name)
    const track = await readSidecar(path)
    if (track) tracks.push({ ...track, thumbnail: track.thumbnail ?? null })
  }
  return tracks.sort((a, b) => b.importedAt.localeCompare(a.importedAt)).slice(0, Math.max(1, Math.min(100, limit)))
}

/** Waveform outline and beat grid, from the engine's beat detector. */
export async function analyzeSound(raw: unknown): Promise<SoundAnalysis> {
  const path = await soundPath(raw)
  const engine = getEnginePath()
  const python = resolvePythonPath(engine, loadSettings().pythonPath)
  const env: NodeJS.ProcessEnv = { ...runtimeEnvironment(), PYTHONPATH: engine, PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1' }
  const ffmpeg = resolveBinary('ffmpeg')
  if (ffmpeg !== 'ffmpeg') env.PATH = `${dirname(ffmpeg)}${process.platform === 'win32' ? ';' : ':'}${env.PATH ?? '/usr/bin:/bin'}`
  const child = spawn(python, [join(dirname(getBridgeRunnerPath()), 'audio_runner.py')], { cwd: engine, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const output = await new Promise<string>((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } }, 120_000)
    child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); if (out.length > 2_000_000) child.kill('SIGKILL') })
    child.stderr.on('data', () => {})
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', () => { clearTimeout(timer); resolve(out) })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify({ action: 'analyze', audio: path }))
  }).catch(() => { throw new SoundError('failed', 'Could not start the beat detector. Open Settings and run System check.') })
  let message: { ok?: boolean; result?: Record<string, unknown>; error?: string } = {}
  try { message = JSON.parse(output.split('\n').find((l) => l.trim()) ?? '{}') } catch { /* below */ }
  if (!message.ok || !message.result) throw new SoundError('failed', message.error === 'no_audio' ? 'This sound has no audio to analyze.' : 'Beat detection failed for this sound.')
  const r = message.result
  const nums = (v: unknown, max: number): number[] => Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).slice(0, max) : []
  const bpm = typeof r.bpm === 'number' && Number.isFinite(r.bpm) ? r.bpm : null
  // Remember the tempo on the sidecar so Recent sounds can show it.
  const sidecar = await readSidecar(path)
  if (sidecar && bpm && sidecar.bpm !== bpm) await writeSidecar({ ...sidecar, bpm }).catch(() => {})
  return { durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : 0, peaks: nums(r.peaks, 4000), beats: nums(r.beats, 5000), bpm }
}

/** Cut [start, end) of an imported sound into a new library file; the original stays. */
export async function trimSound(raw: unknown, startMs: unknown, endMs: unknown): Promise<SoundTrack> {
  const path = await soundPath(raw)
  if (typeof startMs !== 'number' || typeof endMs !== 'number' || !Number.isFinite(startMs) || !Number.isFinite(endMs)) throw new SoundError('failed', 'Choose a valid range.')
  const durationMs = await probeMs(path)
  const start = Math.max(0, Math.round(startMs)), end = Math.min(durationMs, Math.round(endMs))
  if (end - start < 1000) throw new SoundError('failed', 'Keep at least one second of the sound.')
  const source = await readSidecar(path)
  const base = source?.trimmedFrom && existsSync(source.trimmedFrom) ? source.trimmedFrom : path
  const offset = source?.trim && base !== path ? source.trim[0] : 0
  const original = base === path ? source : await readSidecar(base)
  const title = original?.title ?? basename(path, extname(path))
  const fmt = (ms: number): string => `${Math.floor(ms / 60000)}m${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}s`
  const range: [number, number] = [offset + start, offset + end]
  const out = await freePath(dirname(path), `${safeStem(basename(base, extname(base))).slice(0, 60).trim()} (${fmt(range[0])}-${fmt(range[1])})`, '.m4a')
  const temp = await mkdtemp(join(app.getPath('temp'), 'pulse-trim-'))
  try {
    const tempOut = join(temp, 'trim.m4a')
    await encode(base, tempOut, { title, author: original?.author ?? null, sourceUrl: original?.sourceUrl ?? null }, durationMs, range, () => {})
    await rename(tempOut, out).catch(async () => { await writeFile(out, await readFile(tempOut)) })
  } finally { await rm(temp, { recursive: true, force: true }).catch(() => {}) }
  const track: SoundTrack & { thumbnail?: string | null } = {
    path: out, title, author: original?.author ?? null, platform: original?.platform ?? 'file', sourceUrl: original?.sourceUrl ?? null,
    durationSeconds: (await probeMs(out)) / 1000, importedAt: new Date().toISOString(), trim: range, trimmedFrom: base,
    ...(original?.bpm ? { bpm: original.bpm } : {}),
    thumbnail: original?.thumbnail ?? null
  }
  await writeSidecar(track)
  return withoutThumbnail(track)
}

export function soundErrorPayload(error: unknown): { code: SoundErrorCode; message: string } {
  if (error instanceof SoundError) return { code: error.code, message: error.message }
  return { code: 'failed', message: SOUND_ERROR_MESSAGES.failed }
}

export type SoundResult<T> = { ok: true; value: T } | { ok: false; code: SoundErrorCode; message: string }

async function wrap<T>(fn: () => Promise<T>): Promise<SoundResult<T>> {
  try { return { ok: true, value: await fn() } } catch (error) { return { ok: false, ...soundErrorPayload(error) } }
}

export function registerSoundLinkIpc(getMainWindow: () => BrowserWindow | null): void {
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedSender(event, getMainWindow())
      return listener(event, ...args)
    })
  handle('sound:preview', (_e, url: unknown) => wrap(() => previewSoundLink(url)))
  handle('sound:import', (event, url: unknown, id: unknown) => wrap(() => importSoundLink(url, id, (progress) => {
    if (!event.sender.isDestroyed()) event.sender.send('sound:progress', progress)
  })))
  handle('sound:cancel', (_e, id: unknown) => cancelSoundImport(id))
  handle('sound:recent', () => listRecentSounds())
  handle('sound:analyze', (_e, path: unknown) => wrap(() => analyzeSound(path)))
  handle('sound:trim', (_e, path: unknown, start: unknown, end: unknown) => wrap(() => trimSound(path, start, end)))
  handle('sound:toolStatus', () => ytDlpStatus())
  handle('sound:updateTool', () => wrap(async () => { try { return await updateYtDlp() } catch (error) { throw toolError(error) } }))
}
