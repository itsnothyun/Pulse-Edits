const assert = require('node:assert/strict')
const { test } = require('node:test')
const path = require('node:path')
const vm = require('node:vm')
const { buildSync } = require('esbuild')

const bundled = buildSync({
  stdin: {
    contents: `
      export * from './src/renderer/lib/photo/types';
      export * from './src/renderer/lib/photo/color-science';
      export * from './src/renderer/lib/photo/lut';
      export * from './src/renderer/lib/photo/presets';
      export * from './src/renderer/lib/photo/studio-looks';
      export * from './src/renderer/lib/photo/recipe';
      export { usePhotoEditorStore } from './src/renderer/store/use-photo-editor-store';
    `,
    resolveDir: path.resolve(__dirname, '..'),
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  write: false
}).outputFiles[0].text

function loadPhotoModules(initialStorage = {}) {
  const storage = new Map(Object.entries(initialStorage))
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)) },
    removeItem: (k) => { storage.delete(k) }
  }
  const mod = { exports: {} }
  vm.runInNewContext(bundled, {
    module: mod,
    exports: mod.exports,
    require,
    localStorage,
    window: { bridgeclip: {} }
  })
  return { ...mod.exports, _storage: storage }
}

function loadMainPhotoModule(fetchImpl, { apiKey = '' } = {}) {
  const code = buildSync({
    stdin: {
      contents: "export * from './src/main/photo-editor'",
      resolveDir: path.resolve(__dirname, '..'),
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    write: false
  }).outputFiles[0].text

  const mod = { exports: {} }
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id === 'electron') {
        return {
          app: { isReady: () => false },
          BrowserWindow: {},
          clipboard: { readText: () => '', writeText: () => {} },
          dialog: {},
          ipcMain: { handle() {} },
          safeStorage: { isEncryptionAvailable: () => false }
        }
      }
      return require(id)
    },
    process: { ...process, env: { ...process.env, BRIDGECLIP_RELIGHT_API_KEY: apiKey } },
    URL,
    Buffer,
    AbortController,
    Response,
    Headers,
    ReadableStream,
    setTimeout,
    clearTimeout,
    fetch: fetchImpl
  })
  return mod.exports
}

test('3D LUT identity table and trilinear interpolation stay accurate without banding', () => {
  const { getBuiltinLut, sample3DLut, buildProceduralLut } = loadPhotoModules()
  const idLut = getBuiltinLut('none', 32)
  assert.equal(idLut.size, 32)
  assert.equal(idLut.data.length, idLut.width * idLut.height * 4)

  const samples = [
    [0, 0, 0],
    [1, 1, 1],
    [0.5, 0.5, 0.5],
    [0.78, 0.58, 0.44],
    [0.13, 0.67, 0.91]
  ]
  for (const [r, g, b] of samples) {
    const [or, og, ob] = sample3DLut(idLut, r, g, b)
    assert.ok(Math.abs(or - r) < 0.008, `red mismatch for ${r}: ${or}`)
    assert.ok(Math.abs(og - g) < 0.008, `green mismatch for ${g}: ${og}`)
    assert.ok(Math.abs(ob - b) < 0.008, `blue mismatch for ${b}: ${ob}`)
  }

  // Verify true trilinear interpolation at an interior midpoint on a tiny 2^3 cube
  const linearCube = buildProceduralLut('linear-2', (r, g, b) => [r, g * 0.5, 1 - b], 2)
  const [mr, mg, mb] = sample3DLut(linearCube, 0.25, 0.5, 0.75)
  assert.ok(Math.abs(mr - 0.25) < 0.01)
  assert.ok(Math.abs(mg - 0.25) < 0.01)
  assert.ok(Math.abs(mb - 0.25) < 0.01)
})

test('.cube 3D LUT parser parses valid cubes and rejects malformed or 1D files', () => {
  const { parseCubeLut, sample3DLut } = loadPhotoModules()
  const cubeText = [
    '# Sample 2x2x2 cube inverting red',
    'TITLE "Test Invert Red"',
    'LUT_3D_SIZE 2',
    'DOMAIN_MIN 0.0 0.0 0.0',
    'DOMAIN_MAX 1.0 1.0 1.0',
    // b=0, g=0, r=0..1
    '1.0 0.0 0.0',
    '0.0 0.0 0.0',
    // b=0, g=1, r=0..1
    '1.0 1.0 0.0',
    '0.0 1.0 0.0',
    // b=1, g=0, r=0..1
    '1.0 0.0 1.0',
    '0.0 0.0 1.0',
    // b=1, g=1, r=0..1
    '1.0 1.0 1.0',
    '0.0 1.0 1.0'
  ].join('\n')

  const parsed = parseCubeLut(cubeText)
  assert.equal(parsed.title, 'Test Invert Red')
  assert.equal(parsed.size, 2)
  const [r, g, b] = sample3DLut(parsed, 0.2, 0.6, 0.8)
  assert.ok(Math.abs(r - 0.8) < 0.01)
  assert.ok(Math.abs(g - 0.6) < 0.01)
  assert.ok(Math.abs(b - 0.8) < 0.01)

  assert.throws(() => parseCubeLut('LUT_1D_SIZE 256\n0 0 0'), /1D .cube/)
  assert.throws(() => parseCubeLut('TITLE "Missing size"\n0 0 0'), /Missing LUT_3D_SIZE/)
  assert.throws(() => parseCubeLut('LUT_3D_SIZE 4\n0 0 0\n1 1 1'), /Incomplete .cube/)
})

