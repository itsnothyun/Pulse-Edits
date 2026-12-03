'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const { buildSync } = require('esbuild')

const root = path.resolve(__dirname, '..')
const code = buildSync({
  stdin: { contents: "export * from './src/renderer/lib/text/fonts'; export * from './src/renderer/lib/text/layers'", resolveDir: root, loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'exports', 'require', code)(mod, mod.exports, require)
const { TEXT_FONTS, TEXT_FONT_CATEGORIES, TEXT_PRESETS, getTextFont, crispSizes, snapCrispSize, nearestWeight, hasItalic, snapBox, snapAngle, normAngle, reorderLayer, pageGuides, createTextLayer, layerFromPreset, applyPresetStyle, sanitizeTextLayer, duplicateTextLayer, layerFontPx } = mod.exports

const FONT_DIR = path.join(root, 'src/renderer/assets/fonts/text')

test('the font library: 30-40 bundled open-licence fonts in every group, none of the usual system faces', () => {
  assert.ok(TEXT_FONTS.length >= 30 && TEXT_FONTS.length <= 40, `${TEXT_FONTS.length} fonts`)
  const ids = new Set(TEXT_FONTS.map((f) => f.id))
  assert.equal(ids.size, TEXT_FONTS.length, 'unique ids')
  for (const c of TEXT_FONT_CATEGORIES) assert.ok(TEXT_FONTS.filter((f) => f.category === c.id).length >= 4, `${c.id} has at least 4 fonts`)
  const banned = /^(arial|helvetica|roboto|open sans|montserrat|poppins|lato|inter|times|georgia|verdana)/i
  for (const f of TEXT_FONTS) {
    assert.ok(!banned.test(f.name), `${f.name} is a common system/UI face`)
    assert.ok(['OFL-1.1', 'Apache-2.0'].includes(f.licence), `${f.name}: licence`)
    assert.ok(f.weights.length > 0 && f.weights.every((w) => w >= 100 && w <= 900), `${f.name}: weights`)
  }
})

test('every font has its woff2 faces, a @font-face rule and its licence file bundled', () => {
  const css = fs.readFileSync(path.join(FONT_DIR, 'text-fonts.css'), 'utf8')
  for (const f of TEXT_FONTS) {
    const faces = fs.readdirSync(FONT_DIR).filter((n) => n.startsWith(`${f.id}-`) && n.endsWith('.woff2'))
    assert.ok(faces.length > 0, `${f.id}: woff2`)
    for (const face of faces) {
      assert.ok(css.includes(`'Stills ${f.name}'; src: url('./${face}')`), `${face} declared`)
      const bytes = fs.readFileSync(path.join(FONT_DIR, face))
      assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', `${face} is woff2`)
    }
    if (f.italic) assert.ok(faces.some((n) => n.includes('italic')), `${f.id}: italic face`)
    const licence = fs.readFileSync(path.join(FONT_DIR, 'licenses', `${f.id}-LICENSE.txt`), 'utf8')
    if (f.licence === 'OFL-1.1') assert.match(licence, /SIL Open Font License, Version 1\.1/, f.id)
    else assert.match(licence, /Apache License\s+Version 2\.0/, f.id)
  }
  // No network at runtime: no remote URLs in the font CSS.
  assert.doesNotMatch(css, /https?:/)
})

test('pixel fonts snap to whole multiples of their pixel grid', () => {
  const silk = getTextFont('silkscreen')
  assert.equal(silk.pixelEm, 8)
  assert.deepEqual(crispSizes(silk, 6, 40), [8, 16, 24, 32, 40])
  assert.equal(snapCrispSize(silk, 21), 24)
  assert.equal(snapCrispSize(silk, 3), 8)
  const jersey = getTextFont('jersey-10')
  assert.ok(Math.abs(snapCrispSize(jersey, 40) - 2 * 1400 / 75) < 0.01)
  assert.equal(snapCrispSize(getTextFont('fraunces'), 41), 41, 'smooth fonts keep their size')
  // The size a layer draws at is snapped, so 1x and 2x exports are both on the grid.
  const page = { w: 1080, h: 1350 }
  const layer = createTextLayer(page, { fontId: 'silkscreen', size: 30 / 1350, crisp: true })
  assert.equal(layerFontPx(layer, page), 32)
  assert.equal(layerFontPx({ ...layer, crisp: false }, page), 30)
})

test('weights and italics only where the font has them', () => {
  const plex = getTextFont('ibm-plex-mono')
  assert.equal(nearestWeight(plex, 600), 700)
  assert.equal(hasItalic(plex, 400), true)
  assert.equal(hasItalic(plex, 700), false)
  assert.equal(hasItalic(getTextFont('gloock'), 400), false)
  assert.equal(getTextFont('nope').id, 'instrument-serif')
})

test('boxes snap their centre or edges to guides within tolerance', () => {
  const guides = { x: [0, 0.5, 1], y: [0, 0.5, 1] }
  const tol = { x: 0.01, y: 0.01 }
  let s = snapBox(0.505, 0.3, 0.2, 0.1, guides, tol)
  assert.equal(s.x, 0.5); assert.deepEqual(s.guidesX, [0.5]); assert.equal(s.y, 0.3); assert.deepEqual(s.guidesY, [])
  s = snapBox(0.108, 0.5, 0.2, 0.1, guides, tol) // left edge at 0.008 → 0
  assert.ok(Math.abs(s.x - 0.1) < 1e-9); assert.deepEqual(s.guidesX, [0])
  s = snapBox(0.3, 0.3, 0.2, 0.1, guides, tol)
  assert.equal(s.x, 0.3); assert.deepEqual(s.guidesX, [])
  assert.deepEqual(pageGuides(3).x.map((v) => +v.toFixed(4)), [0, 0.1667, 0.3333, 0.5, 0.6667, 0.8333, 1])
})

test('rotation snaps to quarter turns and normalises', () => {
  assert.equal(snapAngle(88), 90)
  assert.equal(snapAngle(80), 80)
  assert.equal(snapAngle(37, 4, 15), 30)
  assert.equal(normAngle(270), -90)
  assert.equal(normAngle(-190), 170)
})

test('layer order: front, back, forward, backward', () => {
  const page = { w: 100, h: 100 }
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ ...createTextLayer(page), id }))
  const ids = (ls) => ls.map((l) => l.id).join('')
  assert.equal(ids(reorderLayer([a, b, c], 'a', 'front')), 'bca')
  assert.equal(ids(reorderLayer([a, b, c], 'c', 'back')), 'cab')
  assert.equal(ids(reorderLayer([a, b, c], 'a', 'forward')), 'bac')
  assert.equal(ids(reorderLayer([a, b, c], 'b', 'backward')), 'bac')
  assert.equal(ids(reorderLayer([a, b, c], 'c', 'forward')), 'abc')
  const d = duplicateTextLayer(a)
  assert.notEqual(d.id, a.id); assert.equal(d.text, a.text)
})

