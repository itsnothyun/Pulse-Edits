import { useRef } from 'react'
import { Music2 } from 'lucide-react'
import { beatTimes, type EditorCandidate } from '../../shared/clip-editor'

/** Beat markers on the same source-time lane mapping as camera markers and cuts. */
export function BeatChanges({ candidate, selected, select, disabled, viewStart, viewEnd, clock }: {
  candidate: EditorCandidate; selected: number | null; select: (t: number) => void
  disabled: boolean; viewStart: number; viewEnd: number; clock: (t: number) => string
}): React.JSX.Element {
  const root = useRef<HTMLElement>(null)
  const beats = beatTimes(candidate)
  if (!beats.length) return <></>
  return <section ref={root} className="editor-beat-changes" aria-label="Detected beats">
    <div className="editor-beat-track" aria-label="Beats in this clip">
      {beats.filter((t) => t >= viewStart && t <= viewEnd).map((t) => <button key={t}
        aria-label={`Beat at ${clock(t)}`} title={`Beat at ${clock(t)} · click to seek`}
        aria-pressed={selected === t} disabled={disabled} className={selected === t ? 'selected' : ''}
        style={{ left: `${(t - viewStart) / (viewEnd - viewStart) * 100}%` }}
        onClick={() => select(t)}><Music2 size={10} /></button>)}
    </div>
    {!!candidate.beat_scan?.bpm && <span className="editor-beat-bpm">{Math.round(candidate.beat_scan.bpm)} BPM · {beats.length} beats</span>}
  </section>
}
