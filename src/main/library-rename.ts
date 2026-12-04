import { app } from 'electron'
import { createHash, randomUUID } from 'crypto'
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, join, relative, resolve, sep } from 'path'
import { logger } from './logger'

/**
 * One-time move of the default Library folder from ~/BridgeClip (the name
 * before the Pulse Edit rename) to ~/Pulse.
 *
 * - Runs once, before anything reads settings; a marker in userData records
 *   the outcome and stops it running again.
 * - A custom Library folder (any saved outputDirectory other than
 *   ~/BridgeClip) is left exactly where it is.
 * - ~/Pulse missing: one rename (same volume, atomic).
 * - Both exist: merge without overwriting. Anything whose name is already
 *   taken in ~/Pulse stays in ~/BridgeClip, is listed in the marker, the log
 *   and a note left in ~/BridgeClip, and paths to it are not rewritten.
 * - Every JSON file that stores a path inside the old folder (settings, run
 *   records and job outputs in the Library, Soundtrack sidecars, Stills
 *   session, saved sounds, Montage state, jobs) is backed up, then rewritten
 *   atomically. Video thumbnails, keyed by the source path, are re-keyed.
 */

export const LEGACY_LIBRARY_NAME = 'BridgeClip'
export const LIBRARY_NAME = 'Pulse'
const MARKER = 'library-folder-pulse.json'
/** userData folders Chromium (or a downloaded tool) owns: never ours to rewrite. */
const SKIP_USERDATA = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'GPUPersistentCache',
  'Local Storage', 'Session Storage', 'IndexedDB', 'blob_storage', 'Shared Dictionary', 'Service Worker', 'WebStorage', 'Crashpad', 'Dictionaries',
  'tools', 'migrations', 'local-relight', 'thumbnails'])
const MAX_JSON_BYTES = 32 * 1024 * 1024
const MAX_DEPTH = 8
const VIDEO = /\.(mp4|m4v|mkv|webm|mov|avi|flv)$/i

export type LibraryRenameStatus = 'already-done' | 'custom-folder' | 'nothing-to-move' | 'moved' | 'merged' | 'failed'

export interface LibraryRenameResult {
  status: LibraryRenameStatus
  from: string
  to: string
  /** Paths (relative to the old folder) left in place because ~/Pulse already had that name. */
  conflicts: string[]
  /** JSON files whose stored paths were rewritten (absolute). */
  rewritten: string[]
  thumbnailsRekeyed: number
  backupDir: string | null
  error?: string
}

