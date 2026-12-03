'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { loadMain, tempDir, fakeElectron, ROOT } = require('../zernio/support/load-main.cjs')

const FIXTURES = path.join(ROOT, 'tests/fixtures/trending')
const rankList = () => JSON.parse(fs.readFileSync(path.join(FIXTURES, 'creative-center-rank-list.json'), 'utf8'))
const deprecated = () => JSON.parse(fs.readFileSync(path.join(FIXTURES, 'creative-center-deprecated.json'), 'utf8'))

function load(dir) {
  const electron = fakeElectron(dir).electron ?? fakeElectron(dir)
  return loadMain(`
    export * from './src/main/trending/creative-center'
    export * from './src/main/trending/keyed-source'
    export * from './src/main/trending/service'
    export { TrendingError } from './src/main/trending/adapter'
    export * from './src/shared/trending-sounds'
  `, { electron })
}

test('Creative Center fixture: rows validated, sanitised, de-duplicated and ranked', (t) => {
  const tmp = tempDir('pulse-trending-'); t.after(tmp.cleanup)
  const m = load(tmp.dir)
  const rows = m.parseCreativeCenterChart(rankList())
  assert.deepEqual(rows.map((r) => r.id), ['cc:7400000000000000001', 'cc:7400000000000000002', 'cc:7400000000000000003', 'cc:7400000000000000006'])

  const [a, b, c, d] = rows
  assert.equal(a.title, 'Midnight Signal')
  assert.equal(a.artist, 'Pulse Fixture Band')
  assert.equal(a.durationSeconds, 60)
  assert.equal(a.rank, 1)
  assert.equal(a.rankDelta, 3)
  assert.equal(a.isNew, false)
  assert.equal(a.coverUrl, 'https://p16-sg.tiktokcdn.com/aweme/100x100/tos-alisg-v-2774/fixture1.jpeg')
  assert.equal(a.pageUrl, 'https://www.tiktok.com/music/Midnight-Signal-7400000000000000001')
  assert.equal(a.useUrl, 'https://www.tiktok.com/@_/video/7426703369596587296', 'related video becomes the Use link')
  assert.equal(a.previewUrl, 'https://sf16-ies-music-sg.tiktokcdn.com/obj/tiktok-obj/fixture1.mp3')

  assert.equal(b.title, 'Slow Tide', 'whitespace and control characters collapsed')
  assert.equal(b.artist, 'Ana Reyes', 'bidi overrides removed')
  assert.equal(b.durationSeconds, 45, 'numeric strings accepted')
  assert.equal(b.rankDelta, -1)
  assert.equal(b.previewUrl, null, 'http preview refused')

  assert.equal(c.isNew, true)
  assert.equal(c.rankDelta, null)
  assert.equal(c.coverUrl, null, 'cover from an unknown host refused')
  assert.equal(c.pageUrl, null, 'javascript: link refused')
  assert.equal(c.useUrl, null, 'non-numeric video id refused')

  assert.equal(Array.from(d.title).length, 120, 'title capped')
  assert.equal(d.durationSeconds, null, 'absurd duration dropped')
  assert.equal(d.coverUrl, null, 'cover with a port refused')
})

test('Creative Center: deprecated answer is "retired"; other shapes are refused', (t) => {
  const tmp = tempDir('pulse-trending-'); t.after(tmp.cleanup)
  const m = load(tmp.dir)
  assert.throws(() => m.parseCreativeCenterChart(deprecated()), (e) => e.code === 'retired')
  assert.throws(() => m.parseCreativeCenterChart({ code: 40101, msg: 'no permission' }), (e) => e.code === 'failed')
  for (const body of [null, 'x', 42, { code: 0, data: { sound_list: 'nope' } }, { code: 500, msg: 'err' }]) {
    assert.throws(() => m.parseCreativeCenterChart(body), (e) => ['invalid_response', 'retired'].includes(e.code), JSON.stringify(body))
  }
  // Ids past 2^53 lose digits as JSON numbers: such a related video is ignored rather than guessed.
  const body = rankList()
  body.data.sound_list[0].related_items = [{ item_id: 2 ** 62 }]
  assert.equal(m.parseCreativeCenterChart(body)[0].useUrl, null)
  assert.match(m.rankListUrl({ country: 'PH', period: 7 }), /^https:\/\/ads\.tiktok\.com\/creative_radar_api\/v1\/popular_trend\/sound\/rank_list\?period=7&page=1&limit=50&rank_type=popular&new_on_board=false&commercial_music=false&country_code=PH$/)
})

