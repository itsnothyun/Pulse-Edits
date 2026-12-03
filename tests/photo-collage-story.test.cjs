'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const path = require('node:path')
const { buildSync } = require('esbuild')

// Instagram Story (9:16) versions of every collage template: docs/collage-design-notes.md, "Stories".

const code = buildSync({
  stdin: { contents: "export * from './src/renderer/lib/photo/collage/templates'; export * from './src/renderer/lib/photo/collage/layout'; export * from './src/renderer/lib/photo/collage/story'; export * from './src/renderer/lib/photo/collage/safe-area'; export * from './src/renderer/lib/photo/collage/ratio'", resolveDir: path.resolve(__dirname, '..'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'exports', 'require', code)(mod, mod.exports, require)
const { COLLAGE_TEMPLATES, templateForRatio, isStoryOnly, toPixels, canvasSize, safeAnchor, coverCrop, captionInSafeArea, heightUnitScale, scaleTextStyles, mapTextLayer, clampTextLayer, STORY_SAFE_TOP, STORY_SAFE_BOTTOM } = mod.exports

const W = 1080, H = 1920, TOP = STORY_SAFE_TOP, BOTTOM = STORY_SAFE_BOTTOM, MARGIN = 34
const EPS = 1e-6
const stories = COLLAGE_TEMPLATES.map((t) => [t, templateForRatio(t, 'story')])

/** A cell's box in px with its mat and rotation (axis-aligned bounds). */
function bounds(t, c) {
  const r = toPixels(c, t, 1)
  const m = c.mat ? { top: c.mat.top * H, right: c.mat.right * H, bottom: c.mat.bottom * H, left: c.mat.left * H } : { top: 0, right: 0, bottom: 0, left: 0 }
  const x0 = r.x - m.left, y0 = r.y - m.top, x1 = r.x + r.w + m.right, y1 = r.y + r.h + m.bottom
  if (!c.angle) return { x0, y0, x1, y1 }
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2, a = (c.angle * Math.PI) / 180
  const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a)])
  return { x0: Math.min(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), x1: Math.max(...pts.map((p) => p[0])), y1: Math.max(...pts.map((p) => p[1])) }
}

/** Rough vertical extent of a text in px: lines from line breaks plus wrapping at ~0.55 em per character. */
function textExtent(x) {
  const size = x.size * H, lh = x.lineHeight ?? 1.25
  const width = x.w * W
  const lines = x.default.split('\n').reduce((n, p) => n + (x.wrap ? Math.max(1, Math.ceil((p.length * 0.55 * size) / width)) : 1), 0)
  const block = (lines - 1) * lh * size + size
  return x.anchor === 'top' ? [x.y * H, x.y * H + block] : [x.y * H - block / 2, x.y * H + block / 2]
}

test('every template has a Story version: 1080 × 1920, same slots, cells and text keys in the same order', () => {
  assert.equal(COLLAGE_TEMPLATES.length, 43)
  for (const [post, story] of stories) {
    assert.equal(story.id, post.id)
    assert.equal(story.format, 'story', post.id)
    assert.deepEqual(story.size, { width: W, height: H }, post.id)
    assert.equal(story.slides, post.slides, `${post.id}: same number of slides (a carousel becomes a story sequence)`)
    assert.equal(story.photos, post.photos, `${post.id}: same photo slots`)
    assert.equal(story.cells.length, post.cells.length, `${post.id}: same cells, so a frame's crop carries over`)
    story.cells.forEach((c, i) => {
      assert.equal(c.photo, post.cells[i].photo, `${post.id}: cell ${i} shows the same photo`)
      assert.equal(c.layer, post.cells[i].layer, `${post.id}: cell ${i} keeps its layer`)
    })
    assert.deepEqual(story.texts.map((x) => x.key), post.texts.map((x) => x.key), `${post.id}: same captions`)
    assert.equal(story.category, post.category)
    assert.equal(story.name, post.name)
    assert.ok(story.safeBand && Math.abs(story.safeBand[0] * H - TOP) < EPS && Math.abs(story.safeBand[1] * H - BOTTOM) < EPS, post.id)
    assert.deepEqual(canvasSize(story, 2), { width: 2160 * story.slides, height: 3840, slideWidth: 2160 }, `${post.id}: 2× export`)
  }
  // Templates that were always Stories are the same in both ratios.
  for (const id of ['story-stack-3', 'film-strip', 'reel-cover']) {
    const t = COLLAGE_TEMPLATES.find((x) => x.id === id)
    assert.ok(isStoryOnly(t) && templateForRatio(t, 'story') === t && t.format === 'story', id)
  }
})

test('Story geometry lands on whole pixels, inside the canvas, without accidental overlaps', () => {
  for (const [, t] of stories) {
    for (const c of t.cells) {
      for (const [v, unit] of [[c.x, W], [c.w, W], [c.y, H], [c.h, H]]) assert.ok(Math.abs(v * unit - Math.round(v * unit)) < 1e-6, `${t.id}: ${v * unit} px`)
      const a = toPixels(c, t, 2), b = toPixels(c, t, 1)
      assert.deepEqual([a.x, a.y, a.w, a.h], [b.x * 2, b.y * 2, b.w * 2, b.h * 2], t.id)
      assert.ok(c.x >= -EPS && c.y >= -EPS && c.x + c.w <= t.slides + EPS && c.y + c.h <= 1 + EPS, `${t.id}: cell outside`)
    }
    if (t.overlap) continue
    const framed = t.cells.filter((c) => c.layer !== 'background')
    for (let i = 0; i < framed.length; i++) for (let j = i + 1; j < framed.length; j++) {
      const a = framed[i], b = framed[j]
      const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > EPS && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > EPS
      assert.ok(!overlap, `${t.id}: frames ${i} and ${j} overlap`)
    }
  }
})

