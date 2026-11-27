import { app, ipcMain, type BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { createHash } from 'crypto'
import { createReadStream, createWriteStream, existsSync, readFileSync, statSync } from 'fs'
import { mkdir, mkdtemp, rename, rm, stat, unlink, writeFile } from 'fs/promises'
import { dirname, join, normalize, resolve } from 'path'
import { logger } from './logger'
import { assertPublicWebUrl } from './network-policy'
import { assertTrustedSender } from './security'
import { loadSettings } from './settings-store'
import { getBridgeRunnerPath, getEnginePath, resolvePythonPath, runtimeEnvironment } from './pipeline-runner'
import { imageExtension } from '../shared/photo-analysis'
import {
  LOCAL_IC_LIGHT_LICENSE_NAME,
  LOCAL_IC_LIGHT_MODEL_ID,
  localIcLightPrompt,
  type AiRelightRequest,
  type AiRelightResult,
  type LocalRelightStage,
  type LocalRelightStatus
} from '../shared/photo-ai-relight'

export interface LocalRelightManifestFile {
  id: string
  repo: string
  revision: string
  remotePath: string
  /** Relative path under <userData>/stills-ic-light/models */
  localPath: string
  sizeBytes: number
  /** Exact 64-hex SHA-256 digest verified against upstream HuggingFace commit metadata */
  sha256: string
}

export const IC_LIGHT_REPO = 'lllyasviel/ic-light'
export const IC_LIGHT_REVISION = '9cad1878695f546a7fb9eaca14e2a89131ba5ffe'
export const SD15_REPO = 'stable-diffusion-v1-5/stable-diffusion-v1-5'
export const SD15_REVISION = '451f4fe16113bff5a5d2269ed5ad43b0592e9a14'

/**
 * Real pinned HuggingFace revisions, exact byte sizes, and verified 64-hex SHA-256 digests
 * for foreground-conditioned IC-Light (iclight_sd15_fc.safetensors) and its SD 1.5 fp16 base.
 */
export const LOCAL_RELIGHT_MANIFEST: readonly LocalRelightManifestFile[] = [
  {
    id: 'iclight-fc',
    repo: IC_LIGHT_REPO,
    revision: IC_LIGHT_REVISION,
    remotePath: 'iclight_sd15_fc.safetensors',
    localPath: 'iclight_sd15_fc.safetensors',
    sizeBytes: 1_719_148_312,
    sha256: 'a033fbaaa2f3f7859fa6a4477ee63ebbf9c116bf3569d5811856d2807f3468cd'
  },
  {
    id: 'sd15-model-index',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'model_index.json',
    localPath: 'sd15/model_index.json',
    sizeBytes: 541,
    sha256: 'e2f6f22e274374010aec30c79eb2d6e53fff4a36ac0225523a92cb2d41a83347'
  },
  {
    id: 'sd15-scheduler-config',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'scheduler/scheduler_config.json',
    localPath: 'sd15/scheduler/scheduler_config.json',
    sizeBytes: 308,
    sha256: '699cce92eb7c122e2eb7dfdea78e6187fda76a5ed4a8e42319b85610e620e091'
  },
  {
    id: 'sd15-text-encoder-config',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'text_encoder/config.json',
    localPath: 'sd15/text_encoder/config.json',
    sizeBytes: 617,
    sha256: '845df614cb9327ae7bbea027316246fae917827407da6df13572e41b5f93b4cc'
  },
  {
    id: 'sd15-text-encoder-weights',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'text_encoder/model.fp16.safetensors',
    localPath: 'sd15/text_encoder/model.fp16.safetensors',
    sizeBytes: 246_144_864,
    sha256: '77795e2023adcf39bc29a884661950380bd093cf0750a966d473d1718dc9ef4e'
  },
  {
    id: 'sd15-tokenizer-merges',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'tokenizer/merges.txt',
    localPath: 'sd15/tokenizer/merges.txt',
    sizeBytes: 524_619,
    sha256: '9fd691f7c8039210e0fced15865466c65820d09b63988b0174bfe25de299051a'
  },
  {
    id: 'sd15-tokenizer-special',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'tokenizer/special_tokens_map.json',
    localPath: 'sd15/tokenizer/special_tokens_map.json',
    sizeBytes: 472,
    sha256: 'c4864a9376a8401918425bed71fc14fc0e81f9b59ec45c1cf96cccb2df508eac'
  },
  {
    id: 'sd15-tokenizer-config',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'tokenizer/tokenizer_config.json',
    localPath: 'sd15/tokenizer/tokenizer_config.json',
    sizeBytes: 806,
    sha256: '00439066fcba73de57644cf41e4e3b9f2dbb09d7f3fc2005898ba52399045882'
  },
  {
    id: 'sd15-tokenizer-vocab',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'tokenizer/vocab.json',
    localPath: 'sd15/tokenizer/vocab.json',
    sizeBytes: 1_059_962,
    sha256: 'e089ad92ba36837a0d31433e555c8f45fe601ab5c221d4f607ded32d9f7a4349'
  },
  {
    id: 'sd15-unet-config',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'unet/config.json',
    localPath: 'sd15/unet/config.json',
    sizeBytes: 743,
    sha256: '78f474de6bab3d893868f37be97b636ae65c0df3073ed3256ca458ff599b5f96'
  },
  {
    id: 'sd15-unet-weights',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'unet/diffusion_pytorch_model.fp16.safetensors',
    localPath: 'sd15/unet/diffusion_pytorch_model.fp16.safetensors',
    sizeBytes: 1_719_125_304,
    sha256: 'c83908253f9a64d08c25fc90874c9c8aef9a329ce1ca5fb909d73b0c83d1ea21'
  },
  {
    id: 'sd15-vae-config',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'vae/config.json',
    localPath: 'sd15/vae/config.json',
    sizeBytes: 547,
    sha256: '786a7d21647ddea6a04b9675c03d3cb45e90a2f3c6da5fbda2c54ade040036de'
  },
  {
    id: 'sd15-vae-weights',
    repo: SD15_REPO,
    revision: SD15_REVISION,
    remotePath: 'vae/diffusion_pytorch_model.fp16.safetensors',
    localPath: 'sd15/vae/diffusion_pytorch_model.fp16.safetensors',
    sizeBytes: 167_335_342,
    sha256: '4fbcf0ebe55a0984f5a5e00d8c4521d52359af7229bb4d81890039d2aa16dd7c'
  }
] as const

export const LOCAL_RELIGHT_TOTAL_BYTES = LOCAL_RELIGHT_MANIFEST.reduce((acc, f) => acc + f.sizeBytes, 0)
export const LOCAL_RELIGHT_VENV_ESTIMATED_BYTES = 1_200_000_000

/** Pinned optional ML dependencies installed ONLY inside <userData>/stills-ic-light/venv on user opt-in. */
export const LOCAL_RELIGHT_PYTHON_PACKAGES: readonly string[] = [
  'torch==2.5.1',
  'diffusers==0.31.0',
  'transformers==4.46.3',
  'safetensors==0.4.5',
  'accelerate==1.1.1',
  'pillow==11.0.0',
  'huggingface-hub==0.26.2'
]

const MANIFEST_RECEIPT_VERSION = 1
const MAX_REDIRECTS = 5
const LOCAL_INFERENCE_TIMEOUT_MS = 180_000
const MAX_STDOUT_BYTES = 48 * 1024 * 1024
const MAX_OUTPUT_IMAGE_BYTES = 32 * 1024 * 1024

interface InstallReceipt {
  version: number
  verifiedAt: string
  device: string | null
  files: Record<string, { sizeBytes: number; sha256: string }>
}

interface ActiveInstall {
  controller: AbortController
  child: ChildProcess | null
  promise: Promise<LocalRelightStatus>
}

let activeInstall: ActiveInstall | null = null
let activeInferenceChild: ChildProcess | null = null
let currentStage: LocalRelightStage = 'idle'
let currentProgress = 0
let currentError: string | null = null
let cachedDevice: string | null = null
let statusWindowGetter: (() => BrowserWindow | null) | null = null

export function getLocalRelightRootDir(userDataDir = app.getPath('userData')): string {
  return join(userDataDir, 'stills-ic-light')
}

export function getLocalRelightVenvDir(userDataDir = app.getPath('userData')): string {
  return join(getLocalRelightRootDir(userDataDir), 'venv')
}

export function getLocalRelightModelsDir(userDataDir = app.getPath('userData')): string {
  return join(getLocalRelightRootDir(userDataDir), 'models')
}

export function getLocalRelightPythonPath(userDataDir = app.getPath('userData'), platform = process.platform): string {
  const venv = getLocalRelightVenvDir(userDataDir)
  return platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python')
}

export function getRelightRunnerPath(): string {
  return join(dirname(getBridgeRunnerPath()), 'relight_runner.py')
}

function receiptPath(userDataDir = app.getPath('userData')): string {
  return join(getLocalRelightRootDir(userDataDir), 'manifest-verified.json')
}

export function manifestDownloadUrl(entry: LocalRelightManifestFile): string {
  if (!/^[a-f0-9]{40}$/.test(entry.revision)) {
    throw new Error(`Manifest entry ${entry.id} is missing a pinned 40-hex commit revision.`)
  }
  return `https://huggingface.co/${entry.repo}/resolve/${entry.revision}/${entry.remotePath}`
}

/**
 * Strict host allowlist for HuggingFace model weights and its CDN/CAS redirects.
 */
export function isAllowedDownloadHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if (host === 'huggingface.co') return true
  if (host === 'cas-bridge.xethub.hf.co' || host === 'xethub.hf.co' || host.endsWith('.xethub.hf.co')) return true
  if (/^cdn-lfs(?:-[a-z0-9-]+)?\.(?:hf\.co|huggingface\.co)$/.test(host)) return true
  return false
}

