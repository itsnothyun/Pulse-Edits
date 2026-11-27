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
const { COLLAGE_TEMPLATES, SLIDE_SIZE, coverCrop, canvasSize, panelTimecode, frameNumber, defaultCellAdjust, clampCellAdjust, panCellAdjust, fitZoom } = mod.exports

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

test('simple templates tile their slide edge to edge: no gaps, no overlaps', () => {
  const simple = COLLAGE_TEMPLATES.filter((t) => t.simple)
  assert.deepEqual(simple.map((t) => t.id), ['stack-2', 'stack-3', 'stack-4', 'side-by-side', 'columns-3', 'grid-4', 'one-plus-two', 'grid-6', 'story-stack-3'])
  for (const t of simple) {
    assert.equal(t.slides, 1)
    assert.equal(t.texts.length, 0)
    const area = t.cells.reduce((sum, c) => sum + c.w * c.h, 0)
    assert.ok(Math.abs(area - 1) < 1e-9, `${t.id} covers ${area}`)
    for (let i = 0; i < t.cells.length; i++) for (let j = i + 1; j < t.cells.length; j++) {
      const a = t.cells[i], b = t.cells[j]
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      assert.ok(ox <= EPS || oy <= EPS, `${t.id}: cells ${i} and ${j} overlap`)
    }
  }
  // Stacks are full-width rows of equal height.
  const stack3 = COLLAGE_TEMPLATES.find((t) => t.id === 'stack-3')
  assert.deepEqual(stack3.cells.map((c) => [c.x, c.w, +(c.h).toFixed(4)]), [[0, 1, 0.3333], [0, 1, 0.3333], [0, 1, 0.3333]])
})

test('framing: the default is the cover crop, and zoom ≥ 1 never shows an empty edge', () => {
  const a = defaultCellAdjust(4000, 3000, 1440, 600, { x: 0.2, y: 0.5 })
  const c = coverCrop(4000, 3000, 1440, 600, { x: 0.2, y: 0.5 })
  assert.ok(Math.abs(a.cx - (c.sx + c.sw / 2) / 4000) < 1e-9 && Math.abs(a.cy - (c.sy + c.sh / 2) / 3000) < 1e-9)
  assert.equal(a.zoom, 1)
  // Dragging far past the edge stops where the photo still covers the cell.
  const far = clampCellAdjust({ ...a, cx: 5, cy: -5 }, 4000, 3000, 1440, 600)
  const scale = Math.max(1440 / 4000, 600 / 3000)
  assert.ok(Math.abs((far.cx * 4000 + 720 / scale) - 4000) < 1e-6, 'right edge flush')
  assert.ok(Math.abs(far.cy * 3000 - 300 / scale) < 1e-6, 'top edge flush')
  // Zoomed out, the photo may float inside the cell; the zoom is bounded.
  const out = clampCellAdjust({ ...a, zoom: 0.01, cx: 0.9 }, 4000, 3000, 1440, 600)
  assert.equal(out.zoom, 0.1)
  assert.equal(out.cx, 0.9)
  assert.equal(clampCellAdjust({ ...a, zoom: 99 }, 4000, 3000, 1440, 600).zoom, 4)
  assert.equal(clampCellAdjust({ ...a, rotate: 270 }, 4000, 3000, 1440, 600).rotate, -90)
})

test('framing: a drag moves the photo with the pointer at any rotation or flip', () => {
  const base = { cx: 0.5, cy: 0.5, zoom: 2, rotate: 0, flip: false }
  const scale = Math.max(800 / 1000, 800 / 1000) * 2
  // Drag right by 80 px: the photo moves right, so the centre point moves left in the photo.
  const moved = panCellAdjust(base, 80, 0, 1000, 1000, 800, 800)
  assert.ok(Math.abs(moved.cx - (0.5 - 80 / scale / 1000)) < 1e-9 && moved.cy === 0.5)
  // Rotated 90° clockwise, a rightward drag moves along the photo's own y axis.
  const turned = panCellAdjust({ ...base, rotate: 90 }, 80, 0, 1000, 1000, 800, 800)
  assert.ok(Math.abs(turned.cx - 0.5) < 1e-9 && Math.abs(turned.cy - (0.5 + 80 / scale / 1000)) < 1e-9)
  // Flipped, a rightward drag moves the photo's x the other way.
  const flipped = panCellAdjust({ ...base, flip: true }, 80, 0, 1000, 1000, 800, 800)
  assert.ok(Math.abs(flipped.cx - (0.5 + 80 / scale / 1000)) < 1e-9)
})

test('framing: Fit shows the whole photo inside the cell', () => {
  // A 3:2 landscape photo in a tall cell: contain is width-limited.
  const z = fitZoom(3000, 2000, 400, 800)
  const cover = Math.max(400 / 3000, 800 / 2000)
  assert.ok(Math.abs(3000 * cover * z - 400) < 1e-6)
  // Rotated 90°, the photo stands up and fits by height.
  const zr = fitZoom(3000, 2000, 400, 800, 90)
  assert.ok(Math.abs(Math.max(2000 * cover * zr / 400, 3000 * cover * zr / 800) - 1) < 1e-6)
})
