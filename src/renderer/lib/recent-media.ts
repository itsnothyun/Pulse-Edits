import { getApi } from './ipc'
import type { RecentMediaPreview } from '../../shared/recent-media'

/**
 * Previews are rendered by ffmpeg/sips child processes in the main process
 * (two at a time there). Memoise per path for the session; a failed preview
 * may succeed later, so it is not kept.
 */
const cache = new Map<string, Promise<RecentMediaPreview>>()

export function loadRecentPreview(path: string): Promise<RecentMediaPreview> {
  const cached = cache.get(path)
  if (cached) return cached
  const task = getApi().media.preview(path).catch(() => ({ thumbnail: null, durationSeconds: null }))
  task.then((result) => { if (!result.thumbnail) cache.delete(path) }, () => cache.delete(path))
  cache.set(path, task)
  return task
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}
