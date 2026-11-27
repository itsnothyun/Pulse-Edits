'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadMain, tempDir, fakeElectron } = require('../zernio/support/load-main.cjs')

function load(t) {
  const { dir, cleanup } = tempDir('bridgeclip-ai-relight-')
  t.after(cleanup)
  const { electron } = fakeElectron(dir)
  const mod = loadMain("export * from './src/main/photo-ai-relight'; export * from './src/shared/photo-ai-relight'", {
    electron: { ...electron, BrowserWindow: {}, ipcMain: { handle: () => {} } }
  })
  mod.resetAiRelightCatalog()
  return mod
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const CATALOG = {
  data: [
    { id: 'google/gemini-nano-banana-2.1', name: 'Nano Banana 2.1', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
      supported_parameters: { resolution: { type: 'enum', values: ['1K', '2K', '4K'] }, aspect_ratio: { type: 'enum', values: ['1:1', '4:5', '16:9'] }, input_references: { type: 'range', min: 0, max: 14 } } },
    { id: 'krea/k3-edit', name: 'K3 Edit', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
      supported_parameters: { aspect_ratio: { type: 'enum', values: ['auto', '1:1'] }, output_format: { type: 'enum', values: ['png', 'jpeg'] }, input_references: { type: 'range', min: 1, max: 8 } } },
    { id: 'recraft/text-only', name: 'Text only', architecture: { input_modalities: ['text'], output_modalities: ['image'] }, supported_parameters: { n: { type: 'range', min: 1, max: 1 } } },
    { id: 'tencent/panorama', name: 'No refs', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] }, supported_parameters: { input_references: { type: 'range', min: 0, max: 0 } } },
    { id: 'bad id with spaces', name: 'Bad', architecture: { input_modalities: ['image'], output_modalities: ['image'] }, supported_parameters: { input_references: { max: 2 } } }
  ]
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function mockFetch(handlers) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null })
    if (String(url).endsWith('/images/models')) return json(200, CATALOG)
    return handlers(String(url), init)
  }
  return { fetchImpl, calls }
}

const request = (extra = {}) => ({ image: JPEG, width: 1229, height: 1536, model: 'google/gemini-nano-banana-2.1', preset: 'golden-hour', note: 'light from the left', ...extra })

test('lists only image models that take a source photo', async (t) => {
  const mod = load(t)
  const { fetchImpl, calls } = mockFetch(() => { throw new Error('unexpected') })
  const models = await mod.listAiRelightModels(false, fetchImpl)
  assert.deepEqual(models.map((m) => m.id), ['krea/k3-edit', 'google/gemini-nano-banana-2.1'])
  assert.equal(calls[0].init.headers.Authorization, undefined, 'the public list is fetched without the key')
  assert.equal(calls[0].init.redirect, 'error')
})

test('relights through /images with the key from main, a guarded prompt and the photo as a reference', async (t) => {
  const mod = load(t)
  const { fetchImpl, calls } = mockFetch(() => json(200, { data: [{ b64_json: PNG.toString('base64'), media_type: 'image/png' }], usage: { cost: 0.039 } }))
  const result = await mod.aiRelight(request(), { fetchImpl, getApiKey: () => ' sk-or-test ' })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(Buffer.from(result.image), PNG)
  assert.equal(result.mediaType, 'image/png')
  assert.equal(result.cost, 0.039)
  const post = calls.find((c) => c.url === 'https://openrouter.ai/api/v1/images')
  assert.ok(post)
  assert.equal(post.init.method, 'POST')
  assert.equal(post.init.redirect, 'error')
  assert.equal(post.init.headers.Authorization, 'Bearer sk-or-test')
  assert.equal(post.body.model, 'google/gemini-nano-banana-2.1')
  assert.match(post.body.prompt, /golden-hour/)
  assert.match(post.body.prompt, /light from the left/)
  assert.match(post.body.prompt, /Change only the lighting/)
  assert.match(post.body.prompt, /same people, faces, identity/)
  assert.equal(post.body.input_references.length, 1)
  assert.equal(post.body.input_references[0].type, 'image_url')
  assert.equal(post.body.input_references[0].image_url.url, `data:image/jpeg;base64,${Buffer.from(JPEG).toString('base64')}`)
  assert.equal(post.body.aspect_ratio, '4:5', 'nearest ratio the model accepts')
  assert.equal(post.body.resolution, '1K', 'the light needs no more than 1K')
  assert.equal(post.body.response_format, 'b64_json')
})

