'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const path = require('node:path')
const { buildSync } = require('esbuild')

const code = buildSync({
  stdin: { contents: "export * from './src/renderer/lib/photo/light-transfer'", resolveDir: path.resolve(__dirname, '..'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'exports', 'require', code)(mod, mod.exports, require)
const { fitLight, applyLight, gridSize, MAX_LIGHT_GAIN } = mod.exports

const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
const enc = (v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(Math.min(1, v), 1 / 2.4) - 0.055))

function textured(w, h, seed = 3) {
  const px = new Uint8ClampedArray(w * h * 4)
  let s = seed
  for (let i = 0; i < w * h; i++) {
    s = (s * 1103515245 + 12345) >>> 0
    const n = ((s >>> 16) % 41) - 20
    px[i * 4] = 110 + n; px[i * 4 + 1] = 90 + n; px[i * 4 + 2] = 80 + n; px[i * 4 + 3] = 255
  }
  return px
}

function area(src, w, h, gw, gh) {
  const o = new Uint8ClampedArray(gw * gh * 4)
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const x0 = Math.floor(gx * w / gw), x1 = Math.floor((gx + 1) * w / gw), y0 = Math.floor(gy * h / gh), y1 = Math.floor((gy + 1) * h / gh)
    for (let c = 0; c < 4; c++) {
      let sum = 0
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += src[(y * w + x) * 4 + c]
      o[(gy * gw + gx) * 4 + c] = sum / ((y1 - y0) * (x1 - x0))
    }
  }
  return o
}

function transfer(orig, relit, w, h) {
  const { gw, gh } = gridSize(w, h, 32)
  const fit = fitLight(area(orig, w, h, gw, gh), area(relit, w, h, gw, gh), gw, gh, 2)
  const out = Uint8ClampedArray.from(orig)
  // In two strips, as the editor does, to prove strips line up.
  const half = Math.floor(h / 2) * w * 4
  const top = out.subarray(0, half), bottom = out.subarray(half)
  applyLight(top, w, h, 0, fit)
  applyLight(bottom, w, h, Math.floor(h / 2), fit)
  return out
}

test('the same image in and out changes nothing', () => {
  const w = 128, h = 96, orig = textured(w, h)
  const out = transfer(orig, orig, w, h)
  let max = 0
  for (let i = 0; i < out.length; i += 4) for (let c = 0; c < 3; c++) max = Math.max(max, Math.abs(out[i + c] - orig[i + c]))
  assert.ok(max <= 1, `max change ${max}`)
})

test("takes the relit image's light but keeps the original's detail", () => {
  const w = 160, h = 120, orig = textured(w, h)
  // Relit: brighter and warmer on the left, darker on the right, with all texture smeared away
  // (as a lower-resolution redraw would).
  const relit = new Uint8ClampedArray(orig.length)
  const field = (x) => 1.8 - 1.5 * (x / w)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4
    relit[i] = enc(lin(110) * field(x) * 1.1); relit[i + 1] = enc(lin(90) * field(x)); relit[i + 2] = enc(lin(80) * field(x) * 0.9); relit[i + 3] = 255
  }
  const out = transfer(orig, relit, w, h)
  const lum = (px, x, y) => { const i = (y * w + x) * 4; return 0.3 * px[i] + 0.6 * px[i + 1] + 0.1 * px[i + 2] }
  const mean = (px, x0, x1) => { let s = 0, n = 0; for (let y = 10; y < h - 10; y++) for (let x = x0; x < x1; x++) { s += lum(px, x, y); n++ } return s / n }
  assert.ok(mean(out, 10, 40) > mean(orig, 10, 40) + 20, 'left side brightened')
  assert.ok(mean(out, w - 40, w - 10) < mean(orig, w - 40, w - 10) - 15, 'right side darkened')
  // Warmth carried over: red gains more than blue on the left.
  const i = (60 * w + 20) * 4
  assert.ok(out[i] / orig[i] > out[i + 2] / orig[i + 2])
  // Detail: the original's texture survives (relit has none).
  let ab = 0, aa = 0, bb = 0
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const hp = (px) => lum(px, x, y) - (lum(px, x - 1, y) + lum(px, x + 1, y) + lum(px, x, y - 1) + lum(px, x, y + 1)) / 4
    const a = hp(out), b = hp(orig); ab += a * b; aa += a * a; bb += b * b
  }
  assert.ok(ab / Math.sqrt(aa * bb) > 0.95, 'texture kept')
})

test('a wild redraw is capped and highlights roll off instead of clipping flat', () => {
  const w = 64, h = 64, orig = new Uint8ClampedArray(w * h * 4).fill(0)
  for (let i = 0; i < w * h; i++) { orig[i * 4] = orig[i * 4 + 1] = orig[i * 4 + 2] = 4 + (i % 7); orig[i * 4 + 3] = 255 }
  const white = new Uint8ClampedArray(w * h * 4).fill(255)
  const out = transfer(orig, white, w, h)
  for (let i = 0; i < out.length; i += 4) assert.ok(lin(out[i]) <= lin(orig[i]) * MAX_LIGHT_GAIN * 1.15 + 0.002)
  const bright = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) { bright[i * 4] = bright[i * 4 + 1] = bright[i * 4 + 2] = 200 + (i % 30); bright[i * 4 + 3] = 255 }
  const lit = transfer(bright, white, w, h)
  const values = new Set(); for (let i = 0; i < lit.length; i += 4) values.add(lit[i])
  assert.ok(values.size > 10, 'highlight gradations kept')
  assert.ok([...values].every((v) => v < 255), 'no flat white')
})
