'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { loadMain, tempDir, fakeElectron } = require('../zernio/support/load-main.cjs')

const ROOT = path.join(__dirname, '../..')

function load(t) {
  const { dir, cleanup } = tempDir('bridgeclip-photo-analysis-')
  t.after(cleanup)
  const { electron } = fakeElectron(dir)
  const mod = loadMain("export * from './src/main/photo-analysis'; export * from './src/shared/photo-analysis'", {
    electron: { ...electron, ipcMain: { handle: () => {} } }
  })
  return { mod, temp: path.join(dir, 'temp') }
}

const face = {
  box: [0.4, 0.2, 0.2, 0.25], score: 0.93, roll: 2.5,
  landmarks: { right_eye: [0.45, 0.3], left_eye: [0.55, 0.3], nose: [0.5, 0.35], mouth_right: [0.46, 0.4], mouth_left: [0.54, 0.4] }
}
const crop = { box: [0.1, 0, 0.5, 1], all_faces_inside: true }
const summary = {
  width: 800, height: 600, faces: [face], skin_model: 'faces', has_subject: true,
  smart_crops: { basis: 'faces', crops: { '9:16': crop, '4:5': crop, '1:1': crop, '16:9': crop } }
}

test('worker summaries are accepted only in their documented, bounded shape', (t) => {
  const { mod } = load(t)
  const parsed = mod.parseWorkerSummary(summary)
  assert.equal(parsed.faces[0].landmarks.nose[0], 0.5)
  assert.equal(parsed.hasSubject, true)
  assert.deepEqual(parsed.smartCrops.crops['4:5'], { box: [0.1, 0, 0.5, 1], allFacesInside: true })
  assert.equal(parsed.autoAdjust, null, 'older engines send no auto_adjust')
  const auto = { basis: 'faces', exposure: 20, temperature: -15, tint: 3, shadows: 0, blacks: -10, whites: 5, notes: ['brighter', 'cooler', 'rm -rf /'] }
  assert.deepEqual(mod.parseWorkerSummary({ ...summary, auto_adjust: auto }).autoAdjust, { ...auto, notes: ['brighter', 'cooler'] })
  for (const bad of [{ ...auto, exposure: 101 }, { ...auto, tint: 1.5 }, { ...auto, basis: 'x' }, { ...auto, notes: 'brighter' }]) {
    assert.equal(mod.parseWorkerSummary({ ...summary, auto_adjust: bad }).autoAdjust, null)
  }
  const bad = [
    null, { ...summary, width: 0 }, { ...summary, width: 9000 }, { ...summary, skin_model: 'magic' },
    { ...summary, faces: [{ ...face, box: [0, 0, 2, 0] }] },
    { ...summary, faces: [{ ...face, landmarks: { ...face.landmarks, nose: [0.5] } }] },
    { ...summary, faces: [{ ...face, roll: Number.NaN }] },
    { ...summary, faces: new Array(17).fill(face) },
    { ...summary, smart_crops: undefined },
    { ...summary, smart_crops: { ...summary.smart_crops, basis: 'guess' } },
    { ...summary, smart_crops: { basis: 'faces', crops: { ...summary.smart_crops.crops, '1:1': { box: [0, 0, 0, 1], all_faces_inside: true } } } },
    { ...summary, smart_crops: { basis: 'faces', crops: { '9:16': crop } } }
  ]
  for (const value of bad) assert.throws(() => mod.parseWorkerSummary(value), /Invalid photo analysis/)
})

test('image signatures: only PNG, JPEG and WebP reach the worker', (t) => {
  const { mod } = load(t)
  assert.equal(mod.imageExtension(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'png')
  assert.equal(mod.imageExtension(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'jpg')
  assert.equal(mod.imageExtension(new Uint8Array(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))), 'webp')
  assert.equal(mod.imageExtension(new Uint8Array(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))), null)
  assert.equal(mod.imageExtension(new Uint8Array(Buffer.from('GIF89a'))), null)
})

test('invalid input is refused before any worker or temp directory is created', async (t) => {
  const { mod, temp } = load(t)
  assert.deepEqual((await mod.analyzePhoto('not bytes')).error, 'invalid')
  assert.deepEqual((await mod.analyzePhoto(new Uint8Array())).error, 'invalid')
  assert.equal((await mod.analyzePhoto(new Uint8Array(Buffer.from('GIF89a....')))).error, 'unsupported_image')
  const huge = new Uint8Array(mod.PHOTO_ANALYSIS_MAX_BYTES + 1)
  huge.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal((await mod.analyzePhoto(huge)).error, 'image_too_large')
  assert.ok(!fs.existsSync(temp) || fs.readdirSync(temp).length === 0)
})

function enginePython() {
  for (const candidate of ['engine/.venv/bin/python', 'engine/venv/bin/python']) {
    const python = path.join(ROOT, candidate)
    if (fs.existsSync(python) && spawnSync(python, ['-c', 'import cv2, numpy'], { timeout: 30000 }).status === 0) return python
  }
  return null
}

test('a real image round-trips through the worker and the temp directory is removed', { skip: !enginePython() && 'engine venv with OpenCV not installed' }, async (t) => {
  const { mod, temp } = load(t)
  // A plain grey PNG written by the engine's own OpenCV: no faces, generic skin model.
  const { dir, cleanup } = tempDir('bridgeclip-photo-src-')
  t.after(cleanup)
  const png = path.join(dir, 'grey.png')
  const made = spawnSync(enginePython(), ['-c', `import cv2, numpy as np; cv2.imwrite(${JSON.stringify(png)}, np.full((90, 160, 3), 128, np.uint8))`])
  assert.equal(made.status, 0, String(made.stderr))
  const result = await mod.analyzePhoto(new Uint8Array(fs.readFileSync(png)))
  assert.equal(result.ok, true, result.message)
  assert.equal(result.analysis.width, 160)
  assert.equal(result.analysis.height, 90)
  assert.deepEqual(result.analysis.faces, [])
  assert.equal(result.analysis.skinModel, 'generic')
  assert.equal(result.analysis.subjectMask, null)
  assert.equal(result.analysis.smartCrops.basis, 'center')
  assert.equal(mod.imageExtension(result.analysis.skinMask), 'png')
  assert.deepEqual(fs.readdirSync(temp), [])
})
