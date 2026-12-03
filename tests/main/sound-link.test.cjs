'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { loadMain, tempDir, fakeElectron, ROOT } = require('../zernio/support/load-main.cjs')
const FFMPEG = fs.existsSync(path.join(ROOT, 'engine-bin/ffmpeg')) ? path.join(ROOT, 'engine-bin/ffmpeg') : 'ffmpeg'

const shared = loadMain("export * from './src/shared/sound-link'")

test('accepts YouTube watch, youtu.be, Shorts and music links, canonicalised', () => {
  const id = 'dQw4w9WgXcQ'
  for (const url of [`https://www.youtube.com/watch?v=${id}&t=10s`, `https://youtu.be/${id}?si=abc`, `youtube.com/shorts/${id}`,
    `https://m.youtube.com/watch?v=${id}`, `http://www.youtube.com/embed/${id}`]) {
    assert.deepEqual(shared.parseSoundLink(url), { platform: 'youtube', url: `https://www.youtube.com/watch?v=${id}`, id }, url)
  }
  assert.equal(shared.parseSoundLink(`https://music.youtube.com/watch?v=${id}&list=RD`).url, `https://music.youtube.com/watch?v=${id}`)
})

test('accepts TikTok video pages and vm/vt short links', () => {
  assert.deepEqual(shared.parseSoundLink('https://www.tiktok.com/@nocopyrightsounds/video/7426703369596587296?is_from_webapp=1'),
    { platform: 'tiktok', url: 'https://www.tiktok.com/@nocopyrightsounds/video/7426703369596587296', id: '7426703369596587296' })
  assert.deepEqual(shared.parseSoundLink('https://vm.tiktok.com/ZMhvqjXkd/'), { platform: 'tiktok', url: 'https://vm.tiktok.com/ZMhvqjXkd/', id: null })
  assert.equal(shared.parseSoundLink('vt.tiktok.com/ZSabc123').url, 'https://vt.tiktok.com/ZSabc123/')
  assert.equal(shared.parseSoundLink('https://m.tiktok.com/v/7426703369596587296.html').id, '7426703369596587296')
})

test('rejects other hosts, look-alikes, credentials, ports, schemes and non-video pages', () => {
  for (const url of ['https://evil.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'https://notyoutube.com/watch?v=dQw4w9WgXcQ', 'https://user:pw@www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ', 'file:///etc/passwd', 'javascript:alert(1)',
    'https://www.youtube.com/playlist?list=PL123', 'https://www.youtube.com/@channel', 'https://www.youtube.com/watch?v=short',
    'https://www.tiktok.com/@user', 'https://www.tiktok.com/music/abc-123', 'https://vm.tiktok.com/', 'https://127.0.0.1/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ --exec rm', '', null, 42, 'x'.repeat(3000)]) {
    assert.equal(shared.parseSoundLink(url), null, String(url).slice(0, 60))
  }
})

test('finds a link inside share-sheet text', () => {
  assert.equal(shared.findSoundLink('Check this sound! https://vm.tiktok.com/ZMhvqjXkd/ 🔥').platform, 'tiktok')
  assert.equal(shared.findSoundLink('(https://youtu.be/dQw4w9WgXcQ).').id, 'dQw4w9WgXcQ')
  assert.equal(shared.findSoundLink('no link here'), null)
})

function load(dir) {
  return loadMain("export * from './src/main/sound-link'; export * from './src/main/ytdlp-binary'", { electron: fakeElectron(dir).electron })
}

test('yt-dlp arguments are arrays with no cookies, config or playlists, and the URL after --', () => {
  const { dir, cleanup } = tempDir()
  try {
    const api = load(dir)
    const link = shared.parseSoundLink('https://youtu.be/dQw4w9WgXcQ')
    for (const args of [api.previewArgs(link), api.downloadArgs(link, '/tmp/x')]) {
      for (const flag of ['--ignore-config', '--no-cookies', '--no-cache-dir', '--no-playlist']) assert.ok(args.includes(flag), flag)
      assert.ok(!args.some((a) => /cookies-from-browser|^--exec|^--cookies$/.test(a)))
      assert.equal(args[args.length - 2], '--')
      assert.equal(args[args.length - 1], link.url)
    }
    assert.equal(api.previewArgs(link)[api.previewArgs(link).indexOf('--use-extractors') + 1], 'youtube')
    assert.equal(api.previewArgs(shared.parseSoundLink('https://vm.tiktok.com/ZMhvqjXkd/'))[6], 'tiktok,vm.tiktok')
  } finally { cleanup() }
})

