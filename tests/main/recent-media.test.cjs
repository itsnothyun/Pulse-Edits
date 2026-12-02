'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { loadMain, tempDir, fakeElectron, ROOT } = require('../zernio/support/load-main.cjs')
const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin/ffmpeg')) ? path.join(ROOT, 'engine-bin/ffmpeg') : 'ffmpeg'

function load(dir) {
  return loadMain("export * from './src/main/recent-media'; export * as settings from './src/main/settings-store'", { electron: fakeElectron(dir).electron })
}

function write(file, bytes, mtimeSeconds) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.alloc(bytes, 1))
  if (mtimeSeconds) fs.utimesSync(file, mtimeSeconds, mtimeSeconds)
}

test('recent media lists the right kind newest first and skips hidden folders, bundles, tiny files and run thumbnails', async () => {
  const { dir, cleanup } = tempDir()
  try {
    const home = path.join(dir, 'home')
    write(path.join(home, 'Movies/old.mov'), 200_000, 1_000_000)
    write(path.join(home, 'Downloads/new.mp4'), 200_000, 2_000_000)
    write(path.join(home, 'Downloads/tiny.mp4'), 100, 3_000_000)
    write(path.join(home, 'Downloads/.hidden/secret.mp4'), 200_000, 3_000_000)
    write(path.join(home, 'Pictures/Photos Library.photoslibrary/originals/a.mp4'), 200_000, 3_000_000)
    write(path.join(home, 'Pictures/trip/IMG_1.HEIC'), 50_000, 2_500_000)
    write(path.join(home, 'Pictures/clip_thumb.jpg'), 50_000, 2_600_000)
    write(path.join(home, 'Desktop/notes.txt'), 50_000, 2_700_000)
    const api = load(dir)
    const videos = await api.scanRecentMedia('video', api.recentMediaRoots('video', home, ''))
    assert.deepEqual(videos.map((item) => item.name), ['new.mp4', 'old.mov'])
    assert.deepEqual(videos.map((item) => item.source), ['Downloads', 'Movies'])
    const photos = await api.scanRecentMedia('photo', api.recentMediaRoots('photo', home, ''))
    assert.deepEqual(photos.map((item) => item.name), ['IMG_1.HEIC'])
  } finally { cleanup() }
})

test('previews and photo opens are refused for files the scan never listed', async () => {
  const { dir, cleanup } = tempDir()
  try {
    write(path.join(dir, 'elsewhere.jpg'), 50_000)
    const api = load(dir)
    assert.throws(() => api.recentMediaPreview(path.join(dir, 'elsewhere.jpg')), /not in the recent media list/)
    await assert.rejects(api.openRecentPhoto(path.join(dir, 'elsewhere.jpg')), /not in the recent media list/)
  } finally { cleanup() }
})

test('a listed video gets a cached frame thumbnail and its duration', async () => {
  const { dir, cleanup } = tempDir()
  try {
    const library = path.join(dir, 'library')
    fs.mkdirSync(library, { recursive: true })
    const video = path.join(library, 'sample.mp4')
    execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=640x360:d=3:r=25', '-c:v', 'mpeg4', '-q:v', '1', video])
    const api = loadMain("export * from './src/main/recent-media'", {
      electron: fakeElectron(dir).electron,
      './settings-store': { loadSettings: () => ({ outputDirectory: library }) },
      os: { ...require('node:os'), homedir: () => path.join(dir, 'empty-home') }
    })
    const items = await api.listRecentMedia('video', true)
    assert.deepEqual(items.map((item) => [item.name, item.source]), [['sample.mp4', 'Library']])
    const preview = await api.recentMediaPreview(items[0].path)
    assert.ok(preview.thumbnail && fs.statSync(preview.thumbnail).size > 0)
    assert.ok(Math.abs(preview.durationSeconds - 3) < 0.2)
    // A second request reuses the cached result.
    assert.equal((await api.recentMediaPreview(items[0].path)).thumbnail, preview.thumbnail)
  } finally { cleanup() }
})

test('a HEIC photo gets a JPEG thumbnail and opens in Stills as a full-size JPEG copy', { skip: process.platform !== 'darwin' }, async () => {
  const { dir, cleanup } = tempDir()
  try {
    const home = path.join(dir, 'home')
    const pictures = path.join(home, 'Pictures')
    fs.mkdirSync(pictures, { recursive: true })
    const jpg = path.join(dir, 'source.jpg')
    execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=1600x1200,geq=lum=random(1)*255:cb=128:cr=128', '-frames:v', '1', '-q:v', '2', jpg])
    const heic = path.join(pictures, 'IMG_0001.HEIC')
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', jpg, '--out', heic], { stdio: 'ignore' })
    const api = loadMain("export * from './src/main/recent-media'", {
      electron: fakeElectron(dir).electron,
      './settings-store': { loadSettings: () => ({ outputDirectory: '' }) },
      os: { ...require('node:os'), homedir: () => home }
    })
    const items = await api.listRecentMedia('photo', true)
    assert.deepEqual(items.map((item) => item.name), ['IMG_0001.HEIC'])
    const preview = await api.recentMediaPreview(items[0].path)
    assert.match(preview.thumbnail, /\.jpg$/)
    const opened = await api.openRecentPhoto(items[0].path)
    assert.match(opened, /IMG_0001-[0-9a-f]{12}\.jpg$/)
    assert.equal(fs.readFileSync(opened).subarray(0, 2).toString('hex'), 'ffd8')
    const size = execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', opened]).toString()
    assert.match(size, /pixelWidth: 1600/)
  } finally { cleanup() }
})

test('Desktop and Downloads stay out of the scan until the one-time folder step, which asks for both and rescans', { skip: process.platform !== 'darwin' && 'macOS privacy folders' }, async () => {
  const { dir, cleanup } = tempDir()
  try {
    const home = path.join(dir, 'home')
    write(path.join(home, 'Downloads/a.jpg'), 50_000, 2_000_000)
    write(path.join(home, 'Desktop/b.jpg'), 50_000, 2_100_000)
    write(path.join(home, 'Pictures/c.jpg'), 50_000, 1_000_000)
    const api = load(dir)
    assert.deepEqual(api.recentMediaRoots('photo', home, '', false).map((root) => root.label), ['Pictures', 'Movies'])
    // Before the step nothing protected is read, so no prompt can appear by itself.
    assert.equal(api.folderAccessAsked(), false)
    const before = await api.folderAccessStatus(home)
    assert.deepEqual(before, { platform: 'darwin', asked: false, folders: [{ name: 'Downloads', state: 'unknown' }, { name: 'Desktop', state: 'unknown' }] })
    const after = await api.requestFolderAccess(home)
    assert.equal(after.asked, true)
    assert.deepEqual(after.folders.map((f) => f.state), ['granted', 'granted'])
    assert.equal(api.folderAccessAsked(), true)
    const photos = await api.scanRecentMedia('photo', api.recentMediaRoots('photo', home, '', api.folderAccessAsked()))
    assert.deepEqual(photos.map((item) => item.name), ['b.jpg', 'a.jpg', 'c.jpg'])
  } finally { cleanup() }
})
