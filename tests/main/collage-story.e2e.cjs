const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildApp, launchApp, ROOT } = require('../zernio/support/electron-app.cjs')

// Collage in 9:16 Story: the 4:5 Post / 9:16 Story switch keeps photos, captions and text
// boxes (pulled into the Story safe area), shows the safe zones while editing only, exports
// 1080 × 1920 (2160 × 3840 at 2×), turns a carousel into one file per story, posts a story
// sequence as stories, and the choice survives a restart.
//
// BRIDGECLIP_E2E_PHOTOS: a folder of JPEGs to use instead of generated test images.
// BRIDGECLIP_E2E_SHOTS: screenshots. BRIDGECLIP_E2E_SHEET: also renders every template in both
// ratios, empty (preview) and filled (exported files), into that folder for contact sheets.

const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin/ffmpeg')) ? path.join(ROOT, 'engine-bin/ffmpeg') : 'ffmpeg'
const SOURCES = ['testsrc2=s=1600x900', 'mandelbrot=s=1000x1000', 'testsrc=s=1280x720', 'cellauto=s=900x1200:rule=110', 'life=s=1200x800:mold=10:r=1:ratio=0.2:death_color=#244070:life_color=#e0a060', 'cellauto=s=800x1000:rule=30']
const COUNT = 12

function imageSize(buffer) {
  if (buffer[0] === 0x89) return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  let i = 2
  while (i < buffer.length) {
    const marker = buffer[i + 1], length = buffer.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xc3) return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) }
    i += 2 + length
  }
  return null
}
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