test('signature Spotlight 3D LUTs exhibit expected color science characteristics', () => {
  const { getBuiltinLut, sample3DLut } = loadPhotoModules()
  const clearLight = getBuiltinLut('cool-white-flash', 16)
  const pocketFlash = getBuiltinLut('canon-flash', 16)
  const streetFlash = getBuiltinLut('ricoh-flash', 16)

  // Warm yellowish skin sample
  const [cwR, cwG, cwB] = sample3DLut(clearLight, 0.78, 0.66, 0.44)
  // Clear Light lifts blue channel relative to yellow/green to clean up indoor cast
  assert.ok(cwB > 0.44 + 0.05, `expected Clear Light to lift blue on yellow skin, got ${cwB}`)
  assert.ok(cwR >= cwG, 'skin remains natural rather than cyan-shifted')

  // Pocket Flash retains warm rosy undertone (R > B strongly)
  const [caR, , caB] = sample3DLut(pocketFlash, 0.72, 0.56, 0.46)
  assert.ok(caR > 0.72, `expected Pocket Flash to enrich warm rosy skin, got ${caR}`)
  assert.ok(caR - caB > 0.24)

  // Street Flash deepens shadows & increases high-to-low tonal contrast
  const [rLow] = sample3DLut(streetFlash, 0.2, 0.2, 0.2)
  const [rHigh] = sample3DLut(streetFlash, 0.8, 0.8, 0.8)
  assert.ok(rHigh - rLow > 0.68, `expected Street Flash high contrast spread > 0.68, got ${rHigh - rLow}`)
})

test('skin probability, anti-yellowing, highlight roll-off, and skin gamut protection math', () => {
  const {
    computeSkinProbability,
    applyDeYellow,
    applyHighlightRollOff,
    applySkinGamutProtection,
    rgbLuma
  } = loadPhotoModules()

  // Natural skin tones across fair, medium, and deep complexions score high
  const fairSkin = computeSkinProbability(0.86, 0.69, 0.58)
  const mediumSkin = computeSkinProbability(0.75, 0.54, 0.40)
  const deepSkin = computeSkinProbability(0.45, 0.30, 0.22)
  assert.ok(fairSkin > 0.55, `fair skin score too low: ${fairSkin}`)
  assert.ok(mediumSkin > 0.65, `medium skin score too low: ${mediumSkin}`)
  assert.ok(deepSkin > 0.45, `deep skin score too low: ${deepSkin}`)

  // Non-skin colors (blue sky, neon green foliage, dark background) score near zero
  assert.ok(computeSkinProbability(0.15, 0.45, 0.88) < 0.05)
  assert.ok(computeSkinProbability(0.12, 0.78, 0.22) < 0.05)
  assert.ok(computeSkinProbability(0.04, 0.04, 0.06) < 0.05)

  // Anti-yellowing neutralizes yellow-green cast on skin midtones, leaves non-skin untouched
  const yellowSkin = { r: 0.76, g: 0.66, b: 0.42 }
  const cleaned = applyDeYellow(yellowSkin.r, yellowSkin.g, yellowSkin.b, 0.9, 0.8, 0.4)
  assert.ok(cleaned.b > yellowSkin.b + 0.04, 'de-yellow raises blue to neutralize yellow cast')
  assert.ok(cleaned.g < yellowSkin.g + 0.01, 'de-yellow trims excess yellow-green')
  const untouched = applyDeYellow(yellowSkin.r, yellowSkin.g, yellowSkin.b, 0, 0.8, 0.4)
  assert.deepEqual({ ...untouched }, yellowSkin)

  // Highlight roll-off compresses bright oily specular highlights cleanly without altering midtones
  const midtone = applyHighlightRollOff(0.42, 0.33, 0.26, 0.9, 0.8)
  assert.deepEqual({ ...midtone }, { r: 0.42, g: 0.33, b: 0.26 })
  const specular = { r: 0.98, g: 0.94, b: 0.88 }
  const rolled = applyHighlightRollOff(specular.r, specular.g, specular.b, 0.95, 0.85)
  assert.ok(rgbLuma(rolled.r, rolled.g, rolled.b) < rgbLuma(specular.r, specular.g, specular.b) - 0.04)
  assert.ok(rolled.r <= 1 && rolled.g <= 1 && rolled.b <= 1)

  // Skin gamut protection pulls an overly green-tinted LUT result back toward clean skin chroma
  const cleanSkin = { r: 0.78, g: 0.58, b: 0.46 }
  const greenCastLut = { r: 0.55, g: 0.74, b: 0.42 }
  const guarded = applySkinGamutProtection(
    cleanSkin.r, cleanSkin.g, cleanSkin.b,
    greenCastLut.r, greenCastLut.g, greenCastLut.b,
    0.95, 0.9
  )
  assert.ok(guarded.r > guarded.g, `skin protection should restore natural R > G, got R=${guarded.r}, G=${guarded.g}`)
  const nonSkin = applySkinGamutProtection(
    cleanSkin.r, cleanSkin.g, cleanSkin.b,
    greenCastLut.r, greenCastLut.g, greenCastLut.b,
    0, 0.9
  )
  assert.deepEqual({ ...nonSkin }, greenCastLut)
})