export async function validateDownloadUrl(
  rawUrl: string,
  assertPublicImpl: (url: string) => Promise<void> = assertPublicWebUrl
): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('Download URL is invalid.')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Download URL must use HTTPS without embedded credentials.')
  }
  if (!isAllowedDownloadHost(parsed.hostname)) {
    throw new Error(`Blocked download host: ${parsed.hostname}`)
  }
  await assertPublicImpl(parsed.toString())
  return parsed
}

function safeModelTarget(modelsDir: string, relPath: string): string {
  const normalized = normalize(relPath)
  const root = resolve(modelsDir)
  const target = resolve(root, normalized)
  if (target !== root && !target.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))) {
    throw new Error('Manifest file path escapes models directory.')
  }
  return target
}

async function hashFileSha256(filePath: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', rejectHash)
    stream.on('end', () => resolveHash(hash.digest('hex')))
  })
}

export interface DownloadVerifiedOptions {
  fetchImpl?: typeof fetch
  assertPublicImpl?: (url: string) => Promise<void>
  signal?: AbortSignal
  onBytes?: (deltaBytes: number) => void
}

/**
 * Streams a pinned HuggingFace file to a .part temp file, validating every redirect against
 * the host allowlist and SSRF policy, verifying exact byte size and SHA-256 before atomic rename.
 */
