'use strict'
// End to end: Stills posts photos to Instagram through a local mock Zernio.
// No real key or account. Covers the Export → Post to Instagram flow and the
// carousel/story request shapes.

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createMockZernio } = require('./support/mock-zernio.cjs')
const { createPostingMock } = require('./support/mock-posts.cjs')
const { buildApp, launchApp, ROOT } = require('./support/electron-app.cjs')

const KEY = 'e2e-zernio-key-not-a-secret'
const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin', 'ffmpeg')) ? path.join(ROOT, 'engine-bin', 'ffmpeg') : 'ffmpeg'

let appDir = null
async function start(t) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-photo-posts-e2e-'))
  const posting = createPostingMock()
  const mock = await createMockZernio({ apiKey: KEY, extraRoutes: posting.routes })
  let app = null
  t.after(async () => { await app?.close(); await mock.close(); fs.rmSync(work, { recursive: true, force: true }) })
  const [profile] = mock.state.profiles
  const instagram = mock.addAccount('instagram', profile._id, { username: 'stills' })
  const userDataDir = path.join(work, 'userData')
  const photo = path.join(work, 'night.jpg')
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1600x1200', '-frames:v', '1', '-q:v', '3', photo])
  appDir ??= buildApp(process.env.BRIDGECLIP_E2E_APP_DIR || path.join(os.tmpdir(), 'bridgeclip-photo-posts-e2e-app'))
  app = await launchApp({ appDir, userDataDir, mock })
  await app.app.evaluate(({ shell }) => { shell.openExternal = async () => {} })
  await app.page.evaluate((value) => window.bridgeclip.settings.replaceApiKey('zernioApiKey', value), KEY)
  await app.page.reload()
  await app.page.waitForLoadState('domcontentloaded')
  app.page.setDefaultTimeout(30_000)
  return { ...app, mock, posting, instagram, userDataDir, photo, library: path.join(userDataDir, 'BridgeClip') }
}

test('Stills → Export → Post to Instagram posts the edited 4:5 frame as a photo', { timeout: 240_000 }, async (t) => {
  const { app, page, posting, instagram, photo, library } = await start(t)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))

  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, photo)
  await page.getByRole('button', { name: 'Open Photo', exact: true }).first().click()
  await page.getByText('1600×1200').waitFor()
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const exportDialog = page.getByRole('dialog')
  await exportDialog.getByRole('radio', { name: '4:5' }).click()
  await exportDialog.getByText('960 × 1200 px').waitFor()
  await exportDialog.getByRole('button', { name: 'Post to Instagram' }).click()

  const dialog = page.getByRole('dialog').filter({ hasText: 'Post to Instagram' })
  await dialog.getByRole('checkbox', { name: /stills/ }).click()
  await dialog.getByLabel('Caption').fill('Night drive, frame one')
  await dialog.getByLabel('Alt text').fill('A colourful test pattern')
  await dialog.getByRole('button', { name: 'Post', exact: true }).click()
  await dialog.getByText(/few minutes|queued|publish/i).first().waitFor()

  // The still was saved into the library's Stills folder before posting.
  const stills = fs.readdirSync(path.join(library, 'Stills'))
  assert.equal(stills.length, 1)
  const saved = fs.readdirSync(path.join(library, 'Stills', stills[0]))
  assert.equal(saved.length, 1)
  assert.match(saved[0], /-4x5\.jpg$/)
  const savedPath = path.join(library, 'Stills', stills[0], saved[0])

  assert.equal(posting.state.uploads.length, 1)
  const upload = posting.state.uploads[0]
  assert.equal(upload.contentType, 'image/jpeg')
  assert.equal(upload.sha256, crypto.createHash('sha256').update(fs.readFileSync(savedPath)).digest('hex'))
  const create = posting.state.creates[0]
  assert.equal(create.body.publishNow, true)
  assert.equal(create.body.content, 'Night drive, frame one')
  assert.deepEqual(create.body.mediaItems, [{ type: 'image', url: posting.state.presigned.get(upload.key).publicUrl, altText: 'A colourful test pattern' }])
  assert.deepEqual(create.body.platforms, [{ platform: 'instagram', accountId: instagram._id }])
  assert.deepEqual(errors, [])
})

test('a three-slide carousel and a Story through publishPhotos', { timeout: 240_000 }, async (t) => {
  const { page, posting, instagram } = await start(t)
  // Three equal 4:5 slides and one 9:16 still, saved through the app the way the collage composer does.
  const result = await page.evaluate(async () => {
    const make = (w, h, hue) => new Promise((resolve) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h
      const ctx = c.getContext('2d'); ctx.fillStyle = `hsl(${hue} 70% 50%)`; ctx.fillRect(0, 0, w, h)
      c.toBlob(async (b) => resolve(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', 0.9)
    })
    const api = window.bridgeclip.photoAnalysis
    const slides = await api.saveStills({ name: 'Seamless Story', images: [await make(1440, 1800, 10), await make(1440, 1800, 120), await make(1440, 1800, 220)] })
    const story = await api.saveStills({ name: 'Reel Cover', images: [await make(1440, 2560, 300)] })
    const instagram = (await window.bridgeclip.zernio.overview()).accounts.find((a) => a.platform === 'instagram')
    const target = [{ platform: 'instagram', accountId: instagram.id }]
    const carousel = await api.publishPhotos({ attemptId: crypto.randomUUID(), imagePaths: slides.paths, title: 'Seamless Story', caption: 'Swipe →', targets: target, timing: { mode: 'now' }, instagram: { story: false, firstComment: 'Shot on Stills' } })
    const storyPost = await api.publishPhotos({ attemptId: crypto.randomUUID(), imagePaths: story.paths, title: 'Reel Cover', caption: '', targets: target, timing: { mode: 'now' }, instagram: { story: true } })
    let refused = null
    try {
      await api.publishPhotos({ attemptId: crypto.randomUUID(), imagePaths: slides.paths, title: 'x', caption: '', targets: target, timing: { mode: 'now' }, instagram: { story: true } })
    } catch (e) { refused = String(e.message) }
    return { slides: slides.paths.map((p) => p.split(/[\\/]/).pop()), carousel: carousel.outcome, story: storyPost.outcome, refused }
  })
  assert.deepEqual(result.slides, ['Seamless Story - 01.jpg', 'Seamless Story - 02.jpg', 'Seamless Story - 03.jpg'])
  assert.notEqual(result.carousel, 'failed')
  assert.notEqual(result.story, 'failed')
  assert.match(result.refused, /Story takes one photo/)
  const [carousel, story] = posting.state.creates
  assert.equal(carousel.body.mediaItems.length, 3)
  assert.ok(carousel.body.mediaItems.every((m) => m.type === 'image'))
  assert.deepEqual(carousel.body.platforms[0].platformSpecificData, { firstComment: 'Shot on Stills' })
  assert.deepEqual(story.body.platforms, [{ platform: 'instagram', accountId: instagram._id, platformSpecificData: { contentType: 'story' } }])
  assert.equal(posting.state.uploads.length, 4)
})