test('subject analyzer localizes an off-center portrait over a dim background', () => {
  const { analyzeImageSubject } = loadPhotoModules()
  const w = 64
  const h = 64
  const rgba = new Uint8Array(w * h * 4)

  // Fill with dim cool-dark night background
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 16
    rgba[i * 4 + 1] = 18
    rgba[i * 4 + 2] = 28
    rgba[i * 4 + 3] = 255
  }

  // Paint a warm skin-toned face circle centered around (0.35, 0.36)
  const cx = Math.round(w * 0.35)
  const cy = Math.round(h * 0.36)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= 9 * 9) {
        const p = (y * w + x) * 4
        rgba[p] = 204
        rgba[p + 1] = 152
        rgba[p + 2] = 114
      }
    }
  }

  const analysis = analyzeImageSubject(rgba, w, h)
  assert.ok(Math.abs(analysis.focusX - 0.35) < 0.08, `focusX expected ~0.35, got ${analysis.focusX}`)
  assert.ok(Math.abs(analysis.focusY - 0.36) < 0.08, `focusY expected ~0.36, got ${analysis.focusY}`)
  const faceMask = analysis.maskRgba[(cy * w + cx) * 4]
  const cornerMask = analysis.maskRgba[0]
  assert.ok(faceMask > cornerMask + 100, `subject mask should separate face (${faceMask}) from corner (${cornerMask})`)
})

test('curated preset library covers all Flash and Editorial presets with valid defaults', () => {
  const { PHOTO_PRESETS, BUILTIN_LUT_TRANSFORMS, getPresetById, buildStateFromPreset } = loadPhotoModules()
  const expectedIds = [
    'ai-flash', 'flash-pro', 'cool-white-flash', 'canon-flash', 'ricoh-flash', 'night-fill',
    'untouched-clean', 'porcelain-dew', 'soft-studio', 'warm-night', 'ccd-2004', 'film-glow', 'cinema-cool',
    'bare-bulb', 'dusk-fill', 'petal-light', 'darkroom', 'expired-roll'
  ]
  for (const id of expectedIds) {
    const preset = getPresetById(id)
    assert.ok(preset, `missing preset ${id}`)
    assert.ok(BUILTIN_LUT_TRANSFORMS[preset.lutId], `preset ${id} references unknown LUT ${preset.lutId}`)
    assert.ok(preset.name.length > 0 && preset.subtitle.length > 0 && preset.description.length > 0)
  }

  const aiFlash = getPresetById('ai-flash')
  assert.equal(aiFlash.flash.enabled, true)
  assert.equal(aiFlash.flash.intensity, 70, 'AI Flash defaults to the 60-80% sweet spot (70%)')

  const materialized = buildStateFromPreset(aiFlash, { focusX: 0.33, focusY: 0.28, focusRadius: 0.42 })
  assert.equal(materialized.flash.focusX, 0.33)
  assert.equal(materialized.flash.focusY, 0.28)
  assert.equal(materialized.flash.focusRadius, 0.42)
  assert.equal(materialized.flash.intensity, 70)
  assert.equal(PHOTO_PRESETS.filter((p) => p.category !== 'looks' && !p.id.startsWith('spot-')).length, expectedIds.length)

  // Verify third-party camera/app brand names are removed from user-facing preset labels while IDs stay backward-compatible
  for (const preset of PHOTO_PRESETS) {
    assert.doesNotMatch(`${preset.name} ${preset.subtitle} ${preset.description}`, /\b(meitu|canon|ricoh)\b/i, `brand name leaked in preset ${preset.id}`)
  }
  assert.equal(getPresetById('ai-flash').name, 'Spotlight')
  assert.equal(getPresetById('flash-pro').name, 'Key Light')
  assert.equal(getPresetById('cool-white-flash').name, 'Clear Light')
  assert.equal(getPresetById('canon-flash').name, 'Pocket Flash')
  assert.equal(getPresetById('ricoh-flash').name, 'Street Flash')
  assert.equal(getPresetById('night-fill').name, 'Night Fill')
})

