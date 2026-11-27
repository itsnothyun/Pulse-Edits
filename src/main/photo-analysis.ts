import { app, type BrowserWindow, ipcMain } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { logger } from './logger'
import { assertTrustedSender } from './security'
import { loadSettings } from './settings-store'
import { getBridgeRunnerPath, getEnginePath, resolvePythonPath, runtimeEnvironment } from './pipeline-runner'
import { captureEditorFrame } from './clip-editor'
import { saveStills } from './stills-library'
import { publishPhotos } from './zernio/posts'
import {
  PHOTO_ANALYSIS_MAX_BYTES,
  imageExtension,
  parseWorkerSummary,
  photoAnalysisErrorCodes,
  photoAnalysisMessage,
  type PhotoAnalysisErrorCode,
  type PhotoAnalysisResult
} from '../shared/photo-analysis'

const LIMIT_MS = 60_000
const MAX_MASK_BYTES = 8 * 1024 * 1024
let current: { child: ChildProcess; superseded: boolean } | undefined

class AnalysisFailure extends Error {
  constructor(readonly code: PhotoAnalysisErrorCode) { super(code) }
}

const isWorkerCode = (value: unknown): value is (typeof photoAnalysisErrorCodes)[number] =>
  (photoAnalysisErrorCodes as readonly unknown[]).includes(value)

function stop(child: ChildProcess): void {
  try { child.kill(process.platform === 'win32' ? undefined : 'SIGKILL') } catch { /* already gone */ }
}

function runWorker(request: Record<string, string>): Promise<unknown> {
  const engine = getEnginePath()
  const python = resolvePythonPath(engine, loadSettings().pythonPath)
  const env = { ...runtimeEnvironment(), PYTHONPATH: engine, PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1' }
  return new Promise((resolve, reject) => {
    const child = spawn(python, [join(dirname(getBridgeRunnerPath()), 'photo_runner.py')],
      { cwd: engine, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const slot = { child, superseded: false }
    if (current) { current.superseded = true; stop(current.child) }
    current = slot
    let stdout = '', stderr = '', timedOut = false, settled = false
    const timer = setTimeout(() => { timedOut = true; stop(child) }, LIMIT_MS)
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (current === slot) current = undefined
      fn()
    }
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
      if (stdout.length > 65536) stop(child)
    })
    child.stderr.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-4096) })
    child.on('error', (error) => {
      logger.error('photo.analysis.spawnFailed', { errno: (error as NodeJS.ErrnoException).code ?? 'unknown' })
      finish(() => reject(new AnalysisFailure('engine_unavailable')))
    })
    child.on('close', (exitCode) => finish(() => {
      if (slot.superseded) return reject(new AnalysisFailure('superseded'))
      if (timedOut) return reject(new AnalysisFailure('timeout'))
      const line = stdout.split('\n').find((l) => l.trim())
      let message: { ok?: unknown; result?: unknown; error?: unknown } | undefined
      try { message = line ? JSON.parse(line) : undefined } catch { message = undefined }
      if (exitCode === 0 && message?.ok === true) return resolve(message.result)
      const code = isWorkerCode(message?.error) ? message.error : 'invalid'
      // stderr is already redacted by the worker's safe logging; keep only its last line.
      logger.warn('photo.analysis.failed', { code, exitCode, tail: stderr.trim().split('\n').pop()?.slice(-200) ?? '' })
      reject(new AnalysisFailure(code))
    }))
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(request))
  })
}

async function readMask(path: string): Promise<Uint8Array> {
  const bytes = await readFile(path)
  if (bytes.byteLength > MAX_MASK_BYTES || imageExtension(bytes) !== 'png') throw new AnalysisFailure('invalid')
  return new Uint8Array(bytes)
}

/** Analyze one image the renderer already holds (bytes, not a path, so no file access is granted). */
export async function analyzePhoto(raw: unknown): Promise<PhotoAnalysisResult> {
  const fail = (code: PhotoAnalysisErrorCode): PhotoAnalysisResult => ({ ok: false, error: code, message: photoAnalysisMessage(code) })
  const bytes = raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : null
  if (!bytes || bytes.byteLength === 0) return fail('invalid')
  if (bytes.byteLength > PHOTO_ANALYSIS_MAX_BYTES) return fail('image_too_large')
  const extension = imageExtension(bytes)
  if (!extension) return fail('unsupported_image')
  const work = await mkdtemp(join(app.getPath('temp'), 'bridgeclip-photo-'))
  try {
    const image = join(work, `source.${extension}`)
    await writeFile(image, bytes, { mode: 0o600, flag: 'wx' })
    const summary = parseWorkerSummary(await runWorker({ action: 'analyze', image, output_dir: work }))
    const { hasSubject, ...rest } = summary
    return {
      ok: true,
      analysis: {
        ...rest,
        skinMask: await readMask(join(work, 'skin.png')),
        subjectMask: hasSubject ? await readMask(join(work, 'subject.png')) : null
      }
    }
  } catch (error) {
    return fail(error instanceof AnalysisFailure ? error.code : 'invalid')
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => logger.warn('photo.analysis.cleanupFailed'))
  }
}

export function stopPhotoAnalysis(): void {
  if (current) { current.superseded = true; stop(current.child) }
}

export function registerPhotoAnalysisIpc(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('photo:analyze', (event, bytes: unknown) => {
    assertTrustedSender(event, getMainWindow())
    return analyzePhoto(bytes)
  })
  ipcMain.handle('photo:captureEditorFrame', (event, run: unknown, timeMs: unknown) => {
    assertTrustedSender(event, getMainWindow())
    return captureEditorFrame(run, timeMs)
  })
  ipcMain.handle('stills:save', (event, request: unknown) => {
    assertTrustedSender(event, getMainWindow())
    return saveStills(request)
  })
  // Progress shares the clip channel (zernio:postProgress), keyed by attemptId.
  ipcMain.handle('zernio:posts:publishPhotos', (event, request: unknown) => {
    assertTrustedSender(event, getMainWindow())
    return publishPhotos(request, (progress) => {
      if (!event.sender.isDestroyed()) event.sender.send('zernio:postProgress', progress)
    })
  })
}