test('keyed source: documented shape parsed with the same rules; endpoint must be https', (t) => {
  const tmp = tempDir('pulse-trending-'); t.after(tmp.cleanup)
  const m = load(tmp.dir)
  const rows = m.parseKeyedChart({ sounds: [
    { id: 'abc-1', title: 'Paid One', artist: 'X', durationSeconds: 31.6, coverUrl: 'https://cdn.example.com/c.jpg', rank: 2, rankDelta: 4, useUrl: 'https://www.tiktok.com/@a/video/7426703369596587296', previewUrl: 'https://cdn.example.com/p.mp3' },
    { id: 'abc-0', title: 'Paid Zero', rank: 1, isNew: true, rankDelta: 9, useUrl: 'https://evil.example.com/v', previewUrl: 'http://cdn.example.com/p.mp3' },
    { id: '../bad', title: 'Bad id' }
  ] })
  assert.deepEqual(rows.map((r) => r.id), ['keyed:abc-0', 'keyed:abc-1'])
  assert.equal(rows[0].rankDelta, null)
  assert.equal(rows[0].useUrl, null)
  assert.equal(rows[0].previewUrl, null)
  assert.equal(rows[1].durationSeconds, 32)
  assert.throws(() => m.parseKeyedChart({ items: [] }), (e) => e.code === 'invalid_response')
  assert.equal(m.cleanEndpoint('http://api.example.com/x'), null)
  assert.equal(m.cleanEndpoint('https://u:p@api.example.com/x'), null)
  assert.equal(m.cleanEndpoint('https://api.example.com/trending?region=x'), 'https://api.example.com/trending?region=x')
})

test('keyed source: key stored encrypted, never returned; not configured without endpoint+key', async (t) => {
  const tmp = tempDir('pulse-trending-'); t.after(tmp.cleanup)
  const m = load(tmp.dir)
  assert.deepEqual(m.publicSourceConfig(), { active: 'creative-center', endpoint: '', keyConfigured: false })
  const saved = m.saveSourceConfig({ active: 'keyed', endpoint: 'https://api.example.com/chart', apiKey: 'sk-secret' })
  assert.deepEqual(saved, { active: 'keyed', endpoint: 'https://api.example.com/chart', keyConfigured: true })
  const raw = fs.readFileSync(path.join(tmp.dir, 'userData', 'trending-sounds', 'source.json'), 'utf8')
  assert.ok(!raw.includes('sk-secret'), 'key not stored in plain text')
  assert.equal(m.loadSourceConfig().apiKey, 'sk-secret')
  m.saveSourceConfig({ endpoint: 'https://api.example.com/chart2' })
  assert.equal(m.loadSourceConfig().apiKey, 'sk-secret', 'undefined key keeps the stored one')
  m.saveSourceConfig({ apiKey: '' })
  await assert.rejects(m.keyedAdapter.fetchChart({ country: 'PH', period: 7 }, new AbortController().signal), (e) => e.code === 'not_configured')
  assert.throws(() => m.saveSourceConfig({ endpoint: 'http://insecure.example.com' }), (e) => e.code === 'not_configured')
})

test('service: chart cached a day, last good chart kept on failure, retries rate-limited', async (t) => {
  const tmp = tempDir('pulse-trending-'); t.after(tmp.cleanup)
  const fixture = path.join(tmp.dir, 'chart.json')
  // Fixture mode (test builds only) may name local covers/previews.
  const cover = path.join(tmp.dir, 'cover.png'); fs.writeFileSync(cover, Buffer.from('89504e470d0a1a0a', 'hex'))
  const body = rankList()
  body.data.sound_list[0].cover = `file://${cover}`
  fs.writeFileSync(fixture, JSON.stringify(body))
  process.env.BRIDGECLIP_TRENDING_FIXTURE = fixture
  t.after(() => { delete process.env.BRIDGECLIP_TRENDING_FIXTURE })
  const m = load(tmp.dir)
  const q = { country: 'PH', period: 7 }

  const first = await m.getTrendingChart(q)
  assert.equal(first.status, 'fresh')
  assert.equal(first.chart.sounds.length, 4)
  assert.match(first.chart.sounds[0].cover, /^data:image\/png;base64,/)
  assert.equal(first.chart.sounds[1].cover, null, 'remote cover unreachable in tests: no cover, no failure')
  assert.equal(first.chart.sounds[0].hasPreview, true)
  assert.ok(!('previewUrl' in first.chart.sounds[0]), 'preview URL stays in main')
  assert.equal(first.source.note, 'Data from TikTok Creative Center')

  // Within a day, no second read: the fixture can change without effect.
  fs.writeFileSync(fixture, JSON.stringify(deprecated()))
  const again = await m.getTrendingChart(q)
  assert.equal(again.status, 'fresh')
  assert.equal(again.chart.fetchedAt, first.chart.fetchedAt)

  // A day later the source has retired its chart: the last good chart stays, with a calm status.
  const file = path.join(tmp.dir, 'userData', 'trending-sounds', 'charts', 'creative-center-PH-7.json')
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  stored.fetchedAt = new Date(Date.now() - 25 * 3600e3).toISOString()
  fs.writeFileSync(file, JSON.stringify(stored))
  const retired = await m.getTrendingChart(q)
  assert.equal(retired.status, 'retired')
  assert.equal(retired.chart.sounds.length, 4)
  assert.equal(retired.chart.fetchedAt, stored.fetchedAt)
  assert.ok(retired.retryAfter)

  // An immediate manual retry is refused (rate limit) without contacting the source.
  const soon = await m.getTrendingChart(q, true)
  assert.match(soon.message, /moment ago/)
  assert.equal(soon.status, 'retired')

  // Another country never fetched + broken source: no chart, but a status, never a throw.
  fs.writeFileSync(fixture, '{not json')
  const none = await m.getTrendingChart({ country: 'US', period: 30 })
  assert.equal(none.chart, null)
  assert.equal(none.status, 'error')
  assert.ok(none.message)
  // Invalid query falls back to the default (PH, 7 days).
  assert.equal((await m.getTrendingChart({ country: 'XX', period: 3 })).chart.query.country, 'PH')
})