test('presets use bundled fonts and restyle without moving or retyping a box', () => {
  const names = TEXT_PRESETS.map((p) => p.name)
  for (const n of ['Film caption', 'Magazine title', 'Pixel tag', 'Handwritten note', 'Date stamp']) assert.ok(names.includes(n), n)
  const page = { w: 1080, h: 1350 }
  for (const p of TEXT_PRESETS) {
    assert.equal(getTextFont(p.style.fontId).id, p.style.fontId, `${p.id}: font exists`)
    const l = layerFromPreset(p, page)
    assert.equal(l.text, p.sample)
    assert.ok(l.w > 0 && l.w <= 0.95)
  }
  const box = createTextLayer(page, { text: 'mine', x: 0.2, y: 0.7, shadow: { color: '#000', blur: 1, x: 0, y: 0 } })
  const styled = applyPresetStyle(box, TEXT_PRESETS.find((p) => p.id === 'pixel-tag'))
  assert.equal(styled.text, 'mine'); assert.equal(styled.x, 0.2); assert.equal(styled.y, 0.7)
  assert.equal(styled.fontId, 'silkscreen'); assert.equal(styled.shadow, null); assert.ok(styled.highlight)
  const wide = layerFromPreset(TEXT_PRESETS[0], { w: 3240, h: 1350 })
  assert.ok(wide.w < TEXT_PRESETS[0].style.w, 'narrower share of a wide carousel page')
})

test('sanitize keeps numbers in range', () => {
  const l = sanitizeTextLayer({ ...createTextLayer({ w: 10, h: 10 }), opacity: 3, size: -1, rotation: 400, lineHeight: NaN })
  assert.equal(l.opacity, 1); assert.equal(l.size, 0.002); assert.equal(l.rotation, 40); assert.equal(l.lineHeight, 0.6)
})
