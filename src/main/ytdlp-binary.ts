import { app } from 'electron'
import { createHash } from 'crypto'
import { execFile } from 'child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'fs/promises'
import { existsSync, realpathSync } from 'fs'
import { dirname, join, sep } from 'path'
import { promisify } from 'util'
import { logger } from './logger'

const execFileAsync = promisify(execFile)

/**
 * The yt-dlp release binary (Unlicense, github.com/yt-dlp/yt-dlp) is not
 * bundled: sites change often and a stale copy breaks, so it is downloaded on
 * first use into userData/tools and can be updated from Pulse Edit. Every
 * download is checked against the release's published SHA2-256SUMS (and the
 * GitHub asset digest when the API gives one) before it is made executable.
 */

const REPO_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest'
const DOWNLOAD_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/download'
/** github.com redirects release assets to these hosts; nothing else is followed. */
const ASSET_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'])
const MAX_BINARY_BYTES = 120 * 1024 * 1024
const TAG_PATTERN = /^\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/

export class ToolError extends Error {
  constructor(readonly code: 'network' | 'tool_checksum' | 'tool_failed', message: string) { super(message) }
}

export interface YtDlpStatus { installed: boolean; version: string | null; path: string; checkedAt: string | null }

/** The release asset for this platform, or null where none is published. */
export function ytDlpAssetName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  // macOS: the one-folder build. The one-file build unpacks itself on every
  // run and macOS re-scans those fresh files, which adds ~15 s to each call.
  if (platform === 'darwin') return 'yt-dlp_macos.zip'
  if (platform === 'win32') return arch === 'arm64' ? 'yt-dlp_arm64.exe' : arch === 'ia32' ? 'yt-dlp_x86.exe' : 'yt-dlp.exe'
  if (platform === 'linux') return arch === 'arm64' ? 'yt-dlp_linux_aarch64' : arch === 'x64' ? 'yt-dlp_linux' : null
  return null
}

/** The hash for one file from a SHA2-256SUMS body ("<hex>  <name>" lines). */
export function checksumFor(sums: string, asset: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(\S+)$/i.exec(line.trim())
    if (match && match[2] === asset) return match[1].toLowerCase()
  }
  return null
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function toolDir(): string { return join(app.getPath('userData'), 'tools') }
function metaPath(): string { return join(toolDir(), 'yt-dlp.json') }
/** The installed program: a single file, or the entry point of the macOS folder build. */
function entryFor(version: string): string {
  if (process.platform === 'darwin') return join(toolDir(), `yt-dlp-${version}`, 'yt-dlp_macos')
  return join(toolDir(), process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
}

interface ToolMeta { version?: string; sha256?: string; entrySha256?: string; checkedAt?: string }

async function readMeta(): Promise<ToolMeta> {
  try { return JSON.parse(await readFile(metaPath(), 'utf8')) as ToolMeta } catch { return {} }
}

export async function ytDlpPath(): Promise<string | null> {
  const meta = await readMeta()
  return meta.version && TAG_PATTERN.test(meta.version) ? entryFor(meta.version) : null
}

/** Every entry of an extracted folder must stay inside it: no links, no escapes. */
async function assertContained(root: string): Promise<void> {
  const base = realpathSync(root)
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        const target = realpathSync(path)
        if (target !== base && !target.startsWith(base + sep)) throw new ToolError('tool_checksum', 'Archive entry points outside its folder')
      } else if (entry.isDirectory()) await walk(path)
    }
  }
  await walk(base)
}

/** GET with redirects followed by hand, only to GitHub's own asset hosts, with a size cap. */
async function download(url: string, maxBytes: number, onProgress?: (received: number, total: number | null) => void, signal?: AbortSignal): Promise<Buffer> {
  let target = url
  for (let hop = 0; hop < 5; hop++) {
    const parsed = new URL(target)
    if (parsed.protocol !== 'https:' || !ASSET_HOSTS.has(parsed.hostname)) throw new ToolError('network', 'Unexpected download host')
    let response: Response
    try {
      response = await fetch(target, { redirect: 'manual', signal: signal ?? AbortSignal.timeout(5 * 60_000), headers: { 'User-Agent': 'PulseEdit' } })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new ToolError('network', 'Could not download the tool')
    }
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get('location')
      await response.body?.cancel()
      if (!next) throw new ToolError('network', 'Bad redirect')
      target = new URL(next, target).toString()
      continue
    }
    if (!response.ok || !response.body) { await response.body?.cancel(); throw new ToolError('network', `Download failed (${response.status})`) }
    const length = Number(response.headers.get('content-length'))
    const total = Number.isFinite(length) && length > 0 ? length : null
    if (total && total > maxBytes) { await response.body.cancel(); throw new ToolError('network', 'Download too large') }
    const chunks: Uint8Array[] = []
    let received = 0
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > maxBytes) { await reader.cancel(); throw new ToolError('network', 'Download too large') }
      chunks.push(value)
      onProgress?.(received, total)
    }
    return Buffer.concat(chunks)
  }
  throw new ToolError('network', 'Too many redirects')
}

async function latestRelease(signal?: AbortSignal): Promise<{ tag: string; digest: string | null }> {
  let response: Response
  try {
    response = await fetch(REPO_API, { redirect: 'error', signal: signal ?? AbortSignal.timeout(15_000), headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'PulseEdit' } })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ToolError('network', 'Could not check for the latest downloader')
  }
  if (!response.ok) { await response.body?.cancel(); throw new ToolError('network', `Release check failed (${response.status})`) }
  const text = await response.text()
  if (text.length > 2_000_000) throw new ToolError('network', 'Release data too large')
  const data = JSON.parse(text) as { tag_name?: unknown; assets?: Array<{ name?: unknown; digest?: unknown }> }
  const tag = typeof data.tag_name === 'string' ? data.tag_name : ''
  if (!TAG_PATTERN.test(tag)) throw new ToolError('network', 'Unexpected release tag')
  const asset = ytDlpAssetName()
  const digest = data.assets?.find((a) => a.name === asset)?.digest
  const hex = typeof digest === 'string' ? /^sha256:([a-f0-9]{64})$/i.exec(digest)?.[1]?.toLowerCase() ?? null : null
  return { tag, digest: hex }
}

