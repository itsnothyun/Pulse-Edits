const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildApp, launchApp, ROOT } = require('../zernio/support/electron-app.cjs')

// Stills opens as a library: a full-width grid of recent photos, no editor
// sidebar or Export until a photo is picked; "All photos" goes back; Collage
// still picks up the photo being edited.

const PHOTO = path.join(__dirname, '../fixtures/photo/night-portrait.jpg')
const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin/ffmpeg')) ? path.join(ROOT, 'engine-bin/ffmpeg') : 'ffmpeg'
const SOURCES = ['testsrc2=s=1200x900', 'mandelbrot=s=1000x1000', 'testsrc=s=1280x720', 'cellauto=s=900x1200:rule=110', 'life=s=1000x800:mold=10:r=1:ratio=0.2:death_color=#244070:life_color=#e0a060']

test('Stills is a photo library until a photo is picked, and back again', { skip: process.platform !== 'darwin' && 'photo thumbnails use sips', timeout: 180000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-stills-library-'))
  const userDataDir = path.join(root, 'user-data')
  const library = path.join(userDataDir, 'BridgeClip')
  fs.mkdirSync(library, { recursive: true })
  const base = Date.now() + 3600_000
  const names = []
  SOURCES.forEach((source, i) => {
    const file = path.join(library, `generated-${i + 1}.jpg`)
    execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', source, '-frames:v', '1', '-q:v', '3', file])
    const when = new Date(base - (i + 1) * 60_000)
    fs.utimesSync(file, when, when)
    names.push(path.basename(file))
  })
  fs.copyFileSync(PHOTO, path.join(library, 'portrait.jpg'))
  fs.utimesSync(path.join(library, 'portrait.jpg'), new Date(base), new Date(base))

  const appDir = buildApp(path.join(root, 'app'))
  const session = await launchApp({ appDir, userDataDir })
  t.after(async () => {
    const timer = setTimeout(() => session.app.process().kill('SIGTERM'), 5000)
    try { await session.close() } finally { clearTimeout(timer); fs.rmSync(root, { recursive: true, force: true }) }
  })
  const { app, page } = session
  page.setDefaultTimeout(30000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))
  const shots = process.env.BRIDGECLIP_E2E_SHOTS
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }
  const waitThumbs = async () => page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('.recent-media-tile img')]
    return imgs.length >= 6 && imgs.every((img) => img.classList.contains('is-loaded'))
  })

  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  const grid = page.getByRole('region', { name: 'All photos' })
  await grid.waitFor()
  // Newest first, and no editor until a photo is picked.
  const order = await grid.locator('.recent-media-tile').evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('aria-label')))
  // The real home folders are scanned too, so only the head of the list is ours.
  assert.deepEqual(order.slice(0, 6), ['Open portrait.jpg', ...names.map((n) => `Open ${n}`)])
  assert.equal(await page.getByRole('button', { name: 'Export' }).count(), 0)
  assert.equal(await page.locator('.photo-editor-inspector-pane').isVisible(), false)
  assert.equal(await page.getByRole('button', { name: 'Open Photo', exact: true }).count(), 1)
  // The macOS folder step is offered once, not run behind the user's back.
  await grid.getByRole('button', { name: 'Allow access' }).waitFor()
  await waitThumbs()
  await shot('1-stills-grid')

  await grid.getByRole('button', { name: 'Open portrait.jpg' }).click()
  await page.getByText('960×1200').waitFor()
  assert.equal(await page.locator('.photo-editor-inspector-pane').isVisible(), true)
  await page.getByRole('button', { name: 'Export' }).waitFor()
  await page.waitForTimeout(600)
  await shot('2-photo-picked')

  // The way back keeps its words even when a narrow window drops the other toolbar labels.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 860))
  assert.equal((await page.getByRole('button', { name: 'All photos' }).innerText()).trim(), 'All photos')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))
  await page.getByRole('button', { name: 'All photos' }).click()
  await grid.waitFor()
  assert.equal(await page.getByRole('button', { name: 'Export' }).count(), 0)
  await page.getByRole('button', { name: 'Back to portrait.jpg' }).waitFor()
  await waitThumbs()
  await shot('3-back-to-grid')

  await page.getByRole('button', { name: 'Back to portrait.jpg' }).click()
  await page.getByText('960×1200').waitFor()
  await page.getByRole('radio', { name: 'Collage' }).click()
  // Collage picks up the photo being edited by itself.
  await page.locator('.collage-cell-handle[data-photo-index="0"]').first().waitFor()
  await page.waitForTimeout(600)
  await shot('4-collage-pickup')
  await page.getByRole('radio', { name: 'Edit' }).click()
  await page.getByText('960×1200').waitFor()
})