export interface LibraryRenameOptions {
  home: string
  userData: string
  /** For tests: a fixed timestamp for the backup folder name. */
  now?: Date
  log?: (event: string, data: Record<string, unknown>) => void
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function writeAtomic(path: string, text: string): void {
  const temp = `${path}.${randomUUID()}.tmp`
  let mode = 0o600
  try { mode = statSync(path).mode & 0o777 } catch { /* new file */ }
  const fd = openSync(temp, 'wx', mode)
  try {
    writeFileSync(fd, text, 'utf8')
    fsyncSync(fd)
  } finally { closeSync(fd) }
  try { renameSync(temp, path) } catch (error) { try { unlinkSync(temp) } catch { /* gone */ } throw error }
}

function within(rel: string, prefix: string): boolean {
  return rel === prefix || rel.startsWith(`${prefix}/`)
}

/**
 * Builds the string rewriter: `old` → `next` for a path, a file:// URL or a
 * percent-encoded path, at the start of a string or embedded in one (a
 * message), but never a longer name like ~/BridgeClip2 or a path that merely
 * ends in /BridgeClip (Application Support/BridgeClip). Paths under a kept
 * (conflicting) entry are left alone.
 */
export function makePathRewriter(oldRoot: string, newRoot: string, kept: readonly string[] = []): (value: string) => string {
  const isKept = (rel: string): boolean => kept.some((k) => within(rel, k))
  const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const encOld = encodeURIComponent(oldRoot), encNew = encodeURIComponent(newRoot)
  // Raw paths: preceded by start, file://, or a non-path character; followed by /, end, or a non-name character.
  const raw = new RegExp(`(?<=^|file://|[\\s"'(=:,;\\[{<>])${escape(oldRoot)}(?=$|/|[\\s"'),;:\\]}<>])((?:/[^\\n"'<>]*)?)`, 'g')
  const enc = new RegExp(`(?<=^|[^A-Za-z0-9%._~-])${escape(encOld)}(?=$|%2F|[^A-Za-z0-9%._~-])((?:%2F[A-Za-z0-9%._~!*'()-]*)?)`, 'gi')
  return (value: string): string => {
    if (!value.includes(oldRoot) && !value.toLowerCase().includes(encOld.toLowerCase())) return value
    let out = value.replace(raw, (_match, rest: string) => {
      if (kept.length && rest) {
        // A path may run to the end of the string (names can hold spaces); check the longest reading first.
        const rel = rest.slice(1)
        if (isKept(rel)) return `${oldRoot}${rest}`
      }
      return `${newRoot}${rest}`
    })
    out = out.replace(enc, (_match, rest: string) => {
      if (kept.length && rest) {
        let rel = rest
        try { rel = decodeURIComponent(rest).slice(1) } catch { /* keep encoded */ }
        if (isKept(rel)) return `${encOld}${rest}`
      }
      return `${encNew}${rest}`
    })
    return out
  }
}

/** Rewrites every string (values and object keys) in a JSON value. Returns the new value and whether anything changed. */
export function rewriteJsonPaths(value: unknown, rewrite: (s: string) => string): { value: unknown; changed: boolean } {
  let changed = false
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      const next = rewrite(node)
      if (next !== node) changed = true
      return next
    }
    if (Array.isArray(node)) return node.map(walk)
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
        const nextKey = rewrite(key)
        if (nextKey !== key) changed = true
        out[nextKey] = walk(child)
      }
      return out
    }
    return node
  }
  return { value: walk(value), changed }
}

function* jsonFiles(root: string, skipTop: ReadonlySet<string> = new Set(), depth = 0): Generator<string> {
  let entries
  try { entries = readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    if (depth === 0 && skipTop.has(entry.name)) continue
    const path = join(root, entry.name)
    if (entry.isDirectory() && depth < MAX_DEPTH) yield* jsonFiles(path, skipTop, depth + 1)
    else if (entry.isFile() && entry.name.endsWith('.json')) yield path
  }
}

function* videoFiles(root: string, depth = 0): Generator<string> {
  let entries
  try { entries = readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    const path = join(root, entry.name)
    if (entry.isDirectory() && depth < MAX_DEPTH) yield* videoFiles(path, depth + 1)
    else if (entry.isFile() && VIDEO.test(entry.name)) yield path
  }
}

/**
 * Moves everything in `from` into `to` without overwriting. A name free in
 * `to` moves whole (one rename); a folder present on both sides is merged one
 * level down; anything else is a conflict and stays. .DS_Store clashes are
 * not conflicts: the old one is dropped. Empty folders left behind are removed.
 */
export function mergeFolders(from: string, to: string, rel = ''): string[] {
  const conflicts: string[] = []
  for (const name of readdirSync(join(from, rel))) {
    const childRel = rel ? `${rel}/${name}` : name
    const source = join(from, childRel), target = join(to, childRel)
    let targetInfo
    try { targetInfo = lstatSync(target) } catch { targetInfo = null }
    if (!targetInfo) { renameSync(source, target); continue }
    const sourceInfo = lstatSync(source)
    if (sourceInfo.isDirectory() && !sourceInfo.isSymbolicLink() && targetInfo.isDirectory() && !targetInfo.isSymbolicLink()) {
      conflicts.push(...mergeFolders(from, to, childRel))
      continue
    }
    if (name === '.DS_Store') { unlinkSync(source); continue }
    conflicts.push(childRel)
  }
  if (rel) { try { rmdirSync(join(from, rel)) } catch { /* not empty: holds conflicts */ } }
  return conflicts
}

function thumbnailKey(path: string, info: { dev: number; ino: number; size: number; mtimeMs: number }, seek: string): string {
  return createHash('sha256').update(`${path}:${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${seek}`).digest('hex')
}

