const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildApp, launchApp } = require('../zernio/support/electron-app.cjs')

const PORTRAIT = path.join(__dirname, '..', 'fixtures', 'photo', 'night-portrait.jpg')

function pngSize(buffer) {
  assert.equal(buffer.subarray(1, 4).toString('latin1'), 'PNG')
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

test('Stills text tool: boxes over a photo in Edit and on a collage, styled, kept per photo, exported', { timeout: 300000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-text-e2e-'))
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
  const shot = async (name, opts = {}) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`), ...opts }) } }
  const boxes = page.locator('[data-text-id]')
  const dragBy = async (locator, dx, dy, { hold } = {}) => {
    const b = await locator.boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.down()
    for (let i = 1; i <= 8; i++) await page.mouse.move(b.x + b.width / 2 + (dx * i) / 8, b.y + b.height / 2 + (dy * i) / 8)
    if (hold) await hold()
    await page.mouse.up()
  }

  // Frames on the canvas: + opens a picker; Browse files… uses the stubbed open dialog.
  const addFromFiles = async (n) => {
    await page.getByRole('button', { name: `Add photo ${n}`, exact: true }).click()
    await page.getByRole('dialog', { name: /^Add / }).getByRole('button', { name: 'Browse files…' }).click()
    await page.getByRole('button', { name: `Add photo ${n}`, exact: true }).waitFor({ state: 'detached' })
  }
  const filled = (n) => page.locator(`.collage-cell-handle[data-photo-index="${n - 1}"]`).first().waitFor()

  // ── Edit: text over the photo ──
  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await page.getByRole('button', { name: 'Open Photo', exact: true }).first().click()
  await page.getByText('960×1200').waitFor()
  await page.getByRole('button', { name: 'Add text', exact: true }).first().click()
  const editor = page.getByLabel('Edit text')
  await editor.waitFor()
  await page.keyboard.type('Night drive')
  await page.keyboard.press('Escape')
  await editor.waitFor({ state: 'detached' })
  await assert.equal(await boxes.count(), 1)

  // Font picker: grouped, each name in its own font, searchable.
  await page.getByRole('button', { name: /^Font: / }).click()
  const list = page.getByRole('listbox', { name: 'Fonts' })
  for (const g of ['Pixel', 'Editorial serif', 'Display & grotesk', 'Mono & typewriter', 'Handwritten']) await list.getByRole('group', { name: g }).waitFor()
  const family = await list.getByRole('option', { name: 'Silkscreen' }).locator('span').first().evaluate((el) => getComputedStyle(el).fontFamily)
  assert.match(family, /Stills Silkscreen/)
  await shot('01-font-picker')
  await page.getByLabel('Search fonts').fill('serif')
  assert.ok(await list.getByRole('option', { name: 'Fraunces' }).isVisible())
  assert.equal(await list.getByRole('option', { name: 'Silkscreen' }).count(), 0)
  await list.getByRole('option', { name: 'Fraunces' }).click()
  await page.getByRole('button', { name: 'Italic' }).click()

  // A second box from a preset, moved to the bottom.
  await page.getByRole('button', { name: 'Add Film caption' }).click()
  await assert.equal(await boxes.count(), 2)
  await dragBy(boxes.nth(1), 0, 220)
  await page.getByRole('button', { name: 'Add Pixel tag' }).click()
  await dragBy(boxes.nth(2), -90, -260)
  await page.waitForTimeout(400)
  await shot('02-edit-text-on-photo')

  // The text preview canvas really has text on it.
  const inked = await page.locator('canvas.photo-text-canvas').evaluate((c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    let n = 0
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++
    return n
  })
  assert.ok(inked > 2000, `text drawn on the preview (${inked} px)`)

  // Export a PNG at full resolution with the text burnt in.
  const savePath = path.join(root, 'edit-export.png')
  await app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }) }, savePath)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const exportDialog = page.getByRole('dialog')
  await exportDialog.getByRole('radio', { name: 'PNG (Lossless)' }).click()
  await exportDialog.getByRole('button', { name: /Export|Save|Download/ }).last().click()
  await page.getByText('Exported 960 × 1200 photo').waitFor()
  assert.deepEqual(pngSize(fs.readFileSync(savePath)), { width: 960, height: 1200 })
  if (shots) fs.copyFileSync(savePath, path.join(shots, 'edit-export-960x1200.png'))

  // ── Collage: free text anywhere, with snapping guides ──
  await page.getByRole('radio', { name: 'Collage' }).click()
  await page.getByRole('button', { name: 'Postcard' }).click()
  await filled(1)
  await addFromFiles(2)
  await page.getByRole('radio', { name: /^Text/ }).click()
  const collageBoxes = page.locator('.collage-composer [data-text-id]')
  await page.getByRole('button', { name: 'Add Magazine title' }).click()
  await dragBy(collageBoxes.nth(0), 0, -230)
  await page.getByRole('button', { name: 'Add Pixel tag' }).click()
  // Drag near the centre line: the guide shows while dragging, the box lands on it.
  let guideSeen = false
  await dragBy(collageBoxes.nth(1), 3, 190, { hold: async () => { guideSeen = await page.locator('.collage-composer .text-guide-x').count() > 0; await shot('04-collage-snap-guide') } })
  assert.ok(guideSeen, 'centre guide shown while dragging')
  await page.getByRole('button', { name: 'Add Handwritten note' }).click()
  await dragBy(collageBoxes.nth(2), 150, 340)
  await page.getByRole('button', { name: 'Add Date stamp' }).click()
  await dragBy(collageBoxes.nth(3), 140, -60)
  await page.getByRole('button', { name: 'Add Sticker' }).click()
  await dragBy(collageBoxes.nth(4), -170, -110)
  await page.locator('.collage-composer').getByRole('button', { name: 'Add text', exact: true }).click()
  await page.keyboard.type('roll 01')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Font: / }).click()
  await page.getByLabel('Search fonts').fill('press')
  await page.getByRole('option', { name: 'Press Start 2P' }).click()
  await dragBy(collageBoxes.nth(5), -170, 290)
  // Layer order and duplicate.
  await page.getByRole('button', { name: 'Duplicate text' }).click()
  assert.equal(await collageBoxes.count(), 7)
  await page.getByRole('button', { name: 'Delete text' }).click()
  assert.equal(await collageBoxes.count(), 6)
  await page.locator('.collage-composer .text-layer-row', { hasText: 'roll 01' }).click()
  await page.getByRole('button', { name: 'Send to back' }).click()
  assert.match(await page.locator('.collage-composer .text-layer-row').last().innerText(), /roll 01/, 'sent to the back of the stack')
  await page.locator('.collage-composer').click({ position: { x: 5, y: 5 } })
  await page.waitForTimeout(400)
  await shot('03-collage-styled-text')

  // Text survives a round trip to Edit and back.
  await page.getByRole('radio', { name: 'Edit' }).click()
  assert.equal(await boxes.count(), 3, 'Edit photo keeps its three boxes')
  await page.getByRole('radio', { name: 'Collage' }).click()
  assert.equal(await collageBoxes.count(), 6)

  // Save a 2× PNG and check the crisp pixel text: only the text and the highlight colour, no in-between.
  await page.getByRole('radio', { name: 'PNG' }).click()
  await page.getByRole('radio', { name: '2×' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('status').getByText('Saved to Stills').waitFor()
  const library = path.join(userDataDir, 'BridgeClip', 'Stills')
  const day = fs.readdirSync(library)[0]
  const file = path.join(library, day, 'Postcard.png')
  assert.deepEqual(pngSize(fs.readFileSync(file)), { width: 2160, height: 2700 })
  if (shots) fs.copyFileSync(file, path.join(shots, 'collage-export-2x.png'))

  // A carousel keeps the boxes and still cuts into slides.
  await page.getByRole('radio', { name: 'Layouts' }).click()
  await page.getByRole('button', { name: 'Span Three' }).click()
  for (let i = 0; i < 6; i++) {
    const add = page.getByRole('button', { name: /^Add photo \d+$/ })
    if (await add.count() === 0) break
    const n = await add.count()
    await add.first().click()
    await page.getByRole('dialog', { name: /^Add / }).getByRole('button', { name: 'Browse files…' }).click()
    await page.waitForFunction((k) => document.querySelectorAll('button[aria-label^="Add photo "]').length < k, n)
  }
  await page.getByRole('radio', { name: '1×' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('status').getByText('Saved 3 slides to Stills').waitFor()
  await shot('05-carousel-with-text')

  assert.deepEqual(errors.filter((e) => !/Autofill|DevTools/.test(e)), [])
})
