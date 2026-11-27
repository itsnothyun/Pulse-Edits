'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { loadMain, tempDir, fakeElectron } = require('../zernio/support/load-main.cjs')

function load(t) {
  const { dir, cleanup } = tempDir('bridgeclip-photo-posts-')
  t.after(cleanup)
  const { electron } = fakeElectron(dir)
  const library = path.join(dir, 'library')
  fs.mkdirSync(library, { recursive: true })
  fs.writeFileSync(path.join(electron.app.getPath('userData'), 'settings.json'), JSON.stringify({ version: 6, outputDirectory: library, openrouterApiKey: '', zernioApiKey: '' }))
  const mod = loadMain(
    "export * from './src/main/zernio/posts-payload'; export * from './src/shared/photo-posts'; export { saveStills } from './src/main/stills-library'",
    { electron }
  )
  return { mod, library, dir }
}

const ACCOUNT = 'a'.repeat(24)
const base = (extra = {}) => ({
  attemptId: 'attempt-12345678', imagePaths: ['/lib/Stills/a.jpg'], title: 'Night', caption: 'Hello',
  targets: [{ platform: 'instagram', accountId: ACCOUNT }], timing: { mode: 'now' }, instagram: { story: false }, ...extra
})

test('photo post requests are parsed strictly and only for Instagram', (t) => {
  const { mod } = load(t)
  const ok = mod.parsePostPhotosRequest(base({ instagram: { story: false, altText: '  A man at night  ', firstComment: 'Shot on Stills', collaborators: ['@friend.one', 'friend_two'] } }))
  assert.deepEqual(ok.instagram, { story: false, altText: 'A man at night', firstComment: 'Shot on Stills', collaborators: ['friend.one', 'friend_two'] })
  assert.equal(ok.timing.mode, 'now')
  const bad = [
    [{ attemptId: 'x' }, /attempt/],
    [{ imagePaths: [] }, /at least one photo/],
    [{ imagePaths: Array.from({ length: 21 }, (_, i) => `/p/${i}.jpg`) }, /up to 20/],
    [{ imagePaths: ['/a.jpg', '/a.jpg'] }, /duplicate photo/],
    [{ targets: [{ platform: 'tiktok', accountId: ACCOUNT }] }, /Instagram accounts only/],
    [{ targets: [] }, /Instagram account/],
    [{ caption: 'x'.repeat(2201) }, /2200 characters/],
    [{ instagram: { story: true }, imagePaths: ['/a.jpg', '/b.jpg'] }, /Story takes one photo/],
    [{ instagram: { story: false, collaborators: ['a', 'b', 'c', 'd'] } }, /up to 3 collaborators/],
    [{ instagram: { story: false, collaborators: ['not a user!'] } }, /isn’t an Instagram username/]
  ]
  for (const [patch, message] of bad) assert.throws(() => mod.parsePostPhotosRequest(base(patch)), message, JSON.stringify(patch))
})

test('the Zernio body: image items in order, alt text and first comment for feed, contentType for a Story', (t) => {
  const { mod } = load(t)
  const carousel = mod.buildPhotoPostBody(mod.parsePostPhotosRequest(base({
    imagePaths: ['/a.jpg', '/b.jpg', '/c.jpg'], instagram: { story: false, altText: 'Three frames', firstComment: 'More soon', collaborators: ['pal'] },
    timing: { mode: 'schedule', scheduledFor: '2030-01-02T03:04:00Z', timezone: 'UTC' }
  })), ['https://m/1', 'https://m/2', 'https://m/3'])
  assert.deepEqual(carousel.mediaItems, [1, 2, 3].map((n) => ({ type: 'image', url: `https://m/${n}`, altText: 'Three frames' })))
  assert.deepEqual(carousel.platforms, [{ platform: 'instagram', accountId: ACCOUNT, platformSpecificData: { firstComment: 'More soon', collaborators: ['pal'] } }])
  assert.equal(carousel.scheduledFor, '2030-01-02T03:04:00.000Z')
  assert.equal(carousel.publishNow, undefined)
  assert.equal(carousel.metadata.kind, 'carousel')
  const story = mod.buildPhotoPostBody(mod.parsePostPhotosRequest(base({ instagram: { story: true, altText: 'ignored', firstComment: 'ignored' } })), ['https://m/1'])
  assert.deepEqual(story.platforms[0].platformSpecificData, { contentType: 'story' })
  assert.deepEqual(story.mediaItems, [{ type: 'image', url: 'https://m/1' }])
  assert.equal(story.publishNow, true)
})