test('studio looks are our own procedural grades: in range, ordered, smooth, distinct', () => {
  const { STUDIO_LOOK_TRANSFORMS, getBuiltinLut, sample3DLut } = loadPhotoModules()
  const ids = ['bare-bulb', 'dusk-fill', 'petal-light', 'darkroom', 'expired-roll']
  assert.deepEqual(Object.keys(STUDIO_LOOK_TRANSFORMS).sort(), [...ids].sort())
  const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
  const greyRamp = Array.from({ length: 33 }, (_, i) => i / 32)
  const signatures = []
  for (const id of ids) {
    const fn = STUDIO_LOOK_TRANSFORMS[id]
    let prev = -1
    for (const v of greyRamp) {
      const out = fn(v, v, v)
      for (const c of out) assert.ok(c >= 0 && c <= 1 && Number.isFinite(c), `${id} out of range at ${v}`)
      assert.ok(luma(out) >= prev - 1e-6, `${id} breaks tonal order at ${v}`)
      prev = luma(out)
    }
    // Neighbouring cells never jump (no banding) on a colourful diagonal.
    for (let i = 1; i <= 64; i++) {
      const a = fn((i - 1) / 64, 0.6 * (i - 1) / 64, 0.3 + 0.4 * (i - 1) / 64)
      const b = fn(i / 64, 0.6 * i / 64, 0.3 + 0.4 * i / 64)
      for (let ch = 0; ch < 3; ch++) assert.ok(Math.abs(a[ch] - b[ch]) < 0.06, `${id} jumps at step ${i}`)
    }
    // The baked LUT reproduces the grade.
    const lut = getBuiltinLut(id)
    assert.equal(lut.data.length, lut.width * lut.height * 4)
    const skin = [0.82, 0.6, 0.48]
    const want = fn(...skin)
    const got = sample3DLut(lut, ...skin)
    for (let ch = 0; ch < 3; ch++) assert.ok(Math.abs(want[ch] - got[ch]) < 0.02, `${id} LUT drifts from its grade`)
    signatures.push([...fn(0.2, 0.25, 0.35), ...fn(0.82, 0.6, 0.48), ...fn(0.5, 0.7, 0.3)])
  }
  const mono = STUDIO_LOOK_TRANSFORMS.darkroom(0.9, 0.2, 0.3)
  assert.ok(Math.abs(mono[0] - mono[2]) < 0.04, 'Darkroom is a monochrome')
  for (let i = 0; i < signatures.length; i++) {
    for (let j = i + 1; j < signatures.length; j++) {
      const d = Math.max(...signatures[i].map((v, k) => Math.abs(v - signatures[j][k])))
      assert.ok(d > 0.03, `${ids[i]} and ${ids[j]} look the same`)
    }
  }
})

test('edits saved with the retired look ids open with the look that took their slot', () => {
  const { getBuiltinLut, getPresetById } = loadPhotoModules()
  const pairs = {
    'extracted-flash': 'bare-bulb',
    'extracted-shadow': 'dusk-fill',
    'extracted-highlight': 'petal-light',
    'extracted-mono': 'darkroom',
    'extracted-invert': 'expired-roll'
  }
  for (const [legacy, current] of Object.entries(pairs)) {
    assert.equal(getPresetById(legacy).id, current)
    assert.equal(getBuiltinLut(legacy), getBuiltinLut(current))
  }
})

test('measureFaceSkinLuminance separates dim night faces from bright studio faces in OkLab L', () => {
  const { measureFaceSkinLuminance, rgbToOklabL } = loadPhotoModules()
  assert.ok(rgbToOklabL(0, 0, 0) === 0)
  assert.ok(Math.abs(rgbToOklabL(1, 1, 1) - 1) < 1e-4)

  const w = 64
  const h = 64
  const photo = new Uint8Array(w * h * 4)
  const mask = new Uint8Array(w * h * 4)

  // Left face box (dim night skin) vs right face box (bright studio skin)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      photo[p + 3] = 255
      mask[p + 3] = 255
      if (x >= 4 && x < 28 && y >= 12 && y < 44) {
        photo[p] = 72; photo[p + 1] = 44; photo[p + 2] = 28
        mask[p] = 255; mask[p + 1] = 240
      } else if (x >= 36 && x < 60 && y >= 12 && y < 44) {
        photo[p] = 220; photo[p + 1] = 178; photo[p + 2] = 148
        mask[p] = 255; mask[p + 1] = 240
      }
    }
  }

  // Right face box slightly larger -> sorted index 0; left face -> index 1
  const res = measureFaceSkinLuminance(photo, w, h, mask, w, h, [
    { box: [4 / w, 12 / h, 24 / w, 32 / h] },
    { box: [36 / w, 12 / h, 25 / w, 32 / h] }
  ])
  assert.equal(res.faceOkLumas.length, 2)
  assert.ok(res.faceOkLumas[0] > 0.70, `bright face OkLab L expected > 0.70, got ${res.faceOkLumas[0]}`)
  assert.ok(res.faceOkLumas[1] < 0.35, `dim face OkLab L expected < 0.35, got ${res.faceOkLumas[1]}`)
})

