import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { create } from 'zustand'
import {
  ArrowDown, ArrowUp, Bookmark, BookmarkCheck, GripVertical, KeyRound, Loader2, Music2, Pause, Pencil, Play, Plus, RefreshCw, Trash2, X
} from 'lucide-react'
import { Button } from '../ui/Button'
import { Segmented } from '../ui/Segmented'
import { Select } from '../ui/Select'
import { Dialog, DialogFooter } from '../ui/Dialog'
import { TextInput } from '../ui/Field'
import { Callout } from '../ui/Callout'
import { cn } from '../../lib/utils'
import { getApi } from '../../lib/ipc'
import { usePreviewStore } from './sound-preview'
import {
  DEFAULT_TRENDING_QUERY, isTrendingQuery, MAX_TAGS, SAVED_TAG_SUGGESTIONS, TRENDING_COUNTRIES, TRENDING_PERIODS,
  type PublicTrendingSource, type SavedSound, type TrendingQuery, type TrendingResult, type TrendingSound
} from '../../../shared/trending-sounds'

export type SoundsTab = 'trending' | 'saved' | 'recent'
const QUERY_KEY = 'pulse.sounds.query'
const TAB_KEY = 'pulse.sounds.tab'

function readLocal<T>(key: string, check: (v: unknown) => v is T, fallback: T): T {
  try { const v = JSON.parse(localStorage.getItem(key) ?? 'null'); return check(v) ? v : fallback } catch { return fallback }
}
function writeLocal(key: string, value: unknown): void { try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* private mode */ } }
const isTab = (v: unknown): v is SoundsTab => v === 'trending' || v === 'saved' || v === 'recent'

interface SoundsState {
  tab: SoundsTab
  query: TrendingQuery
  result: TrendingResult | null
  loading: boolean
  saved: SavedSound[]
  notice: string | null
  setTab: (tab: SoundsTab) => void
  setQuery: (query: TrendingQuery) => void
  load: (force?: boolean) => Promise<void>
  loadSaved: () => Promise<void>
  setSaved: (saved: SavedSound[]) => void
  setNotice: (notice: string | null) => void
}

export const useSoundsStore = create<SoundsState>((set, get) => ({
  tab: readLocal(TAB_KEY, isTab, 'trending'),
  query: readLocal(QUERY_KEY, isTrendingQuery, DEFAULT_TRENDING_QUERY),
  result: null,
  loading: false,
  saved: [],
  notice: null,
  setTab: (tab) => { writeLocal(TAB_KEY, tab); set({ tab }) },
  setQuery: (query) => { writeLocal(QUERY_KEY, query); set({ query }); void get().load() },
  load: async (force = false) => {
    const query = get().query
    set({ loading: true })
    try {
      const result = await getApi().trending.chart(query, force)
      if (get().query === query) set({ result, loading: false })
    } catch { set({ loading: false }) }
  },
  loadSaved: async () => { try { set({ saved: await getApi().trending.saved() }) } catch { /* keep */ } },
  setSaved: (saved) => set({ saved }),
  setNotice: (notice) => set({ notice })
}))

