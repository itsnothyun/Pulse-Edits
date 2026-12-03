import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Film, FolderLock, Image as ImageIcon, LayoutGrid, List, RefreshCw, X } from 'lucide-react'
import { getApi } from '../../lib/ipc'
import { cn, errorMessage, localFileUrl } from '../../lib/utils'
import { formatBytes, formatClock, loadRecentPreview } from '../../lib/recent-media'
import type { FolderAccessStatus, RecentMediaItem, RecentMediaKind, RecentMediaPreview } from '../../../shared/recent-media'
import { Button } from '../ui/Button'
import { Segmented } from '../ui/Segmented'
import { Skeleton } from '../ui/Skeleton'
import './recent-media.css'

export type RecentMediaView = 'gallery' | 'list'

interface RecentMediaBrowserProps {
  kind: RecentMediaKind
  title: string
  description?: string
  onPick: (item: RecentMediaItem) => void
  /** Items shown before "Show more". */
  pageSize?: number
  /** Remembers Gallery/List per place it is used. */
  storageKey: string
  defaultView?: RecentMediaView
  /** Smaller tiles, for the Stills stage. */
  dense?: boolean
  /** The item being opened, shown as busy. */
  busyPath?: string | null
  className?: string
  /** Extra header buttons, after Gallery/List and Refresh. */
  actions?: React.ReactNode
  /** Loads the next page by itself when the end of the grid scrolls into view. */
  autoLoadMore?: boolean
  /**
   * Several items can be picked: ⌘/Ctrl-click toggles one, Shift-click adds a
   * range, and "Select" turns plain clicks into picks. The bar that appears
   * shows `selectionActions` for the picked items, in the order they were picked.
   */
  selectable?: boolean
  selectionActions?: (selected: RecentMediaItem[], clear: () => void) => React.ReactNode
}

type PickEvent = Pick<React.MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>

function readView(key: string, fallback: RecentMediaView): RecentMediaView {
  try {
    const value = window.localStorage.getItem(`recent-media:${key}`)
    return value === 'gallery' || value === 'list' ? value : fallback
  } catch { return fallback }
}

function writeView(key: string, value: RecentMediaView): void {
  try { window.localStorage.setItem(`recent-media:${key}`, value) } catch { /* Per-viewer convenience only. */ }
}

function shortDate(ms: number): string {
  const date = new Date(ms)
  const now = new Date()
  const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (days === 0) return `Today, ${time}`
  if (days === 1) return `Yesterday, ${time}`
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
}

/**
 * Recent videos or photos on this Mac, newest first, as a Gallery grid or a
 * List. Previews are requested only once a tile scrolls into view.
 */