test('matte-gated flash lift and edge-aware night denoise protect silhouettes and jawlines', () => {
  const { computeFlashMatteGate, computeEdgeAwareDenoiseProtect } = loadPhotoModules()

  // Outer low-alpha matte skirt (< 0.38) receives zero flash lift on normal scenes -> no halo spill into background ring
  assert.equal(computeFlashMatteGate(0.0, 0.0), 0)
  assert.equal(computeFlashMatteGate(0.15, 0.0), 0)
  assert.equal(computeFlashMatteGate(0.34, 0.0), 0)
  assert.equal(computeFlashMatteGate(0.42, 0.0), 0)
  // Core subject and skin inside the silhouette receive full lift
  assert.equal(computeFlashMatteGate(0.85, 0.8), 1)
  assert.ok(computeFlashMatteGate(0.52, 0.7) > computeFlashMatteGate(0.52, 0.0), 'inner skin stays smoothly supported near contour')

  // Backlit dark subject lifted strongly against a brighter background bridges antialiased edge pixels
  // monotonically (no zero-lift dark "sticker" trough) while keeping pure background pixels at zero.
  const backlitPureBg = computeFlashMatteGate(0.15, 0.0, { srcOkL: 0.60, bgOkL: 0.60, localRefOkL: 0.24, headroom: 0.435 })
  assert.equal(backlitPureBg, 0, 'pure background pixel at bgOkL gets zero backlit edge lift')
  const backlitEdge1 = computeFlashMatteGate(0.18, 0.0, { srcOkL: 0.50, bgOkL: 0.60, localRefOkL: 0.24, headroom: 0.435 })
  const backlitEdge2 = computeFlashMatteGate(0.35, 0.0, { srcOkL: 0.44, bgOkL: 0.60, localRefOkL: 0.24, headroom: 0.435 })
  const backlitEdge3 = computeFlashMatteGate(0.55, 0.0, { srcOkL: 0.36, bgOkL: 0.60, localRefOkL: 0.24, headroom: 0.435 })
  assert.ok(backlitEdge1 > 0.1 && backlitEdge2 > backlitEdge1 && backlitEdge3 > backlitEdge2, 'backlit transition ramps monotonically')
  // Well-lit photo with low headroom never activates backlit edge lift in the outer ring
  const wellLitRing = computeFlashMatteGate(0.25, 0.0, { srcOkL: 0.60, bgOkL: 0.88, localRefOkL: 0.54, headroom: 0.135 })
  assert.equal(wellLitRing, 0, 'well-lit scene keeps outer skirt strictly zero to avoid halos')

  // Flat noisy night cheek (low coherent Sobel gradient & zero matte gradient) gets full grain denoising (~1.0)
  const flatCheek = computeEdgeAwareDenoiseProtect(0.04, 0.0, 0.0, 1.0)
  assert.ok(flatCheek > 0.95, `expected flat night cheek protection near 1.0 for full denoise, got ${flatCheek}`)

  // Strong jawline / facial contour gradient attenuates luma smoothing sharply (< 0.2) to prevent plastic blur
  const jawlineLumaEdge = computeEdgeAwareDenoiseProtect(0.24, 0.0, 0.0, 1.0)
  assert.ok(jawlineLumaEdge < 0.15, `expected strong jawline luma edge protection < 0.15, got ${jawlineLumaEdge}`)

  // Subject silhouette boundary also attenuates smoothing even when luma contrast is moderate
  const matteBoundary = computeEdgeAwareDenoiseProtect(0.05, 0.35, 0.0, 1.0)
  assert.ok(matteBoundary < 0.15, `expected matte boundary protection < 0.15, got ${matteBoundary}`)
})

