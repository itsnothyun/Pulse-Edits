'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { loadMain, tempDir, fakeElectron } = require('../zernio/support/load-main.cjs')

function load(dir) {
  return loadMain("export * from './src/main/library-rename'; export * as settings from './src/main/settings-store'", { electron: fakeElectron(dir).electron })
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

/** home/userData under one temp dir, a saved settings file pointing at ~/BridgeClip, and a small Library. */
function fixture(dir, { outputDirectory } = {}) {
  const home = path.join(dir, 'home'), userData = path.join(dir, 'userData')
  const old = path.join(home, 'BridgeClip'), next = path.join(home, 'Pulse')
  write(path.join(userData, 'settings.json'), { version: 13, openrouterApiKey: { scheme: 'safeStorage', value: 'abc' }, outputDirectory: outputDirectory ?? old, pythonPath: 'python3' })
  write(path.join(old, 'run1/job_output.json'), { clips: [{ s3_url: `file://${old}/run1/clip.mp4`, duration_ms: 9000 }], source_video_title: 'Talk' })
  write(path.join(old, 'run1/clip.mp4'), 'video')
  write(path.join(old, 'Soundtracks/song (0m00s).m4a'), 'audio')
  write(path.join(old, 'Soundtracks/song (0m00s).m4a.json'), { version: 1, path: 'song (0m00s).m4a', trimmedFrom: `${old}/Soundtracks/song.m4a` })
  write(path.join(old, 'Montage/2026-12-04/out.mp4'), 'montage')
  write(path.join(userData, 'stills-session/session.json'), { photo: { path: `${old}/Stills/2026-12-04/a.jpg` }, other: '/elsewhere/a.jpg' })
  write(path.join(userData, 'trending-sounds/saved.json'), [{ id: 's1', previewPath: `${old}/Soundtracks/song (0m00s).m4a` }])
  write(path.join(userData, 'montage/session/plan.json'), { sources: [`${old}/run1/clip.mp4`], encoded: `local-file://media/${encodeURIComponent(`${old}/run1/clip.mp4`)}` })
  // Chromium's own data is never rewritten.
  write(path.join(userData, 'Local Storage/leveldb/x.json'), { p: `${old}/run1/clip.mp4` })
  return { home, userData, old, next }
}

test('path rewriter changes only paths inside the old folder', () => {
  const { dir, cleanup } = tempDir()
  try {
    const api = load(dir)
    const rw = api.makePathRewriter('/Users/a/BridgeClip', '/Users/a/Pulse')
    assert.equal(rw('/Users/a/BridgeClip'), '/Users/a/Pulse')
    assert.equal(rw('/Users/a/BridgeClip/run/clip 1.mp4'), '/Users/a/Pulse/run/clip 1.mp4')
    assert.equal(rw('file:///Users/a/BridgeClip/run/clip.mp4'), 'file:///Users/a/Pulse/run/clip.mp4')
    assert.equal(rw(`local-file://media/${encodeURIComponent('/Users/a/BridgeClip/x.mp4')}`), `local-file://media/${encodeURIComponent('/Users/a/Pulse/x.mp4')}`)
    assert.equal(rw('Could not open /Users/a/BridgeClip/x.mp4: gone'), 'Could not open /Users/a/Pulse/x.mp4: gone')
    // Not inside the folder:
    for (const s of ['/Users/a/BridgeClip2/x', '/Users/a/Library/Application Support/BridgeClip/settings.json', '/Users/b/BridgeClip/x', 'BridgeClip', '/other/Users/a/BridgeClip/x']) {
      assert.equal(rw(s), s, s)
    }
    const kept = api.makePathRewriter('/Users/a/BridgeClip', '/Users/a/Pulse', ['run1/clip.mp4', 'Stills'])
    assert.equal(kept('/Users/a/BridgeClip/run1/clip.mp4'), '/Users/a/BridgeClip/run1/clip.mp4')
    assert.equal(kept('/Users/a/BridgeClip/Stills/2026/a.jpg'), '/Users/a/BridgeClip/Stills/2026/a.jpg')
    assert.equal(kept('/Users/a/BridgeClip/run1/other.mp4'), '/Users/a/Pulse/run1/other.mp4')
    const json = api.rewriteJsonPaths({ ['/Users/a/BridgeClip/k']: ['/Users/a/BridgeClip/v', 3, null] }, rw)
    assert.equal(json.changed, true)
    assert.deepEqual(json.value, { '/Users/a/Pulse/k': ['/Users/a/Pulse/v', 3, null] })
  } finally { cleanup() }
})

test('~/BridgeClip moves to ~/Pulse in one rename and every stored path follows, with backups', () => {
  const { dir, cleanup } = tempDir()
  try {
    const api = load(dir)
    const { home, userData, old, next } = fixture(dir)
    const before = fs.statSync(path.join(old, 'run1/clip.mp4')).ino
    // A thumbnail cached under the old path's key moves to the new key.
    const info = fs.statSync(path.join(old, 'run1/clip.mp4'))
    const key = (p, seek) => crypto.createHash('sha256').update(`${p}:${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${seek}`).digest('hex')
    write(path.join(userData, 'thumbnails', `${key(path.join(old, 'run1/clip.mp4'), 4.5)}.jpg`), 'jpg')
    write(path.join(userData, 'thumbnails', `${key(path.join(old, 'run1/clip.mp4'), 'middle')}.jpg`), 'jpg')

    const logs = []
    const result = api.migrateLibraryFolder({ home, userData, log: (e, d) => logs.push([e, d]) })
    assert.equal(result.status, 'moved')
    assert.equal(fs.existsSync(old), false)
    assert.equal(fs.statSync(path.join(next, 'run1/clip.mp4')).ino, before, 'renamed, not copied')
    assert.equal(readJson(path.join(userData, 'settings.json')).outputDirectory, next)
    assert.deepEqual(readJson(path.join(userData, 'settings.json')).openrouterApiKey, { scheme: 'safeStorage', value: 'abc' })
    assert.equal(readJson(path.join(next, 'run1/job_output.json')).clips[0].s3_url, `file://${next}/run1/clip.mp4`)
    assert.equal(readJson(path.join(next, 'Soundtracks/song (0m00s).m4a.json')).trimmedFrom, `${next}/Soundtracks/song.m4a`)
    assert.equal(readJson(path.join(userData, 'stills-session/session.json')).photo.path, `${next}/Stills/2026-12-04/a.jpg`)
    assert.equal(readJson(path.join(userData, 'stills-session/session.json')).other, '/elsewhere/a.jpg')
    assert.equal(readJson(path.join(userData, 'trending-sounds/saved.json'))[0].previewPath, `${next}/Soundtracks/song (0m00s).m4a`)
    const plan = readJson(path.join(userData, 'montage/session/plan.json'))
    assert.deepEqual(plan.sources, [`${next}/run1/clip.mp4`])
    assert.equal(plan.encoded, `local-file://media/${encodeURIComponent(`${next}/run1/clip.mp4`)}`)
    assert.equal(readJson(path.join(userData, 'Local Storage/leveldb/x.json')).p, `${old}/run1/clip.mp4`, 'Chromium data untouched')
    // Backups hold the originals.
    assert.ok(result.backupDir)
    assert.equal(readJson(path.join(result.backupDir, 'Library/run1/job_output.json')).clips[0].s3_url, `file://${old}/run1/clip.mp4`)
    assert.equal(readJson(path.join(result.backupDir, 'userData/settings.json')).outputDirectory, old)
    // Thumbnails.
    assert.equal(result.thumbnailsRekeyed, 2)
    assert.ok(fs.existsSync(path.join(userData, 'thumbnails', `${key(path.join(next, 'run1/clip.mp4'), 4.5)}.jpg`)))
    assert.ok(fs.existsSync(path.join(userData, 'thumbnails', `${key(path.join(next, 'run1/clip.mp4'), 'middle')}.jpg`)))
    // Marker + one log line; a second run does nothing.
    assert.equal(readJson(path.join(userData, 'migrations/library-folder-pulse.json')).status, 'moved')
    assert.equal(logs.length, 1)
    assert.equal(logs[0][1].status, 'moved')
    write(path.join(old, 'late.txt'), 'x')
    assert.equal(api.migrateLibraryFolder({ home, userData }).status, 'already-done')
    assert.ok(fs.existsSync(path.join(old, 'late.txt')))
    // The settings store reads the moved folder.
    assert.equal(api.settings.loadSettings().outputDirectory.endsWith(`${path.sep}Pulse`), true)
  } finally { cleanup() }
})

test('both folders exist: merge without overwriting, report conflicts, keep their paths', () => {
  const { dir, cleanup } = tempDir()
  try {
    const api = load(dir)
    const { home, userData, old, next } = fixture(dir)
    write(path.join(next, 'Soundtracks/song (0m00s).m4a'), 'PULSE COPY')
    write(path.join(next, 'mine.txt'), 'already here')
    write(path.join(old, '.DS_Store'), 'x'); write(path.join(next, '.DS_Store'), 'y')
    const result = api.migrateLibraryFolder({ home, userData })
    assert.equal(result.status, 'merged')
    assert.deepEqual(result.conflicts, ['Soundtracks/song (0m00s).m4a'])
    assert.equal(fs.readFileSync(path.join(next, 'Soundtracks/song (0m00s).m4a'), 'utf8'), 'PULSE COPY', 'never overwritten')
    assert.equal(fs.readFileSync(path.join(old, 'Soundtracks/song (0m00s).m4a'), 'utf8'), 'audio', 'conflict left in place')
    assert.ok(fs.existsSync(path.join(next, 'Soundtracks/song (0m00s).m4a.json')), 'non-conflicting sibling moved')
    assert.ok(fs.existsSync(path.join(next, 'run1/clip.mp4')))
    assert.ok(fs.existsSync(path.join(next, 'mine.txt')))
    assert.match(fs.readFileSync(path.join(old, 'Why these files are still here.txt'), 'utf8'), /Soundtracks\/song \(0m00s\)\.m4a/)
    // Paths to the kept file still point at the old folder; the rest moved.
    assert.equal(readJson(path.join(userData, 'trending-sounds/saved.json'))[0].previewPath, `${old}/Soundtracks/song (0m00s).m4a`)
    assert.equal(readJson(path.join(next, 'run1/job_output.json')).clips[0].s3_url, `file://${next}/run1/clip.mp4`)
    assert.equal(readJson(path.join(userData, 'settings.json')).outputDirectory, next)
    assert.deepEqual(readJson(path.join(userData, 'migrations/library-folder-pulse.json')).conflicts, ['Soundtracks/song (0m00s).m4a'])
  } finally { cleanup() }
})

test('both folders exist with no clashes: the old folder is removed', () => {
  const { dir, cleanup } = tempDir()
  try {
    const api = load(dir)
    const { home, userData, old, next } = fixture(dir)
    write(path.join(next, 'Stills/2026-12-01/b.jpg'), 'b')
    const result = api.migrateLibraryFolder({ home, userData })
    assert.equal(result.status, 'merged')
    assert.deepEqual(result.conflicts, [])
    assert.equal(fs.existsSync(old), false)
    assert.ok(fs.existsSync(path.join(next, 'Stills/2026-12-01/b.jpg')))
    assert.ok(fs.existsSync(path.join(next, 'Montage/2026-12-04/out.mp4')))
  } finally { cleanup() }
})

test('a custom Library folder is left alone', () => {
  const { dir, cleanup } = tempDir()
  try {
    const api = load(dir)
    const custom = path.join(dir, 'Videos/MyLibrary')
    const { home, userData, old, next } = fixture(dir, { outputDirectory: custom })
    const session = fs.readFileSync(path.join(userData, 'stills-session/session.json'), 'utf8')
    const result = api.migrateLibraryFolder({ home, userData })
    assert.equal(result.status, 'custom-folder')
    assert.ok(fs.existsSync(path.join(old, 'run1/clip.mp4')))
    assert.equal(fs.existsSync(next), false)
    assert.equal(readJson(path.join(userData, 'settings.json')).outputDirectory, custom)
    assert.equal(fs.readFileSync(path.join(userData, 'stills-session/session.json'), 'utf8'), session)
    assert.equal(result.rewritten.length, 0)
    assert.equal(readJson(path.join(userData, 'migrations/library-folder-pulse.json')).status, 'custom-folder')
  } finally { cleanup() }
})

test('no settings file yet: the folder still moves; no old folder: settings follow the new default', () => {
  const { dir, cleanup } = tempDir()
  try {
    const api = load(dir)
    const { home, userData, old, next } = fixture(dir)
    fs.unlinkSync(path.join(userData, 'settings.json'))
    assert.equal(api.migrateLibraryFolder({ home, userData }).status, 'moved')
    assert.ok(fs.existsSync(path.join(next, 'run1/job_output.json')))
    assert.equal(fs.existsSync(old), false)
  } finally { cleanup() }
  const second = tempDir()
  try {
    const api = load(second.dir)
    const { home, userData, old, next } = fixture(second.dir)
    fs.rmSync(old, { recursive: true })
    assert.equal(api.migrateLibraryFolder({ home, userData }).status, 'nothing-to-move')
    assert.equal(readJson(path.join(userData, 'settings.json')).outputDirectory, next)
  } finally { second.cleanup() }
})
