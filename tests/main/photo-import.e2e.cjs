const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildApp, launchApp } = require('../zernio/support/electron-app.cjs')
const { editorTools, linkEngine } = require('./editor-e2e-tools.cjs')
const fixture = require('../fixtures/editor/project.json')

// Real files reach the photo editor through local-file: media. These paths broke
// once (WebGL refused "cross-origin" pixels; the bundled sample is a data: URL),
// so they are exercised end to end here.

async function launch(t, userDataDir, root, tools) {
  const appDir = buildApp(path.join(root, 'app'))
  linkEngine(appDir)
  const session = await launchApp({ appDir, userDataDir, env: tools.appEnv })
  t.after(async () => {
    const timer = setTimeout(() => session.app.process().kill('SIGTERM'), 5000)
    try { await session.close() } finally { clearTimeout(timer); fs.rmSync(root, { recursive: true, force: true }) }
  })
  const errors = []
  session.page.on('pageerror', (e) => errors.push(e.message))
  session.page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  session.page.setDefaultTimeout(20000)
  await session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))
  return { ...session, errors }
}

const canvasStats = (page) => page.locator('canvas[aria-label="Photo editor GPU preview canvas"]').evaluate((canvas) => {
  const out = document.createElement('canvas')
  out.width = 32; out.height = 32
  const ctx = out.getContext('2d')
  ctx.drawImage(canvas, 0, 0, 32, 32)
  const d = ctx.getImageData(0, 0, 32, 32).data
  let r = 0, g = 0, b = 0
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2] }
  const n = d.length / 4
  return { width: canvas.width, height: canvas.height, r: r / n, g: g / n, b: b / n }
})

test('Open Photo renders a real file from disk and runs local face analysis', { timeout: 180000 }, async (t) => {
  const tools = editorTools(t, { python: true })
  if (!tools) return
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-photo-open-e2e-'))
  const userDataDir = path.join(root, 'user-data')
  fs.mkdirSync(userDataDir, { recursive: true })
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ version: 6, outputDirectory: path.join(userDataDir, 'BridgeClip'), pythonPath: tools.python, openrouterApiKey: '', zernioApiKey: '' }))
  const photo = path.join(root, 'orange.png')
  execFileSync(tools.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xE07020:s=640x400', '-frames:v', '1', photo])
  const { app, page, errors } = await launch(t, userDataDir, root, tools)

  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, photo)
  await page.getByRole('button', { name: 'Open Photo', exact: true }).first().click()
  await page.getByText('640×400').waitFor()
  const status = page.getByTestId('photo-face-status')
  await page.waitForFunction(() => {
    const state = document.querySelector('[data-testid="photo-face-status"]')?.dataset.state
    return state && state !== 'running'
  })
  assert.equal(await status.getAttribute('data-state'), 'none', 'the engine ran and found no face in a flat image')
  assert.match(await status.textContent(), /No people/)
  const stats = await canvasStats(page)
  assert.ok(stats.r > 150 && stats.b < 90, `the photo's own pixels reach the canvas: ${JSON.stringify(stats)}`)
  assert.equal(await page.getByText(/cross-origin/i).count(), 0)
  assert.deepEqual(errors, [])
})

test('Frame → Photo opens the full-resolution source frame, not the preview proxy', { timeout: 180000 }, async (t) => {
  const tools = editorTools(t, { python: true })
  if (!tools) return
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-photo-frame-e2e-'))
  const userDataDir = path.join(root, 'user-data'), library = path.join(userDataDir, 'BridgeClip'), run = path.join(library, 'frame-run')
  fs.mkdirSync(run, { recursive: true })
  // Source 1920x1080 green; preview proxy 640x360 of the same footage, as the editor makes it.
  execFileSync(tools.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x20C040:s=1920x1080:r=30:d=3', ...tools.encoder, '-pix_fmt', 'yuv420p', path.join(run, 'editor-source.mp4')])
  execFileSync(tools.ffmpeg, ['-v', 'error', '-i', path.join(run, 'editor-source.mp4'), '-vf', 'scale=640:360', ...tools.encoder, '-pix_fmt', 'yuv420p', path.join(run, 'editor-preview.mp4')])
  const project = structuredClone(fixture)
  project.width = 1920; project.height = 1080; project.duration_ms = 3000; project.transcript = []
  project.candidates = [project.candidates[0]]
  Object.assign(project.candidates[0], { ranges: [[0, 2900]], scenes: [{ at_ms: 0, layout: 'fill', crops: [[0, 0, .3164, 1]] }], caption_edits: [], review: null, status: 'ready' })
  fs.writeFileSync(path.join(run, 'editor-project.json'), JSON.stringify(project))
  fs.writeFileSync(path.join(run, 'job_output.json'), JSON.stringify({ job_id: 'frame-run', source_video_title: 'Frame fixture', source_video_url: 'local.mp4', source_video_duration_seconds: 3, clips: [], total_clips: 0, editor_project: true }))
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ version: 6, outputDirectory: library, pythonPath: tools.python, openrouterApiKey: '', zernioApiKey: '' }))
  const { page, errors } = await launch(t, userDataDir, root, tools)

  await page.getByRole('button', { name: 'Library', exact: true }).first().click()
  await page.getByRole('button', { name: 'Open Frame fixture', exact: true }).click()
  await page.getByRole('region', { name: 'Clip editor', exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('.editor-source-frame video')?.readyState >= 2)
  assert.equal(await page.locator('.editor-source-frame video').evaluate((v) => v.videoWidth), 640, 'the editor plays the proxy')
  await page.getByRole('button', { name: 'Frame → Photo' }).click()
  await page.getByText('1920×1080').waitFor()
  const stats = await canvasStats(page)
  assert.equal(stats.width > 0, true)
  assert.ok(stats.g > 150 && stats.r < 90, `the captured frame's pixels reach the canvas: ${JSON.stringify(stats)}`)
  assert.deepEqual(errors, [])
})

