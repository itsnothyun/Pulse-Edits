import { execFile } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import { app, ipcMain, type BrowserWindow } from 'electron'
import { existsSync, lstatSync, mkdirSync, realpathSync, renameSync, statSync, unlinkSync } from 'fs'
import { readdir, stat } from 'fs/promises'
import { homedir } from 'os'
import { basename, extname, join } from 'path'
import { promisify } from 'util'
import { loadSettings } from './settings-store'
import { resolveBinary } from './tools'
import { assertTrustedSender, authorizeMedia } from './security'
import {
  RECENT_PHOTO_EXTENSIONS, RECENT_VIDEO_EXTENSIONS,
  type RecentMediaItem, type RecentMediaKind, type RecentMediaPreview
} from '../shared/recent-media'

const execFileAsync = promisify(execFile)

const VIDEO_EXT = new Set(RECENT_VIDEO_EXTENSIONS.map((ext) => `.${ext}`))
const PHOTO_EXT = new Set(RECENT_PHOTO_EXTENSIONS.map((ext) => `.${ext}`))
/** Photos the renderer can decode directly; the rest (HEIC, TIFF) are converted to JPEG first. */
const BROWSER_PHOTO_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp'])

const MAX_ITEMS = 120
const MAX_ENTRIES = 30000
const SCAN_BUDGET_MS = 2500
const CACHE_MS = 30000
/** Skip icons, stickers and tiny exports. */
const MIN_BYTES: Record<RecentMediaKind, number> = { video: 64 * 1024, photo: 24 * 1024 }
/** App bundles and media libraries are not browsed file by file (the Photos library is private to Photos). */
const SKIP_DIR = /\.(photoslibrary|lrlibrary|imovielibrary|theater|fcpbundle|app|bundle|framework|photobooth|tvlibrary|musiclibrary|aplibrary|lrdata|cache)$/i
const SKIP_NAMES = new Set(['node_modules', '__pycache__', 'site-packages', 'Caches', 'cache', 'tmp', 'temp'])

export interface RecentMediaRoot { dir: string; label: string; depth: number }

/** Where recent media comes from: the Library folder first, then the usual user folders. */
export function recentMediaRoots(kind: RecentMediaKind, home = homedir(), outputDirectory = loadSettings().outputDirectory): RecentMediaRoot[] {
  const roots: RecentMediaRoot[] = []
  if (outputDirectory) roots.push({ dir: outputDirectory, label: 'Library', depth: 4 })
  if (kind === 'video') roots.push({ dir: join(home, 'Movies'), label: 'Movies', depth: 3 })
  roots.push({ dir: join(home, 'Pictures'), label: 'Pictures', depth: 3 })
  if (kind === 'photo') roots.push({ dir: join(home, 'Movies'), label: 'Movies', depth: 2 })
  roots.push({ dir: join(home, 'Desktop'), label: 'Desktop', depth: 2 })
  roots.push({ dir: join(home, 'Downloads'), label: 'Downloads', depth: 2 })
  return roots
}

/**
 * Newest-first media files under the given roots. Bounded by entry count and
 * time so a huge Downloads folder cannot stall opening; hidden folders, app
 * bundles and media libraries are skipped.
 */
export async function scanRecentMedia(kind: RecentMediaKind, roots: RecentMediaRoot[], limit = MAX_ITEMS): Promise<RecentMediaItem[]> {
  const extensions = kind === 'video' ? VIDEO_EXT : PHOTO_EXT
  const deadline = Date.now() + SCAN_BUDGET_MS
  const found = new Map<string, RecentMediaItem>()
  let visited = 0

  async function walk(dir: string, label: string, depth: number): Promise<void> {
    if (visited > MAX_ENTRIES || Date.now() > deadline) return
    let entries: import('fs').Dirent[]
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
    const subdirs: string[] = []
    for (const entry of entries) {
      if (++visited > MAX_ENTRIES) return
      const name = entry.name
      if (name.startsWith('.')) continue
      const full = join(dir, name)
      if (entry.isDirectory()) {
        if (depth > 0 && !SKIP_DIR.test(name) && !SKIP_NAMES.has(name)) subdirs.push(full)
        continue
      }
      if (!entry.isFile()) continue
      const ext = extname(name).toLowerCase()
      if (!extensions.has(ext) || /_thumb\.jpe?g$/i.test(name)) continue
      try {
        const info = await stat(full)
        if (info.size < MIN_BYTES[kind]) continue
        const canonical = realpathSync(full)
        if (found.has(canonical)) continue
        found.set(canonical, { path: canonical, name, kind, source: label, size: info.size, modifiedMs: info.mtimeMs })
      } catch { /* Vanished or unreadable: skip it. */ }
    }
    for (const sub of subdirs) await walk(sub, label, depth - 1)
  }

  for (const root of roots) {
    try { if (!statSync(root.dir).isDirectory()) continue } catch { continue }
    await walk(root.dir, root.label, root.depth)
  }
  return [...found.values()].sort((a, b) => b.modifiedMs - a.modifiedMs).slice(0, limit)
}