export async function downloadVerifiedFile(
  entry: LocalRelightManifestFile,
  modelsDir: string,
  options: DownloadVerifiedOptions = {}
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch
  const assertPublicImpl = options.assertPublicImpl ?? assertPublicWebUrl
  const targetPath = safeModelTarget(modelsDir, entry.localPath)
  await mkdir(dirname(targetPath), { recursive: true })

  // Resume support: if target already exists with exact size & SHA-256, skip download.
  if (existsSync(targetPath)) {
    try {
      const st = await stat(targetPath)
      if (st.isFile() && st.size === entry.sizeBytes) {
        const existingHash = await hashFileSha256(targetPath)
        if (existingHash.toLowerCase() === entry.sha256.toLowerCase()) {
          options.onBytes?.(entry.sizeBytes)
          return
        }
      }
    } catch { /* re-download */ }
  }

  let currentUrl = manifestDownloadUrl(entry)
  let response: Response | null = null

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await validateDownloadUrl(currentUrl, assertPublicImpl)
    response = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: options.signal,
      headers: { 'User-Agent': 'BridgeClip-LocalRelight/1.0' }
    })

    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (!loc) throw new Error(`Redirect missing Location header for ${entry.localPath}.`)
      if (hop === MAX_REDIRECTS) throw new Error(`Too many redirects while downloading ${entry.localPath}.`)
      currentUrl = new URL(loc, currentUrl).toString()
      continue
    }
    break
  }

  if (!response || !response.ok || !response.body) {
    await response?.body?.cancel().catch(() => {})
    throw new Error(`Failed to download ${entry.localPath} (HTTP ${response?.status ?? 'unknown'}).`)
  }

  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > entry.sizeBytes) {
      await response.body.cancel().catch(() => {})
      throw new Error(`File size mismatch for ${entry.localPath} (declared ${declared}, expected ${entry.sizeBytes}).`)
    }
  }

  const partPath = `${targetPath}.part-${process.pid}-${Date.now()}`
  const hash = createHash('sha256')
  const writer = createWriteStream(partPath, { mode: 0o600 })
  const reader = response.body.getReader()
  let received = 0

  try {
    for (;;) {
      if (options.signal?.aborted) {
        await reader.cancel().catch(() => {})
        throw new Error('Download cancelled.')
      }
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > entry.sizeBytes) {
        await reader.cancel().catch(() => {})
        throw new Error(`Downloaded size exceeded manifest limit for ${entry.localPath}.`)
      }
      hash.update(value)
      if (!writer.write(value)) {
        await new Promise<void>((resolveDrain, rejectDrain) => {
          writer.once('drain', resolveDrain)
          writer.once('error', rejectDrain)
        })
      }
      options.onBytes?.(value.byteLength)
    }

    await new Promise<void>((resolveEnd, rejectEnd) => {
      writer.once('error', rejectEnd)
      writer.end(() => resolveEnd())
    })

    if (received !== entry.sizeBytes) {
      throw new Error(`Incomplete download for ${entry.localPath} (${received} of ${entry.sizeBytes} bytes).`)
    }

    const digest = hash.digest('hex').toLowerCase()
    if (digest !== entry.sha256.toLowerCase()) {
      throw new Error(`SHA-256 verification failed for ${entry.localPath}.`)
    }

    await rename(partPath, targetPath)
  } catch (error) {
    try { writer.destroy() } catch { /* ignore */ }
    await unlink(partPath).catch(() => {})
    throw error
  } finally {
    try { reader.releaseLock() } catch { /* ignore */ }
  }
}