function mmss(seconds: number | null): string {
  if (seconds === null) return '–:––'
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function ago(iso: string): string {
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const min = Math.round(ms / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 36) return `${h} h ago`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/** Cover with a play/stop button and a thin progress ring while its preview plays. */
function PreviewCover({ id, title, cover, hasPreview }: { id: string; title: string; cover: string | null; hasPreview: boolean }): React.JSX.Element {
  const { playingId, loadingId, progress, toggle } = usePreviewStore()
  const playing = playingId === id, loading = loadingId === id
  const size = 44, r = 20.5, c = 2 * Math.PI * r
  const img = cover ? <img src={cover} alt="" className="h-full w-full object-cover" draggable={false} /> : <Music2 className="m-auto h-4 w-4 text-ink-subtle" />
  if (!hasPreview) return <span className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-black/40" aria-hidden>{img}</span>
  return (
    <button type="button" onClick={() => void toggle(id, title)} aria-pressed={playing}
      aria-label={playing ? `Stop preview of ${title}` : `Play preview of ${title}`}
      className="group relative grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-black/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70">
      <span className="absolute inset-0 grid place-items-center">{img}</span>
      <span className={cn('absolute inset-0 grid place-items-center bg-black/45 text-white transition-opacity duration-150 motion-reduce:transition-none',
        playing || loading ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100')}>
        {loading ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-px" />}
      </span>
      {playing && (
        <svg className="pointer-events-none absolute inset-0 -rotate-90" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
          <circle cx={22} cy={22} r={r} fill="none" stroke="rgb(255 255 255 / 0.18)" strokeWidth={1.5} />
          <circle cx={22} cy={22} r={r} fill="none" stroke="white" strokeWidth={1.5} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - progress)} />
        </svg>
      )}
    </button>
  )
}

function RankMove({ sound }: { sound: TrendingSound }): React.JSX.Element {
  if (sound.isNew) return <span className="text-[10px] font-semibold uppercase tracking-wide text-ink">New</span>
  if (sound.rankDelta === null || sound.rankDelta === 0) return <span className="text-[10px] text-ink-subtle" aria-label="No change">–</span>
  const up = sound.rankDelta > 0
  return (
    <span className={cn('inline-flex items-center gap-0.5 font-mono text-[10px] tabular', up ? 'text-ink' : 'text-ink-subtle')}
      aria-label={`${up ? 'Up' : 'Down'} ${Math.abs(sound.rankDelta)}`}>
      {up ? <ArrowUp className="h-2.5 w-2.5" aria-hidden /> : <ArrowDown className="h-2.5 w-2.5" aria-hidden />}{Math.abs(sound.rankDelta)}
    </span>
  )
}

function SoundText({ title, artist, sub }: { title: string; artist: string | null; sub?: ReactNode }): React.JSX.Element {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-xs font-medium text-ink">{title}</span>
      <span className="block truncate text-2xs text-ink-subtle">{artist ?? 'Unknown artist'}{sub}</span>
    </span>
  )
}

async function useSound(id: string, onUseLink: (url: string) => void): Promise<void> {
  usePreviewStore.getState().stop()
  const result = await getApi().trending.useLink(id)
  if (result.ok) onUseLink(result.value)
  else useSoundsStore.getState().setNotice(result.message)
}

function TrendingCard({ sound, saved, onUseLink }: { sound: TrendingSound; saved: boolean; onUseLink: (url: string) => void }): React.JSX.Element {
  const { setSaved, setNotice } = useSoundsStore()
  const toggleSave = async (): Promise<void> => {
    const result = saved ? await getApi().trending.removeSaved(sound.id) : await getApi().trending.save(sound.id)
    if (result.ok) setSaved(result.value)
    else setNotice(result.message)
  }
  return (
    <li className="glass-tile glass-tile-hover flex items-center gap-2.5 rounded-xl p-1.5 pr-2" data-testid="trending-card">
      <span className="flex w-7 shrink-0 flex-col items-center gap-0.5">
        <span className="font-mono text-xs font-semibold tabular text-ink" aria-label={`Rank ${sound.rank}`}>{sound.rank}</span>
        <RankMove sound={sound} />
      </span>
      <PreviewCover id={sound.id} title={sound.title} cover={sound.cover} hasPreview={sound.hasPreview} />
      <SoundText title={sound.title} artist={sound.artist} />
      <span className="shrink-0 font-mono text-2xs tabular text-ink-muted" aria-label={`Length ${mmss(sound.durationSeconds)}`}>{mmss(sound.durationSeconds)}</span>
      <Button size="sm" variant="ghost" iconOnly aria-pressed={saved} aria-label={saved ? `Remove ${sound.title} from Saved` : `Save ${sound.title}`}
        icon={saved ? <BookmarkCheck className="h-3.5 w-3.5" /> : <Bookmark className="h-3.5 w-3.5" />} onClick={() => void toggleSave()} />
      <Button size="sm" variant="secondary" disabled={!sound.useUrl} title={sound.useUrl ? undefined : 'No public video to take this sound from'}
        aria-label={`Use ${sound.title}`} onClick={() => void useSound(sound.id, onUseLink)}>Use</Button>
    </li>
  )
}

function SourceDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [source, setSource] = useState<PublicTrendingSource | null>(null)
  const [endpoint, setEndpoint] = useState('')
  const [key, setKey] = useState('')
  const [active, setActive] = useState<'creative-center' | 'keyed'>('creative-center')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => { void getApi().trending.source().then((s) => { setSource(s); setEndpoint(s.endpoint); setActive(s.active) }); panel.current?.focus() }, [])
  const save = async (): Promise<void> => {
    setBusy(true); setError(null)
    const result = await getApi().trending.setSource({ active, endpoint: endpoint.trim(), ...(key ? { apiKey: key } : {}) })
    setBusy(false)
    if (!result.ok) { setError(result.message); return }
    onClose()
    void useSoundsStore.getState().load()
  }
  return (
    <Dialog ref={panel} aria-labelledby="sound-source-title" panelClassName="max-w-lg" onBackdropMouseDown={onClose}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <div className="space-y-3 px-5 pb-2 pt-5">
        <h2 id="sound-source-title" className="text-sm font-semibold text-ink">Trending sounds source</h2>
        <p className="text-xs text-ink-muted">TikTok Creative Center is free but its public chart has been retired. A keyed source is any service that returns the chart in Pulse Edit's format (see docs/trending-sounds.md). The key stays in your keychain.</p>
        <Segmented label="Source" value={active} onChange={setActive} options={[{ value: 'creative-center', label: 'TikTok Creative Center' }, { value: 'keyed', label: 'Keyed source' }]} />
        {active === 'keyed' && (
          <div className="space-y-2">
            <label className="block text-2xs text-ink-muted">Chart address (https)
              <TextInput value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://…/trending-sounds" className="mt-1" />
            </label>
            <label className="block text-2xs text-ink-muted">API key {source?.keyConfigured && <span className="text-ink-subtle">· saved; leave empty to keep it</span>}
              <TextInput type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={source?.keyConfigured ? '••••••••' : 'Paste the key'} className="mt-1" />
            </label>
          </div>
        )}
        {error && <Callout tone="danger" role="alert">{error}</Callout>}
      </div>
      <DialogFooter className="justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={() => void save()}>Save</Button>
      </DialogFooter>
    </Dialog>
  )
}