test('service: Saved add, rename, tags, reorder, remove persist; ids must come from a chart', async (t) => {
  const tmp = tempDir('pulse-trending-'); t.after(tmp.cleanup)
  const fixture = path.join(tmp.dir, 'chart.json')
  fs.writeFileSync(fixture, JSON.stringify(rankList()))
  process.env.BRIDGECLIP_TRENDING_FIXTURE = fixture
  t.after(() => { delete process.env.BRIDGECLIP_TRENDING_FIXTURE })
  let m = load(tmp.dir)
  await m.getTrendingChart({ country: 'PH', period: 7 })

  await assert.rejects(m.saveSound('cc:999999999'), (e) => e.code === 'not_found')
  await assert.rejects(m.saveSound('javascript:x'), (e) => e.code === 'not_found')
  await m.saveSound('cc:7400000000000000001')
  await m.saveSound('cc:7400000000000000002')
  let list = await m.saveSound('cc:7400000000000000003')
  assert.deepEqual(list.map((s) => s.id), ['cc:7400000000000000003', 'cc:7400000000000000002', 'cc:7400000000000000001'], 'newest first')
  assert.ok(!('previewUrl' in list[0]))

  list = await m.updateSaved('cc:7400000000000000001', { name: '  Intro  beat\u0007 ', tags: ['Fast Cuts', 'fast cuts', ' slow ', '<b>', ''] })
  const one = list.find((s) => s.id === 'cc:7400000000000000001')
  assert.equal(one.name, 'Intro beat')
  assert.deepEqual(one.tags, ['fast cuts', 'slow', 'b'])
  list = await m.reorderSaved(['cc:7400000000000000001', 'cc:nope', 'cc:7400000000000000003'])
  assert.deepEqual(list.map((s) => s.id), ['cc:7400000000000000001', 'cc:7400000000000000003', 'cc:7400000000000000002'])
  list = await m.removeSaved('cc:7400000000000000003')
  assert.equal(list.length, 2)

  // A fresh module (= app restart) reads the same list.
  m = load(tmp.dir)
  list = await m.listSaved()
  assert.deepEqual(list.map((s) => [s.id, s.name, s.tags]), [['cc:7400000000000000001', 'Intro beat', ['fast cuts', 'slow', 'b']], ['cc:7400000000000000002', null, []]])
  assert.equal(await m.resolveUseLink('cc:7400000000000000001'), 'https://www.tiktok.com/@_/video/7426703369596587296')
  await assert.rejects(m.resolveUseLink('cc:7400000000000000003'), (e) => e.code === 'not_found')
})

test('shared: tag and name cleaning', (t) => {
  const tmp = tempDir('pulse-trending-'); t.after(tmp.cleanup)
  const m = load(tmp.dir)
  assert.equal(m.cleanTag('  FAST   Cuts '), 'fast cuts')
  assert.equal(m.cleanTag('x'.repeat(60)).length, 24)
  assert.equal(m.cleanTag('{}[]'), null)
  assert.equal(m.cleanName(''), null)
  assert.equal(m.cleanName('a\nb'), 'a b')
  assert.equal(m.isTrendingQuery({ country: 'PH', period: 7 }), true)
  assert.equal(m.isTrendingQuery({ country: 'PH', period: 14 }), false)
})