export function RecentMediaBrowser({
  kind, title, description, onPick, pageSize = 24, storageKey, defaultView = 'gallery', dense, busyPath, className, actions, autoLoadMore,
  selectable, selectionActions
}: RecentMediaBrowserProps): React.JSX.Element {
  const [items, setItems] = useState<RecentMediaItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [view, setView] = useState<RecentMediaView>(() => readView(storageKey, defaultView))
  const [shown, setShown] = useState(pageSize)
  const request = useRef(0)

  const load = useCallback(async (refresh: boolean) => {
    const id = ++request.current
    setRefreshing(true)
    setError(null)
    try {
      const result = await getApi().media.recent(kind, refresh)
      if (id === request.current) setItems(result)
    } catch (err) {
      if (id === request.current) {
        setItems((previous) => previous ?? [])
        setError(errorMessage(err, kind === 'video' ? 'Could not look for videos.' : 'Could not look for photos.'))
      }
    } finally {
      if (id === request.current) setRefreshing(false)
    }
  }, [kind])

  useEffect(() => {
    void load(false)
    return () => { request.current++ }
  }, [load])

  // macOS folder access: a one-time step, and a rescan whenever it changes
  // (a prompt answered, or a folder switched on in System Settings).
  const [access, setAccess] = useState<FolderAccessStatus | null>(null)
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    const media = getApi().media
    if (!media.folderAccess) return
    let active = true
    const check = (): void => { void media.folderAccess().then((status) => { if (active) setAccess(status) }, () => {}) }
    check()
    const off = media.onChanged(() => {
      check()
      void load(true)
    })
    return () => { active = false; off() }
  }, [load])
  const allowAccess = async (): Promise<void> => {
    setAsking(true)
    try { setAccess(await getApi().media.requestFolderAccess()) } catch { /* The banner stays. */ } finally { setAsking(false) }
  }
  const denied = access?.folders.filter((folder) => folder.state === 'denied').map((folder) => folder.name) ?? []

  const sentinel = useRef<HTMLDivElement | null>(null)
  const more = items !== null && items.length > shown
  useEffect(() => {
    const node = sentinel.current
    if (!autoLoadMore || !more || !node) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setShown((n) => n + pageSize)
    }, { rootMargin: '600px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [autoLoadMore, more, pageSize, shown])

  const changeView = (value: RecentMediaView): void => {
    setView(value)
    writeView(storageKey, value)
  }

  const visible = items?.slice(0, shown) ?? []
  const noun = kind === 'video' ? 'video' : 'photo'

  // Multi-select, in pick order (a collage fills its frames in this order).
  const [selected, setSelected] = useState<string[]>([])
  const [selectMode, setSelectMode] = useState(false)
  const anchor = useRef<number | null>(null)
  const clearSelection = useCallback(() => { setSelected([]); anchor.current = null }, [])
  const activate = (item: RecentMediaItem, event: PickEvent): void => {
    const index = visible.findIndex((v) => v.path === item.path)
    if (selectable && event.shiftKey && anchor.current !== null && index >= 0) {
      const [a, b] = anchor.current <= index ? [anchor.current, index] : [index, anchor.current]
      const range = visible.slice(a, b + 1).map((v) => v.path)
      // Keep the anchor's order direction: picking upwards adds them upwards.
      const ordered = anchor.current <= index ? range : range.reverse()
      setSelected((cur) => [...cur, ...ordered.filter((p) => !cur.includes(p))])
      return
    }
    if (selectable && (event.metaKey || event.ctrlKey || event.shiftKey || selectMode)) {
      anchor.current = index
      setSelected((cur) => (cur.includes(item.path) ? cur.filter((p) => p !== item.path) : [...cur, item.path]))
      return
    }
    onPick(item)
  }
  useEffect(() => {
    if (selected.length === 0 && !selectMode) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { clearSelection(); setSelectMode(false) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected.length, selectMode, clearSelection])
  const selectedItems = selected.map((p) => items?.find((i) => i.path === p)).filter((i): i is RecentMediaItem => Boolean(i))
  const picking = selectMode || selected.length > 0

  return (
    <section className={cn('recent-media', dense && 'recent-media--dense', className)} aria-label={title}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-sm font-medium text-ink">
            {title}
            {items && items.length > 0 && <span className="text-xs font-normal tabular-nums text-ink-subtle">{items.length}</span>}
          </h2>
          {description && <p className="mt-0.5 text-xs text-ink-subtle">{description}</p>}
        </div>
        <Segmented<RecentMediaView>
          label={`Show ${noun}s as`}
          size="sm"
          value={view}
          onChange={changeView}
          options={[
            { value: 'gallery', label: <span className="inline-flex items-center gap-1.5"><LayoutGrid className="h-3.5 w-3.5" aria-hidden />Gallery</span> },
            { value: 'list', label: <span className="inline-flex items-center gap-1.5"><List className="h-3.5 w-3.5" aria-hidden />List</span> }
          ]}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          aria-label={`Refresh recent ${noun}s`}
          title="Refresh"
          disabled={refreshing}
          onClick={() => void load(true)}
          icon={<RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />}
        />
        {selectable && (
          <Button size="sm" variant={selectMode ? 'primary' : 'ghost'} aria-pressed={selectMode}
            tooltip={selectMode ? 'Stop selecting' : `Pick several ${noun}s (or ⌘-click, Shift-click)`}
            onClick={() => { if (selectMode) { setSelectMode(false); clearSelection() } else setSelectMode(true) }}>
            {selectMode ? 'Done' : 'Select'}
          </Button>
        )}
        {actions}
      </div>

      {access && access.platform === 'darwin' && (!access.asked || denied.length > 0) && (
        <div className="recent-media-access glass-tile" role="note">
          <FolderLock className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
          <p className="min-w-0 flex-1 text-xs text-ink-muted">
            {!access.asked
              ? <>Show {noun}s from <span className="text-ink">Desktop and Downloads</span> too. macOS asks once for each folder.</>
              : <><span className="text-ink">{denied.join(' and ')}</span> {denied.length > 1 ? 'are' : 'is'} off for Pulse Edit. Switch {denied.length > 1 ? 'them' : 'it'} on in System Settings; this list updates when you come back.</>}
          </p>
          {!access.asked
            ? <Button size="sm" variant="primary" disabled={asking} onClick={() => void allowAccess()}>{asking ? 'Waiting for macOS…' : 'Allow access'}</Button>
            : <Button size="sm" onClick={() => void getApi().media.openPrivacySettings()}>Open Settings</Button>}
        </div>
      )}

      {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}

      <div className="mt-3">
        {items === null ? (
          <div className={view === 'gallery' ? 'recent-media-grid' : 'recent-media-list'} aria-busy="true" aria-label={`Loading recent ${noun}s`}>
            {Array.from({ length: view === 'gallery' ? 8 : 5 }).map((_, i) => view === 'gallery'
              ? <div key={i} className="recent-media-tile"><Skeleton className={cn('recent-media-frame', kind === 'photo' && 'recent-media-frame--square')} /><Skeleton className="mx-1 mt-2.5 h-3 w-2/3 rounded-full" /></div>
              : <div key={i} className="recent-media-row"><Skeleton className="recent-media-row-thumb" /><Skeleton className="h-3 w-1/2 rounded-full" /></div>)}
          </div>
        ) : items.length === 0 ? (
          <div className="glass flex flex-col items-center rounded-2xl px-5 py-8 text-center">
            {kind === 'video' ? <Film className="h-5 w-5 text-ink-subtle" /> : <ImageIcon className="h-5 w-5 text-ink-subtle" />}
            <p className="mt-2.5 text-sm text-ink-muted">No {noun}s found yet.</p>
            <p className="mt-1 text-xs text-ink-subtle">
              Looking in your Library folder, {kind === 'video' ? 'Movies, ' : ''}Pictures, Desktop and Downloads.
            </p>
          </div>
        ) : view === 'gallery' ? (
          <ul className="recent-media-grid">
            {visible.map((item) => (
              <li key={item.path}>
                <MediaTile item={item} onActivate={activate} busy={busyPath === item.path} picking={picking} order={selected.indexOf(item.path)} />
              </li>
            ))}
          </ul>
        ) : (
          <ul className="recent-media-list glass">
            {visible.map((item) => (
              <li key={item.path}>
                <MediaRow item={item} onActivate={activate} busy={busyPath === item.path} picking={picking} order={selected.indexOf(item.path)} />
              </li>
            ))}
          </ul>
        )}
        {more && autoLoadMore && <div ref={sentinel} aria-hidden className="h-px" />}
        {more && (
          <div className="mt-3 flex justify-center">
            <Button variant="ghost" size="sm" onClick={() => setShown((n) => n + pageSize)}>
              Show more {noun}s
            </Button>
          </div>
        )}
      </div>

      {selectable && picking && (
        <div className="recent-media-selection glass-thick" role="toolbar" aria-label="Selected photos">
          <span className="text-xs tabular-nums text-ink">
            {selected.length === 0 ? `Click ${noun}s to pick them` : `${selected.length} selected`}
          </span>
          <div className="flex-1" />
          {selected.length > 0 && selectionActions?.(selectedItems, clearSelection)}
          <Button size="sm" variant="ghost" iconOnly aria-label="Clear selection" tooltip="Clear (Esc)" icon={<X className="h-3.5 w-3.5" />}
            onClick={() => { clearSelection(); setSelectMode(false) }} />
        </div>
      )}
    </section>
  )
}

/** Pick order badge on a selected tile. */
function PickMark({ order }: { order: number }): React.JSX.Element {
  return (
    <span className={cn('recent-media-pick', order >= 0 && 'is-picked')} aria-hidden>
      {order >= 0 ? order + 1 : <Check className="h-3 w-3" />}
    </span>
  )
}

/** Requests the preview the first time the element is near the viewport. */
function usePreview(path: string): { ref: (node: HTMLElement | null) => void; preview: RecentMediaPreview | null; settled: boolean } {
  const [preview, setPreview] = useState<RecentMediaPreview | null>(null)
  const [settled, setSettled] = useState(false)
  const [visible, setVisible] = useState(false)
  const observer = useRef<IntersectionObserver | null>(null)
  const ref = useCallback((node: HTMLElement | null) => {
    observer.current?.disconnect()
    if (!node) return
    observer.current = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true)
        observer.current?.disconnect()
      }
    }, { rootMargin: '240px' })
    observer.current.observe(node)
  }, [])
  useEffect(() => () => observer.current?.disconnect(), [])
  useEffect(() => {
    if (!visible) return
    let active = true
    setSettled(false)
    void loadRecentPreview(path).then((result) => {
      if (!active) return
      setPreview(result)
      setSettled(true)
    })
    return () => { active = false }
  }, [path, visible])
  return { ref, preview, settled }
}