test('yt-dlp failures map to clear error codes', () => {
  const { dir, cleanup } = tempDir()
  try {
    const api = load(dir)
    const cases = {
      'ERROR: [youtube] abc: Private video. Sign in if you\'ve been granted access': 'private',
      'ERROR: [youtube] abc: The uploader has not made this video available in your country': 'region',
      'ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate': 'login',
      'ERROR: [youtube] abc: Sign in to confirm you\'re not a bot': 'rate_limited',
      'ERROR: [TikTok] 123: HTTP Error 429: Too Many Requests': 'rate_limited',
      'ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader': 'unavailable',
      'ERROR: [TikTok] 123: Unable to download webpage: <urlopen error [Errno 8] nodename nor servname> (caused by getaddrinfo)': 'network',
      'something odd': 'failed'
    }
    for (const [stderr, code] of Object.entries(cases)) assert.equal(api.classifyYtDlpError(stderr), code, stderr)
  } finally { cleanup() }
})

test('checksum list parsing and platform assets', () => {
  const { dir, cleanup } = tempDir()
  try {
    const api = load(dir)
    const sums = `${'a'.repeat(64)}  yt-dlp\n${'b'.repeat(64)}  yt-dlp_macos.zip\n${'c'.repeat(64)}  yt-dlp_macos\n`
    assert.equal(api.checksumFor(sums, 'yt-dlp_macos.zip'), 'b'.repeat(64))
    assert.equal(api.checksumFor(sums, 'yt-dlp_macos'), 'c'.repeat(64))
    assert.equal(api.checksumFor(sums, 'yt-dlp.exe'), null)
    assert.equal(api.ytDlpAssetName('darwin', 'arm64'), 'yt-dlp_macos.zip')
    assert.equal(api.ytDlpAssetName('win32', 'x64'), 'yt-dlp.exe')
    assert.equal(api.ytDlpAssetName('linux', 'arm64'), 'yt-dlp_linux_aarch64')
    assert.equal(api.ytDlpAssetName('freebsd', 'x64'), null)
  } finally { cleanup() }
})

/**
 * Install a fake yt-dlp as if it had been downloaded and verified, so the
 * wrapper runs without the network. Its behaviour comes from FAKE_MODE.
 */
function installFake(dir, mode, fixture) {
  const tools = path.join(dir, 'userData', 'tools')
  const entry = process.platform === 'darwin' ? path.join(tools, 'yt-dlp-2026.01.01', 'yt-dlp_macos') : path.join(tools, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
  fs.mkdirSync(path.dirname(entry), { recursive: true })
  const script = `#!${process.execPath}
const fs = require('fs'), path = require('path')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls.log'))}, JSON.stringify(args) + '\\n')
const mode = ${JSON.stringify(mode)}
if (args.includes('--skip-download')) {
  if (mode === 'private') { process.stderr.write("ERROR: [youtube] abc: Private video. Sign in if you've been granted access\\n"); process.exit(1) }
  process.stdout.write(JSON.stringify({ id: 'dQw4w9WgXcQ', title: process.env.FAKE_TITLE || 'Test Song', channel: 'Test Channel', duration: 3, thumbnail: 'https://evil.example/x.jpg', is_live: false, webpage_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }) + '\\n')
  process.exit(0)
}
const out = path.join(args[args.indexOf('--paths') + 1], 'source.m4a')
if (mode === 'slow') { setTimeout(() => {}, 60000); process.stdout.write('PULSE 10 100 NA\\n'); return }
for (const n of [25, 50, 100]) process.stdout.write('PULSE ' + n + ' 100 NA\\n')
fs.copyFileSync(${JSON.stringify(fixture)}, out)
process.stdout.write('FILE ' + out + '\\n')
`
  fs.writeFileSync(entry, script, { mode: 0o755 })
  const hash = crypto.createHash('sha256').update(fs.readFileSync(entry)).digest('hex')
  fs.writeFileSync(path.join(tools, 'yt-dlp.json'), JSON.stringify({ version: '2026.01.01', sha256: hash, entrySha256: hash, checkedAt: new Date().toISOString() }))
  return entry
}

function fixtureAudio(dir) {
  const file = path.join(dir, 'fixture.m4a')
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'aac', file])
  return file
}

function tempEntries() {
  return fs.readdirSync(require('node:os').tmpdir()).filter((n) => n.startsWith('pulse-sound-'))
}