function TrendingTab({ onUseLink }: { onUseLink: (url: string) => void }): React.JSX.Element {
  const { query, result, loading, saved, setQuery, load } = useSoundsStore()
  const [sourceOpen, setSourceOpen] = useState(false)
  const [, tick] = useState(0)
  useEffect(() => { if (!result && !loading) void load() }, [])
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t) }, [])
  const chart = result?.chart ?? null
  const savedIds = new Set(saved.map((s) => s.id))
  const retryAt = result?.retryAfter ? Date.parse(result.retryAfter) : 0
  const canRetry = !loading && Date.now() >= retryAt
  const status = result?.status
  const sourceNote = result?.source.note ?? 'Data from TikTok Creative Center'

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Select size="sm" aria-label="Country" searchable searchPlaceholder="Find a country" className="w-44" value={query.country}
          options={TRENDING_COUNTRIES.map((c) => ({ value: c.code, label: c.name }))} onChange={(country) => setQuery({ ...query, country })} />
        <Segmented size="sm" label="Period" value={String(query.period)} onChange={(p) => setQuery({ ...query, period: Number(p) as TrendingQuery['period'] })}
          options={TRENDING_PERIODS.map((p) => ({ value: String(p), label: `${p} days` }))} />
        <span className="ml-auto flex items-center gap-2 text-[10px] text-ink-subtle" aria-live="polite">
          {loading ? <><Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" /> Checking…</>
            : chart ? `Updated ${ago(chart.fetchedAt)}` : null}
        </span>
      </div>

      {status && status !== 'fresh' && result && (
        <div role="status" data-testid="trending-status" className="glass-tile flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-2xs text-ink-muted">
          <Music2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-subtle" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-ink">{status === 'retired' ? 'TikTok retired its public trending-songs chart.' : result.message}</span>
            <span className="block">
              {chart ? `Showing the chart saved ${new Date(chart.fetchedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`
                : status === 'retired' ? 'No chart was saved before it closed. Your Saved and Recent sounds, and Paste link, still work.'
                  : 'Your Saved and Recent sounds, and Paste link, still work.'}
              {(status === 'retired' || status === 'not_configured') && ' A keyed source can supply the chart instead.'}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <Button size="sm" variant="ghost" icon={<RefreshCw className="h-3.5 w-3.5" />} disabled={!canRetry}
              title={canRetry ? undefined : 'Checked a moment ago'} onClick={() => void load(true)}>Try again</Button>
            {(status === 'retired' || status === 'not_configured') && (
              <Button size="sm" variant="ghost" icon={<KeyRound className="h-3.5 w-3.5" />} onClick={() => setSourceOpen(true)}>Source</Button>
            )}
          </span>
        </div>
      )}

      {!result && loading && (
        <ul className="space-y-1.5" aria-label="Loading trending sounds">
          {[0, 1, 2].map((i) => <li key={i} className="glass-tile h-14 rounded-xl opacity-60 motion-safe:animate-pulse" />)}
        </ul>
      )}

      {chart && chart.sounds.length > 0 && (
        <ol className="max-h-[22rem] space-y-1.5 overflow-y-auto pr-1" aria-label={`Trending sounds, ${TRENDING_COUNTRIES.find((c) => c.code === chart.query.country)?.name ?? chart.query.country}, last ${chart.query.period} days`}>
          {chart.sounds.map((sound) => <TrendingCard key={sound.id} sound={sound} saved={savedIds.has(sound.id)} onUseLink={onUseLink} />)}
        </ol>
      )}

      <p className="flex flex-wrap items-center gap-x-1.5 text-[10px] text-ink-subtle">
        <span>{sourceNote}.</span>
        {status === 'fresh' && <button type="button" className="ml-auto underline-offset-2 hover:text-ink hover:underline" onClick={() => setSourceOpen(true)}>Source</button>}
      </p>
      {sourceOpen && <SourceDialog onClose={() => setSourceOpen(false)} />}
    </div>
  )
}