function Thumb({ item, preview, settled, className }: { item: RecentMediaItem; preview: RecentMediaPreview | null; settled: boolean; className?: string }): React.JSX.Element {
  // Load state is kept per URL, not reset in an effect: a cached image can fire
  // onLoad before a reset effect runs, which left the tile on its placeholder.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const url = preview?.thumbnail ? localFileUrl(preview.thumbnail) : null
  const src = url && url !== failedSrc ? url : null
  const loaded = src !== null && loadedSrc === src
  const markIfComplete = useCallback((node: HTMLImageElement | null) => {
    if (node?.complete && node.naturalWidth > 0) setLoadedSrc(node.getAttribute('src'))
  }, [])
  const Icon = item.kind === 'video' ? Film : ImageIcon
  return (
    <span className={cn('recent-media-thumb', className)}>
      {/* Placeholder until the frame is ready; it also stands in when no frame can be read. */}
      {!loaded && (
        <span className={cn('recent-media-placeholder', !settled && 'animate-pulse')} aria-hidden>
          <Icon className="h-5 w-5" />
        </span>
      )}
      {src && (
        <img
          key={src}
          ref={markIfComplete}
          src={src}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
          className={cn('recent-media-img', loaded && 'is-loaded')}
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailedSrc(src)}
        />
      )}
    </span>
  )
}

