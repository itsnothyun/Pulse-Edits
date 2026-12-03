import { useEffect } from 'react'
import { create } from 'zustand'
import { Link2, Music2, Scissors } from 'lucide-react'
import { Button } from '../ui/Button'
import { cn } from '../../lib/utils'
import { getApi } from '../../lib/ipc'
import { SoundLinkDialog } from './SoundLinkDialog'
import { SoundsPanel, useSoundsStore } from './SoundsPanel'
import { findSoundLink, SOUND_RIGHTS_NOTE, type SoundTrack } from '../../../shared/sound-link'
import type { ClipDraft } from '../../store/use-draft-store'

type RecentSound = SoundTrack & { thumbnail: string | null }

interface SoundState {
  dialog: { url?: string; track?: SoundTrack } | null
  recent: RecentSound[]
  open: (dialog: { url?: string; track?: SoundTrack }) => void
  close: () => void
  loadRecent: () => Promise<void>
}

export const useSoundStore = create<SoundState>((set) => ({
  dialog: null,
  recent: [],
  open: (dialog) => set({ dialog }),
  close: () => set({ dialog: null }),
  loadRecent: async () => { try { set({ recent: await getApi().sound.recent() }) } catch { /* keep the old list */ } }
}))

type Update = (patch: Partial<ClipDraft>) => void

/**
 * A sound becomes the clip's soundtrack exactly like a chosen file. Beats come
 * from it only on the highlight path, so choosing one turns that path on.
 */
export function soundtrackPatch(draft: ClipDraft, path: string): Partial<ClipDraft> {
  return {
    musicPath: path,
    highlightIntelligence: true,
    editStyle: 'highlight',
    beatSync: true,
    ...(draft.contentType === 'talking' ? { contentType: 'vlog' as const } : {})
  }
}

function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))
}

/** Create-page host: the dialog, plus a TikTok/YouTube link pasted onto the page (not into a field) opens it. */
export function SoundtrackHost({ draft, update }: { draft: ClipDraft; update: Update }): React.JSX.Element | null {
  const { dialog, open, close, loadRecent } = useSoundStore()
  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      if (isEditable(e.target) || useSoundStore.getState().dialog) return
      const link = findSoundLink(e.clipboardData?.getData('text') ?? '')
      if (!link) return
      e.preventDefault()
      open({ url: link.url })
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [open])
  if (!dialog) return null
  return (
    <SoundLinkDialog
      initialUrl={dialog.url}
      initialTrack={dialog.track}
      onClose={() => { close(); void loadRecent() }}
      onUse={(track) => { update(soundtrackPatch(draft, track.path)); close(); useSoundsStore.getState().setTab('recent'); void loadRecent() }}
    />
  )
}

function seconds(value: number): string {
  const s = Math.round(value)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** The Background music control: file, link, and the Recent sounds list. */
export function SoundtrackPicker({ draft, update }: { draft: ClipDraft; update: Update }): React.JSX.Element {
  const { recent, open, loadRecent } = useSoundStore()
  useEffect(() => { void loadRecent() }, [loadRecent])
  const current = recent.find((r) => r.path === draft.musicPath)
  return (
    <div className="mt-3 space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-ink">Background music</p>
          <p className="truncate text-2xs text-ink-muted" title={draft.musicPath ?? undefined}>
            {current ? `${current.title}${current.bpm ? ` · ${Math.round(current.bpm)} BPM` : ''}` : draft.musicPath ? draft.musicPath.split(/[\\/]/).pop() : 'Mixed under the clip and ducked while people speak. With a soundtrack, cuts follow its beat.'}
          </p>
        </div>
        <Button size="sm" variant="secondary" icon={<Link2 className="h-3.5 w-3.5" />} onClick={() => open({})}>Paste link</Button>
        <Button size="sm" variant="secondary" icon={<Music2 className="h-3.5 w-3.5" />} onClick={async () => {
          const path = await getApi().settings.selectMusicFile()
          if (path) update(soundtrackPatch(draft, path))
        }}>
          {draft.musicPath ? 'Change file' : 'Choose file'}
        </Button>
        {current && <Button size="sm" variant="ghost" icon={<Scissors className="h-3.5 w-3.5" />} onClick={() => open({ track: current })}>Trim</Button>}
        {draft.musicPath && <Button size="sm" variant="ghost" onClick={() => update({ musicPath: null })}>Remove</Button>}
      </div>
      <SoundsPanel onUseLink={(url) => open({ url })} recent={recent.length > 0 ? (
        <div className="flex gap-2 overflow-x-auto pb-1" role="listbox" aria-label="Recent sounds">
          {recent.slice(0, 12).map((sound) => {
            const selected = sound.path === draft.musicPath
            return (
              <button key={sound.path} type="button" role="option" aria-selected={selected} title={`${sound.title}${sound.author ? ` · ${sound.author}` : ''}`}
                onClick={() => update(soundtrackPatch(draft, sound.path))}
                className={cn('glass-tile glass-tile-hover flex w-44 shrink-0 items-center gap-2 rounded-xl p-1.5 text-left', selected ? 'glass-selected' : '')}>
                <span className="relative h-9 w-9 shrink-0 overflow-hidden rounded-lg bg-black/40">
                  {sound.thumbnail ? <img src={sound.thumbnail} alt="" className="h-full w-full object-cover" /> : <Music2 className="m-auto mt-2.5 h-4 w-4 text-ink-subtle" />}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-2xs font-medium text-ink">{sound.title}</span>
                  <span className="block truncate text-[10px] text-ink-subtle">
                    {sound.trim ? 'Trimmed · ' : ''}{seconds(sound.durationSeconds)}{sound.bpm ? ` · ${Math.round(sound.bpm)} BPM` : ''}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        <p className="glass-tile rounded-xl px-3 py-3 text-2xs text-ink-muted">Sounds you import or trim show up here.</p>
      )} />
      <p className="text-[10px] text-ink-subtle">{SOUND_RIGHTS_NOTE} Tip: paste a TikTok or YouTube link anywhere on this page.</p>
    </div>
  )
}