function measureInstalledManifestBytes(modelsDir: string): { verifiedFiles: number; installedSizeBytes: number } {
  let verifiedFiles = 0
  let installedSizeBytes = 0
  for (const entry of LOCAL_RELIGHT_MANIFEST) {
    try {
      const target = safeModelTarget(modelsDir, entry.localPath)
      const st = statSync(target)
      if (st.isFile() && st.size === entry.sizeBytes) {
        verifiedFiles++
        installedSizeBytes += st.size
      }
    } catch { /* missing */ }
  }
  return { verifiedFiles, installedSizeBytes }
}

/**
 * Synchronous fast check: confirms optional venv python exists, all manifest files exist with
 * exact byte sizes, and the SHA-256 verification receipt matches every pinned entry.
 */
export function isLocalRelightInstalled(userDataDir = app.getPath('userData'), platform = process.platform): boolean {
  const python = getLocalRelightPythonPath(userDataDir, platform)
  if (!existsSync(python)) return false

  const modelsDir = getLocalRelightModelsDir(userDataDir)
  const { verifiedFiles } = measureInstalledManifestBytes(modelsDir)
  if (verifiedFiles !== LOCAL_RELIGHT_MANIFEST.length) return false

  try {
    const raw = JSON.parse(readFileSync(receiptPath(userDataDir), 'utf8')) as Partial<InstallReceipt>
    if (raw.version !== MANIFEST_RECEIPT_VERSION || !raw.files || typeof raw.files !== 'object') return false
    for (const entry of LOCAL_RELIGHT_MANIFEST) {
      const rec = raw.files[entry.localPath]
      if (!rec || rec.sizeBytes !== entry.sizeBytes || rec.sha256?.toLowerCase() !== entry.sha256.toLowerCase()) {
        return false
      }
    }
    if (typeof raw.device === 'string') cachedDevice = raw.device
    return true
  } catch {
    return false
  }
}