test('Collage 9:16 Story: ratio switch, safe zones, 1080 × 1920 exports, story sequences, restart', { skip: process.platform !== 'darwin' && 'photo thumbnails use sips', timeout: 900000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-collage-story-'))
  const userDataDir = path.join(root, 'user-data')
  const library = path.join(userDataDir, 'BridgeClip')
  fs.mkdirSync(library, { recursive: true })
  const base = Date.now() + 3600_000
  const given = process.env.BRIDGECLIP_E2E_PHOTOS ? fs.readdirSync(process.env.BRIDGECLIP_E2E_PHOTOS).filter((n) => /\.jpe?g$/i.test(n)).sort() : []
  const names = []
  for (let i = 0; i < COUNT; i++) {
    const file = path.join(library, `pick-${String(i + 1).padStart(2, '0')}.jpg`)
    if (given[i]) fs.copyFileSync(path.join(process.env.BRIDGECLIP_E2E_PHOTOS, given[i]), file)
    // Twelve distinct images (the library lists identical copies once): each source at a size of its own.
    else execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', SOURCES[i % SOURCES.length].replace(/s=(\d+)x/, (_, w) => `s=${Number(w) + i * 16}x`), '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '3', file])
    const when = new Date(base - i * 60_000)
    fs.utimesSync(file, when, when)
    names.push(path.basename(file))
  }
  const appDir = buildApp(path.join(root, 'app'))
  let session = null
  t.after(async () => {
    if (session) { const timer = setTimeout(() => session.app.process().kill('SIGTERM'), 5000); try { await session.close() } finally { clearTimeout(timer) } }
    fs.rmSync(root, { recursive: true, force: true })
  })
  const shots = process.env.BRIDGECLIP_E2E_SHOTS
  const sheet = process.env.BRIDGECLIP_E2E_SHEET
  const launch = async () => {
    session = await launchApp({ appDir, userDataDir })
    session.page.setDefaultTimeout(30000)
    await session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))
    return session
  }
  let { page } = await launch()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }
  const pane = () => page.getByRole('complementary', { name: 'Collage templates and text' })
  const pick = async (name) => {
    await pane().getByRole('radio', { name: 'Layouts', exact: true }).click()
    await pane().getByRole('button', { name: new RegExp(`^${escape(name)}\\s?\\d`) }).first().click()
    await page.getByLabel(`${name} collage preview`).waitFor()
  }
  const ratio = (label) => pane().getByRole('radiogroup', { name: 'Collage shape' }).getByRole('radio', { name: label })
  const frameOrder = () => page.evaluate(() => {
    const byPhoto = {}
    for (const el of document.querySelectorAll('.collage-cell-handle[data-photo-index]')) byPhoto[el.dataset.photoIndex] = el.dataset.photoName
    return Object.keys(byPhoto).sort((a, b) => a - b).map((k) => byPhoto[k])
  })
  const stills = path.join(library, 'Stills')
  const savedFiles = () => (fs.existsSync(stills) ? fs.readdirSync(stills).flatMap((d) => fs.readdirSync(path.join(stills, d)).map((n) => path.join(stills, d, n))) : [])
  /** Save and return the new files, in name order. */
  const save = async () => {
    const before = new Set(savedFiles())
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    let fresh = []
    for (let i = 0; i < 100 && fresh.length === 0; i++) { await page.waitForTimeout(100); fresh = savedFiles().filter((f) => !before.has(f)) }
    await page.waitForTimeout(150)
    return savedFiles().filter((f) => !before.has(f)).sort()
  }

  // ── Twelve photos into a collage from the library ──
  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  const grid = page.getByRole('region', { name: 'All photos' })
  await grid.getByRole('button', { name: `Open ${names[0]}` }).waitFor()
  await page.waitForFunction((n) => [...document.querySelectorAll('.recent-media-tile img')].filter((i) => i.classList.contains('is-loaded')).length >= n, COUNT)
  await grid.getByRole('button', { name: `Open ${names[0]}` }).click({ modifiers: ['Meta'] })
  for (const n of names.slice(1)) await grid.getByRole('button', { name: `Select ${n}` }).click({ modifiers: ['Meta'] })
  await page.getByRole('toolbar', { name: 'Selected photos' }).getByRole('button', { name: 'Make collage' }).click()
  await page.locator('.collage-cell-handle[data-photo-index="11"]').first().waitFor()

  // ── Postcard: caption + a free text box near the top, then switch to Story ──
  await pick('Postcard')
  await pane().getByRole('radio', { name: 'Captions & paper', exact: true }).click()
  await page.getByLabel('Caption below', { exact: true }).fill('salt and light')
  await page.getByLabel('Caption below size in pixels').fill('28')
  await pane().getByRole('radio', { name: /^Text/ }).click()
  await pane().getByRole('button', { name: 'Add text', exact: true }).click()
  await page.keyboard.type('Top line')
  await page.locator('.collage-composer').click({ position: { x: 5, y: 5 } })
  const box = page.locator('.collage-composer [data-text-id]').first()
  const previewBox = async () => page.locator('.collage-preview').boundingBox()
  // Drag it to the top of the 4:5 page.
  const b0 = await box.boundingBox(), p0 = await previewBox()
  await page.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 2)
  await page.mouse.down()
  await page.mouse.move(b0.x + b0.width / 2, p0.y + b0.height / 2 + 4, { steps: 8 })
  await page.mouse.up()
  const postOrder = await frameOrder()
  assert.equal(postOrder.length, 2)
  assert.equal(await page.getByTestId('story-safe-zone').count(), 0, 'no story guides on a post')
  await shot('01-postcard-post')

  await ratio('9:16 Story').click()
  await page.getByTestId('story-safe-zone').waitFor()
  const p1 = await previewBox()
  assert.ok(Math.abs(p1.width / p1.height - 9 / 16) < 0.01, `preview is 9:16 (${p1.width}×${p1.height})`)
  assert.deepEqual(await frameOrder(), postOrder, 'the same photos in the same frames')
  await pane().getByRole('radio', { name: 'Captions & paper', exact: true }).click()
  assert.equal(await page.getByLabel('Caption below', { exact: true }).inputValue(), 'salt and light')
  assert.equal(await page.getByLabel('Caption below size in pixels').inputValue(), '28', 'caption size kept in px')
  const b1 = await box.boundingBox()
  assert.ok(b1.y - p1.y >= (250 / 1920) * p1.height - 2, `text box moved below the top bar (${b1.y - p1.y} of ${p1.height})`)
  await shot('02-postcard-story-safe-zones')

  // Exports: 1080 × 1920 and 2160 × 3840, with no guides in them.
  const one = await save()
  assert.equal(one.length, 1)
  assert.deepEqual(imageSize(fs.readFileSync(one[0])), { width: 1080, height: 1920 })
  await pane().getByRole('radio', { name: '2×' }).click()
  const two = await save()
  assert.deepEqual(imageSize(fs.readFileSync(two[0])), { width: 2160, height: 3840 })
  await pane().getByRole('radio', { name: '1×' }).click()
  assert.ok(await page.getByText('Export 1080 × 1920').isVisible())

  // Back to the post and to the Story again: photos stay put.
  await ratio('4:5 Post').click()
  await page.waitForFunction(() => !document.querySelector('[data-testid="story-safe-zone"]'))
  assert.deepEqual(await frameOrder(), postOrder)
  await ratio('9:16 Story').click()

  // ── A carousel becomes a story sequence ──
  await pick('Span Three')
  const seq = await save()
  assert.equal(seq.length, 3, 'one file per story')
  for (const f of seq) assert.deepEqual(imageSize(fs.readFileSync(f)), { width: 1080, height: 1920 })
  await page.getByRole('status').getByText('Saved 3 stories to Stills').waitFor()
  await shot('03-span-three-story')
  await page.getByRole('button', { name: 'Post to Instagram' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Span Three · 3 stories').waitFor()
  assert.equal(await dialog.getByRole('radio', { name: '3 stories' }).getAttribute('aria-checked'), 'true')
  await dialog.getByText('Posts 3 separate stories').waitFor()
  await page.waitForTimeout(500)
  await shot('04-post-story-sequence')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // ── Restart: Story ratio, template and photos come back ──
  await page.waitForTimeout(1500)
  await session.close(); session = null
  ;({ page } = await launch())
  page.on('pageerror', (e) => errors.push(e.message))
  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await page.getByRole('radio', { name: 'Collage' }).click()
  await page.getByLabel('Span Three collage preview').waitFor()
  await page.locator('.collage-cell-handle[data-photo-index="3"]').first().waitFor()
  assert.equal(await ratio('9:16 Story').getAttribute('aria-checked'), 'true')
  await page.getByTestId('story-safe-zone').waitFor()

  // ── Contact sheet renders: every template, both ratios, filled (exports) and empty (preview) ──
  if (sheet) {
    fs.mkdirSync(sheet, { recursive: true })
    const templates = [...new Set(await pane().locator('.collage-template-name').allInnerTexts())]
    assert.equal(templates.length, 43)
    const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const grab = async (name, file) => {
      const data = await page.getByLabel(`${name} collage preview`).evaluate((c) => c.toDataURL('image/png'))
      fs.writeFileSync(file, Buffer.from(data.split(',')[1], 'base64'))
    }
    for (const r of ['story', 'post']) {
      await ratio(r === 'story' ? '9:16 Story' : '4:5 Post').click()
      for (const name of templates) {
        await pick(name)
        await page.waitForTimeout(250)
        const files = await save()
        assert.ok(files.length >= 1, `${name}: saved`)
        files.forEach((f, i) => fs.copyFileSync(f, path.join(sheet, `filled-${r}-${slug(name)}${files.length > 1 ? `-${i + 1}` : ''}${path.extname(f)}`)))
        if (r === 'story') for (const f of files) assert.deepEqual(imageSize(fs.readFileSync(f)), { width: 1080, height: 1920 }, name)
      }
    }
    await page.getByRole('button', { name: 'New collage' }).click()
    await page.getByRole('group', { name: 'Start a new collage' }).getByRole('button', { name: 'Clear' }).click()
    for (const r of ['story', 'post']) {
      await ratio(r === 'story' ? '9:16 Story' : '4:5 Post').click()
      for (const name of templates) {
        await pick(name)
        await page.waitForTimeout(250)
        await grab(name, path.join(sheet, `empty-${r}-${slug(name)}.png`))
      }
    }
  }
  assert.deepEqual(errors, [])
})
