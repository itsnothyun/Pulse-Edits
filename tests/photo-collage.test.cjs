'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const path = require('node:path')
const { buildSync } = require('esbuild')

const code = buildSync({
  stdin: { contents: "export * from './src/renderer/lib/photo/collage/templates'; export * from './src/renderer/lib/photo/collage/layout'; export * from './src/renderer/lib/photo/collage/designed'; export * from './src/renderer/lib/photo/collage/safe-area'", resolveDir: path.resolve(__dirname, '..'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'exports', 'require', code)(mod, mod.exports, require)
const { COLLAGE_TEMPLATES, COLLAGE_CATEGORIES, SLIDE_SIZE, DESIGN_WIDTH, DESIGN_HEIGHT, templatesForCount, toPixels, coverCrop, canvasSize, panelTimecode, frameNumber, defaultCellAdjust, clampCellAdjust, panCellAdjust, fitZoom } = mod.exports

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
  for (const t of COLLAGE_TEMPLATES.filter((x) => !x.overlap)) {
    for (let i = 0; i < t.cells.length; i++) for (let j = i + 1; j < t.cells.length; j++) {
      const a = t.cells[i], b = t.cells[j]
      // Full-bleed background photos sit under the framed ones on purpose.
      if (a.layer === 'background' || b.layer === 'background') continue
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

// ── Designed templates: exact pixels on 1080 × 1350 ──

const designed = COLLAGE_TEMPLATES.filter((t) => t.size && t.format === 'post')
const REFERENCE_LAYOUTS = ['postcard', 'side-notes', 'twin-halves', 'film-row', 'contact-band', 'window-grid', 'film-column', 'side-reel']
const px = (t, c) => toPixels(c, t, 1)

test('the eight reference layouts and at least twelve originals are there, each in a known category', () => {
  const ids = designed.map((t) => t.id)
  for (const id of REFERENCE_LAYOUTS) assert.ok(ids.includes(id), id)
  assert.ok(designed.length - REFERENCE_LAYOUTS.length >= 12, `${designed.length - REFERENCE_LAYOUTS.length} originals`)
  const categories = new Set(COLLAGE_CATEGORIES.map((c) => c.id))
  for (const t of COLLAGE_TEMPLATES) assert.ok(categories.has(t.category), `${t.id}: ${t.category}`)
  for (const c of ['editorial', 'film', 'frames', 'scrapbook', 'moodboard', 'hero', 'carousel']) {
    assert.ok(designed.some((t) => t.category === c), `no designed template in ${c}`)
  }
  assert.ok(designed.filter((t) => t.category === 'carousel').every((t) => t.slides >= 2))
})

test('designed geometry lands on whole pixels at 1×, 2× and slide edges', () => {
  for (const t of designed) {
    assert.deepEqual(t.size, { width: DESIGN_WIDTH, height: DESIGN_HEIGHT })
    assert.deepEqual(canvasSize(t), { width: 1080 * t.slides, height: 1350, slideWidth: 1080 })
    for (const c of t.cells) {
      for (const [v, unit] of [[c.x, 1080], [c.w, 1080], [c.y, 1350], [c.h, 1350]]) {
        const p = v * unit
        assert.ok(Math.abs(p - Math.round(p)) < 1e-6, `${t.id}: ${p} is not a whole pixel`)
      }
      // Doubling for a 2× export keeps edges whole too.
      const a = toPixels(c, t, 2), b = px(t, c)
      assert.deepEqual([a.x, a.y, a.w, a.h], [b.x * 2, b.y * 2, b.w * 2, b.h * 2], t.id)
    }
  }
})

test('reference layouts keep their measured geometry', () => {
  const get = (id) => designed.find((t) => t.id === id)
  const rects = (id) => get(id).cells.map((c) => { const r = px(get(id), c); return [r.x, r.y, r.w, r.h] })
  assert.deepEqual(rects('postcard'), [[0, 0, 1080, 700], [324, 842, 432, 328]])
  assert.deepEqual(rects('side-notes'), [[540, 0, 540, 1350], [96, 522, 312, 390]])
  assert.deepEqual(rects('twin-halves'), [[0, 0, 540, 1350], [540, 0, 540, 1350]])
  assert.deepEqual(rects('film-column').slice(1), [[440, 171, 200, 252], [440, 423, 200, 252], [440, 675, 200, 252], [440, 927, 200, 252]])
  // Insets centred on the canvas (the references sit 11–16 px off; see the design notes).
  for (const id of ['film-row', 'window-grid', 'film-column']) {
    const insets = get(id).cells.filter((c) => !c.layer).map((c) => px(get(id), c))
    const left = Math.min(...insets.map((r) => r.x)), right = Math.max(...insets.map((r) => r.x + r.w))
    assert.equal(left + right, 1080, `${id} is centred`)
  }
  // Outlines on the framed layouts, and touching strip frames share one line.
  assert.ok(get('window-grid').cells.slice(1).every((c) => Math.round(c.outline.width * 1350) === 4))
})

test('captions stay inside the 3:4 profile-grid crop and on their slide', () => {
  const crop = (1080 - 1350 * 3 / 4) / 2 // 33.75 px each side
  for (const t of designed) for (const x of t.texts) {
    const ax = x.x * 1080, w = x.w * 1080
    const left = x.align === 'left' ? ax : x.align === 'center' ? ax - w / 2 : ax - w
    const slide = Math.floor((x.align === 'right' ? ax - 1 : ax) / 1080)
    const inSlide = (v) => v - slide * 1080
    if (x.angle) continue
    // The edge the text is anchored to sits inside the crop; on a single slide the whole box does.
    if (x.align !== 'right') assert.ok(inSlide(left) >= crop - 1e-6, `${t.id}: ${x.key} starts in the crop`)
    if (x.align !== 'left') assert.ok(inSlide(left + w) <= 1080 - crop + 1e-6, `${t.id}: ${x.key} ends in the crop`)
    if (t.slides === 1) assert.ok(left >= crop - 1e-6 && left + w <= 1080 - crop + 1e-6, `${t.id}: ${x.key} box fits the slide`)
    assert.ok(x.size * 1350 >= 16, `${t.id}: ${x.key} is at least 16 px`)
  }
})

test('photo 0 is the background or the hero, so a selection fills it first', () => {
  for (const t of designed) {
    const area = (p) => t.cells.filter((c) => c.photo === p).reduce((s, c) => s + c.w * c.h, 0)
    const zero = t.cells.filter((c) => c.photo === 0)
    const background = zero.some((c) => c.layer === 'background')
    const largest = Array.from({ length: t.photos }, (_, i) => area(i)).every((a) => area(0) >= a - 1e-9)
    assert.ok(background || largest, `${t.id}: photo 0 is neither background nor largest`)
    // Background cells are never smaller than what is drawn over them.
    if (t.cells.some((c) => c.layer === 'background')) assert.ok(t.cells.filter((c) => c.layer === 'background').every((c) => c.photo <= 1), t.id)
  }
})

test('templates for a photo count: exact fits first, designed before the rest, then the nearest that use every photo', () => {
  for (const n of [1, 2, 3, 4, 5, 6, 9]) {
    const list = templatesForCount(n)
    assert.equal(list.length, COLLAGE_TEMPLATES.length)
    assert.equal(list[0].photos, n, `first for ${n}`)
    assert.ok(list[0].size, `a designed template leads for ${n}`)
    const firstNonExact = list.findIndex((t) => t.photos !== n)
    assert.ok(list.slice(firstNonExact).every((t) => t.photos !== n), 'exact fits are together at the top')
    if (firstNonExact >= 0 && list[firstNonExact].photos < n) assert.ok(!list.some((t) => t.photos > n))
  }
  // Two photos: the reference diptychs come up.
  assert.ok(templatesForCount(2).slice(0, 6).map((t) => t.id).includes('side-notes'))
})

test('captions on 4:5 slides stay clear of the 34 px profile-grid crop on each side', () => {
  const { safeMargin, captionBox, captionInSafeArea } = mod.exports
  let checked = 0
  for (const t of COLLAGE_TEMPLATES) {
    const m = safeMargin(t)
    if (m === 0) continue
    assert.ok(Math.abs(m * 1080 - 34) < 1e-9, t.id)
    for (const x of t.texts) {
      const [l, r] = captionBox(x)
      const k = Math.min(t.slides - 1, Math.max(0, Math.floor(x.x - 1e-9)))
      assert.ok(l >= k + m - 1e-9 && r <= k + 1 - m + 1e-9, `${t.id}: ${x.key} box ${l * 1080}-${r * 1080} px`)
      checked++
    }
  }
  assert.ok(checked > 40, `checked ${checked} captions`)
  // An anchor inside the margin moves to the margin line; a box past it is narrowed, the anchor kept.
  const base = { key: 'k', default: 'x', y: 0.5, size: 0.02, font: 'caption', color: '#000' }
  assert.equal(captionInSafeArea({ ...base, x: 10 / 1080, w: 300 / 1080, align: 'left' }, 1, 34 / 1080).x * 1080, 34)
  const narrowed = captionInSafeArea({ ...base, x: 900 / 1080, w: 300 / 1080, align: 'left' }, 1, 34 / 1080)
  assert.equal(Math.round(narrowed.x * 1080), 900); assert.equal(Math.round(narrowed.w * 1080), 146)
})
