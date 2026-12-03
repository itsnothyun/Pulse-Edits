import { useEffect, useRef, useState } from 'react'
import { Link2, Loader2, Music2, RefreshCw, X } from 'lucide-react'
import { Dialog, DialogFooter } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { TextInput } from '../ui/Field'
import { ProgressBar } from '../ui/ProgressBar'
import { Callout } from '../ui/Callout'
import { PlatformIcon } from '../PlatformIcon'
import { getApi } from '../../lib/ipc'
import { SoundTrimmer, formatMs } from './SoundTrimmer'
import {
  parseSoundLink, SOUND_RIGHTS_NOTE,
  type SoundAnalysis, type SoundErrorCode, type SoundImportProgress, type SoundPreview, type SoundTrack
} from '../../../shared/sound-link'

type Stage =
  | { kind: 'link' }
  | { kind: 'previewing' }
  | { kind: 'preview'; preview: SoundPreview }
  | { kind: 'importing'; preview: SoundPreview; progress: SoundImportProgress | null }
  | { kind: 'analyzing'; track: SoundTrack }
  | { kind: 'trim'; track: SoundTrack; analysis: SoundAnalysis; range: [number, number] }
  | { kind: 'saving'; track: SoundTrack; analysis: SoundAnalysis; range: [number, number] }

interface Props {
  /** A link to start with (pasted onto the page), or an imported sound to trim. */
  initialUrl?: string
  initialTrack?: SoundTrack
  onClose: () => void
  onUse: (track: SoundTrack) => void
}

const PHASE_LABEL: Record<SoundImportProgress['phase'], string> = {
  tool: 'Getting the downloader ready',
  download: 'Downloading audio',
  convert: 'Converting to high-quality audio',
  analyze: 'Finding the beat',
  done: 'Done'
}

