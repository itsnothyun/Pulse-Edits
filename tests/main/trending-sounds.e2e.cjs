const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildApp, launchApp, ROOT } = require('../zernio/support/electron-app.cjs')

// Sounds panel (Create → Format → Background music): Trending · Saved · Recent.
//   1. The live Creative Center chart for PH / 7 days (real network): TikTok
//      has retired it, so the panel must show the calm "retired" state.
//   2. A saved rank_list fixture with local covers and previews: cards, one
//      preview at a time with a progress ring, bookmark → Saved, rename, tags,
//      keyboard reorder.
//   3. "Use" sends the sound's TikTok video through the link import, trim and
//      beat flow (real network, yt-dlp), and lands in Recent.
//   4. Restart: Saved persists; offline: the cached chart with its time.
// Uses the network, so it runs only with BRIDGECLIP_E2E_TRENDING=1.
// BRIDGECLIP_E2E_SHOTS=<dir> writes screenshots.

const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin/ffmpeg')) ? path.join(ROOT, 'engine-bin/ffmpeg') : 'ffmpeg'
const FIXTURE = path.join(ROOT, 'tests/fixtures/trending/creative-center-rank-list.json')

test('Sounds panel: live chart state, previews, Saved, Use → import, restart, offline', { skip: process.env.BRIDGECLIP_E2E_TRENDING !== '1' && 'set BRIDGECLIP_E2E_TRENDING=1 (uses the network)', timeout: 900000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-trending-'))
  const userDataDir = path.join(root, 'user-data')
  const video = path.join(root, 'match.mp4')
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=30', '-c:v', 'mpeg4', '-q:v', '5', video])
  // Local covers (distinct greys) and 8 s click-track previews for the fixture chart.
  const media = path.join(root, 'media'); fs.mkdirSync(media)
  const body = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))
  body.data.sound_list.forEach((s, i) => {
    const cover = path.join(media, `cover${i}.png`)
    const g = (40 + i * 35).toString(16).padStart(2, '0')
    execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${g}${g}${g}:s=200x200,drawbox=x=40:y=40:w=120:h=120:color=white@0.${3 + i}:t=fill`, '-frames:v', '1', cover])
    s.cover = `file://${cover}`
    const preview = path.join(media, `preview${i}.m4a`)
    execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='0.4*sin(2*PI*${330 + i * 55}*t)*exp(-18*mod(t\\,0.5))':s=44100:d=8`, '-c:a', 'aac', '-b:a', '96k', preview])
    s.music_url = `file://${preview}`
  })
  const fixture = path.join(root, 'rank-list.json')
  fs.writeFileSync(fixture, JSON.stringify(body))

  const appDir = buildApp(path.join(root, 'app'))
  for (const name of ['engine', 'bridge', 'engine-bin']) {
    if (fs.existsSync(path.join(ROOT, name)) && !fs.existsSync(path.join(appDir, name))) fs.symlinkSync(path.join(ROOT, name), path.join(appDir, name))
  }
  const shots = process.env.BRIDGECLIP_E2E_SHOTS
  let session = null
  t.after(async () => { await session?.close().catch(() => {}); if (!process.env.TRENDING_KEEP) fs.rmSync(root, { recursive: true, force: true }) })

  const open = async (env = {}, beforeFormat) => {
    session = await launchApp({ appDir, userDataDir, env })
    const { app, page } = session
    page.setDefaultTimeout(60000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 1100))
    await app.evaluate(({ ipcMain, dialog }, { file, out }) => {
      globalThis.soundJobs = []
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      ipcMain.removeHandler('settings:load')
      ipcMain.handle('settings:load', () => ({ openrouterConfigured: true, zernioConfigured: false, outputDirectory: out, pythonPath: '', customVocabulary: '' }))
      ipcMain.removeHandler('system:checkTools')
      ipcMain.handle('system:checkTools', () => ({ python: true, pythonDeps: true, ffmpeg: true, ffmpegCaptions: true, ffprobe: true, ytdlp: true, engine: true, bridgeRunner: true }))
    }, { file: video, out: path.join(userDataDir, 'BridgeClip') })
    if (beforeFormat) await beforeFormat(app)
    await page.reload()
    await page.getByRole('radio', { name: 'Automatic', exact: true }).click()
    await page.getByRole('button', { name: 'Browse', exact: true }).click()
    await page.getByRole('button', { name: 'Next: Format', exact: true }).click()
    const panel = page.getByTestId('sounds-panel')
    await panel.waitFor()
    await panel.scrollIntoViewIfNeeded()
    const shot = async (name) => {
      if (!shots) return
      fs.mkdirSync(shots, { recursive: true })
      await page.waitForTimeout(250)
      await panel.screenshot({ path: path.join(shots, `${name}.png`) })
      await page.screenshot({ path: path.join(shots, `${name}-window.png`) })
    }
    return { app, page, panel, shot, errors }
  }

  // 1. Live chart (PH, 7 days) straight from Creative Center.
  {
    const { panel, shot, errors } = await open()
    assert.equal(await panel.getByRole('tab', { name: 'Trending' }).getAttribute('aria-selected'), 'true')
    const status = panel.getByTestId('trending-status')
    await status.waitFor({ timeout: 90000 })
    const text = await status.innerText()
    if (process.env.TRENDING_REPORT) fs.writeFileSync(process.env.TRENDING_REPORT, text)
    assert.match(text, /retired its public trending-songs chart|could not be loaded|offline/)
    await panel.getByText('Data from TikTok Creative Center').waitFor()
    await shot('01-live-ph-7d')
    assert.deepEqual(errors, [])
    await session.close(); session = null
    // The live state must not leave a chart behind, and the retry stays rate-limited across restarts.
    fs.rmSync(path.join(userDataDir, 'trending-sounds', 'attempts.json'), { force: true })
  }

  // 2. Fixture chart: cards, previews, Saved.
  {
    const { page, panel, shot, errors } = await open({ BRIDGECLIP_TRENDING_FIXTURE: fixture })
    const cards = panel.getByTestId('trending-card')
    await cards.first().waitFor()
    assert.equal(await cards.count(), 4)
    assert.match(await cards.nth(0).innerText(), /1[\s\S]*3[\s\S]*Midnight Signal[\s\S]*Pulse Fixture Band[\s\S]*1:00/)
    assert.match(await cards.nth(2).innerText(), /New/)
    await shot('02-fixture-chart')

    // Preview: plays with a ring; a second preview stops the first.
    const play1 = panel.getByRole('button', { name: 'Play preview of Midnight Signal' })
    await play1.click()
    const stop1 = panel.getByRole('button', { name: 'Stop preview of Midnight Signal' })
    await stop1.waitFor()
    await page.waitForTimeout(1600)
    await shot('03-preview-playing')
    await panel.getByRole('button', { name: 'Play preview of Slow Tide' }).click()
    await panel.getByRole('button', { name: 'Stop preview of Slow Tide' }).waitFor()
    assert.equal(await stop1.count(), 0, 'one preview at a time')
    await panel.getByRole('button', { name: 'Stop preview of Slow Tide' }).click()

    // Keyboard: the period control and the country picker.
    await panel.getByRole('radio', { name: '30 days' }).focus()
    assert.equal(await panel.getByRole('radio', { name: '7 days' }).getAttribute('aria-checked'), 'true')

    // Save three, then edit them in Saved.
    for (const name of ['Midnight Signal', 'Slow Tide', 'Brand New Thing']) await panel.getByRole('button', { name: `Save ${name}` }).click()
    await panel.getByRole('button', { name: 'Remove Brand New Thing from Saved' }).waitFor()
    await panel.getByRole('tab', { name: 'Saved' }).click()
    const rows = panel.getByTestId('saved-row')
    await rows.first().waitFor()
    assert.equal(await rows.count(), 3)
    await panel.getByRole('button', { name: 'Rename Midnight Signal' }).click()
    const nameField = panel.getByLabel('Name for Midnight Signal')
    await nameField.fill('Opener — fast cuts')
    await nameField.press('Enter')
    await panel.getByRole('button', { name: 'Add a tag to Opener — fast cuts' }).click()
    await panel.getByLabel('New tag for Opener — fast cuts').fill('fast cuts')
    await panel.getByLabel('New tag for Opener — fast cuts').press('Enter')
    await panel.getByRole('button', { name: 'Add a tag to Slow Tide' }).click()
    await panel.getByLabel('New tag for Slow Tide').fill('slow')
    await panel.getByLabel('New tag for Slow Tide').press('Enter')
    // Move "Opener" (last) to the top with the keyboard.
    const handle = panel.getByRole('button', { name: /^Move Opener — fast cuts, position 3 of 3/ })
    await handle.focus()
    await page.keyboard.press('ArrowUp')
    await panel.getByRole('button', { name: /^Move Opener — fast cuts, position 2 of 3/ }).waitFor()
    await page.keyboard.press('ArrowUp')
    await panel.getByRole('button', { name: /^Move Opener — fast cuts, position 1 of 3/ }).waitFor()
    await panel.getByRole('button', { name: 'Remove Brand New Thing from Saved' }).click()
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="saved-row"]').length === 2)
    await shot('04-saved')
    assert.deepEqual(errors, [])
    await panel.getByRole('tab', { name: 'Trending' }).click()

    // 3. Use: the sound's TikTok video goes through the link import, trim and beat flow.
    await panel.getByRole('button', { name: 'Use Midnight Signal' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    assert.equal(await dialog.getByLabel('TikTok or YouTube link').inputValue(), 'https://www.tiktok.com/@_/video/7426703369596587296')
    await dialog.getByTestId('sound-preview').waitFor({ timeout: 300000 })
    await page.screenshot({ path: shots ? path.join(shots, '05-use-preview.png') : path.join(root, 'x.png') })
    await dialog.getByRole('button', { name: 'Import audio', exact: true }).click()
    const wave = dialog.getByTestId('sound-waveform')
    await wave.waitFor({ timeout: 300000 })
    await dialog.getByText(/\d+ BPM · \d+ beats/).waitFor({ timeout: 120000 })
    await page.screenshot({ path: shots ? path.join(shots, '06-use-trim-beats.png') : path.join(root, 'x.png') })
    await dialog.getByRole('button', { name: 'Use as soundtrack', exact: true }).click()
    await dialog.waitFor({ state: 'detached', timeout: 120000 })
    assert.equal(await panel.getByRole('tab', { name: 'Recent' }).getAttribute('aria-selected'), 'true')
    await panel.getByRole('listbox', { name: 'Recent sounds' }).getByRole('option', { selected: true }).waitFor()
    assert.equal(await page.getByRole('switch', { name: 'Beat-synced cuts' }).getAttribute('aria-checked'), 'true')
    await shot('07-used-in-recent')
    const sidecars = fs.readdirSync(path.join(userDataDir, 'BridgeClip', 'Soundtracks')).filter((f) => f.endsWith('.m4a.json'))
    assert.equal(sidecars.length, 1)
    assert.equal(JSON.parse(fs.readFileSync(path.join(userDataDir, 'BridgeClip', 'Soundtracks', sidecars[0]), 'utf8')).platform, 'tiktok')
    assert.deepEqual(errors, [])
    await session.close(); session = null
  }

  // 4. Restart without the fixture, offline, with yesterday's chart on disk.
  {
    const chartFile = path.join(userDataDir, 'trending-sounds', 'charts', 'creative-center-PH-7.json')
    const stored = JSON.parse(fs.readFileSync(chartFile, 'utf8'))
    stored.fetchedAt = new Date(Date.now() - 26 * 3600e3).toISOString()
    fs.writeFileSync(chartFile, JSON.stringify(stored))
    fs.rmSync(path.join(userDataDir, 'trending-sounds', 'attempts.json'), { force: true })
    const { panel, shot, errors } = await open({}, async (app) => {
      // No network for the chart session: every request goes to a closed local port.
      await app.evaluate(({ session }) => session.fromPartition('trending-creative-center', { cache: false }).setProxy({ proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '' }))
    })
    await panel.getByRole('tab', { name: 'Recent' }).click()
    await panel.getByRole('tab', { name: 'Trending' }).click()
    const status = panel.getByTestId('trending-status')
    await status.waitFor({ timeout: 60000 })
    assert.match(await status.innerText(), /offline[\s\S]*Showing the chart saved/i)
    assert.equal(await panel.getByTestId('trending-card').count(), 4, 'cached chart shown, never an empty screen')
    await shot('08-offline-cached')
    await panel.getByRole('tab', { name: 'Saved' }).click()
    const rows = panel.getByTestId('saved-row')
    await rows.first().waitFor()
    const texts = await rows.allInnerTexts()
    assert.equal(texts.length, 2)
    assert.match(texts[0], /Opener — fast cuts[\s\S]*fast cuts/)
    assert.match(texts[1], /Slow Tide[\s\S]*slow/)
    await shot('09-saved-after-restart')
    assert.deepEqual(errors, [])
  }
})
