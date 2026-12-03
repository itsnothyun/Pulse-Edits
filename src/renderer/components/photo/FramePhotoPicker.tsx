import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FolderOpen, Loader2, Wand2, X } from 'lucide-react'
import { getApi } from '../../lib/ipc'
import { loadRecentPreview } from '../../lib/recent-media'
import type { RecentMediaItem } from '../../../shared/recent-media'
import { cn } from '../../lib/utils'

/** Drag type for a recent photo dragged out of the picker onto a frame. */
export const STILLS_PHOTO_DRAG = 'application/x-stills-photo'
const SHOWN = 30

function RecentTile({ item, busy, onPick }: { item: RecentMediaItem; busy: boolean; onPick: () => void }): React.JSX.Element {
  const [thumb, setThumb] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void loadRecentPreview(item.path).then((p) => { if (alive) setThumb(p.thumbnail) })
    return () => { alive = false }
  }, [item.path])
  return (
    <button
      type="button"
      className="frame-picker-tile"
      title={`${item.name}: click to use, or drag onto any frame`}
      aria-label={item.name}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(STILLS_PHOTO_DRAG, JSON.stringify({ path: item.path, name: item.name }))
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={onPick}
      disabled={busy}
    >
      {thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="frame-picker-blank" />}
      {busy && <span className="frame-picker-busy"><Loader2 className="h-4 w-4 animate-spin" /></span>}
    </button>
  )
}

export interface FramePhotoPickerProps {
  /** "Photo 3", "Background"... */
  title: string
  /** Where it opened, in the stage's own pixels; the picker keeps itself inside `bounds`. */
  anchor: { x: number; y: number }
  bounds: { w: number; h: number }
  /** Shown when a photo is open in Edit. */
  canUseEdit: boolean
  busyPath: string | null
  onPickRecent: (item: RecentMediaItem) => void
  onBrowse: () => void
  onUseEdit: () => void
  onClose: () => void
}

/** The small picker a frame opens: recent photos, Browse files…, and the photo open in Edit. */
export function FramePhotoPicker({ title, anchor, bounds, canUseEdit, busyPath, onPickRecent, onBrowse, onUseEdit, onClose }: FramePhotoPickerProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [items, setItems] = useState<RecentMediaItem[] | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  useEffect(() => {
    let alive = true
    void getApi().media.recent('photo').then((list) => { if (alive) setItems(list.slice(0, SHOWN)) }, () => { if (alive) setItems([]) })
    return () => { alive = false }
  }, [])

  // Next to where it was opened, kept inside the stage.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth, h = el.offsetHeight
    const left = Math.min(Math.max(8, anchor.x - w / 2), Math.max(8, bounds.w - w - 8))
    const top = anchor.y + 12 + h <= bounds.h - 8 ? anchor.y + 12 : Math.max(8, anchor.y - h - 12)
    setPos({ left, top })
  }, [anchor.x, anchor.y, bounds.w, bounds.h, items])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    const onDown = (e: PointerEvent): void => { if (ref.current && !ref.current.contains(e.target as Node)) onClose() }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onDown, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onDown, true) }
  }, [onClose])

  useEffect(() => { ref.current?.querySelector<HTMLElement>('button')?.focus() }, [])

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`Add ${title.toLowerCase()}`}
      className="frame-picker glass-thick"
      style={pos ? { left: pos.left, top: pos.top } : { left: anchor.x, top: anchor.y, visibility: 'hidden' }}
    >
      <div className="frame-picker-head">
        <span className="eyebrow">{title}</span>
        <button type="button" className="frame-picker-close" aria-label="Close" onClick={onClose}><X className="h-3.5 w-3.5" /></button>
      </div>
      <div className="frame-picker-actions">
        <button type="button" className="frame-picker-action" onClick={onBrowse}><FolderOpen className="h-3.5 w-3.5" />Browse files…</button>
        {canUseEdit && <button type="button" className="frame-picker-action" onClick={onUseEdit}><Wand2 className="h-3.5 w-3.5" />Use photo from Edit</button>}
      </div>
      <p className="frame-picker-label">Recent photos</p>
      <div className={cn('frame-picker-grid', items === null && 'loading')} role="list" aria-label="Recent photos">
        {items === null && Array.from({ length: 8 }, (_, i) => <span key={i} className="frame-picker-blank" />)}
        {items?.map((item) => (
          <div role="listitem" key={item.path}>
            <RecentTile item={item} busy={busyPath === item.path} onPick={() => onPickRecent(item)} />
          </div>
        ))}
      </div>
      {items !== null && items.length === 0 && <p className="frame-picker-empty">No recent photos found. Browse files instead.</p>}
    </div>
  )
}
