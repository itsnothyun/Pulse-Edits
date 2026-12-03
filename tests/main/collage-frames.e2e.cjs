const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildApp, launchApp, ROOT } = require('../zernio/support/electron-app.cjs')

// Collage frames are filled from the canvas itself: + opens a picker (recent photos,
// Browse files…, Use photo from Edit), filled frames show Replace / Crop / Swap / Remove
// on hover, Edit's text comes along into its frame, and both Stills sessions come back
// after quitting.

const PORTRAIT = path.join(__dirname, '..', 'fixtures', 'photo', 'night-portrait.jpg')
const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin/ffmpeg')) ? path.join(ROOT, 'engine-bin/ffmpeg') : 'ffmpeg'
const SOURCES = ['testsrc2=s=1200x900', 'mandelbrot=s=1000x1000', 'cellauto=s=900x1200:rule=110', 'testsrc=s=1280x720']

test('Collage frames: picker on the canvas, hover actions, Edit text in the frame, sessions survive a restart', { skip: process.platform !== 'darwin' && 'photo thumbnails use sips', timeout: 300000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-collage-frames-'))
  const userDataDir = path.join(root, 'user-data')
  const library = path.join(userDataDir, 'BridgeClip')
  fs.mkdirSync(library, { recursive: true })
  const base = Date.now() + 3600_000
  const names = SOURCES.map((source, i) => {
    const file = path.join(library, `recent-${i + 1}.jpg`)
    execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', source, '-frames:v', '1', '-q:v', '3', file])
    const when = new Date(base - i * 60_000)
    fs.utimesSync(file, when, when)
    return path.basename(file)
  })
  const appDir = buildApp(path.join(root, 'app'))
  let session = null
  t.after(async () => {
    if (session) { const timer = setTimeout(() => session.app.process().kill('SIGTERM'), 5000); try { await session.close() } finally { clearTimeout(timer) } }
    fs.rmSync(root, { recursive: true, force: true })
  })
  const shots = process.env.BRIDGECLIP_E2E_SHOTS
  const launch = async () => {
    session = await launchApp({ appDir, userDataDir })
    const { app, page } = session
    page.setDefaultTimeout(30000)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))
    await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, PORTRAIT)
    return session
  }
  const shotOf = (page) => async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }

  let { page } = await launch()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  let shot = shotOf(page)
  const frameHandle = (p, n) => p.locator(`.collage-cell-handle[data-photo-index="${n - 1}"]`).first()
  const preview = (p) => p.getByLabel('Hero + 3 collage preview')
  // Mean colour of a region of the preview, in canvas fractions.
  const mean = (p, x0, y0, x1, y1) => preview(p).evaluate((canvas, r) => {
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.canvas.width = canvas.width; ctx.canvas.height = canvas.height
    ctx.drawImage(canvas, 0, 0)
    const d = ctx.getImageData(Math.round(r[0] * canvas.width), Math.round(r[1] * canvas.height), Math.max(1, Math.round((r[2] - r[0]) * canvas.width)), Math.max(1, Math.round((r[3] - r[1]) * canvas.height))).data
    let sum = 0
    for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]
    return sum / (d.length / 4) / 3
  }, [x0, y0, x1, y1])

  // ── Edit: a photo with a text box ──
  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await page.getByRole('button', { name: 'Open Photo', exact: true }).first().click()
  await page.getByText('960×1200').waitFor()

  // ── Collage: Hero + 3, cleared with New collage (the Edit photo had come in by itself) ──
  await page.getByRole('radio', { name: 'Collage' }).click()
  await page.getByRole('button', { name: 'Hero + 3' }).click()
  await frameHandle(page, 1).waitFor()
  await page.getByRole('button', { name: 'New collage' }).click()
  await page.getByRole('group', { name: 'Start a new collage' }).getByRole('button', { name: 'Clear' }).click()
  await page.getByRole('button', { name: 'Add photo 1', exact: true }).waitFor()
  assert.equal(await page.locator('.collage-slots').count(), 0, 'no slot tray under the canvas')
  // Hover: soft highlight and a slightly larger, brighter +.
  const empty2 = page.getByRole('button', { name: 'Add photo 2', exact: true })
  await empty2.hover()
  await page.waitForTimeout(400)
  const plus = await empty2.locator('.collage-cell-plus').evaluate((el) => getComputedStyle(el).transform)
  assert.match(plus, /matrix\(1\.05, 0, 0, 1\.05/, `hovered + scales to 1.05: ${plus}`)
  await shot('01-empty-template-hover')

  // Click: the picker, with recent photos, Browse files… and Use photo from Edit.
  await empty2.click()
  const picker = page.getByRole('dialog', { name: 'Add photo 2' })
  await picker.getByRole('button', { name: 'Browse files…' }).waitFor()
  await picker.getByRole('button', { name: 'Use photo from Edit' }).waitFor()
  await picker.getByRole('button', { name: names[0] }).waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.frame-picker-tile img').length >= 3)
  await shot('02-picker-open')
  await picker.getByRole('button', { name: names[0] }).click()
  await picker.waitFor({ state: 'detached' })
  await frameHandle(page, 2).waitFor()

  // Use photo from Edit into the hero; Browse files… into 3; drag a recent photo onto 4.
  await page.getByRole('button', { name: 'Add photo 1', exact: true }).click()
  await page.getByRole('dialog', { name: 'Add photo 1' }).getByRole('button', { name: 'Use photo from Edit' }).click()
  await frameHandle(page, 1).waitFor()
  await page.getByRole('button', { name: 'Add photo 3', exact: true }).click()
  await page.getByRole('dialog', { name: 'Add photo 3' }).getByRole('button', { name: 'Browse files…' }).click()
  await frameHandle(page, 3).waitFor()
  await page.getByRole('button', { name: 'Add photo 4', exact: true }).click()
  const picker4 = page.getByRole('dialog', { name: 'Add photo 4' })
  await picker4.getByRole('button', { name: names[1] }).waitFor()
  // Drop on a corner of the frame the picker does not cover.
  const target4 = page.getByRole('button', { name: 'Add photo 4', exact: true })
  const box4 = await target4.boundingBox()
  await picker4.getByRole('button', { name: names[1] }).dragTo(target4, { targetPosition: { x: 12, y: box4.height - 12 } })
  await frameHandle(page, 4).waitFor()
  assert.equal(await page.getByRole('button', { name: /^Add photo \d$/ }).count(), 0)
  assert.equal(await page.locator('.collage-cell-handle[data-photo-index="3"]').getAttribute('data-photo-name'), names[1])

  // Hover a filled frame: Replace / Crop / Swap / Remove.
  await frameHandle(page, 2).hover()
  const actions = page.getByRole('toolbar', { name: 'Photo 2' })
  for (const name of ['Replace photo 2', 'Crop photo 2', 'Remove photo 2']) await actions.getByRole('button', { name }).waitFor()
  await page.waitForTimeout(300)
  await shot('03-filled-frames-hover')
  await actions.getByRole('button', { name: 'Crop photo 2' }).click()
  await page.getByRole('region', { name: 'Adjust frame 2' }).waitFor()
  // Swap 2 and 3 with the grip.
  await page.getByRole('img', { name: 'Drag photo 2 onto another frame to swap' }).dragTo(frameHandle(page, 3))
  await page.waitForFunction((n) => document.querySelector('.collage-cell-handle[data-photo-index="1"]')?.dataset.photoName === n, 'night-portrait.jpg')
  // Remove then Replace through the picker.
  await frameHandle(page, 4).hover()
  await page.getByRole('toolbar', { name: 'Photo 4' }).getByRole('button', { name: 'Remove photo 4' }).click()
  await page.getByRole('button', { name: 'Add photo 4', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Add photo 4', exact: true }).click()
  await page.getByRole('dialog', { name: 'Add photo 4' }).getByRole('button', { name: names[2] }).click()
  await frameHandle(page, 4).waitFor()

  // Captions and a free text box on the collage.
  await page.getByRole('radio', { name: /^Text/ }).click()
  await page.getByRole('button', { name: 'Add text', exact: true }).first().click()
  await page.getByLabel('Edit text').waitFor()
  await page.keyboard.type('Saturday')
  await page.keyboard.press('Escape')

  // ── Edit text comes along into the hero frame, and follows later edits ──
  const heroBefore = await mean(page, 0.25, 0.25, 0.75, 0.5)
  await page.getByRole('radio', { name: 'Edit' }).click()
  await page.getByText('960×1200').waitFor()
  await page.getByRole('button', { name: 'Add text', exact: true }).first().click()
  await page.getByLabel('Edit text').waitFor()
  await page.keyboard.type('EDIT TEXT')
  await page.keyboard.press('Escape')
  await page.getByRole('radio', { name: 'Collage' }).click()
  await page.waitForTimeout(2500)
  const heroAfter = await mean(page, 0.25, 0.25, 0.75, 0.5)
  assert.ok(Math.abs(heroAfter - heroBefore) > 0.5, `Edit's text shows in the collage frame (${heroBefore} → ${heroAfter})`)
  await page.mouse.move(5, 5)
  await page.waitForTimeout(300)
  await shot('04-edit-text-in-frame')
  // Let the debounced session save land.
  await page.waitForTimeout(1500)
  assert.ok(fs.existsSync(path.join(userDataDir, 'stills-session', 'session.json')))

  // ── Quit and reopen: both sessions are back ──
  assert.deepEqual(errors, [])
  await session.close(); session = null
  ;({ page } = await launch())
  shot = shotOf(page)
  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await page.getByRole('radio', { name: 'Collage', checked: true }).waitFor()
  for (const n of [1, 2, 3, 4]) await frameHandle(page, n).waitFor()
  assert.equal(await page.getByRole('button', { name: /^Add photo \d$/ }).count(), 0)
  assert.equal(await page.locator('.collage-cell-handle[data-photo-index="3"]').getAttribute('data-photo-name'), names[2])
  await page.getByRole('radio', { name: /^Text \(1\)/ }).waitFor()
  await page.waitForTimeout(1500)
  const heroRestored = await mean(page, 0.25, 0.25, 0.75, 0.5)
  assert.ok(Math.abs(heroRestored - heroAfter) < 3, `the hero frame comes back with Edit's text (${heroAfter} → ${heroRestored})`)
  await shot('05-restored-after-restart')
  await page.getByRole('radio', { name: 'Edit' }).click()
  await page.getByText('960×1200').waitFor()
  assert.ok(await page.locator('[data-text-id]:visible').count() >= 1, 'Edit text box is back')
  await shot('06-edit-restored-after-restart')

  // New collage clears it (after confirming); the next launch starts empty too.
  await page.getByRole('radio', { name: 'Collage' }).click()
  await page.getByRole('button', { name: 'New collage' }).click()
  await page.getByRole('group', { name: 'Start a new collage' }).getByRole('button', { name: 'Clear' }).click()
  for (const n of [1, 2, 3, 4]) await page.getByRole('button', { name: `Add photo ${n}`, exact: true }).waitFor()
})