function TagEditor({ sound }: { sound: SavedSound }): React.JSX.Element {
  const [adding, setAdding] = useState(false)
  const [value, setValue] = useState('')
  const listId = useId()
  const { setSaved, setNotice } = useSoundsStore()
  const write = async (tags: string[]): Promise<void> => {
    const result = await getApi().trending.updateSaved(sound.id, { tags })
    if (result.ok) setSaved(result.value)
    else setNotice(result.message)
  }
  const add = (): void => { const t = value.trim(); setValue(''); setAdding(false); if (t) void write([...sound.tags, t]) }
  return (
    <span className="flex flex-wrap items-center gap-1">
      {sound.tags.map((tag) => (
        <span key={tag} className="inline-flex items-center gap-0.5 rounded-full bg-white/[0.07] py-0.5 pl-2 pr-0.5 text-[10px] text-ink-muted">
          {tag}
          <button type="button" className="grid h-3.5 w-3.5 place-items-center rounded-full hover:bg-white/10 hover:text-ink" aria-label={`Remove tag ${tag}`}
            onClick={() => void write(sound.tags.filter((t) => t !== tag))}><X className="h-2.5 w-2.5" /></button>
        </span>
      ))}
      {adding ? (
        <>
          <input autoFocus list={listId} value={value} maxLength={24} aria-label={`New tag for ${sound.name ?? sound.title}`} placeholder="tag"
            className="h-5 w-24 rounded-full bg-black/30 px-2 text-[10px] text-ink outline-none focus:ring-1 focus:ring-white/40"
            onChange={(e) => setValue(e.target.value)} onBlur={add}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } if (e.key === 'Escape') { e.stopPropagation(); setValue(''); setAdding(false) } }} />
          <datalist id={listId}>{SAVED_TAG_SUGGESTIONS.filter((t) => !sound.tags.includes(t)).map((t) => <option key={t} value={t} />)}</datalist>
        </>
      ) : sound.tags.length < MAX_TAGS && (
        <button type="button" className="inline-flex h-5 items-center gap-0.5 rounded-full px-1.5 text-[10px] text-ink-subtle hover:bg-white/[0.06] hover:text-ink"
          aria-label={`Add a tag to ${sound.name ?? sound.title}`} onClick={() => setAdding(true)}><Plus className="h-2.5 w-2.5" />Tag</button>
      )}
    </span>
  )
}