/** Seek values the Library, clip cards and Post dialogs ask thumbnails for, read from each run's job_output.json. */
function thumbnailSeeks(video: string, library: string): string[] {
  const seeks = new Set(['middle'])
  const run = relative(library, video).split(sep)[0]
  try {
    const output = readJson(join(library, run, 'job_output.json')) as { clips?: { duration_ms?: unknown }[] }
    for (const clip of output.clips ?? []) {
      const ms = clip?.duration_ms
      if (typeof ms === 'number' && ms > 0) { seeks.add(String(ms / 2000)); seeks.add(String((ms / 1000) * 0.5)) }
    }
  } catch { /* not a run, or no output yet */ }
  return [...seeks]
}

/** Renames cached video thumbnails from their old-path key to their new-path key (inode, size and mtime survive a rename). */
export function rekeyThumbnails(thumbnailDir: string, oldRoot: string, newRoot: string, kept: readonly string[] = []): number {
  if (!existsSync(thumbnailDir)) return 0
  let moved = 0
  for (const video of videoFiles(newRoot)) {
    const rel = relative(newRoot, video).split(sep).join('/')
    if (kept.some((k) => within(rel, k))) continue
    let info
    try { info = statSync(video) } catch { continue }
    const oldPath = join(oldRoot, rel)
    for (const seek of thumbnailSeeks(video, newRoot)) {
      const before = join(thumbnailDir, `${thumbnailKey(oldPath, info, seek)}.jpg`)
      const after = join(thumbnailDir, `${thumbnailKey(video, info, seek)}.jpg`)
      if (existsSync(before) && !existsSync(after)) { renameSync(before, after); moved++ }
    }
  }
  return moved
}

function settingsOutputDirectory(userData: string): { exists: boolean; value: string | null } {
  const path = join(userData, 'settings.json')
  if (!existsSync(path)) return { exists: false, value: null }
  const raw = readJson(path) as { outputDirectory?: unknown }
  return { exists: true, value: typeof raw.outputDirectory === 'string' && raw.outputDirectory.trim() ? raw.outputDirectory.trim() : null }
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-')
}

