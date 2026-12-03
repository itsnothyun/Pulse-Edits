import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { mkdir, readFile, rm, writeFile } from 'fs/promises'
import { randomUUID } from 'crypto'
import { basename, dirname, extname, join } from 'path'
import { logger } from './logger'
import { loadSettings } from './settings-store'
import { getBridgeRunnerPath, getEnginePath, resolvePythonPath, runtimeEnvironment } from './pipeline-runner'
import { resolveBinary } from './tools'
import { assertMediaPath, assertTrustedSender, authorizeMedia } from './security'
import {
  isMontageAspect, MONTAGE_ERROR_CODES, MONTAGE_ERROR_MESSAGES, MONTAGE_MAX_INPUTS, montageInputKind,
  type MontageCodec, type MontageErrorCode, type MontageExport, type MontagePlan, type MontageProgress, type MontageResult,
  type MontageSession, type MontageShot, type MontageStartRequest
} from '../shared/montage'

/**
 * Create → Montage. Main owns one work folder (userData/montage/session) and
 * runs bridge/montage_runner.py for every heavy step, off the UI thread, one
 * at a time. The renderer only ever sends paths the user picked (authorized
 * media) and edits to the plan main last returned; main rebuilds the plan from
 * its own copy and lets the worker re-time it.
 */

class MontageFailure extends Error {
  constructor(readonly code: MontageErrorCode) { super(code) }
}

interface ActiveRun { child: ChildProcess; cancelled: boolean }
let active: ActiveRun | null = null
let session: { id: string; plan: MontagePlan | null; request: MontageStartRequest | null; previews: number } = { id: randomUUID(), plan: null, request: null, previews: 0 }

function montageRoot(): string { return join(app.getPath('userData'), 'montage') }
function workDir(): string { return join(montageRoot(), 'session') }
function cacheDir(): string { return join(montageRoot(), 'cache') }

function runWorker(request: Record<string, unknown>, onProgress: (p: MontageProgress) => void, timeoutMs = 60 * 60_000): Promise<unknown> {
  if (active) return Promise.reject(new MontageFailure('busy'))
  const engine = getEnginePath()
  const python = resolvePythonPath(engine, loadSettings().pythonPath)
  const env: NodeJS.ProcessEnv = { ...runtimeEnvironment(), PYTHONPATH: engine, PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1' }
  const ffmpeg = resolveBinary('ffmpeg')
  if (ffmpeg !== 'ffmpeg') env.PATH = `${dirname(ffmpeg)}${process.platform === 'win32' ? ';' : ':'}${env.PATH ?? '/usr/bin:/bin'}`
  return new Promise((resolve, reject) => {
    const child = spawn(python, [join(dirname(getBridgeRunnerPath()), 'montage_runner.py')],
      { cwd: engine, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const run: ActiveRun = { child, cancelled: false }
    active = run
    let buffer = '', stderr = '', result: { ok?: boolean; result?: unknown; error?: unknown } | null = null
    const timer = setTimeout(() => { run.cancelled = true; child.kill('SIGKILL') }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      if (buffer.length > 16_000_000) child.kill('SIGKILL')
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        try {
          const message = JSON.parse(line) as Record<string, unknown>
          if (message.type === 'progress' && typeof message.percent === 'number' && typeof message.phase === 'string') {
            onProgress({ phase: message.phase as MontageProgress['phase'], percent: Math.max(0, Math.min(100, Math.round(message.percent))) })
          } else if ('ok' in message) result = message
        } catch { /* not protocol */ }
      }
    })
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-4000) })
    child.on('error', () => { clearTimeout(timer); if (active === run) active = null; reject(new MontageFailure('engine_unavailable')) })
    child.on('close', (exitCode) => {
      clearTimeout(timer)
      if (active === run) active = null
      if (run.cancelled) return reject(new MontageFailure('cancelled'))
      if (result?.ok === true) return resolve(result.result)
      const code = (MONTAGE_ERROR_CODES as readonly unknown[]).includes(result?.error) ? result!.error as MontageErrorCode : 'failed'
      logger.warn('montage.worker.failed', { action: String(request.action), code, exitCode, tail: stderr.trim().split('\n').pop()?.slice(-200) ?? '' })
      reject(new MontageFailure(code))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(request))
  })
}

