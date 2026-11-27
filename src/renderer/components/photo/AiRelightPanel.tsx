import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Cpu, Download, Sparkles, Trash2, X } from 'lucide-react'
import {
  AI_RELIGHT_MAX_NOTE,
  AI_RELIGHT_PRESETS,
  AI_RELIGHT_UPLOAD_LONG_SIDE,
  DEFAULT_AI_RELIGHT_MODEL,
  LOCAL_IC_LIGHT_MODEL_ID,
  isAiRelightPresetId,
  isLocalAiRelightModel,
  type AiRelightModel,
  type AiRelightPresetId,
  type LocalRelightStage,
  type LocalRelightStatus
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

function formatGiB(bytes: number): string {
  return `${(bytes / (1024 ** 3)).toFixed(2)} GB`
}

function stageLabel(stage: LocalRelightStage): string {
  switch (stage) {
    case 'creating_venv':
      return 'Creating Python runtime…'
    case 'installing_deps':
      return 'Installing PyTorch & diffusers…'
    case 'downloading_weights':
      return 'Downloading pinned IC-Light weights…'
    case 'verifying':
      return 'Verifying SHA-256 digests…'
    case 'removing':
      return 'Removing local IC-Light files…'
    default:
      return 'Preparing IC-Light…'
  }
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

/** Spotlight tab block: relight the photo with OpenRouter or opt-in on-device IC-Light. */
export function AiRelightPanel({ hasImage, busy, active, status, onRun, onRemove }: AiRelightPanelProps): React.JSX.Element {
  const [saved, setSaved] = useState<Saved>(load)
  const [note, setNote] = useState('')
  const [models, setModels] = useState<AiRelightModel[] | null>(null)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [localStatus, setLocalStatus] = useState<LocalRelightStatus | null>(null)
  const [removingLocal, setRemovingLocal] = useState(false)
  const prevInstalledRef = useRef<boolean | null>(null)
  const noteId = useId()
  const modelId = useId()

  const update = (patch: Partial<Saved>): void => {
    setSaved((current) => { const next = { ...current, ...patch }; save(next); return next })
  }

  const refreshModels = useCallback((force = false): void => {
    const api = getApi().photoAnalysis
    if (!api?.aiRelightModels) return
    api.aiRelightModels(force)
      .then((list) => { setModels(list); setModelsError(null) })
      .catch((error: unknown) => {
        setModelsError(
          error instanceof Error
            ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
            : 'Could not load models.'
        )
      })
  }, [])

  useEffect(() => {
    let cancelled = false
    const api = getApi().photoAnalysis
    if (api?.aiRelightModels) {
      api.aiRelightModels()
        .then((list) => { if (!cancelled) { setModels(list); setModelsError(null) } })
        .catch((error: unknown) => {
          if (!cancelled) {
            setModelsError(
              error instanceof Error
                ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
                : 'Could not load models.'
            )
          }
        })
    }
    if (api?.getLocalRelightStatus) {
      api.getLocalRelightStatus()
        .then((st) => {
          if (!cancelled) {
            prevInstalledRef.current = st.installed
            setLocalStatus(st)
          }
        })
        .catch(() => { /* optional local status */ })
    }
    const unsub = api?.onLocalRelightStatus?.((next) => {
      if (cancelled) return
      setLocalStatus(next)
      if (prevInstalledRef.current !== null && prevInstalledRef.current !== next.installed) {
        refreshModels(false)
        if (!next.installed) {
          setSaved((cur) => {
            if (cur.model !== LOCAL_IC_LIGHT_MODEL_ID) return cur
            const updated = { ...cur, model: DEFAULT_AI_RELIGHT_MODEL }
            save(updated)
            return updated
          })
        }
      }
      prevInstalledRef.current = next.installed
    })
    return () => {
      cancelled = true
      unsub?.()
    }
  }, [refreshModels])

  const handleInstallLocal = (): void => {
    const api = getApi().photoAnalysis
    if (!api?.installLocalRelight) return
    void api.installLocalRelight().then((st) => {
      setLocalStatus(st)
      if (st.installed) refreshModels(false)
    }).catch(() => { /* surfaced via status */ })
  }

  const handleCancelInstall = (): void => {
    const api = getApi().photoAnalysis
    if (!api?.cancelLocalRelightInstall) return
    void api.cancelLocalRelightInstall().then((st) => setLocalStatus(st)).catch(() => {})
  }

  const handleRemoveLocal = (): void => {
    const api = getApi().photoAnalysis
    if (!api?.removeLocalRelight) return
    setRemovingLocal(true)
    void api.removeLocalRelight()
      .then((st) => {
        setLocalStatus(st)
        refreshModels(false)
        setSaved((cur) => {
          if (cur.model !== LOCAL_IC_LIGHT_MODEL_ID) return cur
          const updated = { ...cur, model: DEFAULT_AI_RELIGHT_MODEL }
          save(updated)
          return updated
        })
      })
      .finally(() => setRemovingLocal(false))
  }

  const isLocalSelected = isLocalAiRelightModel(saved.model)
  const modelListed = models?.some((m) => m.id === saved.model) ?? true
  const options = (models ?? []).map((m) => ({
    value: m.id,
    label: m.name,
    detail: m.id === LOCAL_IC_LIGHT_MODEL_ID ? 'On-device' : m.id === DEFAULT_AI_RELIGHT_MODEL ? 'Recommended' : undefined
  }))
  const canRun = hasImage && (isLocalSelected || saved.consent) && !busy && Boolean(models?.length) && modelListed

  const pct = localStatus ? Math.round(localStatus.progress * 100) : 0
  const weightsLabel = localStatus ? formatGiB(localStatus.totalSizeBytes) : '3.59 GB'
  const venvLabel = localStatus ? `${(localStatus.venvEstimatedBytes / (1024 ** 3)).toFixed(1)} GB` : '1.1 GB'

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
        <Badge tone={active ? 'accent' : 'neutral'}>{active ? 'On' : isLocalSelected ? 'On-device' : 'OpenRouter'}</Badge>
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

      {isLocalSelected ? (
        <div className="glass-well flex items-center gap-2 rounded-lg p-2.5 text-2xs leading-snug text-ink-muted">
          <Cpu className="h-3.5 w-3.5 shrink-0 text-ink-subtle" />
          <span>Runs locally on this device with IC-Light. No photo leaves your computer and no API key is used.</span>
        </div>
      ) : (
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
      )}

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

      {localStatus && (
        <div className="glass-tile space-y-2 rounded-lg p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="eyebrow inline-flex min-w-0 items-center gap-1.5 truncate">
              <Cpu className="h-3 w-3 shrink-0" />
              On-device relighting (IC-Light)
            </span>
            {localStatus.installing ? (
              <Badge tone="accent">{pct}%</Badge>
            ) : localStatus.installed ? (
              <Badge tone="success">{localStatus.device ? `Ready · ${localStatus.device.toUpperCase()}` : 'Ready'}</Badge>
            ) : (
              <Badge tone="neutral">{weightsLabel}</Badge>
            )}
          </div>

          {localStatus.installing ? (
            <div className="space-y-2">
              <p className="text-2xs leading-snug text-ink-muted">{stageLabel(localStatus.stage)}</p>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${Math.max(4, pct)}%` }} />
              </div>
              <div className="flex justify-end">
                <Button size="sm" variant="ghost" onClick={handleCancelInstall}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : localStatus.installed ? (
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 text-2xs leading-snug text-ink-subtle">
                Select IC-Light in the Model picker above.
              </p>
              <Button
                size="sm"
                variant="ghost"
                loading={removingLocal}
                disabled={busy}
                icon={<Trash2 className="h-3 w-3" />}
                onClick={handleRemoveLocal}
              >
                Remove local model
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-2xs leading-relaxed text-ink-subtle">
                Downloads {weightsLabel} of SHA-256 verified weights (+ ~{venvLabel} local Python runtime) into app data. Weights derive from Stable Diffusion 1.5 under{' '}
                <span className="text-ink-muted">{localStatus.licenseName}</span> (use-based restrictions separate from BridgeClip&apos;s MIT license).
              </p>
              {localStatus.error && (
                <p className="text-2xs leading-snug text-danger" role="alert">{localStatus.error}</p>
              )}
              <Button
                size="sm"
                variant="secondary"
                className="w-full"
                disabled={busy}
                icon={<Download className="h-3.5 w-3.5" />}
                onClick={handleInstallLocal}
              >
                Download IC-Light
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
