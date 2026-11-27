'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const path = require('node:path')
const { buildSync } = require('esbuild')

const code = buildSync({
  stdin: { contents: "export { buildFaceAwareSubject, withoutSkin } from './src/renderer/lib/photo/face-analysis'", resolveDir: path.resolve(__dirname, '..'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'exports', 'require', code)(mod, mod.exports, require)
const { buildFaceAwareSubject } = mod.exports

const face = (x, y, w, h) => ({ box: [x, y, w, h], score: 0.95, roll: 0, landmarks: {} })

function pixels(width, height, subjectAt) {
  const n = width * height
  const subject = new Uint8Array(n), skin = new Uint8Array(n), photo = new Uint8Array(n * 4)
  for (let i = 0; i < n; i++) {
    const inside = subjectAt(i % width, Math.floor(i / width))
    subject[i] = inside ? 255 : 0
    skin[i] = inside ? 200 : 0
    photo.set(inside ? [220, 170, 140, 255] : [20, 40, 80, 255], i * 4)
  }
  return { width, height, subject, skin, photo }
}

test('face-aware masks pack matte in R and fitted skin in G, opaque alpha', () => {
  const px = pixels(4, 2, (x) => x >= 2)
  const r = buildFaceAwareSubject({ faces: [face(0.5, 0.1, 0.4, 0.5)], width: 4, height: 2 }, px)
  assert.equal(r.maskWidth, 4)
  assert.equal(r.maskHeight, 2)
  assert.deepEqual([...r.maskRgba.subarray(0, 4)], [0, 0, 0, 255])
  assert.deepEqual([...r.maskRgba.subarray(8, 12)], [255, 200, 0, 255])
})

test('background colour comes only from outside the person', () => {
  const r = buildFaceAwareSubject({ faces: [face(0.5, 0.1, 0.4, 0.5)], width: 10, height: 10 }, pixels(10, 10, (x) => x >= 5))
  assert.ok(Math.abs(r.bgMeanR - 20 / 255) < 1e-9)
  assert.ok(Math.abs(r.bgMeanB - 80 / 255) < 1e-9)
  assert.ok(Math.abs(r.skinCoverage - 0.5 * 200 / 255) < 1e-9)
})

test('flash anchor sits on the faces, weighted by size, with a bounded radius', () => {
  const big = face(0.1, 0.2, 0.3, 0.4), small = face(0.7, 0.2, 0.1, 0.13)
  const r = buildFaceAwareSubject({ faces: [big, small], width: 100, height: 100 }, pixels(10, 10, () => true))
  assert.ok(r.focusX > 0.25 && r.focusX < 0.4, `focusX ${r.focusX} should lean to the big face`)
  assert.ok(r.focusY > 0.3 && r.focusY < 0.5)
  assert.ok(r.focusRadius >= 0.14 && r.focusRadius <= 0.95)
  const one = buildFaceAwareSubject({ faces: [face(0.45, 0.2, 0.1, 0.12)], width: 100, height: 100 }, pixels(4, 4, () => true))
  assert.equal(one.focusX, 0.5)
  assert.ok(Math.abs(one.focusRadius - 0.12 * 1.7) < 1e-9)
})

test('photos without faces drop the skin channel but keep the subject estimate', () => {
  const { withoutSkin } = mod.exports
  const subject = { focusX: 0.5, focusY: 0.4, focusRadius: 0.4, bgMeanR: 0, bgMeanG: 0, bgMeanB: 0, skinCoverage: 0.3, maskWidth: 2, maskHeight: 1,
    maskRgba: Uint8Array.from([200, 150, 0, 255, 10, 90, 0, 255]) }
  const out = withoutSkin(subject)
  assert.deepEqual([...out.maskRgba], [200, 0, 0, 255, 10, 0, 0, 255])
  assert.equal(out.skinCoverage, 0)
  assert.equal(subject.maskRgba[1], 150, 'input untouched')
})