test('Instagram photo rules: feed shapes, carousel sizes, 8 MB, JPEG/PNG, one-photo Stories', (t) => {
  const { mod } = load(t)
  const img = (w, h, extra = {}) => ({ width: w, height: h, bytes: 1_000_000, type: 'jpeg', ...extra })
  assert.deepEqual(mod.instagramPhotoProblems([img(1440, 1800)], false), [])
  assert.deepEqual(mod.instagramPhotoProblems([img(1440, 1800), img(1440, 1800)], false), [])
  assert.deepEqual(mod.instagramPhotoProblems([img(1440, 2560)], true), [])
  assert.match(mod.instagramPhotoProblems([img(1440, 2560)], false).join(), /taller than 4:5/)
  assert.match(mod.instagramPhotoProblems([img(3000, 1000)], false).join(), /wider than 1.91:1/)
  assert.match(mod.instagramPhotoProblems([img(1440, 1800), img(1440, 1440)], false).join(), /first slide’s shape/)
  assert.match(mod.instagramPhotoProblems([img(1440, 1800, { bytes: 9 * 1024 * 1024 })], false).join(), /8 MB/)
  assert.match(mod.instagramPhotoProblems([img(1440, 1800, { type: 'other' })], false).join(), /JPEG or PNG/)
  assert.match(mod.instagramPhotoProblems([img(1080, 1920), img(1080, 1920)], true).join(), /Story takes one photo/)
  assert.match(mod.instagramPhotoProblems(Array.from({ length: 21 }, () => img(1080, 1080)), false).join(), /up to 20/)
})

test('image headers give the real size of JPEG and PNG files', (t) => {
  const { mod, dir } = load(t)
  for (const [ext, args] of [['jpg', ['-q:v', '3']], ['png', []]]) {
    const file = path.join(dir, `probe.${ext}`)
    try { execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=1440x1800', '-frames:v', '1', ...args, file]) } catch { t.skip('ffmpeg not available'); return }
    assert.deepEqual(mod.imageHeaderSize(new Uint8Array(fs.readFileSync(file))), { type: ext === 'jpg' ? 'jpeg' : 'png', width: 1440, height: 1800 })
  }
  assert.equal(mod.imageHeaderSize(new Uint8Array(Buffer.from('GIF89a........'))), null)
})

test('stills are saved into the library’s dated Stills folder, never overwriting or leaving half a set', async (t) => {
  const { mod, library } = load(t)
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9])
  const one = await mod.saveStills({ name: '../Night/Shift:', images: [jpeg] })
  assert.equal(path.dirname(path.dirname(one.folder)), library)
  assert.equal(path.basename(path.dirname(one.folder)), 'Stills')
  assert.equal(path.basename(one.paths[0]), '..-Night-Shift-.jpg'.replace(/^\.+/, ''))
  const again = await mod.saveStills({ name: '../Night/Shift:', images: [jpeg] })
  assert.notEqual(again.paths[0], one.paths[0])
  const set = await mod.saveStills({ name: 'Story', images: [jpeg, png, jpeg] })
  assert.deepEqual(set.paths.map((p) => path.basename(p)), ['Story - 01.jpg', 'Story - 02.png', 'Story - 03.jpg'])
  // Slide 2 of the next "Story" set is taken: the whole set moves to "Story 2", nothing partial stays.
  fs.unlinkSync(set.paths[0]); fs.unlinkSync(set.paths[2])
  const next = await mod.saveStills({ name: 'Story', images: [jpeg, png, jpeg] })
  assert.deepEqual(next.paths.map((p) => path.basename(p)), ['Story 2 - 01.jpg', 'Story 2 - 02.png', 'Story 2 - 03.jpg'])
  assert.deepEqual(fs.readdirSync(set.folder).filter((n) => n.startsWith('Story -')), ['Story - 02.png'])
  await assert.rejects(mod.saveStills({ name: 'x', images: [new Uint8Array(Buffer.from('GIF89a'))] }), /JPEG or PNG/)
  await assert.rejects(mod.saveStills({ name: 'x', images: [] }), /1 to 20/)
})