function SavedRow({ sound, index, count, onUseLink, onMove, drag }: {
  sound: SavedSound; index: number; count: number; onUseLink: (url: string) => void
  onMove: (from: number, to: number) => void
  drag: { over: number | null; start: (i: number) => void; enter: (i: number) => void; drop: () => void; end: () => void }
}): React.JSX.Element {
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(sound.name ?? sound.title)
  const { setSaved, setNotice } = useSoundsStore()
  const label = sound.name ?? sound.title
  const rename = async (): Promise<void> => {
    setRenaming(false)
    const next = name.trim() && name.trim() !== sound.title ? name.trim() : null
    if (next === sound.name) return
    const result = await getApi().trending.updateSaved(sound.id, { name: next })
    if (result.ok) setSaved(result.value)
    else setNotice(result.message)
  }
  const remove = async (): Promise<void> => {
    if (usePreviewStore.getState().playingId === sound.id) usePreviewStore.getState().stop()
    const result = await getApi().trending.removeSaved(sound.id)
    if (result.ok) setSaved(result.value)
  }
  const onHandleKey = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.key === 'ArrowUp' && index > 0) { e.preventDefault(); onMove(index, index - 1) }
    if (e.key === 'ArrowDown' && index < count - 1) { e.preventDefault(); onMove(index, index + 1) }
  }
  return (
    <li data-testid="saved-row" draggable={!renaming}
      onDragStart={(e: DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', sound.id); drag.start(index) }}
      onDragEnter={(e) => { e.preventDefault(); drag.enter(index) }} onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); drag.drop() }} onDragEnd={drag.end}
      className={cn('glass-tile flex items-start gap-2 rounded-xl p-1.5 pr-2', drag.over === index && 'ring-1 ring-white/40')}>
      <button type="button" className="mt-3 grid h-6 w-4 shrink-0 cursor-grab place-items-center rounded text-ink-subtle hover:text-ink focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/60"
        aria-label={`Move ${label}, position ${index + 1} of ${count}. Use the up and down arrow keys.`} onKeyDown={onHandleKey}>
        <GripVertical className="h-3.5 w-3.5" aria-hidden />
      </button>
      <PreviewCover id={sound.id} title={label} cover={sound.cover} hasPreview={sound.hasPreview} />
      <span className="min-w-0 flex-1 space-y-1">
        {renaming ? (
          <input autoFocus value={name} maxLength={80} aria-label={`Name for ${sound.title}`}
            className="h-6 w-full rounded-md bg-black/30 px-1.5 text-xs text-ink outline-none focus:ring-1 focus:ring-white/40"
            onChange={(e) => setName(e.target.value)} onBlur={() => void rename()}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void rename() } if (e.key === 'Escape') { e.stopPropagation(); setName(sound.name ?? sound.title); setRenaming(false) } }} />
        ) : (
          <SoundText title={label} artist={sound.artist} sub={<>{sound.name ? ` · ${sound.title}` : ''} · {mmss(sound.durationSeconds)}</>} />
        )}
        <TagEditor sound={sound} />
      </span>
      <span className="flex shrink-0 items-center gap-0.5 pt-2">
        <Button size="sm" variant="ghost" iconOnly aria-label={`Rename ${label}`} icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => { setName(label); setRenaming(true) }} />
        <Button size="sm" variant="ghost" iconOnly aria-label={`Remove ${label} from Saved`} icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => void remove()} />
        <Button size="sm" variant="secondary" disabled={!sound.useUrl} aria-label={`Use ${label}`} onClick={() => void useSound(sound.id, onUseLink)}>Use</Button>
      </span>
    </li>
  )
}