export function cancelMontage(): boolean {
  if (!active) return false
  active.cancelled = true
  try { active.child.kill('SIGTERM') } catch { /* gone */ }
  const child = active.child
  setTimeout(() => { if (child.exitCode === null) try { child.kill('SIGKILL') } catch { /* gone */ } }, 4000)
  return true
}

function validStart(raw: unknown): MontageStartRequest {
  const r = raw as Partial<MontageStartRequest> | null
  if (!r || !Array.isArray(r.inputs) || r.inputs.length === 0 || r.inputs.length > MONTAGE_MAX_INPUTS) throw new MontageFailure('no_inputs')
  const library = loadSettings().outputDirectory
  const inputs = r.inputs.map((input) => {
    const path = (input as { path?: unknown })?.path
    if (typeof path !== 'string') throw new MontageFailure('invalid')
    const kind = montageInputKind(path)
    if (!kind) throw new MontageFailure('invalid')
    try { assertMediaPath(path, library) } catch { throw new MontageFailure('invalid') }
    return { path, kind }
  })
  if (!inputs.some((i) => i.kind === 'video') && inputs.length < 2) throw new MontageFailure('no_inputs')
  if (typeof r.sound !== 'string' || !/\.(m4a|mp3|wav)$/i.test(r.sound)) throw new MontageFailure('invalid')
  try { assertMediaPath(r.sound, library) } catch { throw new MontageFailure('invalid') }
  const targetMs = typeof r.targetMs === 'number' && Number.isInteger(r.targetMs) && r.targetMs >= 0 && r.targetMs <= 600_000 ? r.targetMs : 30_000
  if (!isMontageAspect(r.aspect)) throw new MontageFailure('invalid')
  return { inputs, sound: r.sound, targetMs, aspect: r.aspect, punch: r.punch !== false, ramp: r.ramp === true }
}

async function thumbData(path: unknown): Promise<string | null> {
  if (typeof path !== 'string' || !path.startsWith(workDir())) return null
  try {
    const bytes = await readFile(path)
    return bytes.byteLength < 400_000 ? `data:image/jpeg;base64,${bytes.toString('base64')}` : null
  } catch { return null }
}

async function toSession(payload: unknown, summary?: MontageSession['summary']): Promise<MontageSession> {
  const p = payload as { plan: MontagePlan; moments: Record<string, MontageSession['moments'][string] & { thumb: unknown }>; sources: MontageSession['sources'] }
  if (!p?.plan || !Array.isArray(p.plan.shots)) throw new MontageFailure('failed')
  session.plan = p.plan
  const moments: MontageSession['moments'] = {}
  for (const [id, m] of Object.entries(p.moments ?? {})) moments[id] = { ...m, thumb: await thumbData(m.thumb) }
  return { plan: p.plan, moments, sources: p.sources ?? [], ...(summary ? { summary } : {}) }
}

/** Analyze every input and the sound, then plan the first take. */
export async function startMontage(raw: unknown, onProgress: (p: MontageProgress) => void): Promise<MontageSession> {
  const request = validStart(raw)
  await mkdir(workDir(), { recursive: true })
  await mkdir(cacheDir(), { recursive: true })
  await rm(join(workDir(), 'thumbs'), { recursive: true, force: true })
  const analysis = await runWorker({ action: 'analyze', work: workDir(), cache: cacheDir(), inputs: request.inputs.map((i) => i.path), sound: request.sound }, onProgress) as Record<string, number>
  session = { id: randomUUID(), plan: null, request, previews: 0 }
  onProgress({ phase: 'plan', percent: 0 })
  const plan = await runWorker({ action: 'plan', work: workDir(), target_ms: request.targetMs, aspect: request.aspect, seed: 0, punch: request.punch, ramp: request.ramp }, onProgress)
  return toSession(plan, { moments: analysis.moments, bpm: analysis.bpm, soundMs: analysis.sound_ms, beats: analysis.beats, drops: analysis.drops })
}

/** A new take: another seed, locked shots stay. */
export async function regenerateMontage(seed: unknown, locks: unknown, onProgress: (p: MontageProgress) => void): Promise<MontageSession> {
  if (!session.request || !session.plan) throw new MontageFailure('invalid')
  const safeLocks = Array.isArray(locks) ? locks.slice(0, 400).filter((l): l is { frame: number; moment: string } =>
    !!l && Number.isInteger((l as { frame: unknown }).frame) && typeof (l as { moment: unknown }).moment === 'string') : []
  const value = typeof seed === 'number' && Number.isInteger(seed) && seed > 0 && seed < 1e9 ? seed : 1 + Math.floor(Math.random() * 1e6)
  const r = session.request
  const plan = await runWorker({ action: 'plan', work: workDir(), target_ms: r.targetMs, aspect: r.aspect, seed: value, punch: r.punch, ramp: r.ramp, locks: safeLocks }, onProgress)
  return toSession(plan)
}

