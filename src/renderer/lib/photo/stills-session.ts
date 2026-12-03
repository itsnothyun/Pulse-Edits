import { getApi } from '../ipc'
import type { StillsSessionPart, StillsSessionSnapshot } from '../../../shared/stills-session'

/**
 * Edit and Collage sessions survive quitting: their state is saved (debounced) to
 * userData, with a private copy of each photo they use, and restored on launch.
 */
let snapshot: Promise<StillsSessionSnapshot | null> | null = null

/** The session saved by the last run, read once per launch. */
export function loadStillsSession(): Promise<StillsSessionSnapshot | null> {
  snapshot ??= (async () => {
    const api = getApi()?.stillsSession
    if (!api) return null
    try { return await api.load() } catch { return null }
  })()
  return snapshot
}

/** Copy a photo into the session folder; resolves to its file id and readable path. */
export async function storeSessionFile(request: { bytes: Uint8Array } | { path: string }): Promise<{ id: string; path: string } | null> {
  const api = getApi()?.stillsSession
  if (!api) return null
  try { return await api.storeFile(request) } catch { return null }
}

/** The path inside a `local-file://media/...` URL, or null for other URLs. */
export function pathFromLocalFileUrl(src: string): string | null {
  if (!src.startsWith('local-file://media/')) return null
  try { return decodeURIComponent(new URL(src).pathname.slice(1)) } catch { return null }
}

export function dataUrlBytes(src: string): Uint8Array | null {
  const match = /^data:[^;,]*;base64,(.*)$/.exec(src)
  if (!match) return null
  const bin = atob(match[1])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/**
 * A debounced saver for one part. `build` runs when the timer fires (it may copy
 * photos first) and returns the state with the file ids it refers to, or null to
 * forget the part. Saves never overlap; the latest request wins.
 */
export function createSessionSaver(part: StillsSessionPart, delayMs = 450): (build: () => Promise<{ state: unknown; files: string[] } | null>) => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: (() => Promise<{ state: unknown; files: string[] } | null>) | null = null
  let running = false
  const run = async (): Promise<void> => {
    if (running || !pending) return
    const build = pending
    pending = null
    running = true
    try {
      const api = getApi()?.stillsSession
      const result = await build()
      if (api) await api.save(part, result ? result.state : null, result ? result.files : [])
    } catch (error) {
      console.warn(`[stills] could not save the ${part} session`, error)
    } finally {
      running = false
      if (pending) void run()
    }
  }
  return (build) => {
    pending = build
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = null; void run() }, delayMs)
  }
}