test('safe zones: frames clear of the top 250 px and bottom 340 px unless they bleed off the canvas edge', () => {
  for (const [, t] of stories) {
    for (const c of t.cells) {
      const b = bounds(t, c)
      const bleeds = b.y0 <= 0.5 || b.y1 >= H - 0.5
      if (c.layer === 'background' || bleeds) {
        // A full-bleed photo may run under the bars, but most of it stays visible.
        const visible = Math.min(b.y1, BOTTOM) - Math.max(b.y0, TOP)
        assert.ok(visible >= 300, `${t.id}: full-bleed photo ${c.photo} shows only ${visible} px between the bars`)
      } else {
        assert.ok(b.y0 >= TOP - 0.5 && b.y1 <= BOTTOM + 0.5, `${t.id}: frame for photo ${c.photo} spans ${Math.round(b.y0)}–${Math.round(b.y1)} px, past the safe band`)
      }
    }
    for (const d of t.decor ?? []) {
      if (d.kind === 'panel' || d.kind === 'sprockets') continue
      assert.ok(d.y * H >= TOP - EPS && (d.y + d.h) * H <= BOTTOM + EPS, `${t.id}: ${d.kind} mark in a safe zone`)
    }
  }
})

test('safe zones: captions inside the band and 34 px from each side of their story', () => {
  let checked = 0
  for (const [, t] of stories) for (const x of t.texts) {
    const [top, bottom] = textExtent(x)
    assert.ok(top >= TOP - 0.5 && bottom <= BOTTOM + 0.5, `${t.id}: ${x.key} spans ${Math.round(top)}–${Math.round(bottom)} px`)
    assert.ok(x.size * H >= 16, `${t.id}: ${x.key} is at least 16 px`)
    // Designed inside the margin: the safe-caption pass has nothing to move.
    assert.equal(captionInSafeArea(x, t.slides, MARGIN / W), x, `${t.id}: ${x.key} reaches into the 34 px side margin`)
    checked++
  }
  assert.ok(checked > 70, `checked ${checked} captions`)
})

test('carousels become story sequences whose picture continues from story to story', () => {
  const carousels = stories.filter(([p]) => p.slides > 1)
  assert.equal(carousels.length, 6)
  for (const [, t] of carousels) {
    assert.ok(t.cells.some((c) => Math.floor(c.x + EPS) !== Math.floor(c.x + c.w - EPS)), `${t.id}: something crosses a story edge`)
  }
})

test('a frame under the bars crops so the photo centre lands in the band', () => {
  const postcard = templateForRatio(COLLAGE_TEMPLATES.find((t) => t.id === 'postcard'), 'story')
  const a = safeAnchor(postcard.cells[0], postcard.safeBand)
  assert.ok(Math.abs(a.y * 980 - (TOP + 980) / 2) < 1e-6, 'centre of the visible part of a 0–980 px photo')
  assert.equal(safeAnchor(postcard.cells[1], postcard.safeBand), undefined, 'frames inside the band crop around their centre')
  // A tall photo in a wide cell: the focus sits lower in the crop window, so more of it shows below the bar.
  const centred = coverCrop(3000, 4000, 1080, 980), anchored = coverCrop(3000, 4000, 1080, 980, undefined, a)
  assert.ok(anchored.sy < centred.sy)
})

test('switching ratio keeps caption and text sizes against the width and pulls text into the safe area', () => {
  const post = COLLAGE_TEMPLATES.find((t) => t.id === 'postcard'), story = templateForRatio(post, 'story')
  const k = heightUnitScale(post, story)
  assert.ok(Math.abs(k - 1350 / 1920) < 1e-9)
  const styles = scaleTextStyles({ caption1: { size: 24 / 1350, color: '#fff' }, caption2: { color: '#000' } }, k)
  assert.ok(Math.abs(styles.caption1.size * 1920 - 24) < 1e-9)
  assert.deepEqual(styles.caption2, { color: '#000' })
  // Cinematic posts are 1440 wide: a 40 px subtitle there is 30 px on the 1080 px Story.
  const trio = COLLAGE_TEMPLATES.find((t) => t.id === 'widescreen-trio')
  assert.ok(Math.abs((40 / 1800) * heightUnitScale(trio, templateForRatio(trio, 'story')) * 1920 - 30) < 1e-9)

  const measure = (l, page) => ({ w: 400, h: l.size * page.h * 1.2 })
  const layer = { id: 'a', text: 'Hi', x: 0.5, y: 0.03, w: 0.4, rotation: 0, size: 0.05, fontId: 'x' }
  const moved = mapTextLayer(layer, post, story, measure)
  const boxH = moved.size * 1920 * 1.2
  assert.ok(Math.abs(moved.size * 1920 - 0.05 * 1350) < 1e-9, 'same px size')
  assert.ok(Math.abs(moved.y * 1920 - (TOP + boxH / 2)) < 1e-6, 'pulled below the top bar')
  assert.equal(moved.x, 0.5)
  const mid = mapTextLayer({ ...layer, y: 0.5 }, post, story, measure)
  assert.equal(mid.y, 0.5, 'a centred box stays centred')
  // Back to the post: the side margin still holds on a box near the edge.
  const edge = clampTextLayer({ ...layer, x: 0.01, y: 0.5 }, post, measure)
  assert.ok(Math.abs(edge.x * 1080 - (34 + 200)) < 1e-6)
})
