import { useCallback, useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { Button } from '../ui/Button'
import { localFileUrl } from '../../lib/utils'
import type { SoundAnalysis } from '../../../shared/sound-link'

/** Nearest beat within `toleranceMs`, else the time unchanged. */
export function snapToBeat(beats: number[], ms: number, toleranceMs: number): number {
  let best = ms, distance = toleranceMs
  for (const beat of beats) {
    const d = Math.abs(beat - ms)
    if (d <= distance) { distance = d; best = beat }
    if (beat > ms + toleranceMs) break
  }
  return best
}

export function formatMs(ms: number): string {
  const s = Math.max(0, ms) / 1000
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
}

interface Props {
  path: string
  analysis: SoundAnalysis
  range: [number, number]
  onChange: (range: [number, number]) => void
}

const HEIGHT = 112
const MIN_MS = 1000

/**
 * Waveform with a draggable keep-range. Handles and the whole range snap to
 * detected beats (hold Alt to move freely); beats show as ticks, downbeats
 * taller. Space plays the selection.
 */
export function SoundTrimmer({ path, analysis, range, onChange }: Props): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const [width, setWidth] = useState(640)
  const [playhead, setPlayhead] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const drag = useRef<{ kind: 'start' | 'end' | 'move'; originMs: number; range: [number, number] } | null>(null)
  const duration = Math.max(1, analysis.durationMs)
  const beats = analysis.beats
  const period = analysis.bpm ? 60000 / analysis.bpm : 500

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(Math.max(200, Math.floor(el.clientWidth))))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const xOf = useCallback((ms: number) => (ms / duration) * width, [duration, width])
  const msOf = useCallback((x: number) => Math.max(0, Math.min(duration, (x / width) * duration)), [duration, width])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(HEIGHT * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, width, HEIGHT)
    const styles = getComputedStyle(document.documentElement)
    const accent = `rgb(${styles.getPropertyValue('--accent').trim() || '255 255 255'})`
    const mid = HEIGHT / 2
    const peaks = analysis.peaks
    const [a, b] = range
    // Waveform: kept range in accent, the rest dimmed.
    for (let x = 0; x < width; x++) {
      const i = Math.min(peaks.length - 1, Math.floor((x / width) * peaks.length))
      const v = peaks.length ? Math.max(0.02, peaks[i]) : 0.02
      const t = msOf(x + 0.5)
      ctx.fillStyle = t >= a && t <= b ? accent : 'rgba(255,255,255,0.22)'
      const h = v * (HEIGHT / 2 - 10)
      ctx.fillRect(x, mid - h, 1, h * 2)
    }
    // Beat ticks along the bottom, every fourth one taller.
    beats.forEach((beat, i) => {
      const x = Math.round(xOf(beat)) + 0.5
      const tall = i % 4 === 0
      ctx.fillStyle = beat >= a && beat <= b ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.35)'
      ctx.fillRect(x, HEIGHT - (tall ? 12 : 6), 1, tall ? 12 : 6)
    })
  }, [analysis.peaks, beats, range, width, xOf, msOf])

  // Selection playback loops inside the range.
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    let raf = 0
    const tick = (): void => {
      const now = audio.currentTime * 1000
      if (now >= range[1] || now < range[0] - 50) audio.currentTime = range[0] / 1000
      setPlayhead(audio.currentTime * 1000)
      raf = requestAnimationFrame(tick)
    }
    if (playing) {
      if (audio.currentTime * 1000 < range[0] || audio.currentTime * 1000 >= range[1]) audio.currentTime = range[0] / 1000
      void audio.play().catch(() => setPlaying(false))
      raf = requestAnimationFrame(tick)
    } else {
      audio.pause()
    }
    return () => cancelAnimationFrame(raf)
  }, [playing, range])

  const snap = (ms: number, free: boolean): number => (free ? Math.round(ms) : snapToBeat(beats, ms, Math.max(60, period / 2)))

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect()
    const ms = msOf(e.clientX - rect.left)
    const near = (edge: number): boolean => Math.abs(xOf(edge) - (e.clientX - rect.left)) < 10
    const kind = near(range[0]) ? 'start' : near(range[1]) ? 'end' : ms > range[0] && ms < range[1] ? 'move' : null
    if (!kind) {
      // Click outside the range: move the closer edge there.
      const start = Math.abs(ms - range[0]) < Math.abs(ms - range[1])
      const v = snap(ms, e.altKey)
      onChange(start ? [Math.min(v, range[1] - MIN_MS), range[1]] : [range[0], Math.max(v, range[0] + MIN_MS)])
      return
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { kind, originMs: ms, range }
  }
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current
    if (!d) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ms = msOf(e.clientX - rect.left)
    if (d.kind === 'start') onChange([Math.max(0, Math.min(snap(ms, e.altKey), d.range[1] - MIN_MS)), d.range[1]])
    else if (d.kind === 'end') onChange([d.range[0], Math.min(duration, Math.max(snap(ms, e.altKey), d.range[0] + MIN_MS))])
    else {
      const len = d.range[1] - d.range[0]
      const start = Math.max(0, Math.min(duration - len, snap(d.range[0] + (ms - d.originMs), e.altKey)))
      onChange([start, start + len])
    }
  }
  const onPointerUp = (): void => { drag.current = null }

  const beatsIn = beats.filter((t) => t >= range[0] && t <= range[1]).length
  return (
    <div className="space-y-2" onKeyDown={(e) => { if (e.key === ' ') { e.preventDefault(); setPlaying((p) => !p) } }}>
      <div
        ref={wrapRef}
        data-testid="sound-waveform"
        className="relative cursor-ew-resize touch-none select-none overflow-hidden rounded-xl bg-black/30 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]"
        style={{ height: HEIGHT }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <canvas ref={canvasRef} style={{ width, height: HEIGHT }} className="block" aria-hidden />
        <div className="pointer-events-none absolute inset-y-0 rounded-lg bg-accent/[0.08] shadow-[inset_0_0_0_1.5px_rgb(var(--accent)/0.9)]"
          style={{ left: xOf(range[0]), width: Math.max(2, xOf(range[1]) - xOf(range[0])) }}>
          <span className="absolute inset-y-6 -left-[3px] w-[6px] rounded-full bg-accent shadow" />
          <span className="absolute inset-y-6 -right-[3px] w-[6px] rounded-full bg-accent shadow" />
        </div>
        {playhead !== null && playing && (
          <div className="pointer-events-none absolute inset-y-0 w-px bg-white" style={{ left: xOf(playhead) }} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-ink-muted">
        <Button size="sm" variant="secondary" iconOnly aria-label={playing ? 'Pause' : 'Play selection'}
          icon={playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />} onClick={() => setPlaying((p) => !p)} />
        <span className="font-mono tabular text-ink">{formatMs(range[0])} – {formatMs(range[1])}</span>
        <span>{formatMs(range[1] - range[0])} kept</span>
        {analysis.bpm ? <span>{Math.round(analysis.bpm)} BPM · {beatsIn} beats</span> : <span>No steady beat found</span>}
        <span className="ml-auto text-ink-subtle">Edges snap to beats · hold ⌥ to move freely</span>
      </div>
      <audio ref={audioRef} src={localFileUrl(path)} preload="auto" onEnded={() => setPlaying(false)} />
    </div>
  )
}