/** Files handed to the renderer by a scan; only these may be previewed or opened. */
const listed = new Map<string, { dev: number; ino: number; kind: RecentMediaKind }>()
const scanCache = new Map<RecentMediaKind, { at: number; directory: string; items: Promise<RecentMediaItem[]> }>()

export async function listRecentMedia(kind: RecentMediaKind, refresh = false): Promise<RecentMediaItem[]> {
  const directory = loadSettings().outputDirectory
  const cached = scanCache.get(kind)
  if (!refresh && cached && cached.directory === directory && Date.now() - cached.at < CACHE_MS) return cached.items
  const items = scanRecentMedia(kind, recentMediaRoots(kind, homedir(), directory)).then((found) => {
    const usable: RecentMediaItem[] = []
    for (const item of found) {
      try {
        const info = statSync(item.path)
        listed.set(item.path, { dev: info.dev, ino: info.ino, kind })
        // Videos can then be used as a Create source and played; photos the renderer can decode are opened in place.
        if (kind === 'video' || BROWSER_PHOTO_EXT.has(extname(item.path).toLowerCase())) authorizeMedia(item.path)
        usable.push(item)
      } catch { /* Changed since the scan. */ }
    }
    return usable
  })
  scanCache.set(kind, { at: Date.now(), directory, items })
  items.catch(() => scanCache.delete(kind))
  return items
}

function assertListed(path: unknown): { path: string; kind: RecentMediaKind; dev: number; ino: number; size: number; mtimeMs: number } {
  if (typeof path !== 'string') throw new Error('Invalid media path')
  const entry = listed.get(path)
  if (!entry) throw new Error('This file is not in the recent media list')
  const canonical = realpathSync(path)
  const info = statSync(canonical)
  if (canonical !== path || !info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino) throw new Error('This file changed. Refresh to see it again.')
  return { path, kind: entry.kind, dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs }
}

/** At most two ffmpeg/sips children at once: previews never compete with a running job for long. */
let running = 0
const waiting: (() => void)[] = []
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve))
  running++
  try { return await task() } finally {
    running--
    waiting.shift()?.()
  }
}

function cacheDir(name: string): string | null {
  const dir = join(app.getPath('userData'), name)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const info = lstatSync(dir)
  return info.isDirectory() && !info.isSymbolicLink() ? dir : null
}

function cacheKey(file: { path: string; dev: number; ino: number; size: number; mtimeMs: number }, variant: string): string {
  return createHash('sha256').update(`${file.path}:${file.dev}:${file.ino}:${file.size}:${file.mtimeMs}:${variant}`).digest('hex')
}

const durations = new Map<string, number | null>()
const previews = new Map<string, Promise<RecentMediaPreview>>()

async function probeDuration(path: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(resolveBinary('ffprobe'),
      ['-v', 'error', '-protocol_whitelist', 'file,pipe,fd', '-format_whitelist', 'mov,matroska,webm,avi,flv', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
      { timeout: 10000, maxBuffer: 1024 * 1024 })
    const value = parseFloat(stdout.trim())
    return Number.isFinite(value) && value > 0 ? value : null
  } catch { return null }
}

/** Write via a temp file and rename, so a half-written JPEG is never served. */
async function renderTo(target: string, dir: string, run: (temp: string) => Promise<unknown>): Promise<string | null> {
  if (existsSync(target)) return target
  const temp = join(dir, `${randomUUID()}.jpg`)
  try {
    await run(temp)
    if (!existsSync(temp) || statSync(temp).size === 0) return null
    renameSync(temp, target)
    return target
  } catch { return null } finally {
    try { unlinkSync(temp) } catch { /* Renamed or never written. */ }
  }
}