let installing: Promise<YtDlpStatus> | null = null

/** Download (or replace) the binary for the latest release, verified before it is used. */
export function installYtDlp(onProgress?: (percent: number | null) => void, signal?: AbortSignal): Promise<YtDlpStatus> {
  if (installing) return installing
  installing = (async () => {
    const asset = ytDlpAssetName()
    if (!asset) throw new ToolError('tool_failed', 'No downloader is published for this platform')
    const { tag, digest } = await latestRelease(signal)
    const sums = (await download(`${DOWNLOAD_BASE}/${tag}/SHA2-256SUMS`, 64 * 1024, undefined, signal)).toString('utf8')
    const expected = checksumFor(sums, asset)
    if (!expected || (digest && digest !== expected)) throw new ToolError('tool_checksum', 'Checksum list does not match the release')
    const bytes = await download(`${DOWNLOAD_BASE}/${tag}/${asset}`, MAX_BINARY_BYTES,
      (received, total) => onProgress?.(total ? Math.min(99, Math.floor((received / total) * 100)) : null), signal)
    const actual = sha256(bytes)
    if (actual !== expected) {
      logger.warn('ytdlp.checksumMismatch', { tag, asset })
      throw new ToolError('tool_checksum', 'Downloaded tool did not match its checksum')
    }
    await mkdir(toolDir(), { recursive: true })
    const entry = entryFor(tag)
    if (asset.endsWith('.zip')) {
      const staging = await mkdtemp(join(toolDir(), '.yt-dlp-'))
      try {
        const archive = join(staging, 'yt-dlp.zip')
        await writeFile(archive, bytes, { mode: 0o644 })
        // macOS's own archiver, from an argument array; the archive was verified above.
        await execFileAsync('/usr/bin/ditto', ['-x', '-k', '--noqtn', archive, join(staging, 'out')], { timeout: 120_000, windowsHide: true })
        await assertContained(join(staging, 'out'))
        const extracted = join(staging, 'out', 'yt-dlp_macos')
        if (!(await stat(extracted)).isFile()) throw new ToolError('tool_failed', 'Archive has no yt-dlp_macos')
        await rm(dirname(entry), { recursive: true, force: true })
        await rename(join(staging, 'out'), dirname(entry))
      } finally { await rm(staging, { recursive: true, force: true }) }
    } else {
      const temp = `${entry}.${process.pid}.download`
      try {
        await writeFile(temp, bytes, { mode: 0o755 })
        await rename(temp, entry)
      } finally { await rm(temp, { force: true }) }
    }
    await chmod(entry, 0o755)
    const entrySha256 = sha256(await readFile(entry))
    const previous = await readMeta()
    const checkedAt = new Date().toISOString()
    await writeFile(metaPath(), JSON.stringify({ version: tag, sha256: actual, entrySha256, checkedAt }))
    // Drop the folder of the version this one replaced.
    if (previous.version && previous.version !== tag && TAG_PATTERN.test(previous.version) && process.platform === 'darwin') {
      await rm(dirname(entryFor(previous.version)), { recursive: true, force: true })
    }
    logger.info('ytdlp.installed', { version: tag })
    onProgress?.(100)
    return { installed: true, version: tag, path: entry, checkedAt }
  })().finally(() => { installing = null })
  return installing
}

export async function ytDlpStatus(): Promise<YtDlpStatus> {
  const meta = await readMeta()
  const path = await ytDlpPath()
  const installed = !!path && existsSync(path)
  return { installed, version: installed ? meta.version ?? null : null, path: path ?? '', checkedAt: meta.checkedAt ?? null }
}

/**
 * The verified program, downloading it on first use. A program whose hash no
 * longer matches what was recorded at install time is replaced, not run.
 */
export async function ensureYtDlp(onProgress?: (percent: number | null) => void, signal?: AbortSignal): Promise<string> {
  const path = await ytDlpPath()
  if (path && existsSync(path)) {
    const meta = await readMeta()
    try {
      if (meta.entrySha256 && sha256(await readFile(path)) === meta.entrySha256) return path
    } catch { /* reinstall below */ }
    logger.warn('ytdlp.reinstall', { reason: meta.entrySha256 ? 'hash_changed' : 'no_record' })
  }
  return (await installYtDlp(onProgress, signal)).path
}

/** Update when a newer release exists. Returns the status after the check. */
export async function updateYtDlp(): Promise<YtDlpStatus & { updated: boolean }> {
  const before = await ytDlpStatus()
  const { tag } = await latestRelease()
  if (before.installed && before.version === tag) {
    const meta = await readMeta()
    const checkedAt = new Date().toISOString()
    await writeFile(metaPath(), JSON.stringify({ ...meta, checkedAt }))
    return { ...before, checkedAt, updated: false }
  }
  const after = await installYtDlp()
  return { ...after, updated: true }
}

/** `yt-dlp --version` of the installed binary, for diagnostics. */
export async function runningVersion(): Promise<string | null> {
  const path = await ytDlpPath()
  if (!path) return null
  try {
    const { stdout } = await execFileAsync(path, ['--version'], { timeout: 60_000, maxBuffer: 4096, windowsHide: true })
    return stdout.trim().slice(0, 40) || null
  } catch { return null }
}
