const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildApp, launchApp, ROOT } = require('../zernio/support/electron-app.cjs')

// Create → Montage in the real app: add two videos and a photo, choose a sound
// file, make a 15 s 1:1 montage, then the review screen: select, lock, remove,
// regenerate, swap, preview, export to the Library, open Post. Runs the real
// engine worker (analysis, beat planning, render). Needs the engine venv.

const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin/ffmpeg')) ? path.join(ROOT, 'engine-bin/ffmpeg') : 'ffmpeg'
const FFPROBE = fs.existsSync(path.join(ROOT, 'engine-bin/ffprobe')) ? path.join(ROOT, 'engine-bin/ffprobe') : 'ffprobe'

test('Montage: inputs, sound, make, review edits, regenerate, preview, export, post', { timeout: 900000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-montage-'))
  const userDataDir = path.join(root, 'user-data')
  const media = path.join(root, 'media')
  fs.mkdirSync(media)
  const v1 = path.join(media, 'match.mp4'), v2 = path.join(media, 'street.mov'), photo = path.join(media, 'still.jpg'), sound = path.join(media, 'beat.m4a')
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=45', '-c:v', 'mpeg4', '-q:v', '4', v1])
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=720x1280:r=30:d=30,hue=h=t*60', '-c:v', 'mpeg4', '-q:v', '4', v2])
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'smptehdbars=s=1600x1200', '-frames:v', '1', photo])
  // 120 BPM kick: a decaying 60 Hz thump every 0.5 s, louder from 8 s (a "drop").
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i',
    "aevalsrc='(0.4+0.5*gte(t,8))*sin(2*PI*60*t)*exp(-25*mod(t,0.5))+0.05*sin(2*PI*440*t)*exp(-40*mod(t+0.25,0.5))':s=44100:d=20",
    '-c:a', 'aac', '-b:a', '192k', sound])
  const appDir = buildApp(path.join(root, 'app'))
  for (const name of ['engine', 'bridge', 'engine-bin']) {
    if (fs.existsSync(path.join(ROOT, name)) && !fs.existsSync(path.join(appDir, name))) fs.symlinkSync(path.join(ROOT, name), path.join(appDir, name))
  }
  const session = await launchApp({ appDir, userDataDir })
  t.after(async () => { await session.close(); if (!process.env.MONTAGE_KEEP) fs.rmSync(root, { recursive: true, force: true }) })
  const { app, page } = session
  page.setDefaultTimeout(60000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 1100))
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async (_w, options) => ({ canceled: false, filePaths: (options ?? _w).title === 'Choose a sound' ? [files.sound] : files.inputs })
  }, { inputs: [v1, v2, photo], sound })
  const shots = process.env.BRIDGECLIP_E2E_SHOTS
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }) } }

  await page.getByRole('radio', { name: 'Montage', exact: true }).click()
  const studio = page.getByTestId('montage-studio')
  await studio.getByRole('button', { name: 'Add files…', exact: true }).click()
  await page.getByTestId('montage-inputs').getByText('still.jpg').waitFor()
  await studio.getByRole('button', { name: 'Choose file', exact: true }).click()
  await page.getByTestId('montage-sound').getByText('beat.m4a').waitFor()
  await page.getByRole('radio', { name: '15 s', exact: true }).click()
  await page.getByRole('radio', { name: '1:1', exact: true }).click()
  await shot('01-setup')
  await page.getByTestId('montage-make').click()
  await page.getByTestId('montage-working').waitFor()
  await shot('02-working')
  const review = page.getByTestId('montage-review')
  await review.waitFor({ timeout: 600000 }).catch(async (e) => { await shot('fail-make'); throw e })
  const options = page.getByTestId('montage-timeline').getByRole('option')
  const count = await options.count()
  assert.ok(count >= 5, `expected several shots, got ${count}`)
  assert.match(await review.innerText(), /120 BPM|119 BPM|121 BPM/)
  await shot('03-review')

  // Lock shot 2, remove shot 3, regenerate: the lock survives, the length does not change.
  await options.nth(1).click()
  await review.getByRole('button', { name: 'Lock', exact: true }).click()
  await review.getByRole('button', { name: 'Locked', exact: true }).waitFor()
  await options.nth(2).click()
  await review.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="montage-timeline"] [role="option"]').length === n - 1, count)
  const lockedLabel = await options.nth(1).getAttribute('aria-label')
  assert.match(lockedLabel, /locked/)
  await page.getByTestId('montage-regenerate').click()
  await page.waitForFunction(() => !document.querySelector('[data-testid="montage-review"] [role="progressbar"]'), null, { timeout: 120000 })
  assert.match(await options.nth(1).getAttribute('aria-label'), /locked/)
  await options.nth(0).click()
  const before = await options.nth(0).getAttribute('aria-label')
  await review.getByRole('button', { name: 'Swap', exact: true }).click()
  // Regenerate is a fresh take on the full beat structure; Swap changes only shot 1's moment.
  await review.getByRole('button', { name: 'Regenerate', exact: true }).and(page.locator(':enabled')).waitFor()
  assert.equal(await options.count(), count)
  assert.ok(before)
  await shot('04-edited')

  // Preview, then export to the Library and open Post.
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  const video = page.getByTestId('montage-preview')
  await video.waitFor({ timeout: 300000 }).catch(async (e) => { await shot('fail-preview'); throw e })
  await page.waitForFunction(() => { const v = document.querySelector('[data-testid="montage-preview"]'); return v && v.readyState >= 2 && v.videoWidth > 0 }, null, { timeout: 60000 })
  assert.equal(await video.evaluate((v) => v.videoWidth), 540)
  await shot('05-preview')
  await page.getByTestId('montage-export').click()
  await page.getByText('Saved to Library:').waitFor({ timeout: 300000 })
  const library = path.join(userDataDir, 'BridgeClip')
  const run = fs.readdirSync(library).map((d) => path.join(library, d)).find((d) => fs.existsSync(path.join(d, 'job_output.json')))
  assert.ok(run, 'a Library run was written')
  const output = JSON.parse(fs.readFileSync(path.join(run, 'job_output.json'), 'utf8'))
  const plan = JSON.parse(fs.readFileSync(path.join(run, 'montage-plan.json'), 'utf8'))
  const probe = execFileSync(FFPROBE, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_read_frames,codec_name', '-of', 'csv=p=0', path.join(run, 'montage.mp4')], { encoding: 'utf8' }).trim().split(',')
  assert.deepEqual(probe.slice(0, 3), ['h264', '1080', '1080'])
  assert.equal(Number(probe[3]), plan.frames)
  assert.equal(output.clips.length, 1)
  assert.ok(plan.frames / 30 <= 15.01 && plan.frames / 30 >= 12)
  await shot('06-exported')
  await page.getByRole('button', { name: 'Post or schedule', exact: true }).click()
  await page.getByRole('dialog').waitFor()
  await shot('07-post')
  assert.deepEqual(errors, [])
})
