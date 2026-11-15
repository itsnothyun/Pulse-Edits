import { Activity, AudioLines } from 'lucide-react'
import { parseSignalSummary } from '../../shared/job-output'
import type { JobOutput } from '../store/use-job-store'
import { cn, formatTimecode } from '../lib/utils'

const TYPE_TONES: Record<string, string> = {
  action_peak: 'bg-amber-400/80',
  crowd_peak: 'bg-orange-400/80',
  scenic_shot: 'bg-sky-400/70',
  beauty_shot: 'bg-emerald-400/70'
}

const CONTENT_LABELS: Record<string, string> = {
  sports: 'Sports',
  vlog: 'Travel / cinematic',
  talking: 'Talking'
}

/** Event lanes from the local highlight pass, read back from job metrics. */
export function HighlightSignals({ output }: { output: JobOutput }): React.JSX.Element | null {
  const signals = parseSignalSummary(output.metrics?.signal_summary)
  if (!signals) return null

  const durationMs = Math.max(
    output.source_video_duration_seconds * 1000,
    ...signals.events.map((event) => event.end_ms),
    1
  )
  const beats = signals.beat_source === 'audio'
    ? `${signals.tempo_bpm || '—'} BPM detected`
    : signals.beat_source === 'default'
      ? '120 BPM fallback grid'
      : 'No beat grid'

  return (
    <section className="glass mt-4 rounded-3xl p-4" aria-label="Highlight signals">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-ink-muted" />
          <h2 className="text-sm font-semibold text-ink">Highlight signals</h2>
          <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-ink-muted">
            {CONTENT_LABELS[signals.content_type] ?? signals.content_type}
          </span>
        </div>
        <span className="flex items-center gap-1.5 text-[11px] text-ink-subtle">
          <AudioLines className="h-3.5 w-3.5" />
          {beats} · {signals.event_count} moment{signals.event_count === 1 ? '' : 's'} found locally
        </span>
      </div>

      <div
        className="relative mt-3 h-8 overflow-hidden rounded-lg bg-white/[0.04]"
        role="img"
        aria-label={`${signals.event_count} highlight moments across the source`}
      >
        {signals.events.map((event, index) => {
          const left = Math.min(100, (event.start_ms / durationMs) * 100)
          const width = Math.max(0.4, Math.min(100 - left, ((event.end_ms - event.start_ms) / durationMs) * 100))
          return (
            <span
              key={`${event.start_ms}-${index}`}
              title={`${event.type}${event.subtype ? ` · ${event.subtype}` : ''} · ${formatTimecode(event.start_ms)}–${formatTimecode(event.end_ms)} · ${Math.round(event.confidence * 100)}% confidence`}
              className={cn('absolute inset-y-1 rounded-sm', TYPE_TONES[event.type] ?? 'bg-white/50')}
              style={{ left: `${left}%`, width: `${width}%` }}
            />
          )
        })}
      </div>

      {signals.events.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {signals.events.slice(0, 8).map((event, index) => (
            <li
              key={`${event.start_ms}-chip-${index}`}
              className="rounded-full border border-white/[0.06] px-2.5 py-1 text-[11px] text-ink-muted"
            >
              {formatTimecode(event.start_ms)} · {event.subtype || event.type} · {Math.round(event.confidence * 100)}%
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-ink-muted">No standout moments passed the confidence threshold, so the planner used the rest of the source.</p>
      )}
    </section>
  )
}