test('photo editor store supports non-destructive undo/redo, section resets, custom presets, and frame handoff', () => {
  const { usePhotoEditorStore, getPresetById } = loadPhotoModules()
  const store = usePhotoEditorStore.getState()

  // Initial clean state
  assert.equal(store.editState.flash.enabled, false)
  assert.equal(store.canUndo(), false)
  assert.equal(store.canRedo(), false)

  // Apply Cool White Flash preset
  store.applyPreset(getPresetById('cool-white-flash'))
  assert.equal(usePhotoEditorStore.getState().editState.flash.enabled, true)
  assert.equal(usePhotoEditorStore.getState().editState.skin.deYellow, 64)
  assert.equal(usePhotoEditorStore.getState().canUndo(), true)

  // Tweak adjustment with history snapshot
  usePhotoEditorStore.getState().pushHistorySnapshot()
  usePhotoEditorStore.getState().updateAdjustments({ contrast: 32 })
  assert.equal(usePhotoEditorStore.getState().editState.adjustments.contrast, 32)

  // Undo restores preset's contrast; Redo brings 32 back
  usePhotoEditorStore.getState().undo()
  assert.equal(usePhotoEditorStore.getState().editState.adjustments.contrast, 10)
  assert.equal(usePhotoEditorStore.getState().canRedo(), true)
  usePhotoEditorStore.getState().redo()
  assert.equal(usePhotoEditorStore.getState().editState.adjustments.contrast, 32)

  // Section reset clears only skin without resetting flash or adjustments
  usePhotoEditorStore.getState().resetSection('skin')
  assert.equal(usePhotoEditorStore.getState().editState.skin.deYellow, 0)
  assert.equal(usePhotoEditorStore.getState().editState.flash.enabled, true)
  assert.equal(usePhotoEditorStore.getState().editState.adjustments.contrast, 32)

  // Custom preset save, resetAll (preserving focus), and re-apply
  usePhotoEditorStore.getState().updateFlash({ focusX: 0.41, focusY: 0.37 })
  const saved = usePhotoEditorStore.getState().saveCustomPreset('My Street Flash')
  usePhotoEditorStore.getState().resetAll(true)
  assert.equal(usePhotoEditorStore.getState().editState.flash.enabled, false)
  assert.equal(usePhotoEditorStore.getState().editState.flash.focusX, 0.41)

  usePhotoEditorStore.getState().applyCustomPreset(saved)
  assert.equal(usePhotoEditorStore.getState().editState.adjustments.contrast, 32)
  usePhotoEditorStore.getState().deleteCustomPreset(saved.id)
  assert.equal(usePhotoEditorStore.getState().customPresets.length, 0)

  // Video-to-photo frame import queue
  usePhotoEditorStore.getState().queuePhotoImport({ dataUrl: 'data:image/png;base64,AAAA', name: 'clip-frame.png' })
  const consumed = usePhotoEditorStore.getState().consumePendingImport()
  assert.deepEqual({ ...consumed }, { dataUrl: 'data:image/png;base64,AAAA', name: 'clip-frame.png' })
  assert.equal(usePhotoEditorStore.getState().consumePendingImport(), null)
})

