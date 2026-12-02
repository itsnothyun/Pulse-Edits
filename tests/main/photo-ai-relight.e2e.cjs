const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildApp, launchApp } = require('../zernio/support/electron-app.cjs')

const PORTRAIT = path.join(__dirname, '..', 'fixtures', 'photo', 'night-portrait.jpg')

test('Stills → Spotlight → AI relight: consent, OpenRouter call from main, light applied and removable', { timeout: 180000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-ai-relight-e2e-'))
  const userDataDir = path.join(root, 'user-data')
  fs.mkdirSync(userDataDir, { recursive: true })
  // A legacy (base64) key: the app re-saves it to the mock keychain on load.
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({
    version: 6, outputDirectory: path.join(userDataDir, 'BridgeClip'), pythonPath: 'python3',
    openrouterApiKey: Buffer.from('sk-or-e2e').toString('base64'), zernioApiKey: ''
  }))
  const session = await launchApp({ appDir: buildApp(path.join(root, 'app')), userDataDir })
  t.after(async () => { await session.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const { app, page } = session
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, PORTRAIT)

  // Mock OpenRouter inside main: the catalog, and a relit image that is a flat warm orange.
  await app.evaluate(({ nativeImage }) => {
    const w = 768, h = 960, bgra = Buffer.alloc(w * h * 4)
    for (let i = 0; i < w * h; i++) { bgra[i * 4] = 70; bgra[i * 4 + 1] = 150; bgra[i * 4 + 2] = 235; bgra[i * 4 + 3] = 255 }
    const relit = nativeImage.createFromBitmap(bgra, { width: w, height: h }).toPNG().toString('base64')
    const realFetch = globalThis.fetch
    globalThis.__aiRelightCalls = []
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url)
      const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
      if (u === 'https://openrouter.ai/api/v1/images/models') {
        return json({ data: [{ id: 'google/gemini-nano-banana-2.1', name: 'Nano Banana 2.1', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
          supported_parameters: { resolution: { type: 'enum', values: ['1K', '2K'] }, aspect_ratio: { type: 'enum', values: ['4:5', '1:1', 'auto'] }, input_references: { type: 'range', min: 0, max: 14 } } }] })
      }
      if (u === 'https://openrouter.ai/api/v1/images') {
        const body = JSON.parse(init.body)
        globalThis.__aiRelightCalls.push({ auth: init.headers.Authorization, model: body.model, prompt: body.prompt, ref: body.input_references[0].image_url.url.slice(0, 30), aspect: body.aspect_ratio, size: body.input_references[0].image_url.url.length })
        return json({ data: [{ b64_json: relit, media_type: 'image/png' }], usage: { cost: 0.039 } })
      }
      return realFetch(url, init)
    }
  })

  const stats = () => page.evaluate(() => {
    const canvas = document.querySelector('canvas[aria-label="Photo editor GPU preview canvas"]')
    const out = document.createElement('canvas'); out.width = 48; out.height = 60
    const ctx = out.getContext('2d'); ctx.drawImage(canvas, 0, 0, 48, 60)
    const d = ctx.getImageData(0, 0, 48, 60).data
    let r = 0, b = 0, l = 0
    for (let i = 0; i < d.length; i += 4) { r += d[i]; b += d[i + 2]; l += 0.3 * d[i] + 0.6 * d[i + 1] + 0.1 * d[i + 2] }
    const n = d.length / 4
    return { r: r / n, b: b / n, l: l / n }
  })

  await page.getByRole('button', { name: 'Stills', exact: true }).click()
  await page.getByRole('button', { name: 'Open Photo', exact: true }).first().click()
  await page.getByText('960×1200').waitFor()
  await page.getByRole('tab', { name: 'Spotlight', exact: true }).click()

  const panel = page.locator('section', { has: page.getByText('AI relight', { exact: true }) })
  const run = panel.getByRole('button', { name: 'Relight with AI' })
  await run.waitFor()
  // Model list arrives from main; nothing is sent before consent.
  await panel.getByText('Nano Banana 2.1').waitFor()
  assert.equal(await run.isDisabled(), true, 'needs consent first')
  await panel.getByRole('button', { name: /Golden hour/ }).click()
  assert.equal(await panel.getByRole('button', { name: /Golden hour/ }).getAttribute('aria-pressed'), 'true')
  await panel.getByLabel('Direction (optional)').fill('light from the left')
  await panel.getByRole('checkbox', { name: /Send this photo to OpenRouter/ }).click()
  await page.waitForTimeout(300)
  const before = await stats()

  await run.click()
  await panel.getByText(/Golden hour light applied · \$0\.039/).waitFor()
  await page.waitForTimeout(400)
  const after = await stats()
  const calls = await app.evaluate(() => globalThis.__aiRelightCalls)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].auth, 'Bearer sk-or-e2e')
  assert.equal(calls[0].model, 'google/gemini-nano-banana-2.1')
  assert.equal(calls[0].ref, 'data:image/jpeg;base64,/9j/4AA')
  assert.equal(calls[0].aspect, 'auto')
  assert.match(calls[0].prompt, /golden-hour[\s\S]*light from the left[\s\S]*Change only the lighting/)
  assert.ok(after.r - after.b > before.r - before.b + 15, `warmer: before ${JSON.stringify(before)} after ${JSON.stringify(after)}`)
  assert.ok(after.l > before.l + 5, `brighter: ${before.l} → ${after.l}`)
  await page.screenshot({ path: process.env.BRIDGECLIP_E2E_SHOTS ? path.join(process.env.BRIDGECLIP_E2E_SHOTS, 'ai-relight.png') : path.join(root, 'shot.png') })

  // On-device IC-Light opt-in disclosure is visible with license + download button (never auto-downloaded).
  await panel.getByText('On-device relighting (IC-Light)', { exact: true }).waitFor()
  await panel.getByText(/CreativeML OpenRAIL-M/).waitFor()
  await panel.getByRole('button', { name: 'Download IC-Light' }).waitFor()

  // Confirm 0px outer scroll at both 1440x900 and 1100x720.
  for (const [w, h] of [[1440, 900], [1100, 720]]) {
    await app.evaluate(({ BrowserWindow }, dims) => BrowserWindow.getAllWindows()[0].setSize(dims[0], dims[1]), [w, h])
    await page.waitForTimeout(200)
    const outerScroll = await page.evaluate(() => {
      const main = document.querySelector('main')
      const docOverflow = document.documentElement.scrollHeight - document.documentElement.clientHeight
      const mainOverflow = main ? main.scrollHeight - main.clientHeight : 0
      return Math.max(0, docOverflow, mainOverflow)
    })
    assert.equal(outerScroll, 0, `expected 0px outer scroll at ${w}x${h}, got ${outerScroll}px`)
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))
  await page.waitForTimeout(150)

  // Remove puts the photo back.
  await panel.getByRole('button', { name: 'Remove AI light' }).click()
  await page.waitForTimeout(400)
  const removed = await stats()
  assert.ok(Math.abs(removed.r - before.r) < 3 && Math.abs(removed.b - before.b) < 3, `restored: ${JSON.stringify(removed)} vs ${JSON.stringify(before)}`)
  assert.deepEqual(errors, [])
})
