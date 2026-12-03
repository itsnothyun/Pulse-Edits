import { create } from 'zustand'
import { getApi } from '../../lib/ipc'
import { localFileUrl } from '../../lib/utils'

/**
 * One preview at a time for the Sounds panel. Main downloads the short clip
 * once (trending:preview) and the page plays it through local-file://.
 */
interface PreviewState {
  playingId: string | null
  loadingId: string | null
  /** 0..1 of the current preview. */
  progress: number
  error: { id: string; message: string } | null
  toggle: (id: string, title: string) => Promise<void>
  stop: () => void
}

let audio: HTMLAudioElement | null = null
let ticket = 0

function player(): HTMLAudioElement {
  if (audio) return audio
  audio = new Audio()
  audio.preload = 'auto'
  audio.addEventListener('timeupdate', () => {
    const a = audio!
    usePreviewStore.setState({ progress: a.duration > 0 ? Math.min(1, a.currentTime / a.duration) : 0 })
  })
  audio.addEventListener('ended', () => usePreviewStore.setState({ playingId: null, progress: 0 }))
  return audio
}

export const usePreviewStore = create<PreviewState>((set, get) => ({
  playingId: null,
  loadingId: null,
  progress: 0,
  error: null,
  stop: () => {
    ticket++
    if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load() }
    set({ playingId: null, loadingId: null, progress: 0 })
  },
  toggle: async (id) => {
    if (get().playingId === id || get().loadingId === id) { get().stop(); return }
    get().stop()
    const mine = ++ticket
    set({ loadingId: id, error: null })
    const result = await getApi().trending.preview(id)
    if (mine !== ticket) return
    if (!result.ok) { set({ loadingId: null, error: { id, message: result.message } }); return }
    const a = player()
    a.src = localFileUrl(result.value)
    try {
      await a.play()
      if (mine !== ticket) { a.pause(); return }
      set({ playingId: id, loadingId: null, progress: 0 })
    } catch {
      if (mine === ticket) set({ loadingId: null, error: { id, message: 'The preview could not play.' } })
    }
  }
}))
