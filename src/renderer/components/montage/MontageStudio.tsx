import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import {
  ArrowLeft, ArrowRight, Film, Image as ImageIcon, Link2, Lock, LockOpen, Music2, Play, Plus, RefreshCw, Send, Shuffle, Trash2, Upload, X
} from 'lucide-react'
import { Button } from '../ui/Button'
import { Panel, PanelHeader } from '../ui/Panel'
import { Segmented } from '../ui/Segmented'
import { Switch } from '../ui/Switch'
import { Callout } from '../ui/Callout'
import { ProgressBar } from '../ui/ProgressBar'
import { cn, localFileUrl } from '../../lib/utils'
import { getApi } from '../../lib/ipc'
import { RecentMediaBrowser } from '../media/RecentMediaBrowser'
import { SoundLinkDialog } from '../sound/SoundLinkDialog'
import { SoundsPanel } from '../sound/SoundsPanel'
import { useSoundStore } from '../sound/Soundtrack'
import { PostDialog, type PostableClip } from '../PostDialog'
import type { Page } from '../Sidebar'
import {
  lockedMoments, moveShot, removeShot, swapMoment, toggleLock,
  type MontageAspect, type MontageExport, type MontageInput, type MontagePlan, type MontageProgress, type MontageSession
} from '../../../shared/montage'
import type { SoundTrack } from '../../../shared/sound-link'

type Stage = 'setup' | 'working' | 'review'

interface MontageState {
  inputs: MontageInput[]
  sound: string | null
  targetMs: number
  aspect: MontageAspect
  punch: boolean
  ramp: boolean
  sourceMix: boolean
  codec: 'h264' | 'hevc'
  stage: Stage
  session: MontageSession | null
  progress: MontageProgress | null
  /** A worker request is in flight (some, like re-timing, show no progress bar). */
  pending: boolean
  error: string | null
  preview: string | null
  exported: MontageExport | null
  set: (patch: Partial<MontageState>) => void
}

/** Kept outside the component so leaving Create does not lose a montage in review. */
export const useMontageStore = create<MontageState>((set) => ({
  inputs: [], sound: null, targetMs: 30000, aspect: '9:16', punch: true, ramp: false, sourceMix: false, codec: 'h264',
  stage: 'setup', session: null, progress: null, pending: false, error: null, preview: null, exported: null,
  set: (patch) => set(patch)
}))

const TARGETS: { value: string; label: string }[] = [
  { value: '15000', label: '15 s' }, { value: '30000', label: '30 s' }, { value: '60000', label: '60 s' }, { value: '0', label: 'Sound length' }
]
const PHASE_LABEL: Record<MontageProgress['phase'], string> = {
  music: 'Finding the beats', analyze: 'Ranking moments', plan: 'Cutting on the beat', preview: 'Rendering preview', export: 'Exporting'
}
const KIND_LABEL: Record<string, string> = { opening: 'Open', phrase: 'Phrase', drop: 'Drop', high: 'High', low: 'Hold' }

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-2 text-xs text-ink">
      <Switch checked={checked} onChange={onChange} label={label} />
      <span aria-hidden onClick={() => onChange(!checked)} className="cursor-pointer select-none">{label}</span>
    </span>
  )
}

function name(path: string): string { return path.split(/[\\/]/).pop() ?? path }
function secs(ms: number): string { return `${(ms / 1000).toFixed(1)} s` }

function useProgressFeed(): void {
  useEffect(() => getApi().montage.onProgress((progress) => useMontageStore.getState().set({ progress })), [])
}

export function MontageStudio({ onNavigate }: { onNavigate: (page: Page) => void }): React.JSX.Element {
  useProgressFeed()
  const state = useMontageStore()
  const { stage } = state
  return (
    <div className="mt-4 space-y-4" data-testid="montage-studio">
      {state.error && <Callout tone="danger" onDismiss={() => state.set({ error: null })}>{state.error}</Callout>}
      {stage === 'setup' && <MontageSetup />}
      {stage === 'working' && <Working />}
      {stage === 'review' && state.session && <Review session={state.session} onNavigate={onNavigate} />}
    </div>
  )
}

async function start(): Promise<void> {
  const s = useMontageStore.getState()
  if (!s.sound || s.inputs.length === 0) return
  s.set({ stage: 'working', error: null, progress: { phase: 'music', percent: 0 }, preview: null, exported: null })
  const result = await getApi().montage.start({ inputs: s.inputs, sound: s.sound, targetMs: s.targetMs, aspect: s.aspect, punch: s.punch, ramp: s.ramp })
  if (result.ok) s.set({ stage: 'review', session: result.value, progress: null })
  else s.set({ stage: 'setup', progress: null, error: result.code === 'cancelled' ? null : result.message })
}