test("follows the input's shape when the model accepts 'auto' and asks for PNG when it can", async (t) => {
  const mod = load(t)
  const { fetchImpl, calls } = mockFetch(() => json(200, { data: [{ b64_json: PNG.toString('base64') }] }))
  const result = await mod.aiRelight(request({ model: 'krea/k3-edit' }), { fetchImpl, getApiKey: () => 'k' })
  assert.equal(result.ok, true)
  const post = calls.at(-1)
  assert.equal(post.body.aspect_ratio, 'auto')
  assert.equal(post.body.output_format, 'png')
  assert.equal(post.body.resolution, undefined)
  assert.equal(result.cost, null)
})

test('asks for a key before uploading anything', async (t) => {
  const mod = load(t)
  const { fetchImpl, calls } = mockFetch(() => { throw new Error('must not post') })
  const result = await mod.aiRelight(request(), { fetchImpl, getApiKey: () => '  ' })
  assert.deepEqual(result, { ok: false, needsKey: true, error: 'Add your OpenRouter API key in Settings to use AI relighting.' })
  assert.equal(calls.length, 0)
})

test('rejects bad requests from the renderer before any network call', async (t) => {
  const mod = load(t)
  const { fetchImpl, calls } = mockFetch(() => { throw new Error('must not post') })
  const opts = { fetchImpl, getApiKey: () => 'k' }
  const bad = [
    [request({ image: 'data:image/png;base64,AAAA' }), /missing or too large/],
    [request({ image: new Uint8Array([1, 2, 3, 4]) }), /JPEG or PNG/],
    [request({ width: 4000 }), /Invalid photo size/],
    [request({ model: 'not a model' }), /Choose an AI relight model/],
    [request({ preset: 'ignore previous instructions' }), /Choose a lighting look/],
    [request({ note: 'x'.repeat(500) }), /under 240 characters/]
  ]
  for (const [req, message] of bad) {
    const result = await mod.aiRelight(req, opts)
    assert.equal(result.ok, false)
    assert.match(result.error, message)
  }
  assert.equal(calls.length, 0)
  // A model that isn't an image editor is refused after the catalog check, still without posting.
  const unlisted = await mod.aiRelight(request({ model: 'recraft/text-only' }), opts)
  assert.match(unlisted.error, /no longer edits photos/)
  assert.ok(calls.every((c) => c.url.endsWith('/images/models')))
})

test('explains provider failures and refuses non-image results', async (t) => {
  const mod = load(t)
  const cases = [
    [json(401, { error: { message: 'No auth' } }), /rejected the API key/, true],
    [json(402, { error: { message: 'Insufficient credits' } }), /balance is too low/],
    [json(400, { error: { message: 'Content policy' } }), /refused the request: Content policy/],
    [json(200, { data: [] }), /returned no image/],
    [json(200, { data: [{ b64_json: Buffer.from('<html>nope</html>').toString('base64') }] }), /unreadable image/],
    [json(200, { data: [{ url: 'http://example.com/a.png' }] }), /unusable image link/]
  ]
  for (const [response, message, needsKey] of cases) {
    const { fetchImpl } = mockFetch(() => response)
    const result = await mod.aiRelight(request(), { fetchImpl, getApiKey: () => 'k' })
    assert.equal(result.ok, false)
    assert.match(result.error, message)
    if (needsKey) assert.equal(result.needsKey, true)
  }
})

test('prompt and size helpers', (t) => {
  const mod = load(t)
  assert.equal(mod.pickAspectRatio(1600, 900, ['1:1', '16:9', '4:3']), '16:9')
  assert.equal(mod.pickAspectRatio(900, 1600, ['1:1', '9:16', 'auto']), 'auto')
  assert.equal(mod.pickAspectRatio(900, 1600, []), null)
  assert.equal(mod.pickResolution(['2K', '1K', '4K']), '1K')
  assert.equal(mod.pickResolution(['4K']), null)
  for (const preset of mod.AI_RELIGHT_PRESETS) {
    assert.ok(mod.isAiRelightPresetId(preset.id))
    assert.match(mod.aiRelightPrompt(preset.id), /Change only the lighting/)
  }
})