async function videoPreview(file: ReturnType<typeof assertListed>): Promise<RecentMediaPreview> {
  const dir = cacheDir('thumbnails')
  const key = cacheKey(file, 'recent-v1')
  let durationSeconds = durations.get(key)
  if (durationSeconds === undefined) {
    durationSeconds = await probeDuration(file.path)
    durations.set(key, durationSeconds)
  }
  if (!dir) return { thumbnail: null, durationSeconds }
  const target = join(dir, `${key}.jpg`)
  const ffmpeg = resolveBinary('ffmpeg')
  // ~10% in skips fade-ins and black leaders; the thumbnail filter then picks the most typical of the next frames.
  const seek = durationSeconds && durationSeconds > 1 ? Math.min(durationSeconds * 0.1, Math.max(0, durationSeconds - 0.5)) : 0
  const input = ['-protocol_whitelist', 'file,pipe,fd', '-format_whitelist', 'mov,matroska,webm,avi,flv', '-i', file.path]
  const output = (filter: string, temp: string): string[] => ['-frames:v', '1', '-q:v', '3', '-vf', filter, '-an', '-sn', temp]
  let thumbnail = await renderTo(target, dir, (temp) => execFileAsync(ffmpeg,
    ['-v', 'error', '-n', ...(seek > 0 ? ['-ss', seek.toFixed(2)] : []), ...input, ...output('thumbnail=24,scale=480:-2', temp)], { timeout: 20000 }))
  // Very short or oddly encoded files: take the first frame instead.
  if (!thumbnail) thumbnail = await renderTo(target, dir, (temp) => execFileAsync(ffmpeg, ['-v', 'error', '-n', ...input, ...output('scale=480:-2', temp)], { timeout: 20000 }))
  if (thumbnail) authorizeMedia(thumbnail)
  return { thumbnail, durationSeconds }
}

async function photoPreview(file: ReturnType<typeof assertListed>): Promise<RecentMediaPreview> {
  const browserReadable = BROWSER_PHOTO_EXT.has(extname(file.path).toLowerCase())
  if (process.platform !== 'darwin') return { thumbnail: browserReadable ? file.path : null, durationSeconds: null }
  const dir = cacheDir('thumbnails')
  if (!dir) return { thumbnail: browserReadable ? file.path : null, durationSeconds: null }
  const target = join(dir, `${cacheKey(file, 'photo-v1')}.jpg`)
  // sips ships with macOS, reads HEIC, applies the EXIF orientation and only decodes what it needs.
  const thumbnail = await renderTo(target, dir, (temp) => execFileAsync('/usr/bin/sips',
    ['-s', 'format', 'jpeg', '-s', 'formatOptions', '78', '-Z', '480', file.path, '--out', temp], { timeout: 20000 }))
  if (thumbnail) authorizeMedia(thumbnail)
  return { thumbnail: thumbnail ?? (browserReadable ? file.path : null), durationSeconds: null }
}

export function recentMediaPreview(path: unknown): Promise<RecentMediaPreview> {
  const file = assertListed(path)
  const key = cacheKey(file, file.kind)
  const existing = previews.get(key)
  if (existing) return existing
  const task = limited(() => file.kind === 'video' ? videoPreview(file) : photoPreview(file))
  previews.set(key, task)
  task.then((result) => { if (!result.thumbnail) previews.delete(key) }, () => previews.delete(key))
  return task
}

/** A listed photo ready for Stills: JPEG/PNG/WebP as is, HEIC and TIFF converted to a full-size JPEG. */
export async function openRecentPhoto(path: unknown): Promise<string> {
  const file = assertListed(path)
  if (file.kind !== 'photo') throw new Error('Choose a photo')
  if (BROWSER_PHOTO_EXT.has(extname(file.path).toLowerCase())) return authorizeMedia(file.path)
  if (process.platform !== 'darwin') throw new Error('This photo format can only be opened on macOS. Export it as JPEG first.')
  const dir = cacheDir('stills-import')
  if (!dir) throw new Error('Could not prepare this photo.')
  const stem = basename(file.path, extname(file.path)).replace(/[^\w .-]+/g, '-').slice(0, 60) || 'Photo'
  const target = join(dir, `${stem}-${cacheKey(file, 'full-v1').slice(0, 12)}.jpg`)
  const converted = await limited(() => renderTo(target, dir, (temp) => execFileAsync('/usr/bin/sips',
    ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', file.path, '--out', temp], { timeout: 60000 })))
  if (!converted) throw new Error('Could not read this photo.')
  return authorizeMedia(converted)
}

export function registerRecentMediaIpc(getMainWindow: () => BrowserWindow | null): void {
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedSender(event, getMainWindow())
      return listener(event, ...args)
    })
  handle('media:recent', (_event, kind: unknown, refresh: unknown) => {
    if (kind !== 'video' && kind !== 'photo') throw new Error('Invalid media kind')
    return listRecentMedia(kind, refresh === true)
  })
  handle('media:preview', (_event, path: unknown) => recentMediaPreview(path))
  handle('media:openPhoto', (_event, path: unknown) => openRecentPhoto(path))
}