function MontageSetup(): React.JSX.Element {
  const s = useMontageStore()
  const add = (items: MontageInput[]): void => {
    const known = new Set(s.inputs.map((i) => i.path))
    s.set({ inputs: [...s.inputs, ...items.filter((i) => !known.has(i.path))].slice(0, 24) })
  }
  const ready = s.inputs.length > 0 && !!s.sound && (s.inputs.some((i) => i.kind === 'video') || s.inputs.length >= 2)
  return (
    <>
      <Panel>
        <PanelHeader title="Footage" description="One or more videos, plus photos if you like. Long videos are sampled, so a 40-minute video takes a few minutes." />
        <div className="mt-3 flex flex-wrap gap-2" data-testid="montage-inputs">
          {s.inputs.map((input) => (
            <span key={input.path} className="glass-tile flex max-w-[16rem] items-center gap-1.5 rounded-full py-1 pl-2.5 pr-1 text-2xs text-ink">
              {input.kind === 'video' ? <Film className="h-3.5 w-3.5 shrink-0" /> : <ImageIcon className="h-3.5 w-3.5 shrink-0" />}
              <span className="truncate" title={input.path}>{name(input.path)}</span>
              <button type="button" aria-label={`Remove ${name(input.path)}`} className="rounded-full p-0.5 hover:bg-white/10"
                onClick={() => s.set({ inputs: s.inputs.filter((i) => i.path !== input.path) })}><X className="h-3 w-3" /></button>
            </span>
          ))}
          <Button size="sm" variant="secondary" icon={<Upload className="h-3.5 w-3.5" />} onClick={async () => add(await getApi().montage.pickInputs())}>Add files…</Button>
        </div>
        <RecentMediaBrowser className="mt-4" kind="video" title="Recent videos" description="Click to add. Library exports are listed too." storageKey="montage-videos" pageSize={12} dense
          onPick={(item) => add([{ path: item.path, kind: 'video' }])} />
        <RecentMediaBrowser className="mt-4" kind="photo" title="Photos from Stills" description="Click to add a photo." storageKey="montage-photos" pageSize={12} dense
          onPick={async (item) => { try { add([{ path: await getApi().media.openPhoto(item.path), kind: 'photo' }]) } catch { s.set({ error: 'That photo could not be opened.' }) } }} />
      </Panel>
      <MontageSound />
      <Panel>
        <PanelHeader title="Format" />
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Segmented label="Length" value={String(s.targetMs)} options={TARGETS} onChange={(v) => s.set({ targetMs: Number(v) })} size="sm" />
          <Segmented label="Aspect" value={s.aspect} options={(['9:16', '4:5', '1:1', '16:9'] as const).map((v) => ({ value: v, label: v }))} onChange={(v) => s.set({ aspect: v })} size="sm" />
        </div>
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-xs text-ink">
          <Toggle checked={s.punch} onChange={(punch) => s.set({ punch })} label="Punch in on strong hits" />
          <Toggle checked={s.ramp} onChange={(ramp) => s.set({ ramp })} label="Speed ramp on drops" />
          <Toggle checked={s.sourceMix} onChange={(sourceMix) => s.set({ sourceMix })} label="Keep a little original audio" />
        </div>
        <div className="mt-4 flex items-center justify-end gap-2">
          <p className="mr-auto text-2xs text-ink-muted">Moments are ranked on this Mac from motion, faces, sound, sharpness and scene changes. No AI credits are used.</p>
          <Button variant="primary" disabled={!ready} onClick={() => void start()} data-testid="montage-make">Make montage</Button>
        </div>
      </Panel>
    </>
  )
}