export function getLocalRelightStatus(userDataDir = app.getPath('userData')): LocalRelightStatus {
  const modelsDir = getLocalRelightModelsDir(userDataDir)
  const { installedSizeBytes } = measureInstalledManifestBytes(modelsDir)
  const installed = !activeInstall && isLocalRelightInstalled(userDataDir)
  const installing = activeInstall !== null
  const stage: LocalRelightStage = installing ? currentStage : installed ? 'ready' : currentError ? 'error' : 'idle'
  const progress = installing ? currentProgress : installed ? 1 : 0
  return {
    installed,
    installing,
    progress,
    stage,
    totalSizeBytes: LOCAL_RELIGHT_TOTAL_BYTES,
    installedSizeBytes,
    venvEstimatedBytes: LOCAL_RELIGHT_VENV_ESTIMATED_BYTES,
    device: cachedDevice,
    licenseName: LOCAL_IC_LIGHT_LICENSE_NAME,
    error: installing ? null : currentError
  }
}

function broadcastStatus(userDataDir = app.getPath('userData')): LocalRelightStatus {
  const status = getLocalRelightStatus(userDataDir)
  const win = statusWindowGetter?.()
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send('photo:localRelightStatus', status)
  }
  return status
}

function killProcess(child: ChildProcess | null): void {
  if (!child) return
  try { child.kill(process.platform === 'win32' ? undefined : 'SIGKILL') } catch { /* already exited */ }
}

function runCommandChecked(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  onChild: (child: ChildProcess | null) => void
): Promise<void> {
  return new Promise((resolveRun, rejectRun) => {
    if (signal.aborted) {
      rejectRun(new Error('Installation cancelled.'))
      return
    }
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    onChild(child)
    let stderrTail = ''
    const onAbort = (): void => { killProcess(child) }
    signal.addEventListener('abort', onAbort, { once: true })
    child.stderr.on('data', (chunk) => { stderrTail = (stderrTail + String(chunk)).slice(-2048) })
    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort)
      onChild(null)
      rejectRun(new Error(`Could not launch ${cmd}: ${err.message}`))
    })
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort)
      onChild(null)
      if (signal.aborted) return rejectRun(new Error('Installation cancelled.'))
      if (code === 0) return resolveRun()
      const line = stderrTail.trim().split('\n').pop()?.slice(-200) ?? ''
      rejectRun(new Error(line ? `Setup step failed (exit ${code}): ${line}` : `Setup step failed (exit ${code}).`))
    })
  })
}

export interface InstallLocalRelightOptions {
  userDataDir?: string
  fetchImpl?: typeof fetch
  assertPublicImpl?: (url: string) => Promise<void>
  skipVenv?: boolean
  basePython?: string
  onStatus?: (status: LocalRelightStatus) => void
}

async function probeLocalRunner(
  pythonPath: string,
  modelsDir: string,
  runnerPath = getRelightRunnerPath()
): Promise<{ device: string | null; installed: boolean }> {
  const engine = getEnginePath()
  const bridgeDir = dirname(runnerPath)
  const env: NodeJS.ProcessEnv = {
    ...runtimeEnvironment(),
    PYTHONPATH: [bridgeDir, engine].join(process.platform === 'win32' ? ';' : ':'),
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    HF_HUB_OFFLINE: '1',
    TRANSFORMERS_OFFLINE: '1',
    DIFFUSERS_OFFLINE: '1'
  }
  return new Promise((resolveProbe) => {
    const child = spawn(pythonPath, [runnerPath], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    const timer = setTimeout(() => killProcess(child), 20_000)
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
      if (stdout.length > 65536) killProcess(child)
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolveProbe({ device: null, installed: false })
    })
    child.on('close', () => {
      clearTimeout(timer)
      try {
        const line = stdout.split('\n').find((l) => l.trim())
        const parsed = line ? JSON.parse(line) as { ok?: boolean; device?: string; installed?: boolean } : null
        resolveProbe({
          device: typeof parsed?.device === 'string' ? parsed.device : null,
          installed: parsed?.ok === true && parsed?.installed === true
        })
      } catch {
        resolveProbe({ device: null, installed: false })
      }
    })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify({ action: 'probe', modelsDir }))
  })
}

