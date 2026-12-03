const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildApp, launchApp, ROOT } = require('../zernio/support/electron-app.cjs')

// Stills library → pick several photos (⌘-click, Shift-click) → Make collage:
// Collage opens with templates for that many photos, fills the frames in pick
// order (photo 0 = background or hero), swaps two photos by drag, and saves a
// carousel as one 1080 × 1350 file per slide.

const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin/ffmpeg')) ? path.join(ROOT, 'engine-bin/ffmpeg') : 'ffmpeg'
const SOURCES = ['testsrc2=s=1200x900', 'mandelbrot=s=1000x1000', 'testsrc=s=1280x720', 'cellauto=s=900x1200:rule=110', 'life=s=1000x800:mold=10:r=1:ratio=0.2:death_color=#244070:life_color=#e0a060', 'smptebars=s=1200x800']

function jpegSize(buffer) {
  let i = 2
  while (i < buffer.length) {
    const marker = buffer[i + 1], length = buffer.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xc3) return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) }
    i += 2 + length
  }
  return null
}

test('Stills: pick several photos, Make collage fills a template in pick order and exports carousel slides', { skip: process.platform !== 'darwin' && 'photo thumbnails use sips', timeout: 240000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-collage-pick-'))
  const userDataDir = path.join(root, 'user-data')
  const library = path.join(userDataDir, 'BridgeClip')
  fs.mkdirSync(library, { recursive: true })
  const base = Date.now() + 3600_000
  // Real photos when a folder is given (BRIDGECLIP_E2E_PHOTOS), generated pictures otherwise.
  const given = process.env.BRIDGECLIP_E2E_PHOTOS ? fs.readdirSync(process.env.BRIDGECLIP_E2E_PHOTOS).filter((n) => /\.jpe?g$/i.test(n)).sort().slice(0, 6) : []
  const names = []
  for (let i = 0; i < 6; i++) {
    const file = path.join(library, `pick-${i + 1}.jpg`)
    if (given[i]) fs.copyFileSync(path.join(process.env.BRIDGECLIP_E2E_PHOTOS, given[i]), file)
    else execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', SOURCES[i], '-frames:v', '1', '-q:v', '3', file])
    const when = new Date(base - i * 60_000)
    fs.utimesSync(file, when, when)
    names.push(path.basename(file))
  }

  const session = await launchApp({ appDir: buildApp(path.join(root, 'app')), userDataDir })
  t.after(async () => {
    const timer = setTimeout(() => session.app.process().kill('SIGTERM'), 5000)
    try { await session.close() } finally { clearTimeout(timer); fs.rmSync(root, { recursive: true, force: true }) }
  })
  const { app, page } = session
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))
  const shots = process.env.BRIDGECLIP_E2E_SHOTS
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }

  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  const grid = page.getByRole('region', { name: 'All photos' })
  await grid.getByRole('button', { name: `Open ${names[0]}` }).waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('.recent-media-tile img')].filter((i) => i.classList.contains('is-loaded')).length >= 6)

  // ⌘-click picks without opening; the order of picking is kept.
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await grid.getByRole('button', { name: `Open ${names[2]}` }).click({ modifiers: [mod] })
  await grid.getByRole('button', { name: `Select ${names[0]}` }).click({ modifiers: [mod] })
  // Shift-click adds the range from the last pick (names[0]) down to names[1].
  await grid.getByRole('button', { name: `Select ${names[1]}` }).click({ modifiers: ['Shift'] })
  await grid.getByRole('button', { name: `Select ${names[3]}` }).click({ modifiers: [mod] })
  const bar = page.getByRole('toolbar', { name: 'Selected photos' })
  await bar.getByText('4 selected').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Export' }).count(), 0, 'picking does not open the editor')
  await shot('1-multiselect')

  await bar.getByRole('button', { name: 'Make collage' }).click()
  const pane = page.getByRole('complementary', { name: 'Collage templates and text' })
  await pane.getByRole('region', { name: 'Fits your 4 photos' }).waitFor()
  // Filled in pick order.
  const frameOrder = () => page.evaluate(() => {
    const byPhoto = {}
    for (const el of document.querySelectorAll('.collage-cell-handle[data-photo-index]')) byPhoto[el.dataset.photoIndex] = el.dataset.photoName
    return Object.keys(byPhoto).sort((a, b) => a - b).map((k) => byPhoto[k])
  })
  await page.locator('.collage-cell-handle[data-photo-index="3"]').first().waitFor()
  assert.deepEqual(await frameOrder(), [names[2], names[0], names[1], names[3]])
  // Every template offered first takes exactly four photos.
  const fits = await pane.getByRole('region', { name: 'Fits your 4 photos' }).locator('.collage-template-meta').allInnerTexts()
  assert.ok(fits.length >= 3 && fits.every((m) => m.startsWith('4 photos')), fits.join(' | '))
  await page.waitForTimeout(400)
  await shot('2-make-collage')

  // Hover photo 1's frame and drag its swap handle onto photo 3's frame.
  await page.locator('.collage-cell-handle[data-photo-index="0"]').first().hover()
  await page.getByRole('img', { name: 'Drag photo 1 onto another frame to swap' }).dragTo(page.locator('.collage-cell-handle[data-photo-index="2"]').first())
  await page.waitForFunction(async (expected) => {
    const byPhoto = {}
    for (const el of document.querySelectorAll('.collage-cell-handle[data-photo-index]')) byPhoto[el.dataset.photoIndex] = el.dataset.photoName
    return Object.keys(byPhoto).sort((a, b) => a - b).map((k) => byPhoto[k]).join('|') === expected
  }, [names[1], names[0], names[2], names[3]].join('|'))

  // A three-slide carousel: background across all slides, a framed photo on each.
  await pane.getByRole('button', { name: /^Span Three/ }).first().click()
  await page.locator('.collage-cell-handle[data-photo-index="0"]').first().waitFor()
  await pane.getByRole('radio', { name: 'Captions', exact: true }).click()
  await page.getByLabel('Title', { exact: true }).fill('Weekend away')
  await page.waitForTimeout(400)
  await shot('3-span-three')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('status').getByText('Saved 3 slides to Stills').waitFor()
  const stills = path.join(library, 'Stills')
  const day = fs.readdirSync(stills)[0]
  const slides = fs.readdirSync(path.join(stills, day)).filter((n) => n.startsWith('Span Three')).sort()
  assert.deepEqual(slides, ['Span Three - 01.jpg', 'Span Three - 02.jpg', 'Span Three - 03.jpg'])
  for (const s of slides) assert.deepEqual(jpegSize(fs.readFileSync(path.join(stills, day, s))), { width: 1080, height: 1350 })

  // 2× export doubles every slide.
  await pane.getByRole('radio', { name: '2×' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('status').getByText('Saved 3 slides to Stills').waitFor()
  const doubled = fs.readdirSync(path.join(stills, day)).filter((n) => n.startsWith('Span Three') && !slides.includes(n)).sort()
  assert.equal(doubled.length, 3)
  for (const s of doubled) assert.deepEqual(jpegSize(fs.readFileSync(path.join(stills, day, s))), { width: 2160, height: 2700 })

  // Caption styling: size and alignment change the text, and the reference layouts are all here.
  await pane.getByRole('radio', { name: 'Layouts', exact: true }).click()
  await pane.getByRole('button', { name: /^Postcard/ }).first().click()
  await pane.getByRole('radio', { name: 'Captions & paper', exact: true }).click()
  await pane.getByRole('button', { name: 'Sand paper' }).click()
  await page.getByLabel('Caption below size in pixels').fill('28')
  await pane.getByRole('radiogroup', { name: 'Caption below alignment' }).getByRole('radio').first().click()
  await page.waitForTimeout(300)
  await shot('4-postcard-styled')
  await pane.getByRole('radio', { name: 'Layouts', exact: true }).click()
  for (const name of ['Postcard', 'Side Notes', 'Twin Halves', 'Film Row', 'Contact Band', 'Window Grid', 'Film Column', 'Side Reel']) {
    await pane.getByRole('button', { name: new RegExp(`^${name}`) }).first().waitFor()
  }

  // Post to Instagram takes the carousel as a set of slides.
  await pane.getByRole('button', { name: /^Span Three/ }).first().click()
  await page.getByRole('button', { name: 'Post to Instagram' }).click()
  await page.getByRole('dialog').waitFor()
  await shot('5-post-carousel')
  assert.deepEqual(errors, [])
})