function MontageSound(): React.JSX.Element {
  const s = useMontageStore()
  const { recent, loadRecent } = useSoundStore()
  const [dialog, setDialog] = useState<{ url?: string; track?: SoundTrack } | null>(null)
  useEffect(() => { void loadRecent() }, [loadRecent])
  const current = recent.find((r) => r.path === s.sound)
  return (
    <Panel>
      <PanelHeader title="Sound" description="Cuts land on its beats. Pick from Trending, Saved or Recent, paste a TikTok or YouTube link, or use a file." />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-xs text-ink" data-testid="montage-sound">
          {current ? `${current.title}${current.bpm ? ` · ${Math.round(current.bpm)} BPM` : ''}` : s.sound ? name(s.sound) : 'No sound yet'}
        </p>
        <Button size="sm" variant="secondary" icon={<Link2 className="h-3.5 w-3.5" />} onClick={() => setDialog({})}>Paste link</Button>
        <Button size="sm" variant="secondary" icon={<Music2 className="h-3.5 w-3.5" />} onClick={async () => { const path = await getApi().montage.pickSound(); if (path) s.set({ sound: path }) }}>Choose file</Button>
      </div>
      <div className="mt-3">
        <SoundsPanel onUseLink={(url) => setDialog({ url })} recent={recent.length > 0 ? (
          <div className="flex gap-2 overflow-x-auto pb-1" role="listbox" aria-label="Recent sounds">
            {recent.slice(0, 12).map((sound) => (
              <button key={sound.path} type="button" role="option" aria-selected={sound.path === s.sound} onClick={() => s.set({ sound: sound.path })}
                className={cn('glass-tile glass-tile-hover flex w-44 shrink-0 items-center gap-2 rounded-xl p-1.5 text-left', sound.path === s.sound ? 'glass-selected' : '')}>
                <span className="relative h-9 w-9 shrink-0 overflow-hidden rounded-lg bg-black/40">
                  {sound.thumbnail ? <img src={sound.thumbnail} alt="" className="h-full w-full object-cover" /> : <Music2 className="m-auto mt-2.5 h-4 w-4 text-ink-subtle" />}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-2xs font-medium text-ink">{sound.title}</span>
                  <span className="block truncate text-[10px] text-ink-subtle">{sound.trim ? 'Trimmed · ' : ''}{Math.round(sound.durationSeconds)} s{sound.bpm ? ` · ${Math.round(sound.bpm)} BPM` : ''}</span>
                </span>
              </button>
            ))}
          </div>
        ) : <p className="glass-tile rounded-xl px-3 py-3 text-2xs text-ink-muted">Sounds you import or trim show up here.</p>} />
      </div>
      {dialog && <SoundLinkDialog initialUrl={dialog.url} initialTrack={dialog.track}
        onClose={() => { setDialog(null); void loadRecent() }}
        onUse={(track) => { s.set({ sound: track.path }); setDialog(null); void loadRecent() }} />}
    </Panel>
  )
}

function Working(): React.JSX.Element {
  const progress = useMontageStore((s) => s.progress)
  return (
    <Panel data-testid="montage-working">
      <PanelHeader title={progress ? PHASE_LABEL[progress.phase] : 'Working…'} description="This runs in the background; you can keep using the app." />
      <ProgressBar className="mt-4" value={progress?.percent ?? 0} />
      <div className="mt-4 flex justify-end"><Button variant="secondary" onClick={() => void getApi().montage.cancel()}>Cancel</Button></div>
    </Panel>
  )
}

async function busy<T>(phase: MontageProgress['phase'] | null, fn: () => Promise<{ ok: true; value: T } | { ok: false; code: string; message: string }>): Promise<T | null> {
  const s = useMontageStore.getState()
  if (s.pending) return null
  s.set({ progress: phase ? { phase, percent: 0 } : null, pending: true, error: null })
  const result = await fn().catch(() => ({ ok: false as const, code: 'failed', message: 'Something went wrong while making the montage.' }))
  useMontageStore.getState().set({ progress: null, pending: false })
  if (result.ok) return result.value
  if (result.code !== 'cancelled') useMontageStore.getState().set({ error: result.message })
  return null
}

