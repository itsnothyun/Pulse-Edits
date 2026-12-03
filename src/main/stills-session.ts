import { app, BrowserWindow, ipcMain } from 'electron'
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { extname, join } from 'path'
import { randomUUID } from 'crypto'
import { assertMediaPath, assertTrustedSender, authorizeMedia } from './security'
import { loadSettings } from './settings-store'
import { imageExtension } from '../shared/photo-analysis'
import type { StillsSessionFile, StillsSessionPart, StillsSessionSnapshot } from '../shared/stills-session'

/**
 * Stills keeps its Edit and Collage sessions across restarts: the state as JSON in
 * `<userData>/stills-session/session.json`, and a private copy of every photo the
 * sessions use in `photos/` (originals can move or be renamed; copies cannot). Only
 * files in that folder are ever authorized for reading back, never a path from the JSON.
 */
const MAX_STATE_BYTES = 8 * 1024 * 1024
const MAX_FILE_BYTES = 256 * 1024 * 1024
const PARTS: StillsSessionPart[] = ['edit', 'collage']
const FILE_ID = /^[0-9a-f-]{36}\.(jpg|png|webp)$/

interface SessionDocument {
  version: 1
  parts: Partial<Record<StillsSessionPart, { state: unknown; files: string[] }>>
}

function root(): string { return join(app.getPath('userData'), 'stills-session') }
function photosDir(): string { return join(root(), 'photos') }
function sessionFile(): string { return join(root(), 'session.json') }

let doc: SessionDocument = { version: 1, parts: {} }
let loaded: Promise<void> | null = null
let writing: Promise<void> = Promise.resolve()

function referenced(): Set<string> {
  return new Set(PARTS.flatMap((p) => doc.parts[p]?.files ?? []))
}

async function readDocument(): Promise<void> {
  try {
    const parsed = JSON.parse(await readFile(sessionFile(), 'utf8')) as SessionDocument
    if (parsed && parsed.version === 1 && typeof parsed.parts === 'object' && parsed.parts) {
      const parts: SessionDocument['parts'] = {}
      for (const p of PARTS) {
        const part = parsed.parts[p]
        if (part && Array.isArray(part.files)) parts[p] = { state: part.state, files: part.files.filter((f) => typeof f === 'string' && FILE_ID.test(f)) }
      }
      doc = { version: 1, parts }
    }
  } catch { doc = { version: 1, parts: {} } }
  // Files no part refers to (a photo replaced, a collage cleared) go at launch.
  const keep = referenced()
  try {
    for (const name of await readdir(photosDir())) if (!keep.has(name)) await rm(join(photosDir(), name), { force: true })
  } catch { /* No photos yet. */ }
}

function ensureLoaded(): Promise<void> {
  loaded ??= readDocument()
  return loaded
}

function persist(): Promise<void> {
  const body = JSON.stringify(doc)
  writing = writing.then(async () => {
    await mkdir(root(), { recursive: true })
    const tmp = `${sessionFile()}.${process.pid}.tmp`
    await writeFile(tmp, body, { mode: 0o600 })
    await rename(tmp, sessionFile())
  }).catch(() => { /* The next save tries again. */ })
  return writing
}

function fileEntry(id: string): StillsSessionFile | null {
  try { return { id, path: authorizeMedia(join(photosDir(), id)) } } catch { return null }
}

export async function loadStillsSession(): Promise<StillsSessionSnapshot> {
  await ensureLoaded()
  const files: Record<string, string> = {}
  for (const id of referenced()) {
    const entry = fileEntry(id)
    if (entry) files[id] = entry.path
  }
  return { edit: doc.parts.edit?.state ?? null, collage: doc.parts.collage?.state ?? null, files }
}

export async function saveStillsSession(part: unknown, state: unknown, files: unknown): Promise<void> {
  if (!PARTS.includes(part as StillsSessionPart)) throw new Error('Unknown Stills session part.')
  if (!Array.isArray(files) || files.some((f) => typeof f !== 'string' || !FILE_ID.test(f))) throw new Error('Invalid session files.')
  await ensureLoaded()
  const key = part as StillsSessionPart
  if (state === null) {
    delete doc.parts[key]
  } else {
    if (JSON.stringify(state).length > MAX_STATE_BYTES) throw new Error('Stills session is too large to save.')
    doc.parts[key] = { state, files: [...new Set(files as string[])] }
  }
  // Photos no part uses any more are removed at the next launch, never while a save may still need them.
  await persist()
}

/** Copy a photo into the session folder: raw image bytes, or a file the app may already read. */
export async function storeStillsSessionFile(raw: unknown): Promise<StillsSessionFile> {
  await ensureLoaded()
  const request = raw as { bytes?: unknown; path?: unknown } | null
  await mkdir(photosDir(), { recursive: true })
  if (request?.bytes instanceof Uint8Array) {
    const bytes = request.bytes
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_FILE_BYTES) throw new Error('That photo is empty or too large.')
    const ext = imageExtension(bytes)
    if (!ext) throw new Error('Stills sessions keep JPEG, PNG or WebP photos.')
    const id = `${randomUUID()}.${ext}`
    await writeFile(join(photosDir(), id), bytes, { mode: 0o600 })
    const entry = fileEntry(id)
    if (!entry) throw new Error('Could not keep that photo.')
    return entry
  }
  if (typeof request?.path === 'string') {
    // Only a file the app was already allowed to read (picked, listed, or in the library).
    assertMediaPath(request.path, loadSettings().outputDirectory)
    const ext = extname(request.path).toLowerCase().replace('.jpeg', '.jpg').slice(1)
    if (ext !== 'jpg' && ext !== 'png' && ext !== 'webp') throw new Error('Stills sessions keep JPEG, PNG or WebP photos.')
    const id = `${randomUUID()}.${ext}`
    await copyFile(request.path, join(photosDir(), id))
    const entry = fileEntry(id)
    if (!entry) throw new Error('Could not keep that photo.')
    return entry
  }
  throw new Error('Nothing to keep.')
}

export function registerStillsSessionIpc(getMainWindow: () => BrowserWindow | null): void {
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedSender(event, getMainWindow())
      return listener(event, ...args)
    })
  handle('stillsSession:load', () => loadStillsSession())
  handle('stillsSession:save', (_event, part: unknown, state: unknown, files: unknown) => saveStillsSession(part, state, files))
  handle('stillsSession:storeFile', (_event, request: unknown) => storeStillsSessionFile(request))
}
