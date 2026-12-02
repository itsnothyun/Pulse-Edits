const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildApp, launchApp } = require('../zernio/support/electron-app.cjs')

test('Photo Editor renders WebGL2 4-pass Flash filters, presets, compare, and full-res export without errors', { timeout: 90000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-photo-e2e-'))
  const session = await launchApp({
    appDir: buildApp(path.join(root, 'app')),
    userDataDir: path.join(root, 'user-data')
  })
  t.after(async () => {
    await session.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const { page } = session
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => {
    pageErrors.push(err.message)
  })

  // Navigate to Stills via sidebar
  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await page.getByRole('region', { name: 'All photos' }).waitFor({ state: 'visible' })

  // Open the procedural night-portrait fixture through the native file dialog, like a user would.
  const portrait = path.join(__dirname, '..', 'fixtures', 'photo', 'night-portrait.jpg')
  await session.app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, portrait)
  await page.getByRole('button', { name: 'Open Photo', exact: true }).first().click()
  await page.getByText('960×1200').waitFor({ state: 'visible' })

  const sampleCanvasPixelStats = async () =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas[aria-label="Photo editor GPU preview canvas"]')
      if (!canvas) throw new Error('Photo canvas missing')
      const out = document.createElement('canvas')
      out.width = 64
      out.height = 80
      const ctx = out.getContext('2d')
      ctx.drawImage(canvas, 0, 0, out.width, out.height)
      const data = ctx.getImageData(0, 0, out.width, out.height).data
      let sumR = 0, sumG = 0, sumB = 0
      // Sample center face region (approx 35..65% x, 28..52% y)
      let faceR = 0, faceG = 0, faceB = 0, faceCount = 0
      for (let y = 0; y < out.height; y++) {
        for (let x = 0; x < out.width; x++) {
          const idx = (y * out.width + x) * 4
          sumR += data[idx]
          sumG += data[idx + 1]
          sumB += data[idx + 2]
          if (x >= 22 && x <= 42 && y >= 22 && y <= 42) {
            faceR += data[idx]
            faceG += data[idx + 1]
            faceB += data[idx + 2]
            faceCount++
          }
        }
      }
      const total = out.width * out.height
      return {
        width: canvas.width,
        height: canvas.height,
        meanR: sumR / total,
        meanG: sumG / total,
        meanB: sumB / total,
        faceR: faceR / faceCount,
        faceG: faceG / faceCount,
        faceB: faceB / faceCount
      }
    })

  // Wait briefly for initial RAF render
  await page.waitForTimeout(200)
  const originalStats = await sampleCanvasPixelStats()
  assert.equal(originalStats.width, 960)
  assert.equal(originalStats.height, 1200)
  assert.ok(originalStats.faceR > 80, `expected rendered portrait face pixels, got faceR=${originalStats.faceR}`)

  // Verify live WebGL preset thumbnails rendered
  const thumbCount = await page.locator('.photo-preset-grid img').count()
  assert.ok(thumbCount >= 6, `expected live Flash preset thumbnails, found ${thumbCount}`)

  // Apply Spotlight preset & verify face brightness increases cleanly
  await page.locator('.photo-preset-grid').getByRole('button', { name: /^Spotlight/i }).click()
  await page.waitForTimeout(150)
  const aiFlashStats = await sampleCanvasPixelStats()
  assert.ok(
    aiFlashStats.faceR > originalStats.faceR + 12,
    `Spotlight should illuminate subject face: before=${originalStats.faceR.toFixed(1)}, after=${aiFlashStats.faceR.toFixed(1)}`
  )

  // Switch to Clear Light & verify cooler blue lift vs original
  await page.locator('.photo-preset-grid').getByRole('button', { name: /^Clear Light/i }).click()
  await page.waitForTimeout(150)
  const coolStats = await sampleCanvasPixelStats()
  assert.ok(
    coolStats.faceB > originalStats.faceB + 15,
    `Clear Light should lift cool porcelain clarity: before=${originalStats.faceB.toFixed(1)}, after=${coolStats.faceB.toFixed(1)}`
  )

  // Switch to Pocket Flash & Street Flash to confirm zero shader/runtime errors across presets
  await page.locator('.photo-preset-grid').getByRole('button', { name: /^Pocket Flash/i }).click()
  await page.waitForTimeout(100)
  await page.locator('.photo-preset-grid').getByRole('button', { name: /^Street Flash/i }).click()
  await page.waitForTimeout(100)

  // Switch to Spotlight tab, verify Flash Intensity, Catchlights, and interactive 3D Flash Direction Handle
  await page.getByRole('tab', { name: 'Spotlight', exact: true }).click()
  const intensitySlider = page.getByLabel('Flash Intensity')
  await intensitySlider.waitFor({ state: 'visible' })
  await intensitySlider.fill('95')
  const catchlightsSlider = page.getByLabel('Eye Catchlights')
  await catchlightsSlider.waitFor({ state: 'visible' })
  await catchlightsSlider.fill('45')
  await page.waitForTimeout(120)

  // Verify on-canvas Flash Direction Handle drags smoothly and updates readout, then resets via Center
  const flashHandle = page.getByTestId('flash-direction-handle')
  await flashHandle.waitFor({ state: 'visible' })
  const handleBox = await flashHandle.boundingBox()
  assert.ok(handleBox, 'Flash direction handle should have layout bounds')
  const readout = page.getByTestId('flash-direction-readout')
  const beforeAngleText = await readout.textContent()
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(handleBox.x + handleBox.width / 2 - 90, handleBox.y + handleBox.height / 2 - 40, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(120)
  const afterAngleText = await readout.textContent()
  assert.notEqual(afterAngleText, beforeAngleText, `Flash angle readout should update after dragging handle: ${afterAngleText}`)
  await page.getByRole('button', { name: 'Center', exact: true }).click()
  await page.waitForTimeout(100)
  assert.match(await readout.textContent(), /Frontal/)

  // Verify External Relighting Engine upload disclosure & main-process keychain UI
  await page.getByRole('button', { name: /Relighting Engine/i }).click()
  await page.getByRole('radio', { name: 'Neural API' }).click()
  await page.getByText(/External Upload Notice/i).waitFor({ state: 'visible' })
  await page.getByText(/I understand my photo will be uploaded/i).waitFor({ state: 'visible' })
  await page.getByText(/Bearer Token \(Main Keychain\)/i).waitFor({ state: 'visible' })
  await page.getByRole('radio', { name: 'Local GPU' }).click()
  await page.getByRole('button', { name: /Relighting Engine/i }).click()

  // Exercise Mask Brush / Eraser painting on canvas, then clear mask
  await page.getByRole('button', { name: 'Mask', exact: true }).click()
  const canvasBox = await page.locator('canvas[aria-label="Photo editor GPU preview canvas"]').boundingBox()
  assert.ok(canvasBox, 'Photo canvas should have layout bounds')
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.45)
  await page.mouse.down()
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.55, canvasBox.y + canvasBox.height * 0.48, { steps: 5 })
  await page.mouse.up()
  await page.waitForTimeout(100)
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await page.getByRole('button', { name: 'Mask', exact: true }).click()
  await page.waitForTimeout(80)

  // Toggle Before / After Split Compare
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  await page.getByRole('button', { name: /Drag Before and After split divider/i }).waitFor({ state: 'visible' })
  await page.getByText('Before', { exact: true }).waitFor({ state: 'visible' })
  await page.getByText('After', { exact: true }).waitFor({ state: 'visible' })
  await page.getByRole('button', { name: 'Split', exact: true }).click()

  // Switch to Clean tab and adjust Skin Smooth & Under-Eye Lift controls
  await page.getByRole('tab', { name: 'Clean', exact: true }).click()
  const skinSmoothSlider = page.getByLabel('Skin Smooth')
  await skinSmoothSlider.waitFor({ state: 'visible' })
  await skinSmoothSlider.fill('55')
  const underEyeSlider = page.getByLabel('Under-Eye Lift')
  await underEyeSlider.waitFor({ state: 'visible' })
  await underEyeSlider.fill('40')
  await page.getByLabel(/Anti-Yellowing/i).waitFor({ state: 'visible' })
  await page.waitForTimeout(120)

  // Copy Recipe -> Reset -> Paste Recipe -> Verify restored values & single Undo
  await page.getByRole('button', { name: 'Copy Recipe', exact: true }).click()
  await page.getByText('Recipe copied').waitFor({ state: 'visible' })
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await page.waitForTimeout(100)
  assert.equal(await skinSmoothSlider.inputValue(), '0')
  assert.equal(await underEyeSlider.inputValue(), '0')
  await page.getByRole('button', { name: 'Paste Recipe', exact: true }).click()
  await page.getByText('Recipe pasted').waitFor({ state: 'visible' })
  await page.waitForTimeout(120)
  assert.equal(await skinSmoothSlider.inputValue(), '55')
  assert.equal(await underEyeSlider.inputValue(), '40')

  // Verify single Undo reverts the pasted recipe cleanly
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await page.waitForTimeout(100)
  assert.equal(await skinSmoothSlider.inputValue(), '0')
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await page.waitForTimeout(100)
  assert.equal(await skinSmoothSlider.inputValue(), '55')

  // Verify malformed clipboard JSON is safely ignored without mutating editState
  await session.app.evaluate(({ clipboard }) => clipboard.writeText('{not-valid-json'))
  await page.getByRole('button', { name: 'Paste Recipe', exact: true }).click()
  await page.getByText(/Clipboard JSON could not be parsed/i).waitFor({ state: 'visible' })
  assert.equal(await skinSmoothSlider.inputValue(), '55')

  await page.getByRole('tab', { name: 'Adjust', exact: true }).click()
  await page.getByLabel('Exposure', { exact: true }).waitFor({ state: 'visible' })

  // Verify resolution-independent parity between preview canvas and offscreen FBO PNG export
  const exportedPngPath = path.join(root, 'parity-export.png')
  await session.app.evaluate(({ dialog }, savePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: savePath })
  }, exportedPngPath)
  const previewBeforeExport = await sampleCanvasPixelStats()

  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await page.getByRole('heading', { name: 'Export still' }).waitFor({ state: 'visible' })
  await page.getByText(/Native output · 960 × 1200 px/).waitFor({ state: 'visible' })
  const exportDialog = page.getByRole('dialog')
  await exportDialog.getByRole('radio', { name: /PNG/ }).click()
  await exportDialog.getByRole('button', { name: /Export|Save|Download/ }).last().click()
  await exportDialog.waitFor({ state: 'hidden', timeout: 30000 })

  const exportedDataUrl = `data:image/png;base64,${fs.readFileSync(exportedPngPath).toString('base64')}`
  const exportedStats = await page.evaluate(async (src) => {
    const img = new Image()
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = src })
    const out = document.createElement('canvas')
    out.width = 64
    out.height = 80
    const ctx = out.getContext('2d')
    ctx.drawImage(img, 0, 0, out.width, out.height)
    const data = ctx.getImageData(0, 0, out.width, out.height).data
    let sumR = 0, sumG = 0, sumB = 0, faceR = 0, faceG = 0, faceB = 0, faceCount = 0
    for (let y = 0; y < out.height; y++) {
      for (let x = 0; x < out.width; x++) {
        const idx = (y * out.width + x) * 4
        sumR += data[idx]; sumG += data[idx + 1]; sumB += data[idx + 2]
        if (x >= 22 && x <= 42 && y >= 22 && y <= 42) {
          faceR += data[idx]; faceG += data[idx + 1]; faceB += data[idx + 2]; faceCount++
        }
      }
    }
    const total = out.width * out.height
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      meanR: sumR / total,
      meanG: sumG / total,
      meanB: sumB / total,
      faceR: faceR / faceCount,
      faceG: faceG / faceCount,
      faceB: faceB / faceCount
    }
  }, exportedDataUrl)
  assert.equal(exportedStats.width, 960)
  assert.equal(exportedStats.height, 1200)
  assert.ok(Math.abs(exportedStats.faceR - previewBeforeExport.faceR) < 3, `Preview vs export faceR drift: ${previewBeforeExport.faceR} vs ${exportedStats.faceR}`)
  assert.ok(Math.abs(exportedStats.faceG - previewBeforeExport.faceG) < 3, `Preview vs export faceG drift: ${previewBeforeExport.faceG} vs ${exportedStats.faceG}`)
  assert.ok(Math.abs(exportedStats.faceB - previewBeforeExport.faceB) < 3, `Preview vs export faceB drift: ${previewBeforeExport.faceB} vs ${exportedStats.faceB}`)

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
})