function Review({ session, onNavigate }: { session: MontageSession; onNavigate: (page: Page) => void }): React.JSX.Element {
  const s = useMontageStore()
  const [selected, setSelected] = useState(0)
  const [posting, setPosting] = useState<PostableClip[] | null>(null)
  const [title, setTitle] = useState('')
  const plan = session.plan
  const shot = plan.shots[Math.min(selected, plan.shots.length - 1)]
  const working = s.progress !== null || s.pending
  const total = plan.frames / plan.fps * 1000

  const apply = async (next: MontagePlan): Promise<void> => {
    const value = await busy(null, () => getApi().montage.retime(next))
    if (value) s.set({ session: value, preview: null, exported: null })
  }
  const regenerate = async (): Promise<void> => {
    const value = await busy('plan', () => getApi().montage.regenerate(1 + Math.floor(Math.random() * 1e6), lockedMoments(plan)))
    if (value) s.set({ session: value, preview: null, exported: null })
  }
  const preview = async (): Promise<void> => {
    const path = await busy('preview', () => getApi().montage.preview(plan, s.sourceMix))
    if (path) s.set({ preview: path })
  }
  const exportFile = async (): Promise<void> => {
    const result = await busy('export', () => getApi().montage.export(plan, { codec: s.codec, sourceMix: s.sourceMix, title: title || undefined }))
    if (result) s.set({ exported: result })
  }
  const swap = (): void => {
    const next = plan.alternatives.find((a) => a !== shot.moment)
    if (next) void apply(swapMoment(plan, shot.index, next))
  }

  return (
    <>
      <Panel data-testid="montage-review">
        <PanelHeader title="Review"
          description={`${plan.shots.length} shots · ${secs(total)} · ${Math.round(plan.music.bpm)} BPM · ${plan.aspect}${session.summary ? ` · ${session.summary.moments} moments ranked` : ''}`}
          action={<Button size="sm" variant="ghost" icon={<ArrowLeft className="h-3.5 w-3.5" />} onClick={() => s.set({ stage: 'setup' })}>Inputs</Button>} />
        <Timeline plan={plan} session={session} selected={shot.index} onSelect={setSelected} />
        <div className="mt-3 flex flex-wrap items-center gap-2" role="toolbar" aria-label="Shot">
          <span className="mr-2 text-2xs text-ink-muted">Shot {shot.index + 1}: {KIND_LABEL[shot.slot_kind]} · {secs(shot.end_ms - shot.start_ms)}{shot.punch ? ' · punch-in' : ''}{shot.ramp ? ' · ramp' : ''}</span>
          <Button size="sm" variant="secondary" icon={<Shuffle className="h-3.5 w-3.5" />} disabled={working || plan.alternatives.length === 0} onClick={swap}>Swap</Button>
          <Button size="sm" variant="secondary" icon={<ArrowLeft className="h-3.5 w-3.5" />} disabled={working || shot.index === 0} onClick={() => { void apply(moveShot(plan, shot.index, -1)); setSelected(shot.index - 1) }} aria-label="Move earlier">Earlier</Button>
          <Button size="sm" variant="secondary" icon={<ArrowRight className="h-3.5 w-3.5" />} disabled={working || shot.index === plan.shots.length - 1} onClick={() => { void apply(moveShot(plan, shot.index, 1)); setSelected(shot.index + 1) }} aria-label="Move later">Later</Button>
          <Button size="sm" variant="secondary" icon={shot.locked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />} disabled={working} onClick={() => void apply(toggleLock(plan, shot.index))}>{shot.locked ? 'Locked' : 'Lock'}</Button>
          <Button size="sm" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5" />} disabled={working || plan.shots.length <= 1} onClick={() => { void apply(removeShot(plan, shot.index)); setSelected(Math.max(0, shot.index - 1)) }}>Remove</Button>
          <span className="ml-auto" />
          <Button size="sm" variant="secondary" icon={<RefreshCw className="h-3.5 w-3.5" />} disabled={working} onClick={() => void regenerate()} data-testid="montage-regenerate">Regenerate</Button>
        </div>
        {plan.alternatives.length > 0 && (
          <div className="mt-3">
            <p className="mb-1.5 text-2xs text-ink-muted">Other moments: click to put one in shot {shot.index + 1}</p>
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {plan.alternatives.slice(0, 16).map((id) => {
                const m = session.moments[id]
                return (
                  <button key={id} type="button" disabled={working} title={`${name(session.sources[m?.source ?? 0]?.path ?? '')} · score ${(m?.score ?? 0).toFixed(2)}`}
                    onClick={() => void apply(swapMoment(plan, shot.index, id))} className="glass-tile glass-tile-hover h-16 w-24 shrink-0 overflow-hidden rounded-lg">
                    {m?.thumb ? <img src={m.thumb} alt="" className="h-full w-full object-cover" /> : null}
                  </button>
                )
              })}
            </div>
          </div>
        )}
        {s.progress && <div className="mt-3"><p className="mb-1 text-2xs text-ink-muted">{PHASE_LABEL[s.progress.phase]}… {s.progress.percent}%</p><ProgressBar value={s.progress.percent} />
          <div className="mt-2 flex justify-end"><Button size="sm" variant="ghost" onClick={() => void getApi().montage.cancel()}>Cancel</Button></div></div>}
      </Panel>

      <Panel>
        <PanelHeader title="Preview and export" />
        <div className="mt-3 flex flex-wrap items-start gap-4">
          <div className={cn('overflow-hidden rounded-xl bg-black/50', plan.aspect === '16:9' ? 'w-96' : 'w-56')} style={{ aspectRatio: `${plan.size[0]} / ${plan.size[1]}` }}>
            {s.preview ? <video key={s.preview} src={localFileUrl(s.preview)} controls autoPlay className="h-full w-full" data-testid="montage-preview" />
              : <button type="button" disabled={working} onClick={() => void preview()} className="flex h-full w-full flex-col items-center justify-center gap-2 text-2xs text-ink-muted hover:text-ink">
                <Play className="h-6 w-6" />Render preview</button>}
          </div>
          <div className="min-w-[16rem] flex-1 space-y-3">
            <label className="block text-2xs text-ink-muted">Title
              <input className="field mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs text-ink" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Montage" />
            </label>
            <Segmented label="Codec" value={s.codec} size="sm" options={[{ value: 'h264', label: 'H.264 1080p' }, { value: 'hevc', label: 'HEVC 1080p' }]} onChange={(codec) => s.set({ codec })} />
            <Toggle checked={s.sourceMix} onChange={(sourceMix) => s.set({ sourceMix, preview: null })} label="Keep a little original audio" />
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" icon={<Play className="h-3.5 w-3.5" />} disabled={working} onClick={() => void preview()}>Preview</Button>
              <Button variant="primary" icon={<Plus className="h-3.5 w-3.5" />} disabled={working} onClick={() => void exportFile()} data-testid="montage-export">Export to Library</Button>
            </div>
            {s.exported && (
              <Callout tone="success">
                Saved to Library: {s.exported.title} ({secs(s.exported.durationMs)}).
                <span className="mt-2 flex gap-2">
                  <Button size="sm" variant="primary" icon={<Send className="h-3.5 w-3.5" />} onClick={() => setPosting([{
                    library: { outputDir: s.exported!.outputDir, clipIndex: 0 }, path: s.exported!.path, title: s.exported!.title, tags: ['montage'], durationMs: s.exported!.durationMs
                  }])}>Post or schedule</Button>
                  <Button size="sm" variant="secondary" onClick={() => onNavigate('library')}>Open Library</Button>
                </span>
              </Callout>
            )}
          </div>
        </div>
      </Panel>
      {posting && <PostDialog clips={posting} onClose={() => setPosting(null)} onNavigate={onNavigate} />}
    </>
  )
}

