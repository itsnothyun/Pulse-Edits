'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const path = require('node:path')
const { buildSync } = require('esbuild')

const code = buildSync({
  stdin: { contents: "export * from './src/renderer/lib/photo/export-frames'", resolveDir: path.resolve(__dirname, '..'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'exports', 'require', code)(mod, mod.exports, require)
const { exportFrames, cropPixels } = mod.exports

test('without analysis every social frame is the largest centred crop at its aspect', () => {
  const plans = exportFrames(1600, 1200, null)
  assert.deepEqual(plans.map((p) => p.frame), ['original', '9:16', '4:5', '1:1', '16:9'])
  const byFrame = Object.fromEntries(plans.map((p) => [p.frame, p]))
  assert.deepEqual([byFrame.original.width, byFrame.original.height, byFrame.original.box], [1600, 1200, null])
  assert.deepEqual([byFrame['9:16'].width, byFrame['9:16'].height], [675, 1200])
  assert.deepEqual([byFrame['1:1'].width, byFrame['1:1'].height], [1200, 1200])
  assert.deepEqual([byFrame['16:9'].width, byFrame['16:9'].height], [1600, 900])
  assert.equal(byFrame['9:16'].suffix, '-9x16')
  for (const p of plans) assert.ok(Math.abs(p.width / p.height - { original: 4 / 3, '9:16': 9 / 16, '4:5': 0.8, '1:1': 1, '16:9': 16 / 9 }[p.frame]) < 0.01)
})

test('smart crops from the analysis are used, with the fit flag', () => {
  const smart = { basis: 'faces', crops: {
    '9:16': { box: [0.3, 0, 0.421875, 1], allFacesInside: false },
    '4:5': { box: [0.2, 0, 0.75, 1], allFacesInside: true },
    '1:1': { box: [0.1, 0, 0.75, 1], allFacesInside: true },
    '16:9': { box: [0, 0.05, 1, 0.75], allFacesInside: true }
  } }
  const nine = exportFrames(1600, 1200, smart).find((p) => p.frame === '9:16')
  assert.deepEqual(nine.box, [0.3, 0, 0.421875, 1])
  assert.equal(nine.allFacesInside, false)
  assert.deepEqual([nine.width, nine.height], [675, 1200])
})

test('crop pixels stay inside the photo', () => {
  assert.deepEqual(cropPixels([0.9, 0.9, 0.5, 0.5], 100, 100), { x: 90, y: 90, w: 10, h: 10 })
  assert.deepEqual(cropPixels([0, 0, 0, 0], 100, 100), { x: 0, y: 0, w: 1, h: 1 })
})