test('import writes an m4a with metadata into Soundtracks, reports progress and cleans its temp folder', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = tempDir()
  try {
    installFake(dir, 'ok', fixtureAudio(dir))
    const api = load(dir)
    const before = tempEntries()
    const preview = await api.previewSoundLink('https://youtu.be/dQw4w9WgXcQ')
    assert.equal(preview.title, 'Test Song')
    assert.equal(preview.thumbnail, null, 'thumbnails only come from known CDNs')
    const progress = []
    const track = await api.importSoundLink('https://youtu.be/dQw4w9WgXcQ', 'imp1', (p) => progress.push(p))
    assert.equal(path.dirname(track.path), path.join(dir, 'home', 'BridgeClip', 'Soundtracks'))
    assert.equal(path.basename(track.path), 'Test Song.m4a')
    assert.ok(track.durationSeconds > 2.5 && track.durationSeconds < 3.5)
    const sidecar = JSON.parse(fs.readFileSync(track.path + '.json', 'utf8'))
    assert.equal(sidecar.sourceUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    const tags = execFileSync(FFMPEG.replace(/ffmpeg$/, 'ffprobe'), ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', track.path]).toString()
    assert.match(tags, /Test Song/)
    assert.match(tags, /Source: https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ/)
    assert.ok(progress.some((p) => p.phase === 'download' && p.percent === 50))
    assert.equal(progress.at(-1).phase, 'done')
    assert.deepEqual(tempEntries().filter((n) => !before.includes(n)), [])
    const recent = await api.listRecentSounds()
    assert.deepEqual(recent.map((r) => r.title), ['Test Song'])
    // A second import of the same title never overwrites the first.
    const again = await api.importSoundLink('https://youtu.be/dQw4w9WgXcQ', 'imp2', () => {})
    assert.equal(path.basename(again.path), 'Test Song 2.m4a')
    // Trim keeps the original and records the range.
    const trimmed = await api.trimSound(track.path, 500, 2000)
    assert.deepEqual(trimmed.trim, [500, 2000])
    assert.equal(path.dirname(trimmed.path), path.dirname(track.path), 'trim keeps the library spelling of the path')
    assert.deepEqual((await api.listRecentSounds()).map((r) => r.path).filter((p) => p === trimmed.path), [trimmed.path])
    assert.ok(Math.abs(trimmed.durationSeconds - 1.5) < 0.1)
    assert.ok(fs.existsSync(track.path))
    assert.match(path.basename(trimmed.path), /^Test Song \(0m00s-0m02s\)\.m4a$/)
    await assert.rejects(api.trimSound(path.join(dir, 'fixture.m4a'), 0, 2000), /Soundtracks folder/)
    await assert.rejects(api.trimSound(track.path, 0, 500), /at least one second/)
  } finally { cleanup() }
})

test('import rejects bad links before running anything and maps tool errors', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = tempDir()
  try {
    installFake(dir, 'private', fixtureAudio(dir))
    const api = load(dir)
    await assert.rejects(api.importSoundLink('https://evil.com/watch?v=dQw4w9WgXcQ', 'a', () => {}), (e) => e.code === 'invalid_link')
    assert.equal(fs.existsSync(path.join(dir, 'calls.log')), false)
    await assert.rejects(api.importSoundLink('https://youtu.be/dQw4w9WgXcQ', 'b', () => {}), (e) => e.code === 'private')
  } finally { cleanup() }
})

test('cancel stops the download and removes its temp folder', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = tempDir()
  try {
    installFake(dir, 'slow', fixtureAudio(dir))
    const api = load(dir)
    const before = tempEntries()
    const running = api.importSoundLink('https://youtu.be/dQw4w9WgXcQ', 'slow1', (p) => {
      if (p.phase === 'download' && p.percent === 10) api.cancelSoundImport('slow1')
    })
    await assert.rejects(api.importSoundLink('https://youtu.be/dQw4w9WgXcQ', 'other', () => {}), (e) => e.code === 'busy')
    await assert.rejects(running, (e) => e.code === 'cancelled')
    assert.deepEqual(tempEntries().filter((n) => !before.includes(n)), [])
    assert.equal(fs.existsSync(path.join(dir, 'home', 'BridgeClip', 'Soundtracks', 'Test Song.m4a')), false)
  } finally { cleanup() }
})

test('a yt-dlp file that no longer matches its recorded hash is not run', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = tempDir()
  try {
    const entry = installFake(dir, 'ok', fixtureAudio(dir))
    fs.appendFileSync(entry, '\n// tampered\n')
    const api = load(dir)
    // ensureYtDlp tries to reinstall; with the network blocked that fails rather than running the tampered file.
    const realFetch = global.fetch
    global.fetch = async () => { throw new Error('offline') }
    try {
      await assert.rejects(api.previewSoundLink('https://youtu.be/dQw4w9WgXcQ'), (e) => e.code === 'network')
    } finally { global.fetch = realFetch }
    assert.equal(fs.existsSync(path.join(dir, 'calls.log')), false)
  } finally { cleanup() }
})