test('portable photo edit recipes serialize, sanitize, copy/paste across photos, and undo in one step', () => {
  const {
    usePhotoEditorStore,
    getPresetById,
    createPhotoEditRecipe,
    serializePhotoEditRecipe,
    parsePhotoEditRecipe
  } = loadPhotoModules({
    'bridgeclip.photo.relightConfig.v1': JSON.stringify({
      mode: 'external-api',
      endpointUrl: 'http://127.0.0.1:8189/relight',
      apiKey: 'leaked-legacy-key',
      model: 'ic-light'
    })
  })

  // Legacy plaintext apiKey is scrubbed out of renderer store state immediately
  const initialConfig = usePhotoEditorStore.getState().relightConfig
  assert.equal(Object.hasOwn(initialConfig, 'apiKey'), false)
  assert.equal(initialConfig.uploadConsent, false)

  // Dial in edits on Photo A (with Photo A's subject focus)
  usePhotoEditorStore.getState().updateFlash({ focusX: 0.28, focusY: 0.31, focusRadius: 0.36 })
  usePhotoEditorStore.getState().applyPreset(getPresetById('cool-white-flash'))
  usePhotoEditorStore.getState().updateFlash({ lightX: -0.45, lightY: 0.52, catchlights: 40 })
  usePhotoEditorStore.getState().updateSkin({ skinSmoothing: 42, underEyeLift: 35 })
  usePhotoEditorStore.getState().updateAdjustments({ contrast: 24, exposure: 12 })

  const copied = usePhotoEditorStore.getState().copyRecipe()
  const serialized = serializePhotoEditRecipe(copied)
  assert.equal(Object.hasOwn(copied.flash, 'focusX'), false, 'recipe excludes photo-specific focusX')
  assert.equal(Object.hasOwn(copied.flash, 'focusY'), false, 'recipe excludes photo-specific focusY')
  assert.equal(Object.hasOwn(copied.flash, 'focusRadius'), false, 'recipe excludes photo-specific focusRadius')

  const parsed = parsePhotoEditRecipe(serialized)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.recipe.flash.lightX, -0.45)
  assert.equal(parsed.recipe.flash.catchlights, 40)
  assert.equal(parsed.recipe.skin.skinSmoothing, 42)
  assert.equal(parsed.recipe.skin.underEyeLift, 35)

  // Simulate switching to Photo B with a different subject position and clean state
  usePhotoEditorStore.getState().resetAll(false)
  usePhotoEditorStore.getState().updateFlash({ focusX: 0.72, focusY: 0.44, focusRadius: 0.55 })
  const pastLenBeforePaste = usePhotoEditorStore.getState().past.length

  const pasted = usePhotoEditorStore.getState().pasteRecipe(parsed.recipe)
  assert.equal(pasted, true)
  const afterPaste = usePhotoEditorStore.getState()
  assert.equal(afterPaste.past.length, pastLenBeforePaste + 1, 'paste pushes exactly one undo step')
  assert.equal(afterPaste.editState.flash.focusX, 0.72, 'target photo focusX preserved')
  assert.equal(afterPaste.editState.flash.focusY, 0.44, 'target photo focusY preserved')
  assert.equal(afterPaste.editState.flash.focusRadius, 0.55, 'target photo focusRadius preserved')
  assert.equal(afterPaste.editState.flash.lightX, -0.45)
  assert.equal(afterPaste.editState.flash.lightY, 0.52)
  assert.equal(afterPaste.editState.flash.catchlights, 40)
  assert.equal(afterPaste.editState.skin.skinSmoothing, 42)
  assert.equal(afterPaste.editState.skin.underEyeLift, 35)
  assert.equal(afterPaste.editState.adjustments.contrast, 24)
  assert.equal(afterPaste.activePresetId, 'cool-white-flash')

  // Single Undo reverts the entire pasted recipe cleanly
  usePhotoEditorStore.getState().undo()
  assert.equal(usePhotoEditorStore.getState().editState.flash.enabled, false)
  assert.equal(usePhotoEditorStore.getState().editState.skin.skinSmoothing, 0)

  // Invalid clipboard text and out-of-range fields are rejected / clamped safely
  assert.equal(parsePhotoEditRecipe('hello world').ok, false)
  assert.equal(parsePhotoEditRecipe('{broken json').ok, false)
  assert.equal(parsePhotoEditRecipe(JSON.stringify({ type: 'other', version: 1 })).ok, false)
  const outOfRange = createPhotoEditRecipe(afterPaste.editState, 'cool-white-flash')
  outOfRange.flash.intensity = 999
  outOfRange.flash.lightX = -5
  outOfRange.skin.skinSmoothing = -20
  const sanitized = parsePhotoEditRecipe(JSON.stringify(outOfRange))
  assert.equal(sanitized.ok, true)
  assert.equal(sanitized.recipe.flash.intensity, 100)
  assert.equal(sanitized.recipe.flash.lightX, -1)
  assert.equal(sanitized.recipe.skin.skinSmoothing, 0)
})

