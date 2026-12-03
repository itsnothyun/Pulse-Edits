const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildApp, launchApp } = require('../zernio/support/electron-app.cjs')

const PORTRAIT = path.join(__dirname, '..', 'fixtures', 'photo', 'night-portrait.jpg')

function jpegSize(buffer) {
  let i = 2
  while (i < buffer.length) {
    const marker = buffer[i + 1], length = buffer.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xc3) return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) }
    i += 2 + length
  }
  return null
}

test('Stills → Collage: fill a template from Edit and Open, save its slides to the library', { timeout: 240000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-collage-e2e-'))
  const userDataDir = path.join(root, 'user-data')
  const session = await launchApp({ appDir: buildApp(path.join(root, 'app')), userDataDir })
  t.after(async () => { await session.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const { app, page } = session
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, PORTRAIT)
  const shots = process.env.BRIDGECLIP_E2E_SHOTS
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }

  // Frames on the canvas: + opens a picker; Browse files… uses the stubbed open dialog.
  const addFromFiles = async (n) => {
    await page.getByRole('button', { name: `Add photo ${n}`, exact: true }).click()
    await page.getByRole('dialog', { name: /^Add / }).getByRole('button', { name: 'Browse files…' }).click()
    await page.getByRole('button', { name: `Add photo ${n}`, exact: true }).waitFor({ state: 'detached' })
  }
  const filled = (n) => page.locator(`.collage-cell-handle[data-photo-index="${n - 1}"]`).first().waitFor()
  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await page.getByRole('button', { name: 'Open Photo', exact: true }).first().click()
  await page.getByText('960×1200').waitFor()

  await page.getByRole('radio', { name: 'Collage' }).click()
  await page.getByRole('button', { name: 'Diptych' }).click()
  // The photo open in Edit comes in by itself.
  await filled(1)
  await addFromFiles(2)
  await shot('collage-diptych')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('status').getByText('Saved to Stills').waitFor()

  const library = path.join(userDataDir, 'BridgeClip', 'Stills')
  const day = fs.readdirSync(library)[0]
  const saved = fs.readdirSync(path.join(library, day))
  assert.deepEqual(saved, ['Diptych.jpg'])
  assert.deepEqual(jpegSize(fs.readFileSync(path.join(library, day, 'Diptych.jpg'))), { width: 1440, height: 1440 })

  // A tall photo in Panorama gets a hint towards Seamless Story.
  await page.getByRole('button', { name: 'Panorama' }).click()
  await page.getByText('Panorama works best with a wide photo', { exact: false }).waitFor()
  await page.getByRole('button', { name: 'Try Seamless Story' }).click()
  await addFromFiles(3)
  await page.getByRole('radio', { name: 'Captions', exact: true }).click()
  await page.getByLabel('Title', { exact: true }).fill('Night drive')
  await page.getByRole('radio', { name: 'Layouts', exact: true }).click()
  await shot('collage-seamless-story')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('status').getByText('Saved 3 slides to Stills').waitFor()
  const slides = fs.readdirSync(path.join(library, day)).filter((n) => n.startsWith('Seamless Story')).sort()
  assert.deepEqual(slides, ['Seamless Story - 01.jpg', 'Seamless Story - 02.jpg', 'Seamless Story - 03.jpg'])
  for (const s of slides) assert.deepEqual(jpegSize(fs.readFileSync(path.join(library, day, s))), { width: 1440, height: 1800 })

  // Simple Stack 3, edge to edge: drag a frame to re-crop it, then zoom it out to fit.
  await page.getByRole('button', { name: /^Stack 3/ }).click()
  await filled(3)
  const preview = page.getByLabel('Stack 3 collage preview')
  const sample = (fx, fy) => preview.evaluate((canvas, [x, y]) => {
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.canvas.width = canvas.width; ctx.canvas.height = canvas.height
    ctx.drawImage(canvas, 0, 0)
    const d = ctx.getImageData(Math.round(x * canvas.width), Math.round(y * canvas.height), 1, 1).data
    return [d[0], d[1], d[2]]
  }, [fx, fy])
  await page.waitForTimeout(300)
  const before = await sample(0.5, 1 / 6)
  const frame = page.getByRole('button', { name: /^Frame 1: drag to move/ })
  const box = await frame.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + box.height * 0.6, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  const dragged = await sample(0.5, 1 / 6)
  assert.notDeepEqual(dragged, before, 'dragging re-crops the frame')
  const panel = page.getByRole('region', { name: 'Adjust frame 1' })
  await panel.getByRole('button', { name: 'Fit', exact: true }).click()
  await page.waitForTimeout(200)
  // Fit shows the whole tall photo in the wide frame: black sides, picture in the middle.
  const side = await sample(0.03, 1 / 6), middle = await sample(0.5, 1 / 6)
  assert.ok(side.every((v) => v < 20), `fit leaves the background at the sides: ${side}`)
  assert.ok(middle.some((v) => v > 20), `fit keeps the picture in the middle: ${middle}`)
  // Frames 2 and 3 are untouched and meet edge to edge.
  await shot('collage-stack-3-adjusted')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('status').getByText('Saved to Stills').waitFor()
  const stack = fs.readdirSync(path.join(library, day)).filter((n) => n.startsWith('Stack 3'))
  assert.deepEqual(stack, ['Stack 3.jpg'])
  assert.deepEqual(jpegSize(fs.readFileSync(path.join(library, day, 'Stack 3.jpg'))), { width: 1440, height: 1800 })

  // Back to Edit: the photo and editor are still there.
  await page.getByRole('radio', { name: 'Edit' }).click()
  await page.getByText('960×1200').waitFor()
  assert.deepEqual(errors, [])
})
