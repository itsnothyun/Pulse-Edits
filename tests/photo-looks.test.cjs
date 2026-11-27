'use strict'
// Quality gates for the Stills "Looks" colour grades.
const assert = require('node:assert/strict')
const { test } = require('node:test')
const path = require('node:path')
const { buildSync } = require('esbuild')

const code = buildSync({
  stdin: {
    contents: "export { LOOK_TRANSFORMS } from './src/renderer/lib/photo/looks'; export { LOOK_PRESETS } from './src/renderer/lib/photo/look-presets'; export { BUILTIN_LUT_TRANSFORMS, getBuiltinLut, sample3DLut } from './src/renderer/lib/photo/lut'; export { SPOTLIGHT_TRANSFORMS } from './src/renderer/lib/photo/spotlight-looks'; export { SPOTLIGHT_PRESETS } from './src/renderer/lib/photo/spotlight-presets'",
    resolveDir: path.resolve(__dirname, '..'), loader: 'ts'
  },
  bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'exports', 'require', code)(mod, mod.exports, require)
const { LOOK_TRANSFORMS, LOOK_PRESETS, BUILTIN_LUT_TRANSFORMS, getBuiltinLut, sample3DLut, SPOTLIGHT_TRANSFORMS, SPOTLIGHT_PRESETS } = mod.exports

const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
function hsv([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min
  let h = 0
  if (d > 1e-6) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: (h * 60 + 360) % 360, s: max > 0 ? d / max : 0, v: max }
}
// Quality gates cover the Looks and the colour grades of the extra Spotlight presets.
const lookOnly = Object.entries(LOOK_TRANSFORMS)
const looks = [...lookOnly, ...Object.entries(SPOTLIGHT_TRANSFORMS)]

test('every look preset resolves to its grade, at a natural strength', () => {
  assert.equal(LOOK_PRESETS.length, lookOnly.length)
  assert.equal(SPOTLIGHT_PRESETS.length, Object.keys(SPOTLIGHT_TRANSFORMS).length)
  for (const preset of SPOTLIGHT_PRESETS) {
    assert.equal(preset.category, 'flash')
    assert.ok(BUILTIN_LUT_TRANSFORMS[preset.lutId], preset.id)
    assert.ok(preset.flash.enabled && preset.flash.intensity >= 50 && preset.flash.intensity <= 85, preset.id)
  }
  for (const preset of LOOK_PRESETS) {
    assert.equal(preset.category, 'looks')
    assert.ok(BUILTIN_LUT_TRANSFORMS[preset.lutId], preset.id)
    assert.ok(preset.lutIntensity >= 60 && preset.lutIntensity <= 100, preset.id)
    assert.ok(/^[A-Z][A-Za-z ]+$/.test(preset.name), `own, plain names: ${preset.name}`)
  }
})

test('grades keep tonal order on a grey ramp and stay in range', () => {
  for (const [id, fn] of looks) {
    let previous = -1
    for (let i = 0; i <= 255; i++) {
      const v = i / 255
      const out = fn(v, v, v)
      for (const c of out) assert.ok(c >= 0 && c <= 1 && Number.isFinite(c), `${id} out of range at ${v}`)
      const y = luma(out)
      assert.ok(y >= previous - 1e-3, `${id} inverts tones at ${v}: ${previous} -> ${y}`)
      previous = y
    }
  }
})

test('grades are smooth: no jumps between neighbouring LUT cells (no banding)', () => {
  const n = 33, step = 1 / (n - 1)
  for (const [id, fn] of looks) {
    let worst = 0
    for (let ri = 0; ri < n; ri += 2) for (let gi = 0; gi < n; gi += 2) for (let bi = 0; bi < n - 1; bi++) {
      const a = fn(ri * step, gi * step, bi * step), b = fn(ri * step, gi * step, (bi + 1) * step)
      worst = Math.max(worst, ...a.map((v, k) => Math.abs(v - b[k])))
    }
    // Local gain (output step / input step) under 3.3x: hue rotations are piecewise
    // linear in RGB and can reach ~2.6x on saturated colours; banding shows well above that.
    assert.ok(worst / step < 3.3, `${id} jumps by ${worst.toFixed(3)} between cells (gain ${(worst / step).toFixed(1)}x)`)
  }
})

test('skin stays skin across light, medium and deep tones, before skin protection', () => {
  const skins = [[0.93, 0.76, 0.66], [0.80, 0.58, 0.45], [0.62, 0.42, 0.31], [0.40, 0.26, 0.19]]
  for (const [id, fn] of looks) {
    if (id === 'look-noir' || id === 'look-sepia') continue  // monochrome: skin protection is off by design
    for (const skin of skins) {
      const out = hsv(fn(...skin)), src = hsv(skin)
      assert.ok(out.h <= 50 || out.h >= 350, `${id} turns skin ${skin} to hue ${out.h.toFixed(0)}`)
      assert.ok(out.s >= 0.12 && out.s <= 0.75, `${id} skin saturation ${out.s.toFixed(2)} (was ${src.s.toFixed(2)})`)
      assert.ok(Math.abs(out.v - src.v) < 0.2, `${id} shifts skin brightness too far`)
    }
  }
})

test('noir is neutral and every look is visibly distinct', () => {
  for (let i = 0; i < 20; i++) {
    const [r, g, b] = LOOK_TRANSFORMS['look-noir'](Math.random(), Math.random(), Math.random())
    assert.ok(Math.abs(r - g) < 0.01 && Math.abs(g - b) < 0.01)
  }
  const probes = []
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) for (let k = 0; k < 6; k++) probes.push([i / 5, j / 5, k / 5])
  const signature = (fn) => probes.map((p) => fn(...p))
  const dist = (a, b) => a.reduce((s, p, i) => s + Math.hypot(p[0] - b[i][0], p[1] - b[i][1], p[2] - b[i][2]), 0) / a.length
  const identity = signature((r, g, b) => [r, g, b])
  const sigs = looks.map(([id, fn]) => [id, signature(fn)])
  // Spotlight grades may be near-neutral (the relight does the work, e.g. Daylight Fill);
  // Looks must visibly change the photo.
  for (const [id, s] of sigs) if (id.startsWith('look-')) assert.ok(dist(s, identity) > 0.03, `${id} barely changes the image`)
  for (let i = 0; i < sigs.length; i++) for (let j = i + 1; j < sigs.length; j++) {
    assert.ok(dist(sigs[i][1], sigs[j][1]) > 0.02, `${sigs[i][0]} and ${sigs[j][0]} look the same`)
  }
})

test('baked 3D LUTs match the grade within LUT precision', () => {
  for (const [id, fn] of looks) {
    const lut = getBuiltinLut(id, 32)
    for (const p of [[0.2, 0.5, 0.7], [0.85, 0.6, 0.48], [0.5, 0.5, 0.5], [0.05, 0.3, 0.1]]) {
      const a = sample3DLut(lut, ...p), b = fn(...p)
      assert.ok(Math.max(...a.map((v, k) => Math.abs(v - b[k]))) < 0.03, `${id} LUT drift at ${p}`)
    }
  }
})