test('external neural relight bridge validates URLs/payloads, uses main-process key, and returns sanitized fallback errors', async () => {
  let receivedHeaders = null
  let receivedRedirect = null
  const mockFetch = async (_url, init) => {
    receivedHeaders = init.headers
    receivedRedirect = init.redirect
    return new Response(JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }
  const { callExternalRelightEndpoint } = loadMainPhotoModule(mockFetch, { apiKey: 'main-env-secret' })

  // Reject unsafe schemes
  const badScheme = await callExternalRelightEndpoint({
    endpointUrl: 'file:///etc/passwd',
    model: 'ic-light',
    imageDataUrl: 'data:image/png;base64,AAAA',
    strength: 0.7,
    preserveBackground: 0.8
  })
  assert.equal(badScheme.ok, false)
  assert.match(badScheme.error, /HTTP or HTTPS/)

  // Reject renderer-supplied apiKey
  const rendererKey = await callExternalRelightEndpoint({
    endpointUrl: 'http://127.0.0.1:8189/relight',
    apiKey: 'should-not-come-from-renderer',
    model: 'ic-light',
    imageDataUrl: 'data:image/png;base64,AAAA',
    strength: 0.7,
    preserveBackground: 0.78
  })
  assert.equal(rendererKey.ok, false)
  assert.match(rendererKey.error, /main process/)

  // Valid request succeeds, disables redirects, and injects Bearer token from main process
  const ok = await callExternalRelightEndpoint({
    endpointUrl: 'http://127.0.0.1:8189/relight',
    model: 'ic-light',
    imageDataUrl: 'data:image/png;base64,AAAA',
    strength: 0.7,
    preserveBackground: 0.78
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.relitImageDataUrl, 'data:image/png;base64,iVBORw0KGgo=')
  assert.equal(receivedHeaders.Authorization, 'Bearer main-env-secret')
  assert.equal(receivedRedirect, 'error')

  // HTTP 500 returns clean sanitized error for automatic local GPU fallback
  const failing = loadMainPhotoModule(async () => new Response('{}', { status: 500 }))
  const errRes = await failing.callExternalRelightEndpoint({
    endpointUrl: 'http://127.0.0.1:8189/relight',
    model: 'ic-light',
    imageDataUrl: 'data:image/png;base64,AAAA',
    strength: 0.7,
    preserveBackground: 0.78
  })
  assert.equal(errRes.ok, false)
  assert.match(errRes.error, /HTTP 500/)
})

test('Segmented keeps radiogroup default output unchanged and completes ARIA tablist/tabpanel wiring', () => {
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const uiCode = buildSync({
    stdin: {
      contents: `
        export { Segmented } from './src/renderer/components/ui/Segmented';
        export { PhotoInspector } from './src/renderer/components/photo/PhotoInspector';
      `,
      resolveDir: path.resolve(__dirname, '..'),
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    jsx: 'automatic',
    write: false
  }).outputFiles[0].text

  const mod = { exports: {} }
  const prevWindow = globalThis.window
  globalThis.window = { bridgeclip: {} }
  const originalUseSyncExternalStore = React.useSyncExternalStore
  React.useSyncExternalStore = (_subscribe, getSnapshot) => getSnapshot()
  try {
    new Function('module', 'exports', 'require', uiCode)(mod, mod.exports, require)
    const { Segmented, PhotoInspector } = mod.exports

    // 1. Default Segmented mode stays byte-identical: radiogroup/radio + aria-checked, no tab/panel attrs
    const defaultHtml = renderToStaticMarkup(
      React.createElement(Segmented, {
        label: 'Format',
        value: 'jpeg',
        onChange: () => {},
        options: [
          { value: 'png', label: 'PNG' },
          { value: 'jpeg', label: 'JPEG' }
        ]
      })
    )
    assert.match(defaultHtml, /role="radiogroup"/)
    assert.match(defaultHtml, /role="radio"[^>]*aria-checked="false"[^>]*tabindex="-1"/)
    assert.match(defaultHtml, /role="radio"[^>]*aria-checked="true"[^>]*tabindex="0"/)
    assert.doesNotMatch(defaultHtml, /role="tab"/)
    assert.doesNotMatch(defaultHtml, /aria-selected=/)
    assert.doesNotMatch(defaultHtml, /aria-controls=/)
    assert.doesNotMatch(defaultHtml, /\sid="/)

    // 2. Tablist mode emits complete ARIA tab semantics (role=tab, aria-selected, roving tabIndex, id + aria-controls)
    const tablistHtml = renderToStaticMarkup(
      React.createElement(Segmented, {
        role: 'tablist',
        idPrefix: 'stills',
        label: 'Inspector sections',
        value: 'adjust',
        onChange: () => {},
        options: [
          { value: 'presets', label: 'Presets' },
          { value: 'adjust', label: 'Adjust' }
        ]
      })
    )
    assert.match(tablistHtml, /role="tablist"/)
    assert.match(tablistHtml, /id="stills-tab-presets"[^>]*role="tab"[^>]*aria-selected="false"[^>]*aria-controls="stills-panel"[^>]*tabindex="-1"/)
    assert.match(tablistHtml, /id="stills-tab-adjust"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="stills-panel"[^>]*tabindex="0"/)
    assert.doesNotMatch(tablistHtml, /aria-checked=/)

    // 3. PhotoInspector wires its tablist to its tabpanel via aria-controls + aria-labelledby
    const inspectorHtml = renderToStaticMarkup(
      React.createElement(PhotoInspector, {
        tab: 'adjust',
        onTabChange: () => {},
        hasImage: true,
        thumbnails: {},
        analyzingFlash: false,
        relightStatus: null,
        pickingFocus: false,
        onTogglePickFocus: () => {},
        onResetFocus: () => {},
        onResetFlashDirection: () => {},
        onRunFlashAnalysis: () => {},
        onClearMask: () => {},
        onImportCube: () => {}
      })
    )
    const tabMatch = inspectorHtml.match(/id="([^"]+-tab-adjust)"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="([^"]+-panel)"/)
    assert.ok(tabMatch, 'expected active Adjust tab with id, role=tab, aria-selected=true, and aria-controls')
    const [, tabId, panelId] = tabMatch
    assert.match(
      inspectorHtml,
      new RegExp(`id="${panelId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*role="tabpanel"[^>]*aria-labelledby="${tabId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`),
      'expected inspector body to render role=tabpanel linked by id and aria-labelledby'
    )
  } finally {
    React.useSyncExternalStore = originalUseSyncExternalStore
    globalThis.window = prevWindow
  }
})
