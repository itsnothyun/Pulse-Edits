import { app, ipcMain, type BrowserWindow } from 'electron'
import { join } from 'path'
import { release } from 'os'
import { assertTrustedSender } from './security'
import { errorSummary, logger } from './logger'

// Liquid Glass behind the window (macOS 26+, native/pulse_glass.mm). Without the
// add-on, or on an older system, the window keeps Electron's vibrancy.

interface GlassAddon {
  attach: (handle: Buffer, radius: number) => boolean
  lens: (handle: Buffer, x: number, y: number, width: number, height: number, radius: number, animated: boolean) => boolean
}

let addon: GlassAddon | null | undefined

function load(): GlassAddon | null {
  if (addon !== undefined) return addon
  addon = null
  // Darwin 25 is macOS 26.
  if (process.platform !== 'darwin' || Number(release().split('.')[0]) < 25) return addon
  try {
    const path = app.isPackaged ? join(process.resourcesPath, 'native/pulse_glass.node') : join(__dirname, '../../native/pulse_glass.node')
    const loaded = { exports: {} as GlassAddon }
    process.dlopen(loaded as unknown as NodeModule, path)
    addon = loaded.exports
  } catch (error) {
    logger.warn('glass.unavailable', errorSummary(error))
  }
  return addon
}

export function glassAvailable(): boolean {
  return load() !== null
}

export function attachGlass(window: BrowserWindow): void {
  try {
    if (!load()?.attach(window.getNativeWindowHandle(), 16)) logger.warn('glass.notAttached')
  } catch (error) {
    logger.warn('glass.notAttached', errorSummary(error))
  }
}

export function registerGlass(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('glass:lens', (event, rect: unknown) => {
    const window = getWindow()
    assertTrustedSender(event, window)
    const native = load()
    if (!native || !window) return false
    if (!rect) return native.lens(window.getNativeWindowHandle(), 0, 0, 0, 0, 0, false)
    const { x, y, width, height, radius, animated } = rect as Record<string, unknown>
    const numbers = [x, y, width, height, radius]
    if (!numbers.every((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 20000)) throw new Error('Invalid lens')
    const zoom = window.webContents.getZoomFactor()
    const [left, top, w, h, r] = numbers.map((value) => value * zoom)
    return native.lens(window.getNativeWindowHandle(), left, top, w, h, r, animated === true)
  })
}