export function migrateLibraryFolder(options: LibraryRenameOptions): LibraryRenameResult {
  const { home, userData } = options
  const log = options.log ?? (() => {})
  const from = join(home, LEGACY_LIBRARY_NAME), to = join(home, LIBRARY_NAME)
  const markerDir = join(userData, 'migrations')
  const markerPath = join(markerDir, MARKER)
  const result: LibraryRenameResult = { status: 'already-done', from, to, conflicts: [], rewritten: [], thumbnailsRekeyed: 0, backupDir: null }
  if (existsSync(markerPath)) return result

  const finish = (status: LibraryRenameStatus, extra: Partial<LibraryRenameResult> = {}): LibraryRenameResult => {
    Object.assign(result, { status, ...extra })
    mkdirSync(markerDir, { recursive: true, mode: 0o700 })
    writeAtomic(markerPath, JSON.stringify({ ...result, at: (options.now ?? new Date()).toISOString() }, null, 2))
    log('library.rename', { status: result.status, from, to, conflicts: result.conflicts.length, rewritten: result.rewritten.length, thumbnails: result.thumbnailsRekeyed, ...(result.error ? { error: result.error } : {}) })
    return result
  }

  let saved
  try { saved = settingsOutputDirectory(userData) } catch (error) {
    // Unreadable settings: don't guess which folder is the Library. Try again next launch.
    log('library.rename', { status: 'skipped', reason: 'settings unreadable', error: String((error as Error).message) })
    return { ...result, status: 'failed', error: 'settings unreadable' }
  }
  if (saved.value && resolve(saved.value) !== from) return finish('custom-folder')

  const oldExists = existsSync(from)
  if (!oldExists) {
    // Nothing on disk to move; an explicit old default in settings becomes the new default.
    if (saved.value) rewriteStores()
    return finish('nothing-to-move')
  }

  let status: LibraryRenameStatus
  if (!existsSync(to)) {
    try {
      renameSync(from, to)
    } catch (error) {
      // Nothing moved: keep the app on the old folder (written explicitly, since the default is now ~/Pulse).
      const message = (error as NodeJS.ErrnoException).code ?? (error as Error).message
      try { pinOldFolder() } catch { /* settings stay as they were */ }
      return finish('failed', { error: message })
    }
    status = 'moved'
  } else {
    try {
      result.conflicts = mergeFolders(from, to)
      if (result.conflicts.length) {
        writeFileSync(join(from, 'Why these files are still here.txt'),
          `Pulse Edit moved your Library to ${to}.\n\n` +
          `The files below were not moved because ${to} already had files with the same names. Nothing was overwritten.\n` +
          `Compare them, keep the copy you want in ${to}, then delete this folder.\n\n${result.conflicts.join('\n')}\n`)
      } else {
        try { rmdirSync(from) } catch { /* left only if something appeared meanwhile */ }
      }
    } catch (error) {
      // Part may have moved. No marker: the next launch merges the rest (nothing is ever overwritten) and rewrites paths.
      const message = (error as NodeJS.ErrnoException).code ?? (error as Error).message
      log('library.rename', { status: 'failed', phase: 'merge', from, to, error: message })
      return { ...result, status: 'failed', error: message }
    }
    status = 'merged'
  }

  rewriteStores()
  result.thumbnailsRekeyed = rekeyThumbnails(join(userData, 'thumbnails'), from, to, result.conflicts)
  return finish(status)

  function pinOldFolder(): void {
    const path = join(userData, 'settings.json')
    const raw = existsSync(path) ? readJson(path) as Record<string, unknown> : {}
    mkdirSync(userData, { recursive: true, mode: 0o700 })
    if (existsSync(path)) writeAtomic(path, JSON.stringify({ ...raw, outputDirectory: from }, null, 2))
    else writeFileSync(path, JSON.stringify({ outputDirectory: from }, null, 2), { mode: 0o600 })
  }

  function rewriteStores(): void {
    const rewrite = makePathRewriter(from, to, result.conflicts)
    const backupRoot = join(markerDir, `library-folder-pulse-${stamp(options.now ?? new Date())}`)
    const targets: { file: string; backup: string }[] = []
    const settingsFile = join(userData, 'settings.json')
    if (existsSync(settingsFile)) targets.push({ file: settingsFile, backup: join(backupRoot, 'userData', 'settings.json') })
    for (const file of jsonFiles(userData, SKIP_USERDATA)) {
      if (file !== settingsFile) targets.push({ file, backup: join(backupRoot, 'userData', relative(userData, file)) })
    }
    if (existsSync(to)) for (const file of jsonFiles(to)) targets.push({ file, backup: join(backupRoot, 'Library', relative(to, file)) })
    for (const { file, backup } of targets) {
      let text: string
      try {
        const info = lstatSync(file)
        if (!info.isFile() || info.size > MAX_JSON_BYTES) continue
        text = readFileSync(file, 'utf8')
      } catch { continue }
      if (!text.includes(from) && !text.includes(encodeURIComponent(from)) && !text.includes(JSON.stringify(from).slice(1, -1))) continue
      let parsed: unknown
      try { parsed = JSON.parse(text) } catch { continue }
      const next = rewriteJsonPaths(parsed, rewrite)
      if (!next.changed) continue
      mkdirSync(dirname(backup), { recursive: true, mode: 0o700 })
      copyFileSync(file, backup)
      const pretty = /^\{\s*\n/.test(text) || /^\[\s*\n/.test(text)
      writeAtomic(file, JSON.stringify(next.value, null, pretty ? 2 : undefined))
      result.rewritten.push(file)
      result.backupDir = backupRoot
    }
  }
}

/** Startup entry point: runs the move once, before settings are read. Never throws. */
export function runLibraryRename(): LibraryRenameResult | null {
  try {
    return migrateLibraryFolder({
      home: app.getPath('home'),
      userData: app.getPath('userData'),
      log: (event, data) => { if (data.status === 'failed' || data.status === 'skipped') logger.warn(event, data); else logger.info(event, data) }
    })
  } catch (error) {
    logger.warn('library.rename', { status: 'failed', error: String((error as Error).message) })
    return null
  }
}