function duration(seconds: number | null): string {
  if (seconds === null) return 'Unknown length'
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Paste a TikTok or YouTube link, check what it is, import only its audio
 * into the library, then pick the part to keep on the beat grid.
 */
export function SoundLinkDialog({ initialUrl, initialTrack, onClose, onUse }: Props): React.JSX.Element {
  const [url, setUrl] = useState(initialUrl ?? '')
  const [stage, setStage] = useState<Stage>(initialTrack ? { kind: 'analyzing', track: initialTrack } : { kind: 'link' })
  const [error, setError] = useState<{ code: SoundErrorCode | 'analysis'; message: string } | null>(null)
  const [tool, setTool] = useState<{ version: string | null; busy: boolean; note?: string }>({ version: null, busy: false })
  const importId = useRef<string | null>(null)
  const previewSeq = useRef(0)
  const panel = useRef<HTMLDivElement>(null)
  const link = parseSoundLink(url)
  const busy = stage.kind === 'previewing' || stage.kind === 'importing' || stage.kind === 'analyzing' || stage.kind === 'saving'

  useEffect(() => { panel.current?.focus() }, [])
  // Re-read after a preview or import: the first one installs the downloader.
  useEffect(() => { void getApi().sound.toolStatus().then((s) => setTool((t) => ({ ...t, version: s.version }))) }, [stage.kind])
  useEffect(() => getApi().sound.onProgress((p) => {
    if (p.id !== importId.current) return
    setStage((s) => (s.kind === 'importing' ? { ...s, progress: p } : s))
  }), [])

  const preview = async (value: string): Promise<void> => {
    if (!parseSoundLink(value)) return
    const seq = ++previewSeq.current
    setError(null)
    setStage({ kind: 'previewing' })
    const result = await getApi().sound.preview(value)
    if (seq !== previewSeq.current) return
    if (result.ok) setStage({ kind: 'preview', preview: result.value })
    else { setError(result); setStage({ kind: 'link' }) }
  }

  // A link that arrives with the dialog (pasted onto the page) is checked at once.
  useEffect(() => { if (initialUrl && !initialTrack) void preview(initialUrl) }, [])

  const analyze = async (track: SoundTrack): Promise<void> => {
    setStage({ kind: 'analyzing', track })
    const result = await getApi().sound.analyze(track.path)
    if (!result.ok) {
      // Without a beat grid the sound still works; trim just has nothing to snap to.
      setError({ code: 'analysis', message: result.message })
      setStage({ kind: 'trim', track, analysis: { durationMs: Math.round(track.durationSeconds * 1000), peaks: [], beats: [], bpm: null }, range: [0, Math.round(track.durationSeconds * 1000)] })
      return
    }
    setStage({ kind: 'trim', track, analysis: result.value, range: [0, result.value.durationMs] })
  }
  useEffect(() => { if (initialTrack) void analyze(initialTrack) }, [])

  const startImport = async (p: SoundPreview): Promise<void> => {
    const id = `snd-${Date.now().toString(36)}`
    importId.current = id
    setError(null)
    setStage({ kind: 'importing', preview: p, progress: null })
    const result = await getApi().sound.import(p.url, id)
    importId.current = null
    if (!result.ok) {
      setStage({ kind: 'preview', preview: p })
      if (result.code !== 'cancelled') setError(result)
      return
    }
    await analyze(result.value)
  }

  const cancel = (): void => {
    if (stage.kind === 'importing' && importId.current) void getApi().sound.cancel(importId.current)
  }

  const use = async (): Promise<void> => {
    if (stage.kind !== 'trim') return
    const { track, analysis, range } = stage
    const whole = range[0] <= 30 && range[1] >= analysis.durationMs - 30
    if (whole) { onUse(track); return }
    setStage({ ...stage, kind: 'saving' })
    const result = await getApi().sound.trim(track.path, range[0], range[1])
    if (result.ok) onUse({ ...result.value, bpm: analysis.bpm ?? undefined })
    else { setError(result); setStage({ ...stage, kind: 'trim' }) }
  }

  const updateTool = async (): Promise<void> => {
    setTool((t) => ({ ...t, busy: true, note: undefined }))
    const result = await getApi().sound.updateTool()
    setTool((t) => result.ok
      ? { version: result.value.version, busy: false, note: result.value.updated ? `Updated to ${result.value.version}` : 'Already up to date' }
      : { ...t, busy: false, note: result.message })
  }

  const close = (): void => { if (stage.kind === 'importing') cancel(); onClose() }
  const shown = stage.kind === 'preview' || stage.kind === 'importing' ? stage.preview : null
  const progress = stage.kind === 'importing' ? stage.progress : null
  const progressValue = progress?.phase === 'download' ? (progress.percent ?? 0) * 0.75
    : progress?.phase === 'convert' ? 75 + (progress.percent ?? 0) * 0.25 : progress?.phase === 'done' ? 100 : progress?.phase === 'tool' ? (progress.percent ?? 0) * 0.1 : 0

  return (
    <Dialog ref={panel} aria-labelledby="sound-link-title" panelClassName="max-w-2xl" onBackdropMouseDown={busy ? undefined : close}
      onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); close() } }}>
      <div className="flex items-start gap-3 px-5 pt-5">
        <span className="glass-tile grid h-9 w-9 shrink-0 place-items-center rounded-xl text-accent"><Music2 className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <h2 id="sound-link-title" className="text-sm font-semibold text-ink">
            {stage.kind === 'trim' || stage.kind === 'saving' || stage.kind === 'analyzing' ? 'Pick the part to keep' : 'Soundtrack from a link'}
          </h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            {stage.kind === 'trim' || stage.kind === 'saving' || stage.kind === 'analyzing'
              ? 'Drag the edges or the whole range. It snaps to the beat, and your clips cut on these beats.'
              : 'Paste a TikTok or YouTube link. Only the audio is saved, to Soundtracks in your library.'}
          </p>
        </div>
        <Button variant="ghost" size="sm" iconOnly aria-label="Close" icon={<X className="h-4 w-4" />} onClick={close} disabled={stage.kind === 'saving'} />
      </div>

      <div className="min-h-0 space-y-3 overflow-y-auto px-5 py-4">
        {(stage.kind === 'link' || stage.kind === 'previewing' || stage.kind === 'preview') && (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void preview(url) }}>
            <TextInput autoFocus aria-label="TikTok or YouTube link" placeholder="https://www.tiktok.com/@… or https://youtu.be/…" value={url}
              onChange={(e) => { setUrl(e.target.value); setError(null) }}
              onPaste={(e) => { const text = e.clipboardData.getData('text'); if (parseSoundLink(text.trim())) { e.preventDefault(); setUrl(text.trim()); void preview(text.trim()) } }}
              className="flex-1" />
            <Button type="submit" variant="secondary" icon={stage.kind === 'previewing' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}
              disabled={!link || stage.kind === 'previewing'}>Check link</Button>
          </form>
        )}
        {url.trim() && !link && stage.kind === 'link' && (
          <p className="text-2xs text-ink-subtle">Works with TikTok videos (including vm.tiktok.com links) and YouTube watch, youtu.be, Shorts and music.youtube.com links.</p>
        )}
        {stage.kind === 'previewing' && <p className="text-xs text-ink-muted">Looking up the video… (the first time also downloads the downloader, about 50 MB)</p>}

        {shown && (
          <div data-testid="sound-preview" className="glass-tile flex items-center gap-3 rounded-2xl p-3">
            <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-xl bg-black/40">
              {shown.thumbnail ? <img src={shown.thumbnail} alt="" className="h-full w-full object-cover" /> : <Music2 className="m-auto mt-7 h-6 w-6 text-ink-subtle" />}
              <span className="absolute bottom-1 right-1 rounded-md bg-black/70 px-1 font-mono text-[10px] text-white">{duration(shown.durationSeconds)}</span>
            </div>
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 text-sm font-medium text-ink">{shown.title}</p>
              <p className="mt-0.5 truncate text-xs text-ink-muted">{shown.author ?? 'Unknown creator'}</p>
              <p className="mt-1 flex items-center gap-1.5 text-2xs text-ink-subtle">
                <PlatformIcon platform={shown.platform} variant="glyph" />{shown.platform === 'tiktok' ? 'TikTok' : 'YouTube'} · {duration(shown.durationSeconds)}
              </p>
            </div>
          </div>
        )}

        {stage.kind === 'importing' && (
          <div className="space-y-1.5" aria-live="polite">
            <div className="flex items-center justify-between text-xs">
              <span className="text-ink">{progress ? progress.detail ?? PHASE_LABEL[progress.phase] : 'Starting…'}</span>
              <span className="font-mono tabular text-ink-muted">{Math.round(progressValue)}%</span>
            </div>
            <ProgressBar value={progressValue} />
          </div>
        )}

        {stage.kind === 'analyzing' && (
          <p className="flex items-center gap-2 text-xs text-ink-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Finding the beat and drawing the waveform…</p>
        )}
        {(stage.kind === 'trim' || stage.kind === 'saving') && (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <p className="min-w-0 truncate text-sm font-medium text-ink">{stage.track.title}</p>
              <p className="shrink-0 text-2xs text-ink-muted">{formatMs(stage.analysis.durationMs)} total</p>
            </div>
            <SoundTrimmer path={stage.track.path} analysis={stage.analysis} range={stage.range}
              onChange={(range) => setStage((s) => (s.kind === 'trim' ? { ...s, range } : s))} />
          </>
        )}

        {error && <Callout tone={error.code === 'analysis' ? 'warning' : 'danger'} role="alert">{error.message}</Callout>}
        {error?.code === 'tool_failed' && (
          <Button size="sm" variant="secondary" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={tool.busy} onClick={updateTool}>Update downloader</Button>
        )}
        <p className="text-2xs leading-relaxed text-ink-subtle">{SOUND_RIGHTS_NOTE} No accounts, cookies or browser logins are used.</p>
      </div>

      <DialogFooter className="justify-between">
        <span className="flex items-center gap-2 text-2xs text-ink-subtle">
          {tool.version ? `Downloader ${tool.version}` : 'Downloader not installed yet'}
          {tool.version && (stage.kind === 'link' || stage.kind === 'preview') && (
            <button type="button" className="underline-offset-2 hover:text-ink hover:underline disabled:opacity-50" disabled={tool.busy} onClick={updateTool}>
              {tool.busy ? 'Checking…' : 'Check for update'}
            </button>
          )}
          {tool.note && <span className="text-ink-muted">· {tool.note}</span>}
        </span>
        <span className="flex gap-2">
          {stage.kind === 'importing' ? (
            <Button variant="secondary" onClick={cancel}>Cancel import</Button>
          ) : stage.kind === 'trim' || stage.kind === 'saving' ? (
            <>
              <Button variant="ghost" onClick={() => setStage((s) => (s.kind === 'trim' ? { ...s, range: [0, s.analysis.durationMs] } : s))} disabled={stage.kind === 'saving'}>Keep whole sound</Button>
              <Button variant="primary" onClick={use} loading={stage.kind === 'saving'}>Use as soundtrack</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={close}>Cancel</Button>
              <Button variant="primary" disabled={stage.kind !== 'preview'} onClick={() => stage.kind === 'preview' && void startImport(stage.preview)}>Import audio</Button>
            </>
          )}
        </span>
      </DialogFooter>
    </Dialog>
  )
}
