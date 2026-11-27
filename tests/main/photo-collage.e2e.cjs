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

  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await page.getByRole('button', { name: 'Open Photo' }).first().click()
  await page.getByText('960×1200').waitFor()

  await page.getByRole('radio', { name: 'Collage' }).click()
  await page.getByRole('button', { name: 'Diptych' }).click()
  await page.getByRole('button', { name: 'Use photo from Edit' }).click()
  await page.getByRole('listitem').filter({ has: page.getByRole('img') }).first().waitFor()
  await page.getByRole('button', { name: 'Add photo 2' }).click()
  await page.getByRole('button', { name: 'Remove photo 2' }).waitFor()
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
  await page.getByRole('button', { name: 'Add photo 3' }).click()
  await page.getByRole('button', { name: 'Remove photo 3' }).waitFor()
  await page.getByLabel('Title').fill('Night drive')
  await shot('collage-seamless-story')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('status').getByText('Saved 3 slides to Stills').waitFor()
  const slides = fs.readdirSync(path.join(library, day)).filter((n) => n.startsWith('Seamless Story')).sort()
  assert.deepEqual(slides, ['Seamless Story - 01.jpg', 'Seamless Story - 02.jpg', 'Seamless Story - 03.jpg'])
  for (const s of slides) assert.deepEqual(jpegSize(fs.readFileSync(path.join(library, day, s))), { width: 1440, height: 1800 })

  // Back to Edit: the photo and editor are still there.
  await page.getByRole('radio', { name: 'Edit' }).click()
  await page.getByText('960×1200').waitFor()
  assert.deepEqual(errors, [])
})