export async function installLocalRelight(options: InstallLocalRelightOptions = {}): Promise<LocalRelightStatus> {
  if (activeInstall) return activeInstall.promise

  const userDataDir = options.userDataDir ?? app.getPath('userData')
  const rootDir = getLocalRelightRootDir(userDataDir)
  const venvDir = getLocalRelightVenvDir(userDataDir)
  const modelsDir = getLocalRelightModelsDir(userDataDir)
  const venvPython = getLocalRelightPythonPath(userDataDir)
  const controller = new AbortController()

  const emitUpdate = (stage: LocalRelightStage, progress: number): void => {
    currentStage = stage
    currentProgress = Math.max(0, Math.min(1, progress))
    const st = broadcastStatus(userDataDir)
    options.onStatus?.(st)
  }

  const run = (async (): Promise<LocalRelightStatus> => {
    currentError = null
    try {
      await mkdir(rootDir, { recursive: true, mode: 0o700 })
      await mkdir(modelsDir, { recursive: true, mode: 0o700 })

      if (!options.skipVenv) {
        const engine = getEnginePath()
        const basePython = options.basePython ?? resolvePythonPath(engine, loadSettings().pythonPath)
        const env = { ...runtimeEnvironment(), PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONUNBUFFERED: '1' }

        if (!existsSync(venvPython)) {
          emitUpdate('creating_venv', 0.03)
          await runCommandChecked(basePython, ['-m', 'venv', venvDir], env, controller.signal, (child) => {
            if (activeInstall) activeInstall.child = child
          })
        }

        emitUpdate('installing_deps', 0.08)
        await runCommandChecked(
          venvPython,
          ['-m', 'pip', 'install', '--no-input', '--upgrade', ...LOCAL_RELIGHT_PYTHON_PACKAGES],
          env,
          controller.signal,
          (child) => { if (activeInstall) activeInstall.child = child }
        )
      }

      emitUpdate('downloading_weights', 0.15)
      let downloadedBytes = 0
      let lastEmitAt = 0

      for (const entry of LOCAL_RELIGHT_MANIFEST) {
        if (controller.signal.aborted) throw new Error('Installation cancelled.')
        await downloadVerifiedFile(entry, modelsDir, {
          fetchImpl: options.fetchImpl,
          assertPublicImpl: options.assertPublicImpl,
          signal: controller.signal,
          onBytes: (delta) => {
            downloadedBytes += delta
            const now = Date.now()
            if (now - lastEmitAt > 200 || downloadedBytes >= LOCAL_RELIGHT_TOTAL_BYTES) {
              lastEmitAt = now
              const frac = LOCAL_RELIGHT_TOTAL_BYTES > 0 ? downloadedBytes / LOCAL_RELIGHT_TOTAL_BYTES : 1
              emitUpdate('downloading_weights', 0.15 + frac * 0.8)
            }
          }
        })
      }

      emitUpdate('verifying', 0.96)
      const filesRecord: Record<string, { sizeBytes: number; sha256: string }> = {}
      for (const entry of LOCAL_RELIGHT_MANIFEST) {
        const target = safeModelTarget(modelsDir, entry.localPath)
        const st = await stat(target)
        const digest = await hashFileSha256(target)
        if (st.size !== entry.sizeBytes || digest.toLowerCase() !== entry.sha256.toLowerCase()) {
          throw new Error(`Verification failed for ${entry.localPath}.`)
        }
        filesRecord[entry.localPath] = { sizeBytes: entry.sizeBytes, sha256: entry.sha256 }
      }

      let device: string | null = cachedDevice
      if (!options.skipVenv && existsSync(venvPython)) {
        const probed = await probeLocalRunner(venvPython, modelsDir)
        device = probed.device
        cachedDevice = device
      }

      const receipt: InstallReceipt = {
        version: MANIFEST_RECEIPT_VERSION,
        verifiedAt: new Date().toISOString(),
        device,
        files: filesRecord
      }
      await writeFile(receiptPath(userDataDir), JSON.stringify(receipt, null, 2), { mode: 0o600 })
      currentStage = 'ready'
      currentProgress = 1
      currentError = null
    } catch (error) {
      const cancelled = controller.signal.aborted
      currentError = cancelled ? null : error instanceof Error ? error.message : 'Local IC-Light installation failed.'
      currentStage = cancelled ? 'idle' : 'error'
      currentProgress = 0
      logger.warn('photo.localRelight.installEnded', { cancelled, error: currentError })
    } finally {
      activeInstall = null
    }
    const finalStatus = broadcastStatus(userDataDir)
    options.onStatus?.(finalStatus)
    return finalStatus
  })()

  activeInstall = { controller, child: null, promise: run }
  broadcastStatus(userDataDir)
  return run
}