function Timeline({ plan, session, selected, onSelect }: { plan: MontagePlan; session: MontageSession; selected: number; onSelect: (i: number) => void }): React.JSX.Element {
  const total = plan.frames / plan.fps * 1000
  const ref = useRef<HTMLDivElement>(null)
  const downbeats = useMemo(() => new Set(plan.music.beats.filter((_, i) => (i - plan.music.downbeat_phase) % 4 === 0)), [plan.music])
  const drops = useMemo(() => new Set(plan.music.drops.map((i) => plan.music.beats[i])), [plan.music])
  return (
    <div className="mt-4" data-testid="montage-timeline">
      <div ref={ref} className="relative h-4" aria-hidden>
        {plan.music.beats.filter((b) => b <= total).map((b) => (
          <span key={b} className={cn('absolute bottom-0 w-px', drops.has(b) ? 'h-4 bg-accent' : downbeats.has(b) ? 'h-3 bg-ink/70' : 'h-1.5 bg-ink/30')} style={{ left: `${(b / total) * 100}%` }} />
        ))}
      </div>
      <div className="relative flex h-20 overflow-hidden rounded-lg" role="listbox" aria-label="Shots">
        {plan.shots.map((shot) => {
          const m = session.moments[shot.moment]
          const width = ((shot.end_ms - shot.start_ms) / total) * 100
          return (
            <button key={`${shot.index}-${shot.moment}`} type="button" role="option" aria-selected={shot.index === selected}
              aria-label={`Shot ${shot.index + 1}, ${KIND_LABEL[shot.slot_kind]}, ${secs(shot.end_ms - shot.start_ms)}${shot.locked ? ', locked' : ''}`}
              onClick={() => onSelect(shot.index)} style={{ width: `${width}%` }}
              className={cn('relative h-full shrink-0 overflow-hidden border-r border-black/60 bg-black/40', shot.index === selected && 'ring-2 ring-inset ring-accent')}>
              {m?.thumb && <img src={m.thumb} alt="" className="h-full w-full object-cover" />}
              <span className="absolute left-1 top-1 flex gap-0.5 text-[9px] font-semibold text-white drop-shadow">
                {shot.locked && <Lock className="h-2.5 w-2.5" />}{plan.music.drops.includes(shot.start_beat) ? 'DROP' : shot.punch ? '◆' : ''}
              </span>
            </button>
          )
        })}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-ink-subtle"><span>0:00</span><span>{secs(total)}</span></div>
    </div>
  )
}