const SLOT_KINDS = new Set(['opening', 'phrase', 'drop', 'high', 'low'])
/** The review screen's shots, checked against main's own plan: timing must stay on known cuts, moments must be known. */
function editedPlan(raw: unknown): MontagePlan {
  const base = session.plan
  if (!base) throw new MontageFailure('invalid')
  const shots = (raw as { shots?: unknown })?.shots
  if (!Array.isArray(shots) || shots.length === 0 || shots.length > 400) throw new MontageFailure('invalid')
  const known = new Set([...base.shots.map((s) => s.moment), ...base.alternatives])
  const cuts = new Set(base.shots.flatMap((s) => [s.start_frame, s.end_frame]))
  let frame = 0
  const out: MontageShot[] = shots.map((s: Partial<MontageShot>, index) => {
    if (typeof s.moment !== 'string' || !known.has(s.moment)) throw new MontageFailure('invalid')
    if (!Number.isInteger(s.start_frame) || !Number.isInteger(s.end_frame) || s.start_frame !== frame || s.end_frame! <= s.start_frame! || !cuts.has(s.end_frame!)) throw new MontageFailure('invalid')
    frame = s.end_frame!
    const origin = base.shots.find((b) => b.start_frame === s.start_frame) ?? base.shots[0]
    return {
      ...origin, index, moment: s.moment, start_frame: s.start_frame!, end_frame: s.end_frame!,
      start_ms: Math.round(s.start_frame! * 1000 / base.fps), end_ms: Math.round(s.end_frame! * 1000 / base.fps),
      end_beat: Number.isInteger(s.end_beat) ? s.end_beat! : origin.end_beat,
      slot_kind: SLOT_KINDS.has(s.slot_kind as string) ? s.slot_kind! : origin.slot_kind,
      locked: s.locked === true
    }
  })
  if (frame !== base.frames) throw new MontageFailure('invalid')
  return { ...base, shots: out }
}

/** Apply review edits (swap, reorder, lock, remove): crops and source windows are recomputed. */
export async function retimeMontage(raw: unknown): Promise<MontageSession> {
  const plan = editedPlan(raw)
  const alternatives = Array.isArray((raw as MontagePlan).alternatives) ? (raw as MontagePlan).alternatives.filter((a) => typeof a === 'string').slice(0, 200) : session.plan!.alternatives
  const payload = await runWorker({ action: 'retime', work: workDir(), plan: { ...plan, alternatives } }, () => {})
  return toSession(payload)
}

export async function previewMontage(raw: unknown, sourceMix: unknown, onProgress: (p: MontageProgress) => void): Promise<string> {
  const plan = editedPlan(raw)
  const output = join(workDir(), `preview-${session.id.slice(0, 8)}-${++session.previews}.mp4`)
  for (const old of [session.previews - 2]) if (old > 0) await rm(join(workDir(), `preview-${session.id.slice(0, 8)}-${old}.mp4`), { force: true })
  await runWorker({ action: 'render', work: workDir(), plan, output, codec: 'h264', preview: true, source_mix: sourceMix === true }, onProgress)
  return authorizeMedia(output)
}