function SavedTab({ onUseLink }: { onUseLink: (url: string) => void }): React.JSX.Element {
  const { saved, setSaved, setTab } = useSoundsStore()
  const [filter, setFilter] = useState<string | null>(null)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const [announce, setAnnounce] = useState('')
  const tags = [...new Set(saved.flatMap((s) => s.tags))].sort()
  const shown = filter ? saved.filter((s) => s.tags.includes(filter)) : saved
  const move = async (from: number, to: number): Promise<void> => {
    // Indexes are into `shown`; map back onto the full list.
    const a = shown[from], b = shown[to]
    if (!a || !b || from === to) return
    const ids = saved.map((s) => s.id)
    ids.splice(ids.indexOf(a.id), 1)
    ids.splice(ids.indexOf(b.id) + (to > from ? 1 : 0), 0, a.id)
    setSaved(ids.map((id) => saved.find((s) => s.id === id)!))
    setAnnounce(`${a.name ?? a.title} moved to position ${to + 1}`)
    const result = await getApi().trending.reorderSaved(ids)
    if (result.ok) setSaved(result.value)
    requestAnimationFrame(() => document.querySelectorAll<HTMLButtonElement>('[data-testid="saved-row"] > button:first-child')[to]?.focus())
  }
  if (!saved.length) {
    return (
      <div className="glass-tile flex items-center gap-2.5 rounded-xl px-3 py-3 text-2xs text-ink-muted">
        <Bookmark className="h-3.5 w-3.5 shrink-0 text-ink-subtle" aria-hidden />
        <span className="flex-1">Nothing saved yet. Tap the bookmark on a trending sound to keep it here, with your own name and tags.</span>
        <Button size="sm" variant="ghost" onClick={() => setTab('trending')}>Trending</Button>
      </div>
    )
  }
  return (
    <div className="space-y-2">
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by tag">
          {[null, ...tags].map((t) => (
            <button key={t ?? 'all'} type="button" aria-pressed={filter === t} onClick={() => setFilter(t)}
              className={cn('rounded-full px-2 py-0.5 text-[10px]', filter === t ? 'bg-white/[0.14] text-ink' : 'text-ink-subtle hover:bg-white/[0.06] hover:text-ink')}>
              {t ?? 'All'}
            </button>
          ))}
        </div>
      )}
      <ol className="max-h-[22rem] space-y-1.5 overflow-y-auto pr-1" aria-label="Saved sounds">
        {shown.map((sound, i) => (
          <SavedRow key={sound.id} sound={sound} index={i} count={shown.length} onUseLink={onUseLink} onMove={(f, t) => void move(f, t)}
            drag={{ over, start: setDragFrom, enter: setOver, drop: () => { if (dragFrom !== null && over !== null) void move(dragFrom, over); setDragFrom(null); setOver(null) }, end: () => { setDragFrom(null); setOver(null) } }} />
        ))}
      </ol>
      <p className="sr-only" aria-live="polite">{announce}</p>
    </div>
  )
}

/** Trending · Saved · Recent, under Create's Background music. */
export function SoundsPanel({ recent, onUseLink }: { recent: ReactNode; onUseLink: (url: string) => void }): React.JSX.Element {
  const { tab, setTab, loadSaved, notice, setNotice } = useSoundsStore()
  const stop = usePreviewStore((s) => s.stop)
  const previewError = usePreviewStore((s) => s.error)
  useEffect(() => { void loadSaved() }, [loadSaved])
  useEffect(() => () => stop(), [stop])
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(null), 6000); return () => clearTimeout(t) }, [notice, setNotice])
  return (
    <section aria-label="Sounds" className="space-y-2.5" data-testid="sounds-panel">
      <Segmented role="tablist" idPrefix="sounds" size="sm" label="Sounds" value={tab} onChange={(t) => { stop(); setTab(t) }}
        options={[{ value: 'trending', label: 'Trending' }, { value: 'saved', label: 'Saved' }, { value: 'recent', label: 'Recent' }]} />
      <div id="sounds-panel" role="tabpanel" aria-labelledby={`sounds-tab-${tab}`} tabIndex={0}>
        {tab === 'trending' && <TrendingTab onUseLink={onUseLink} />}
        {tab === 'saved' && <SavedTab onUseLink={onUseLink} />}
        {tab === 'recent' && recent}
      </div>
      {(notice || previewError) && <p role="status" className="text-2xs text-ink-muted">{notice ?? previewError?.message}</p>}
    </section>
  )
}
