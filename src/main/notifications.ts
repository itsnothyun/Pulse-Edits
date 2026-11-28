import { app, Notification, type BrowserWindow } from 'electron'
import { isActiveJobStatus } from '../shared/jobs'
import { onJobUpdate } from './job-manager'

// Native notices for work that finishes while the window is in the background,
// and the jobs' progress on the Dock or taskbar icon.

let getWindow: () => BrowserWindow | null = () => null

export function notify(title: string, body: string): void {
  const window = getWindow()
  if (!window || window.isDestroyed() || window.isFocused() || !Notification.isSupported()) return
  const notice = new Notification({ title, body })
  notice.on('click', () => {
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    app.focus({ steal: true })
  })
  notice.show()
}

export function initNotifications(windowGetter: () => BrowserWindow | null): void {
  getWindow = windowGetter
  const active = new Map<string, number>()
  const announced = new Set<string>()
  onJobUpdate((job) => {
    if (isActiveJobStatus(job.status)) {
      active.set(job.id, job.status === 'queued' ? 0 : job.percent)
      announced.delete(job.id)
    } else {
      active.delete(job.id)
      if (!announced.has(job.id)) {
        announced.add(job.id)
        if (job.status === 'completed') notify('Clips ready', job.clipsTotal === 1 ? '1 clip is in your Library.' : `${job.clipsTotal} clips are in your Library.`)
        else if (job.status === 'failed') notify('Clipping failed', job.error ?? 'Open Jobs for details.')
      }
    }
    const window = getWindow()
    if (!window || window.isDestroyed()) return
    const values = [...active.values()]
    window.setProgressBar(values.length ? values.reduce((sum, value) => sum + value, 0) / values.length / 100 : -1)
  })
}