/** Render the final file into a new Library run, so Library's Post / schedule actions work on it. */
export async function exportMontage(raw: unknown, options: unknown, onProgress: (p: MontageProgress) => void): Promise<MontageExport> {
  const plan = editedPlan(raw)
  const o = (options ?? {}) as { codec?: unknown; sourceMix?: unknown; title?: unknown }
  const codec: MontageCodec = o.codec === 'hevc' ? 'hevc' : 'h264'
  const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 120) : `Montage ${new Date().toLocaleDateString()}`
  const library = loadSettings().outputDirectory
  const jobId = randomUUID()
  const outputDir = join(library, jobId)
  await mkdir(outputDir, { recursive: true })
  const path = join(outputDir, 'montage.mp4')
  try {
    const rendered = await runWorker({ action: 'render', work: workDir(), plan, output: path, codec, preview: false, source_mix: o.sourceMix === true }, onProgress) as { duration_ms: number; width: number; height: number }
    const request = session.request
    const output = {
      job_id: jobId,
      source_video_url: request?.inputs[0]?.path ?? '',
      source_video_title: title,
      source_video_duration_seconds: rendered.duration_ms / 1000,
      source_video_description: `Montage of ${request?.inputs.length ?? 0} input(s) on ${request ? basename(request.sound, extname(request.sound)) : 'a sound'}, ${plan.shots.length} shots cut on the beat.`,
      total_clips: 1,
      clips: [{
        clip_index: 0, s3_url: `file://${path}`, duration_ms: rendered.duration_ms, start_time_ms: 0, end_time_ms: rendered.duration_ms,
        virality_score: 0, layout_type: 'fit', summary: title, tags: ['montage'], render_fallback: null
      }],
      transcript_url: null, plan_url: null, processing_time_seconds: 0,
      metrics: { requested_settings: plan.aspect === '9:16' || plan.aspect === '16:9' ? { aspect_ratio: plan.aspect } : {} },
      created_at: new Date().toISOString()
    }
    await writeFile(join(outputDir, 'job_output.json'), JSON.stringify(output, null, 2), { mode: 0o600 })
    await writeFile(join(outputDir, 'montage-plan.json'), JSON.stringify(plan), { mode: 0o600 })
    return { outputDir, path, durationMs: rendered.duration_ms, title }
  } catch (error) {
    if (!existsSync(join(outputDir, 'job_output.json'))) await rm(outputDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

function payload(error: unknown): { ok: false; code: MontageErrorCode; message: string } {
  const code = error instanceof MontageFailure ? error.code : 'failed'
  if (!(error instanceof MontageFailure)) logger.warn('montage.failed', { name: (error as Error)?.name ?? 'unknown' })
  return { ok: false, code, message: MONTAGE_ERROR_MESSAGES[code] }
}

async function wrap<T>(fn: () => Promise<T>): Promise<MontageResult<T>> {
  try { return { ok: true, value: await fn() } } catch (error) { return payload(error) }
}

export function registerMontageIpc(getMainWindow: () => BrowserWindow | null): void {
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedSender(event, getMainWindow())
      return listener(event, ...args)
    })
  const progressTo = (event: Electron.IpcMainInvokeEvent) => (p: MontageProgress): void => {
    if (!event.sender.isDestroyed()) event.sender.send('montage:progress', p)
  }
  handle('montage:pickInputs', async () => {
    const window = getMainWindow()
    if (!window) return []
    const result = await dialog.showOpenDialog(window, {
      properties: ['openFile', 'multiSelections'], title: 'Add videos or photos',
      filters: [{ name: 'Videos and photos', extensions: ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'jpg', 'jpeg', 'png', 'webp'] }]
    })
    if (result.canceled) return []
    return result.filePaths.slice(0, MONTAGE_MAX_INPUTS).flatMap((path) => {
      const kind = montageInputKind(path)
      if (!kind) return []
      try { return [{ path: authorizeMedia(path), kind }] } catch { return [] }
    })
  })
  handle('montage:pickSound', async () => {
    const window = getMainWindow()
    if (!window) return null
    const result = await dialog.showOpenDialog(window, {
      properties: ['openFile'], title: 'Choose a sound', filters: [{ name: 'Audio', extensions: ['m4a', 'mp3', 'wav'] }]
    })
    if (result.canceled || !result.filePaths[0]) return null
    try { return authorizeMedia(result.filePaths[0]) } catch { return null }
  })
  handle('montage:start', (event, request: unknown) => wrap(() => startMontage(request, progressTo(event))))
  handle('montage:regenerate', (event, seed: unknown, locks: unknown) => wrap(() => regenerateMontage(seed, locks, progressTo(event))))
  handle('montage:retime', (_event, plan: unknown) => wrap(() => retimeMontage(plan)))
  handle('montage:preview', (event, plan: unknown, sourceMix: unknown) => wrap(() => previewMontage(plan, sourceMix, progressTo(event))))
  handle('montage:export', (event, plan: unknown, options: unknown) => wrap(async () => {
    const result = await exportMontage(plan, options, progressTo(event))
    const window = getMainWindow()
    if (window && !window.isDestroyed()) window.webContents.send('app:dataChanged', 'library')
    return result
  }))
  handle('montage:cancel', () => cancelMontage())
}
