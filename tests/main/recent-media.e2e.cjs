const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildApp, launchApp } = require('../zernio/support/electron-app.cjs')

// Recent tiles that had loaded once stayed on their placeholder after leaving
// Stills and coming back: the cached preview and image arrived before the
// effect that reset the tile's "loaded" flag, so onLoad never counted.

const PHOTO = path.join(__dirname, '../fixtures/photo/night-portrait.jpg')
const NAMES = ['recent-a.jpg', 'recent-b.jpg', 'recent-c.jpg']

async function tileStates(page) {
  return page.evaluate((names) => names.map((name) => {
    const tile = document.querySelector(`.recent-media-tile[aria-label="Open ${name}"]`)
    const img = tile?.querySelector('img')
    return !tile ? 'missing' : !img ? 'no-image' : img.classList.contains('is-loaded') ? 'loaded' : img.complete ? 'stuck' : 'loading'
  }), NAMES)
}

async function waitLoaded(page, label) {
  const deadline = Date.now() + 15000
  let states
  while (Date.now() < deadline) {
    states = await tileStates(page)
    if (states.every((s) => s === 'loaded')) return
    await page.waitForTimeout(250)
  }
  assert.fail(`${label}: recent photo thumbnails did not load (${states.join(', ')})`)
}

test('Stills Recent thumbnails load again when the grid is shown a second time', { skip: process.platform !== 'darwin' && 'photo thumbnails use sips' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeclip-recent-'))
  const userDataDir = path.join(root, 'user-data')
  // The isolated settings point the Library folder here; it is scanned first and these are the newest files.
  const library = path.join(userDataDir, 'BridgeClip')
  fs.mkdirSync(library, { recursive: true })
  const future = new Date(Date.now() + 3600_000)
  for (const name of NAMES) {
    fs.copyFileSync(PHOTO, path.join(library, name))
    fs.utimesSync(path.join(library, name), future, future)
  }

  const appDir = buildApp(path.join(root, 'app'))
  const session = await launchApp({ appDir, userDataDir })
  t.after(async () => {
    const timer = setTimeout(() => session.app.process().kill('SIGTERM'), 5000)
    try { await session.close() } finally { clearTimeout(timer); fs.rmSync(root, { recursive: true, force: true }) }
  })
  const { page } = session
  page.setDefaultTimeout(20000)
  await session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960))

  const go = (name) => page.getByRole('button', { name, exact: true }).click()
  await go('Stills')
  await waitLoaded(page, 'first visit')
  for (let visit = 2; visit <= 3; visit++) {
    await go('Library')
    await page.waitForTimeout(500)
    await go('Stills')
    await waitLoaded(page, `visit ${visit}`)
  }
})
