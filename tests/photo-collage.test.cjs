'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const path = require('node:path')
const { buildSync } = require('esbuild')

const code = buildSync({
  stdin: { contents: "export * from './src/renderer/lib/photo/collage/templates'; export * from './src/renderer/lib/photo/collage/layout'", resolveDir: path.resolve(__dirname, '..'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'exports', 'require', code)(mod, mod.exports, require)
const { COLLAGE_TEMPLATES, SLIDE_SIZE, coverCrop, canvasSize, panelTimecode, frameNumber } = mod.exports

const EPS = 1e-6
const inside = (r, slides) => r.x >= -EPS && r.y >= -EPS && r.x + r.w <= slides + EPS && r.y + r.h <= 1 + EPS

test('every template is well formed: unique ids, cells inside the canvas, photo slots used', () => {
  const ids = new Set()
  for (const t of COLLAGE_TEMPLATES) {
    assert.ok(!ids.has(t.id), `duplicate ${t.id}`); ids.add(t.id)
    assert.ok(t.name && t.description, t.id)
    assert.ok(SLIDE_SIZE[t.format], t.id)
    assert.ok(t.slides >= 1 && t.slides <= 20, `${t.id}: Instagram carousels take at most 20 slides`)
    for (const c of t.cells) {
      assert.ok(inside(c, t.slides), `${t.id}: cell outside canvas ${JSON.stringify(c)}`)
      assert.ok(c.w > 0.05 && c.h > 0.03, `${t.id}: cell too small`)
      assert.ok(Number.isInteger(c.photo) && c.photo >= 0 && c.photo < t.photos, `${t.id}: bad photo index`)
    }
    const used = new Set(t.cells.map((c) => c.photo))
    assert.equal(used.size, t.photos, `${t.id}: every photo slot is shown`)
    for (const x of t.texts) assert.ok(x.x >= 0 && x.x <= t.slides && x.y > 0 && x.y < 1 && x.size > 0.005, `${t.id}: text ${x.key}`)
    for (const d of t.decor ?? []) assert.ok(inside(d, t.slides), `${t.id}: decor outside canvas`)
  }
})

test('cells on one slide do not overlap, and seamless carousels really cross slide edges', () => {
  for (const t of COLLAGE_TEMPLATES) {
    for (let i = 0; i < t.cells.length; i++) for (let j = i + 1; j < t.cells.length; j++) {
      const a = t.cells[i], b = t.cells[j]
      const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > EPS && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > EPS
      assert.ok(!overlap, `${t.id}: cells ${i} and ${j} overlap`)
    }
  }
  for (const t of COLLAGE_TEMPLATES.filter((x) => x.slides > 1)) {
    const crossing = t.cells.filter((c) => Math.floor(c.x + EPS) !== Math.floor(c.x + c.w - EPS))
    assert.ok(crossing.length > 0, `${t.id}: a carousel template should connect its slides`)
  }
})

test('the catalogue covers single posts, carousels and stories', () => {
  const formats = new Set(COLLAGE_TEMPLATES.map((t) => `${t.format}:${t.slides > 1 ? 'carousel' : 'single'}`))
  for (const f of ['post:single', 'post:carousel', 'story:single', 'square:single']) assert.ok(formats.has(f), f)
  assert.ok(COLLAGE_TEMPLATES.length >= 10)
})

test('cover crop fills the cell, keeps the focus in frame and stays inside the image', () => {
  const c = coverCrop(4000, 3000, 239, 100)
  assert.ok(Math.abs(c.sw / c.sh - 2.39) < 1e-9)
  assert.equal(c.sw, 4000)
  assert.ok(Math.abs(c.sy - (3000 - c.sh) / 2) < 1e-9)
  const top = coverCrop(4000, 3000, 239, 100, { x: 0.5, y: 0.1 })
  assert.equal(top.sy, 0)
  const tall = coverCrop(4000, 3000, 9, 16, { x: 0.9, y: 0.5 })
  assert.ok(Math.abs(tall.sw / tall.sh - 9 / 16) < 1e-9 && tall.sh === 3000)
  assert.ok(tall.sx + tall.sw <= 4000 + 1e-9 && tall.sx > 2000)
  const fx = tall.sx + tall.sw / 2
  assert.ok(Math.abs(fx - 3600) < tall.sw / 2, 'focus point stays inside the crop')
})

test('canvas sizes keep every slide the same Instagram size', () => {
  const pano = COLLAGE_TEMPLATES.find((t) => t.id === 'panorama')
  assert.deepEqual(canvasSize(pano), { width: 4320, height: 1800, slideWidth: 1440 })
  const story = COLLAGE_TEMPLATES.find((t) => t.format === 'story')
  assert.equal(canvasSize(story).height / canvasSize(story).slideWidth, 16 / 9)
})

test('film marks read like film', () => {
  assert.equal(panelTimecode(0), '01:00:00:00')
  assert.match(panelTimecode(3), /^01:00:\d{2}:\d{2}$/)
  assert.equal(frameNumber(0), '12  ▸  12A')
})
