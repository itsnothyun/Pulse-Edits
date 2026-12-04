import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import { assertTrustedSender, isWebUrl } from './security'

/** Hosts the Acknowledgements screen links to (upstream projects and their licences). */
const CREDIT_HOSTS = new Set(['github.com', 'gitlab.com', 'fonts.google.com', 'ffmpeg.org', 'www.python.org', 'www.electronjs.org'])

export function isCreditUrl(value: unknown): value is string {
  if (!isWebUrl(value)) return false
  const url = new URL(value)
  return url.protocol === 'https:' && CREDIT_HOSTS.has(url.hostname) && !url.port
}

/** THIRD_PARTY_NOTICES.md beside the licence folders in the packaged resources (the repo copy in development). */
export function noticesPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'THIRD_PARTY_NOTICES.md') : join(app.getAppPath(), 'THIRD_PARTY_NOTICES.md')
}

export function registerAcknowledgementsIpc(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('acknowledgements:openLink', async (event, url: unknown) => {
    assertTrustedSender(event, getMainWindow())
    if (!isCreditUrl(url)) throw new Error('This link is not supported')
    await shell.openExternal(url)
    return true
  })
  ipcMain.handle('acknowledgements:revealNotices', (event) => {
    assertTrustedSender(event, getMainWindow())
    const path = noticesPath()
    if (!existsSync(path)) return false
    shell.showItemInFolder(path)
    return true
  })
}

/** App menu → Acknowledgements: bring the window forward and ask it to show the screen. */
export function showAcknowledgements(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.webContents.send('acknowledgements:show')
}