/** Width and height from a JPEG's SOF marker. */
function jpegSize(buffer) {
  let i = 2
  while (i < buffer.length) {
    const marker = buffer[i + 1], length = buffer.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xc3) return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) }
    i += 2 + length
  }
  return null
}

test('a 48 MP photo exports at its native size (past the WebGL canvas cap)', { timeout: 240000 }, async (t) => {
  const tools = editorTools(t, { python: true })
  if (!tools) return
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-photo-48mp-e2e-'))
  const userDataDir = path.join(root, 'user-data')
  fs.mkdirSync(userDataDir, { recursive: true })
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ version: 6, outputDirectory: path.join(userDataDir, 'BridgeClip'), pythonPath: tools.python, openrouterApiKey: '', zernioApiKey: '' }))
  const photo = path.join(root, 'big.jpg'), exported = path.join(root, 'big-export.jpg')
  execFileSync(tools.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=6000x8000', '-frames:v', '1', '-q:v', '5', photo])
  const { app, page, errors } = await launch(t, userDataDir, root, tools)

  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await app.evaluate(({ dialog }, [open, save]) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [open] })
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: save })
  }, [photo, exported])
  await page.getByRole('button', { name: 'Open Photo', exact: true }).first().click()
  await page.getByText('6000×8000').waitFor({ timeout: 60000 })
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /JPEG/ }).click()
  await dialog.getByRole('button', { name: /Export|Save|Download/ }).last().click()
  await dialog.waitFor({ state: 'hidden', timeout: 120000 })
  assert.deepEqual(jpegSize(fs.readFileSync(exported)), { width: 6000, height: 8000 })
  assert.deepEqual(errors, [])
})

test('Auto corrects a dark, warm photo and a 9:16 export has the story shape', { timeout: 240000 }, async (t) => {
  const tools = editorTools(t, { python: true })
  if (!tools) return
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-photo-auto-e2e-'))
  const userDataDir = path.join(root, 'user-data')
  fs.mkdirSync(userDataDir, { recursive: true })
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ version: 6, outputDirectory: path.join(userDataDir, 'BridgeClip'), pythonPath: tools.python, openrouterApiKey: '', zernioApiKey: '' }))
  // Underexposed and warm: a dim grey room under tungsten light, with a white card.
  const photo = path.join(root, 'dim.jpg'), exported = path.join(root, 'dim-export-9x16.jpg')
  execFileSync(tools.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x3A2E22:s=1600x1200,drawbox=x=200:y=200:w=400:h=300:color=0xC8A47C:t=fill',
    '-frames:v', '1', '-q:v', '2', photo])
  const { app, page, errors } = await launch(t, userDataDir, root, tools)

  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await app.evaluate(({ dialog }, [open, save]) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [open] })
    dialog.showSaveDialog = async (_w, options) => ({ canceled: false, filePath: save, requested: options.defaultPath })
  }, [photo, exported])
  await page.getByRole('button', { name: 'Open Photo', exact: true }).first().click()
  await page.waitForFunction(() => { const s = document.querySelector('[data-testid="photo-face-status"]')?.dataset.state; return s && s !== 'running' })

  await page.getByRole('tab', { name: 'Adjust', exact: true }).click()
  await page.getByRole('button', { name: 'Auto', exact: true }).click()
  const note = await page.getByTestId('photo-auto-note').textContent()
  assert.match(note, /brighter/)
  assert.match(note, /cooler/)
  assert.ok(Number(await page.getByLabel('Exposure', { exact: true }).inputValue()) > 10)
  assert.ok(Number(await page.getByLabel('Temperature', { exact: true }).inputValue()) < -5)
  // One undo step reverts Auto.
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  assert.equal(Number(await page.getByLabel('Exposure', { exact: true }).inputValue()), 0)

  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: '9:16' }).click()
  await dialog.getByText('675 × 1200 px').waitFor()
  await dialog.getByRole('radio', { name: /JPEG/ }).click()
  await dialog.getByRole('button', { name: /Export|Save|Download/ }).last().click()
  await dialog.waitFor({ state: 'hidden', timeout: 120000 })
  assert.deepEqual(jpegSize(fs.readFileSync(exported)), { width: 675, height: 1200 })
  assert.deepEqual(errors, [])
})
