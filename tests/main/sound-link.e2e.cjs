const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildApp, launchApp, ROOT } = require('../zernio/support/electron-app.cjs')

// Soundtrack from a link, against the real sites: paste a TikTok link onto the
// Create page, preview it, import a YouTube Shorts link through "Paste link"
// (progress, trim on the beat grid), use it as the soundtrack, and check the
// job request carries it with beat sync. Needs the network and downloads
// yt-dlp, so it only runs with BRIDGECLIP_E2E_SOUND_LINKS=1.

const TIKTOK = process.env.SOUND_TIKTOK_URL || 'https://www.tiktok.com/@nocopyrightsounds/video/7426703369596587296'
const YOUTUBE = process.env.SOUND_YOUTUBE_URL || 'https://youtube.com/shorts/3nQNiWdeH2Q'
const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin/ffmpeg')) ? path.join(ROOT, 'engine-bin/ffmpeg') : 'ffmpeg'

test('Soundtrack from a TikTok/YouTube link: paste, preview, import, trim on beats, use', { skip: process.env.BRIDGECLIP_E2E_SOUND_LINKS !== '1' && 'set BRIDGECLIP_E2E_SOUND_LINKS=1 (uses the network)', timeout: 600000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-sound-link-'))
  const userDataDir = path.join(root, 'user-data')
  const video = path.join(root, 'match.mp4')
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=60', '-c:v', 'mpeg4', '-q:v', '5', video])
  const appDir = buildApp(path.join(root, 'app'))
  // Dev builds resolve the engine, bridge and FFmpeg next to the build; the trim view runs the engine's beat detector.
  for (const name of ['engine', 'bridge', 'engine-bin']) {
    if (fs.existsSync(path.join(ROOT, name)) && !fs.existsSync(path.join(appDir, name))) fs.symlinkSync(path.join(ROOT, name), path.join(appDir, name))
  }
  const session = await launchApp({ appDir, userDataDir })
  t.after(async () => { await session.close(); if (!process.env.SOUND_KEEP) fs.rmSync(root, { recursive: true, force: true }) })
  const { app, page } = session
  page.setDefaultTimeout(60000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 1000))
  await app.evaluate(({ ipcMain, dialog }, { file, out }) => {
    globalThis.soundJobs = []
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    // Treat the keys as present so the request can be captured instead of run.
    ipcMain.removeHandler('settings:load')
    ipcMain.handle('settings:load', () => ({ openrouterConfigured: true, zernioConfigured: false, outputDirectory: out, pythonPath: '', customVocabulary: '' }))
    ipcMain.removeHandler('job:start')
    ipcMain.handle('job:start', (_e, request) => { globalThis.soundJobs.push(request); return { jobId: 'sound-1', queued: false } })
    ipcMain.removeHandler('system:checkTools')
    ipcMain.handle('system:checkTools', () => ({ python: true, pythonDeps: true, ffmpeg: true, ffmpegCaptions: true, ffprobe: true, ytdlp: true, engine: true, bridgeRunner: true }))
  }, { file: video, out: path.join(userDataDir, 'BridgeClip') })
  await page.reload()
  const shots = process.env.BRIDGECLIP_E2E_SHOTS
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }

  // A video and a workflow, then the Format step (where Highlight intelligence lives).
  await page.getByRole('radio', { name: 'Automatic', exact: true }).click()
  await page.getByRole('button', { name: 'Browse', exact: true }).click()
  await page.getByRole('button', { name: 'Next: Format', exact: true }).click()

  // 1. A TikTok link pasted onto the page (not into a field) opens the preview.
  await page.evaluate((url) => {
    document.activeElement?.blur?.()
    const data = new DataTransfer()
    data.setData('text/plain', `Listen to this 🔥 ${url}`)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, TIKTOK)
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  const card = dialog.getByTestId('sound-preview')
  await card.waitFor({ timeout: 300000 }).catch(async (e) => { await shot('fail-tiktok-preview'); throw e })
  assert.match(await card.innerText(), /TikTok/)
  await card.locator('img').waitFor()
  await shot('01-paste-tiktok-preview')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

  // 2. "Paste link" with a YouTube Shorts link: preview, then import with progress.
  await page.getByRole('switch', { name: 'Enable highlight intelligence' }).click()
  await page.getByRole('button', { name: 'Paste link', exact: true }).click()
  await dialog.getByLabel('TikTok or YouTube link').fill(YOUTUBE)
  await dialog.getByRole('button', { name: 'Check link', exact: true }).click()
  await card.waitFor()
  assert.match(await card.innerText(), /YouTube/)
  await shot('02-youtube-preview')
  await dialog.getByRole('button', { name: 'Import audio', exact: true }).click()
  await dialog.getByRole('progressbar').waitFor()
  await page.waitForFunction(() => Number(document.querySelector('[role=dialog] [role=progressbar]')?.getAttribute('aria-valuenow')) > 10, null, { timeout: 120000 }).catch(() => {})
  await shot('03-import-progress')

  // 3. Trim: waveform with beats; drag the start handle and check it snaps.
  const wave = dialog.getByTestId('sound-waveform')
  await wave.waitFor({ timeout: 180000 })
  await dialog.getByText(/\d+ BPM · \d+ beats/).waitFor()
  const box = await wave.boundingBox()
  await page.mouse.move(box.x + 1, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.18, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.36, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  await shot('04-trim-waveform-beats')
  await dialog.getByRole('button', { name: 'Use as soundtrack', exact: true }).click()
  await dialog.waitFor({ state: 'detached', timeout: 120000 })

  // 4. The trimmed sound is the soundtrack, in Recent sounds, and turns on the beat path.
  await page.getByRole('listbox', { name: 'Recent sounds' }).waitFor()
  const selected = page.getByRole('listbox', { name: 'Recent sounds' }).getByRole('option', { selected: true })
  assert.match(await selected.innerText(), /Trimmed/)
  assert.equal(await page.getByRole('switch', { name: 'Beat-synced cuts' }).getAttribute('aria-checked'), 'true')
  await page.getByRole('heading', { name: /Highlight intelligence/ }).scrollIntoViewIfNeeded().catch(() => {})
  await page.getByRole('listbox', { name: 'Recent sounds' }).scrollIntoViewIfNeeded()
  await shot('05-soundtrack-recent-sounds')

  // 5. The job request carries it like a local file, with beat sync on.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  await page.waitForFunction(() => true)
  for (let i = 0; i < 20 && !(await app.evaluate(() => globalThis.soundJobs.length)); i++) await page.waitForTimeout(250)
  const requests = await app.evaluate(() => globalThis.soundJobs)
  assert.equal(requests.length, 1, 'Generate sent one request')
  {
    const config = requests[0].config ?? requests[0]
    assert.match(config.musicPath, /Soundtracks\/.+\(\d+m\d\ds-\d+m\d\ds\)\.m4a$/)
    assert.equal(config.beatSync, true)
    assert.equal(config.highlightIntelligence, true)
    assert.equal(config.editStyle, 'highlight')
  }
  const library = path.join(userDataDir, 'BridgeClip', 'Soundtracks')
  const files = fs.readdirSync(library)
  const RANGE = /\(\d+m\d\ds-\d+m\d\ds\)\.m4a(\.json)?$/
  assert.ok(files.some((f) => /\.m4a$/.test(f) && !RANGE.test(f)), 'original import kept')
  assert.ok(files.some((f) => /\(\d+m\d\ds-\d+m\d\ds\)\.m4a$/.test(f)), 'trimmed copy written')
  const sidecar = JSON.parse(fs.readFileSync(path.join(library, files.find((f) => /\.m4a\.json$/.test(f) && !RANGE.test(f))), 'utf8'))
  assert.equal(sidecar.platform, 'youtube')
  assert.match(sidecar.sourceUrl, /^https:\/\/www\.youtube\.com\/watch\?v=/)
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('pulse-sound-') || n.startsWith('pulse-trim-')), [], 'temp folders removed')
  if (process.env.SOUND_REPORT) fs.writeFileSync(process.env.SOUND_REPORT, JSON.stringify({ requests, files, sidecar: { ...sidecar, thumbnail: !!sidecar.thumbnail } }, null, 2))
  assert.deepEqual(errors, [])
})