interface ItemProps {
  item: RecentMediaItem
  onActivate: (item: RecentMediaItem, event: PickEvent) => void
  busy: boolean
  /** Selecting: clicks pick instead of open. */
  picking?: boolean
  /** Position in the selection, -1 when not picked. */
  order?: number
}

function MediaTile({ item, onActivate, busy, picking = false, order = -1 }: ItemProps): React.JSX.Element {
  const { ref, preview, settled } = usePreview(item.path)
  return (
    <button
      ref={ref}
      type="button"
      className={cn('recent-media-tile group', order >= 0 && 'is-selected')}
      onClick={(e) => onActivate(item, e)}
      disabled={busy}
      aria-busy={busy || undefined}
      aria-pressed={picking ? order >= 0 : undefined}
      title={item.path}
      aria-label={picking ? `Select ${item.name}` : `Open ${item.name}`}
    >
      <span className={cn('recent-media-frame', item.kind === 'photo' && 'recent-media-frame--square')}>
        {(picking || order >= 0) && <PickMark order={order} />}
        <Thumb item={item} preview={preview} settled={settled} />
        {item.kind === 'video' && preview?.durationSeconds != null && (
          <span className="glass-chip recent-media-duration">{formatClock(preview.durationSeconds)}</span>
        )}
        {busy && <span className="recent-media-busy" aria-hidden><RefreshCw className="h-4 w-4 animate-spin" /></span>}
      </span>
      <span className="block truncate px-1 pt-2 text-xs font-medium text-ink">{item.name}</span>
      <span className="block truncate px-1 pt-0.5 text-2xs text-ink-subtle">{item.source} · {shortDate(item.modifiedMs)}</span>
    </button>
  )
}

function MediaRow({ item, onActivate, busy, picking = false, order = -1 }: ItemProps): React.JSX.Element {
  const { ref, preview, settled } = usePreview(item.path)
  return (
    <button
      ref={ref}
      type="button"
      className={cn('recent-media-row group', order >= 0 && 'is-selected')}
      onClick={(e) => onActivate(item, e)}
      disabled={busy}
      aria-busy={busy || undefined}
      aria-pressed={picking ? order >= 0 : undefined}
      title={item.path}
      aria-label={picking ? `Select ${item.name}` : `Open ${item.name}`}
    >
      {(picking || order >= 0) && <PickMark order={order} />}
      <Thumb item={item} preview={preview} settled={settled} className={cn('recent-media-row-thumb', item.kind === 'photo' && 'recent-media-row-thumb--square')} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-ink">{item.name}</span>
        <span className="block truncate text-2xs text-ink-subtle">{item.source}</span>
      </span>
      {item.kind === 'video' && (
        <span className="w-14 shrink-0 text-right font-mono text-xs tabular-nums text-ink-muted">
          {preview?.durationSeconds != null ? formatClock(preview.durationSeconds) : settled ? '–' : ''}
        </span>
      )}
      <span className="hidden w-20 shrink-0 text-right text-xs tabular-nums text-ink-subtle sm:block">{formatBytes(item.size)}</span>
      <span className="w-28 shrink-0 text-right text-xs text-ink-subtle">{busy ? 'Opening…' : shortDate(item.modifiedMs)}</span>
    </button>
  )
}
