import { useEffect, useId, useState } from 'react'
import { Sparkles, X } from 'lucide-react'
import {
  AI_RELIGHT_MAX_NOTE,
  AI_RELIGHT_PRESETS,
  AI_RELIGHT_UPLOAD_LONG_SIDE,
  DEFAULT_AI_RELIGHT_MODEL,
  isAiRelightPresetId,
  type AiRelightModel,
  type AiRelightPresetId
} from '../../../shared/photo-ai-relight'
import { getApi } from '../../lib/ipc'
import { cn } from '../../lib/utils'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { TextInput } from '../ui/Field'
import { Select } from '../ui/Select'

const STORAGE_KEY = 'bridgeclip.stills.aiRelight.v1'

interface Saved { preset: AiRelightPresetId; model: string; consent: boolean }

function load(): Saved {
  const fallback: Saved = { preset: 'soft-flash', model: DEFAULT_AI_RELIGHT_MODEL, consent: false }
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Saved> | null
    if (!raw || typeof raw !== 'object') return fallback
    return {
      preset: isAiRelightPresetId(raw.preset) ? raw.preset : fallback.preset,
      model: typeof raw.model === 'string' && raw.model.length <= 120 ? raw.model : fallback.model,
      consent: raw.consent === true
    }
  } catch {
    return fallback
  }
}

function save(value: Saved): void {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value)) } catch { /* storage unavailable */ }
}

export interface AiRelightPanelProps {
  hasImage: boolean
  busy: boolean
  /** An AI light is on the photo now. */
  active: boolean
  status: string | null
  onRun: (preset: AiRelightPresetId, model: string, note: string) => void
  onRemove: () => void
}

/** Spotlight tab block: relight the photo with an OpenRouter image model. */
export function AiRelightPanel({ hasImage, busy, active, status, onRun, onRemove }: AiRelightPanelProps): React.JSX.Element {
  const [saved, setSaved] = useState<Saved>(load)
  const [note, setNote] = useState('')
  const [models, setModels] = useState<AiRelightModel[] | null>(null)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const noteId = useId()
  const modelId = useId()

  const update = (patch: Partial<Saved>): void => {
    setSaved((current) => { const next = { ...current, ...patch }; save(next); return next })
  }

  useEffect(() => {
    let cancelled = false
    const api = getApi().photoAnalysis
    if (!api?.aiRelightModels) return
    api.aiRelightModels()
      .then((list) => { if (!cancelled) { setModels(list); setModelsError(null) } })
      .catch((error: unknown) => { if (!cancelled) setModelsError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Could not load models.') })
    return () => { cancelled = true }
  }, [])

  const modelListed = models?.some((m) => m.id === saved.model) ?? true
  const options = (models ?? []).map((m) => ({ value: m.id, label: m.name, detail: m.id === DEFAULT_AI_RELIGHT_MODEL ? 'Recommended' : undefined }))
  const canRun = hasImage && saved.consent && !busy && Boolean(models?.length) && modelListed

  return (
    <section className="glass-tile space-y-3 rounded-xl p-3" aria-labelledby={`${modelId}-title`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span id={`${modelId}-title`} className="eyebrow inline-flex items-center gap-1.5">
            <Sparkles className="h-3 w-3" />
            AI relight
          </span>
          <p className="mt-1 text-2xs leading-relaxed text-ink-subtle">
            An image model re-lights the scene; Stills keeps your photo&apos;s own detail and takes only the new light.
          </p>
        </div>
        <Badge tone={active ? 'accent' : 'neutral'}>{active ? 'On' : 'OpenRouter'}</Badge>
      </div>

      <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Lighting look">
        {AI_RELIGHT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            aria-pressed={saved.preset === preset.id}
            onClick={() => update({ preset: preset.id })}
            className={cn(
              'glass-chip flex min-w-0 flex-col items-start rounded-lg px-2.5 py-1.5 text-left transition-colors',
              saved.preset === preset.id ? 'text-ink ring-1 ring-[rgb(var(--accent)/0.7)]' : 'text-ink-muted hover:text-ink'
            )}
          >
            <span className="w-full truncate text-xs font-medium">{preset.label}</span>
            <span className="w-full truncate text-2xs text-ink-subtle">{preset.hint}</span>
          </button>
        ))}
      </div>

      <div className="space-y-1">
        <label htmlFor={modelId} className="text-2xs font-medium text-ink-muted">Model</label>
        <Select
          id={modelId}
          size="sm"
          searchable
          value={modelListed ? saved.model : ''}
          options={options}
          placeholder={models ? 'Choose a model' : modelsError ? 'Models unavailable' : 'Loading models…'}
          emptyText={modelsError ?? 'No image editing models listed'}
          disabled={!models?.length}
          onChange={(model) => update({ model })}
        />
        {modelsError && <p className="text-2xs text-ink-muted">{modelsError}</p>}
      </div>

      <div className="space-y-1">
        <label htmlFor={noteId} className="text-2xs font-medium text-ink-muted">Direction (optional)</label>
        <TextInput
          id={noteId}
          inputSize="sm"
          maxLength={AI_RELIGHT_MAX_NOTE}
          placeholder="e.g. light from the left, warmer"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>

      <div className="glass-well flex items-start gap-2 rounded-lg p-2.5">
        <Checkbox
          className="mt-px"
          checked={saved.consent}
          onChange={(consent) => update({ consent })}
          label="Send this photo to OpenRouter and the model's provider. Each relight is billed to my OpenRouter key."
        />
        <button type="button" tabIndex={-1} aria-hidden="true" onClick={() => update({ consent: !saved.consent })} className="text-left text-2xs leading-snug text-ink-muted">
          Sends a copy of this photo (up to {AI_RELIGHT_UPLOAD_LONG_SIDE}px) to OpenRouter and the model&apos;s provider. Each relight is billed to your OpenRouter key.
        </button>
      </div>

      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          className="min-w-0 flex-1"
          loading={busy}
          disabled={!canRun}
          icon={<Sparkles className="h-3.5 w-3.5" />}
          onClick={() => onRun(saved.preset, saved.model, note)}
        >
          {busy ? 'Relighting…' : active ? 'Relight again' : 'Relight with AI'}
        </Button>
        {active && (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Remove AI light"
            tooltip="Remove AI light"
            disabled={busy}
            onClick={onRemove}
            icon={<X className="h-3.5 w-3.5" />}
          />
        )}
      </div>
      {status && <p className="text-2xs leading-relaxed text-ink-muted" role="status">{status}</p>}
      {active && !status && (
        <p className="text-2xs leading-relaxed text-ink-subtle">Blend it with Flash intensity below.</p>
      )}
    </section>
  )
}
