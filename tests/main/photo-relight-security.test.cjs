'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { loadMain, tempDir, fakeElectron } = require('../zernio/support/load-main.cjs')

function loadPhotoEditorMain(t, { lookupImpl } = {}) {
  const { dir, cleanup } = tempDir('bridgeclip-photo-relight-sec-')
  t.after(cleanup)
  const { electron } = fakeElectron(dir)
  let clipboardText = ''
  const mocks = {
    electron: {
      ...electron,
      BrowserWindow: {},
      dialog: {},
      ipcMain: { handle: () => {} },
      clipboard: {
        readText: () => clipboardText,
        writeText: (text) => { clipboardText = String(text) }
      }
    }
  }
  if (lookupImpl) {
    mocks['dns/promises'] = { lookup: lookupImpl }
  }
  const mod = loadMain("export * from './src/main/photo-editor'", mocks)
  return { mod, userData: path.join(dir, 'userData') }
}

const VALID_REQUEST = {
  endpointUrl: 'http://127.0.0.1:8189/relight',
  model: 'ic-light',
  imageDataUrl: 'data:image/png;base64,AAAA',
  strength: 0.7,
  preserveBackground: 0.78
}

test('photo:relight keeps API keys strictly in main-process safeStorage and rejects renderer-supplied keys', async (t) => {
  const prevEnv = process.env.BRIDGECLIP_RELIGHT_API_KEY
  delete process.env.BRIDGECLIP_RELIGHT_API_KEY
  t.after(() => {
    if (prevEnv === undefined) delete process.env.BRIDGECLIP_RELIGHT_API_KEY
    else process.env.BRIDGECLIP_RELIGHT_API_KEY = prevEnv
  })

  const { mod, userData } = loadPhotoEditorMain(t)

  // Starts unconfigured
  assert.deepEqual(mod.getRelightKeyStatus(), { hasApiKey: false, source: 'none' })

  // Save key into encrypted safeStorage file (never returned back to renderer)
  const saved = mod.setRelightApiKey('super-secret-relight-token')
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.status, { hasApiKey: true, source: 'saved' })
  assert.equal(JSON.stringify(saved).includes('super-secret-relight-token'), false)

  // On disk, secret is stored encrypted with scheme safeStorage and private 0600 permissions
  const keyFile = path.join(userData, 'photo-relight-key.json')
  const rawOnDisk = fs.readFileSync(keyFile, 'utf8')
  assert.equal(JSON.parse(rawOnDisk).scheme, 'safeStorage')
  assert.equal(rawOnDisk.includes('super-secret-relight-token'), false)
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(keyFile).mode & 0o077, 0)
  }

  // Rejects any IPC payload attempting to pass apiKey from the renderer
  const rejected = await mod.callExternalRelightEndpoint({
    ...VALID_REQUEST,
    apiKey: 'renderer-leaked-key'
  })
  assert.equal(rejected.ok, false)
  assert.match(rejected.error, /main process/)

  // Uses the main-process key when calling the endpoint
  let sentAuth = null
  const res = await mod.callExternalRelightEndpoint(VALID_REQUEST, {
    fetchImpl: async (_url, init) => {
      sentAuth = init.headers.Authorization
      return new Response(JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
  })
  assert.equal(res.ok, true)
  assert.equal(sentAuth, 'Bearer super-secret-relight-token')

  // Clearing removes the file and status flips back to none
  const cleared = mod.setRelightApiKey('')
  assert.equal(cleared.ok, true)
  assert.deepEqual(cleared.status, { hasApiKey: false, source: 'none' })
  assert.equal(fs.existsSync(keyFile), false)
})