export function cancelLocalRelightInstall(userDataDir = app.getPath('userData')): LocalRelightStatus {
  if (activeInstall) {
    activeInstall.controller.abort()
    killProcess(activeInstall.child)
  }
  return broadcastStatus(userDataDir)
}

export async function removeLocalRelight(userDataDir = app.getPath('userData')): Promise<LocalRelightStatus> {
  if (activeInstall) {
    activeInstall.controller.abort()
    killProcess(activeInstall.child)
    try { await activeInstall.promise } catch { /* ignore */ }
  }
  killProcess(activeInferenceChild)
  activeInferenceChild = null
  currentStage = 'removing'
  currentError = null
  broadcastStatus(userDataDir)

  await rm(getLocalRelightRootDir(userDataDir), { recursive: true, force: true })
  cachedDevice = null
  currentStage = 'idle'
  currentProgress = 0
  currentError = null
  return broadcastStatus(userDataDir)
}

export function stopLocalRelightForQuit(): void {
  if (activeInstall) {
    activeInstall.controller.abort()
    killProcess(activeInstall.child)
  }
  killProcess(activeInferenceChild)
  activeInferenceChild = null
}

function localRunnerErrorMessage(code: unknown): string {
  switch (code) {
    case 'MODEL_NOT_INSTALLED':
      return 'IC-Light weights are not installed. Download IC-Light in the panel below.'
    case 'DEPENDENCY_MISSING':
      return 'The local IC-Light Python environment is incomplete. Remove and reinstall IC-Light.'
    case 'INVALID_INPUT':
      return 'Could not prepare this photo for local IC-Light relighting.'
    case 'OOM':
      return 'Not enough GPU/system memory for local IC-Light right now. Close heavy apps and try again.'
    case 'INFERENCE_FAILED':
    default:
      return 'Local IC-Light relighting failed. Try again or switch to another model.'
  }
}

export interface LocalRelightRunOptions {
  userDataDir?: string
  pythonPath?: string
  runnerPath?: string
  modelsDir?: string
  timeoutMs?: number
  skipInstallCheck?: boolean
}

