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

  // Navigate to Photo Editor via sidebar
  await page.getByRole('button', { name: 'Photo', exact: true }).click()
  await page.getByRole('heading', { name: /Meitu-Style Photo & Flash Studio/i }).waitFor({ state: 'visible' })

  // Load built-in procedural Night Portrait sample into WebGL2 engine
  await page.getByRole('button', { name: /Try Sample Night Portrait/i }).click()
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

  // Apply AI Flash preset & verify face brightness increases cleanly
  await page.getByRole('button', { name: /AI Flash/i }).click()
  await page.waitForTimeout(150)
  const aiFlashStats = await sampleCanvasPixelStats()
  assert.ok(
    aiFlashStats.faceR > originalStats.faceR + 12,
    `AI Flash should illuminate subject face: before=${originalStats.faceR.toFixed(1)}, after=${aiFlashStats.faceR.toFixed(1)}`
  )

  // Switch to Cool White Flash (闪光冷白) & verify cooler blue lift vs original
  await page.getByRole('button', { name: /Cool White Flash/i }).click()
  await page.waitForTimeout(150)
  const coolStats = await sampleCanvasPixelStats()
  assert.ok(
    coolStats.faceB > originalStats.faceB + 15,
    `Cool White Flash should lift cool porcelain clarity: before=${originalStats.faceB.toFixed(1)}, after=${coolStats.faceB.toFixed(1)}`
  )

  // Switch to Canon Flash & Ricoh Flash to confirm zero shader/runtime errors across presets
  await page.getByRole('button', { name: /Canon Flash/i }).click()
  await page.waitForTimeout(100)
  await page.getByRole('button', { name: /Ricoh Flash/i }).click()
  await page.waitForTimeout(100)

  // Switch to Flash tab, verify Flash Intensity slider and adjust it
  await page.getByRole('tab', { name: 'Flash', exact: true }).click()
  const intensitySlider = page.getByLabel('Flash Intensity')
  await intensitySlider.waitFor({ state: 'visible' })
  await intensitySlider.fill('95')
  await page.waitForTimeout(120)

  // Toggle Before / After Split Compare
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  await page.getByRole('button', { name: /Drag Before and After split divider/i }).waitFor({ state: 'visible' })
  await page.getByText('Before', { exact: true }).waitFor({ state: 'visible' })
  await page.getByText('After', { exact: true }).waitFor({ state: 'visible' })

  // Switch to Clean and Adjust tabs and confirm sliders render cleanly
  await page.getByRole('tab', { name: 'Clean', exact: true }).click()
  await page.getByLabel(/Anti-Yellowing/i).waitFor({ state: 'visible' })
  await page.getByRole('tab', { name: 'Adjust', exact: true }).click()
  await page.getByLabel('Exposure', { exact: true }).waitFor({ state: 'visible' })

  // Open Export dialog and confirm full native resolution (960 × 1200 px)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await page.getByRole('heading', { name: /Export Full-Resolution Photo/i }).waitFor({ state: 'visible' })
  await page.getByText(/Native output · 960 × 1200 px/).waitFor({ state: 'visible' })
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()

  // Verify Undo works without errors
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await page.waitForTimeout(100)

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
})