test('photo:relight blocks SSRF targets, plaintext remote HTTP, embedded credentials, and redirects', async (t) => {
  const { mod } = loadPhotoEditorMain(t, {
    lookupImpl: async (hostname) => {
      if (hostname === 'relight.public.example') return [{ address: '93.184.216.34', family: 4 }]
      if (hostname === 'internal.corp.example') return [{ address: '10.0.0.42', family: 4 }]
      if (hostname === 'localhost') return [{ address: '127.0.0.1', family: 4 }]
      return []
    }
  })

  const blockedUrls = [
    'file:///etc/passwd',
    'http://169.254.169.254/latest/meta-data/',
    'https://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5:8080/relight',
    'https://10.0.0.5:8080/relight',
    'https://192.168.1.20/relight',
    'https://172.16.0.10/relight',
    'https://internal.corp.example/relight',
    'http://relight.public.example/relight', // non-loopback plain HTTP rejected
    'https://user:pass@relight.public.example/relight' // embedded credentials rejected
  ]

  let fetchCalled = false
  for (const endpointUrl of blockedUrls) {
    const res = await mod.callExternalRelightEndpoint(
      { ...VALID_REQUEST, endpointUrl },
      { fetchImpl: async () => { fetchCalled = true; return new Response('{}', { status: 200 }) } }
    )
    assert.equal(res.ok, false, `expected ${endpointUrl} to be blocked`)
  }
  assert.equal(fetchCalled, false, 'blocked URLs must never reach fetch')

  // Public HTTPS endpoint passes URL validation and disables redirects via redirect: 'error'
  let capturedInit = null
  const okPublic = await mod.callExternalRelightEndpoint(
    { ...VALID_REQUEST, endpointUrl: 'https://relight.public.example/relight' },
    {
      fetchImpl: async (_url, init) => {
        capturedInit = init
        return new Response(JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=' }), { status: 200 })
      }
    }
  )
  assert.equal(okPublic.ok, true)
  assert.equal(capturedInit.redirect, 'error')

  // Redirect responses (3xx) are rejected without following
  const redirect302 = await mod.callExternalRelightEndpoint(VALID_REQUEST, {
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } })
  })
  assert.equal(redirect302.ok, false)
  assert.match(redirect302.error, /redirect/i)

  // Fetch throwing redirect TypeError returns clean redirect error
  const redirectThrown = await mod.callExternalRelightEndpoint(VALID_REQUEST, {
    fetchImpl: async () => { throw new TypeError('unexpected redirect') }
  })
  assert.equal(redirectThrown.ok, false)
  assert.match(redirectThrown.error, /redirect/i)
})

test('photo:relight enforces a strict response byte cap on both Content-Length and streaming bodies', async (t) => {
  const { mod } = loadPhotoEditorMain(t)

  // 1. Declared Content-Length over cap is rejected immediately
  const headerOverflow = await mod.callExternalRelightEndpoint(VALID_REQUEST, {
    maxResponseBytes: 1024,
    fetchImpl: async () => new Response('{"image":"data:image/png;base64,AAAA"}', {
      status: 200,
      headers: { 'Content-Length': '999999' }
    })
  })
  assert.equal(headerOverflow.ok, false)
  assert.match(headerOverflow.error, /maximum allowed size/i)

  // 2. Streaming body without Content-Length stops reading and cancels once cap is exceeded
  let chunksPulled = 0
  let canceled = false
  const streamOverflow = await mod.callExternalRelightEndpoint(VALID_REQUEST, {
    maxResponseBytes: 1024,
    fetchImpl: async () => {
      const stream = new ReadableStream({
        pull(controller) {
          chunksPulled += 1
          controller.enqueue(new Uint8Array(600).fill(65))
        },
        cancel() {
          canceled = true
        }
      })
      return new Response(stream, { status: 200 })
    }
  })
  assert.equal(streamOverflow.ok, false)
  assert.match(streamOverflow.error, /maximum allowed size/i)
  assert.equal(canceled, true, 'oversized stream must be canceled promptly')
  assert.ok(chunksPulled <= 3, `expected early abort after exceeding 1024 bytes, pulled ${chunksPulled} chunks`)
})