export async function runLocalIcLight(
  req: AiRelightRequest,
  options: LocalRelightRunOptions = {}
): Promise<AiRelightResult> {
  const userDataDir = options.userDataDir ?? app.getPath('userData')
  if (!options.skipInstallCheck && !isLocalRelightInstalled(userDataDir)) {
    return {
      ok: false,
      error: 'IC-Light is not installed on this device yet. Click "Download IC-Light" below first.'
    }
  }

  const pythonPath = options.pythonPath ?? getLocalRelightPythonPath(userDataDir)
  const runnerPath = options.runnerPath ?? getRelightRunnerPath()
  const modelsDir = options.modelsDir ?? getLocalRelightModelsDir(userDataDir)
  const timeoutMs = options.timeoutMs ?? LOCAL_INFERENCE_TIMEOUT_MS
  const ext = imageExtension(Buffer.from(req.image.buffer, req.image.byteOffset, req.image.byteLength)) === 'png' ? 'png' : 'jpg'
  const workDir = await mkdtemp(join(app.getPath('temp'), 'bridgeclip-iclight-'))

  try {
    const imagePath = join(workDir, `source.${ext}`)
    await writeFile(imagePath, req.image, { mode: 0o600, flag: 'wx' })

    let maskPath: string | undefined
    if (req.subjectMask && req.subjectMask.byteLength > 0) {
      maskPath = join(workDir, 'subject.png')
      await writeFile(maskPath, req.subjectMask, { mode: 0o600, flag: 'wx' })
    }

    const payload: Record<string, unknown> = {
      action: 'relight',
      modelsDir,
      imagePath,
      prompt: localIcLightPrompt(req.preset, req.note),
      preset: req.preset
    }
    if (maskPath) payload.maskPath = maskPath

    const engine = getEnginePath()
    const bridgeDir = dirname(runnerPath)
    const env: NodeJS.ProcessEnv = {
      ...runtimeEnvironment(),
      PYTHONPATH: [bridgeDir, engine].join(process.platform === 'win32' ? ';' : ':'),
      PYTHONUNBUFFERED: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1',
      DIFFUSERS_OFFLINE: '1'
    }

    const output = await new Promise<{ ok: boolean; imageBase64?: string; device?: string; error?: string; timedOut?: boolean }>((resolveRun) => {
      const child = spawn(pythonPath, [runnerPath], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      killProcess(activeInferenceChild)
      activeInferenceChild = child

      let stdout = ''
      let stderr = ''
      let timedOut = false
      let settled = false

      const timer = setTimeout(() => {
        timedOut = true
        killProcess(child)
      }, timeoutMs)

      const finish = (value: { ok: boolean; imageBase64?: string; device?: string; error?: string; timedOut?: boolean }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (activeInferenceChild === child) activeInferenceChild = null
        resolveRun(value)
      }

      child.stdout.on('data', (chunk) => {
        stdout += String(chunk)
        if (stdout.length > MAX_STDOUT_BYTES) killProcess(child)
      })
      child.stderr.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-4096) })
      child.on('error', () => finish({ ok: false, error: 'DEPENDENCY_MISSING' }))
      child.on('close', (exitCode) => {
        if (timedOut) return finish({ ok: false, timedOut: true })
        const line = stdout.split('\n').find((l) => l.trim())
        let parsed: Record<string, unknown> | undefined
        try { parsed = line ? JSON.parse(line) as Record<string, unknown> : undefined } catch { parsed = undefined }
        if (exitCode === 0 && parsed?.ok === true && typeof parsed.imageBase64 === 'string') {
          if (typeof parsed.device === 'string') cachedDevice = parsed.device
          return finish({ ok: true, imageBase64: parsed.imageBase64, device: typeof parsed.device === 'string' ? parsed.device : undefined })
        }
        logger.warn('photo.localRelight.failed', {
          exitCode,
          error: typeof parsed?.error === 'string' ? parsed.error : 'unknown',
          tail: stderr.trim().split('\n').pop()?.slice(-200) ?? ''
        })
        finish({ ok: false, error: typeof parsed?.error === 'string' ? parsed.error : 'INFERENCE_FAILED' })
      })
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify(payload))
    })

    if (output.timedOut) {
      return { ok: false, error: 'Local IC-Light timed out. Try again or choose a cloud model.' }
    }
    if (!output.ok || !output.imageBase64) {
      return { ok: false, error: localRunnerErrorMessage(output.error) }
    }
    if (!/^[A-Za-z0-9+/=\s]+$/.test(output.imageBase64)) {
      return { ok: false, error: 'Local IC-Light returned an unreadable image.' }
    }
    const imageBuf = Buffer.from(output.imageBase64, 'base64')
    if (imageBuf.byteLength === 0 || imageBuf.byteLength > MAX_OUTPUT_IMAGE_BYTES || imageExtension(imageBuf) !== 'png') {
      return { ok: false, error: 'Local IC-Light returned an unreadable image.' }
    }

    return {
      ok: true,
      image: new Uint8Array(imageBuf),
      mediaType: 'image/png',
      model: req.model || LOCAL_IC_LIGHT_MODEL_ID,
      cost: null
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => logger.warn('photo.localRelight.cleanupFailed'))
  }
}

export function registerLocalRelightIpc(getMainWindow: () => BrowserWindow | null): void {
  statusWindowGetter = getMainWindow

  ipcMain.handle('photo:getLocalRelightStatus', (event) => {
    assertTrustedSender(event, getMainWindow())
    return getLocalRelightStatus()
  })

  ipcMain.handle('photo:installLocalRelight', (event) => {
    assertTrustedSender(event, getMainWindow())
    return installLocalRelight()
  })

  ipcMain.handle('photo:cancelLocalRelightInstall', (event) => {
    assertTrustedSender(event, getMainWindow())
    return cancelLocalRelightInstall()
  })

  ipcMain.handle('photo:removeLocalRelight', (event) => {
    assertTrustedSender(event, getMainWindow())
    return removeLocalRelight()
  })
}

/** Test hook: reset in-memory install/device state between tests. */
export function resetLocalRelightState(): void {
  activeInstall = null
  activeInferenceChild = null
  currentStage = 'idle'
  currentProgress = 0
  currentError = null
  cachedDevice = null
}
