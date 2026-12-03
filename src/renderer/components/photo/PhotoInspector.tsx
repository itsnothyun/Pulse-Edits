import { useEffect, useId, useRef, useState } from 'react'
import {
  BookmarkPlus,
  Crosshair,
  Eraser,
  FileUp,
  KeyRound,
  Paintbrush,
  RotateCcw,
  Server,
  Sparkles,
  Sun,
  Trash2,
  Wand2,
  Zap
} from 'lucide-react'
import type { PhotoRelightKeyStatus } from '../../../shared/photo-editor'
import { cn } from '../../lib/utils'
import { getApi } from '../../lib/ipc'
import { PHOTO_PRESETS, type PhotoPresetDefinition } from '../../lib/photo/presets'
import type { PhotoPresetCategory } from '../../lib/photo/types'
import { usePhotoEditorStore } from '../../store/use-photo-editor-store'
import { usePhotoAnalysisStore } from '../../store/use-photo-analysis-store'
import { Button } from '../ui/Button'
import { Segmented } from '../ui/Segmented'
import { Switch } from '../ui/Switch'
import { Badge } from '../ui/Badge'
import { Callout } from '../ui/Callout'
import { TextInput } from '../ui/Field'
import { PhotoSlider } from './PhotoSlider'
import { AiRelightPanel, type AiRelightPanelProps } from './AiRelightPanel'

export type PhotoInspectorTab = 'presets' | 'flash' | 'clean' | 'adjust' | 'text'

interface PhotoInspectorProps {
  tab: PhotoInspectorTab
  onTabChange: (tab: PhotoInspectorTab) => void
  hasImage: boolean
  thumbnails: Record<string, string>
  analyzingFlash: boolean
  relightStatus: string | null
  /** AI relight block in the Spotlight tab (OpenRouter). */
  aiRelight?: AiRelightPanelProps
  pickingFocus: boolean
  onTogglePickFocus: () => void
  onResetFocus: () => void
  onResetFlashDirection: () => void
  onRunFlashAnalysis: () => void
  onClearMask: () => void
  onImportCube: () => void
  /** The text tool's controls, shown in the Text tab. */
  textPanel?: React.ReactNode
}

function describeFlashDirection(lightX: number, lightY: number): string {
  const horiz = lightX < -0.22 ? 'Left' : lightX > 0.22 ? 'Right' : ''
  const vert = lightY > 0.35 ? 'High' : lightY < -0.2 ? 'Low' : ''
  if (!horiz && !vert) return 'Frontal'
  if (horiz && vert) return `${vert}-${horiz}`
  return horiz ? `Side ${horiz}` : `${vert} frontal`
}

export function PhotoInspector({
  tab,
  onTabChange,
  hasImage,
  thumbnails,
  analyzingFlash,
  relightStatus,
  aiRelight,
  pickingFocus,
  onTogglePickFocus,
  onResetFocus,
  onResetFlashDirection,
  onRunFlashAnalysis,
  onClearMask,
  onImportCube,
  textPanel
}: PhotoInspectorProps): React.JSX.Element {
  const bodyRef = useRef<HTMLDivElement>(null)
  const tabIdPrefix = useId()
  const [presetCategory, setPresetCategory] = useState<PhotoPresetCategory>('flash')
  const [savingPreset, setSavingPreset] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [showProviderPanel, setShowProviderPanel] = useState(false)
  const [keyStatus, setKeyStatus] = useState<PhotoRelightKeyStatus>({ hasApiKey: false, source: 'none' })
  const [draftApiKey, setDraftApiKey] = useState('')
  const [keyMessage, setKeyMessage] = useState<string | null>(null)
  const [savingKey, setSavingKey] = useState(false)

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [tab])

  useEffect(() => {
    if (!showProviderPanel) return
    const api = getApi()
    if (!api?.photo?.relightKeyStatus) return
    let active = true
    void api.photo
      .relightKeyStatus()
      .then((status) => {
        if (active) setKeyStatus(status)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [showProviderPanel])

  const handleSaveRelightKey = async (value: string): Promise<void> => {
    const api = getApi()
    if (!api?.photo?.setRelightApiKey) {
      setKeyMessage('Secure key storage requires the Pulse Edit desktop app.')
      return
    }
    setSavingKey(true)
    setKeyMessage(null)
    try {
      const res = await api.photo.setRelightApiKey(value)
      if (res.ok && res.status) {
        setKeyStatus(res.status)
        setDraftApiKey('')
        setKeyMessage(value.trim() ? 'API key saved in OS keychain (main process only).' : 'Saved API key cleared.')
      } else {
        setKeyMessage(res.error ?? 'Could not update API key.')
      }
    } catch {
      setKeyMessage('Could not update API key.')
    } finally {
      setSavingKey(false)
    }
  }

  const editState = usePhotoEditorStore((s) => s.editState)
  const activePresetId = usePhotoEditorStore((s) => s.activePresetId)
  const maskBrush = usePhotoEditorStore((s) => s.maskBrush)
  const customPresets = usePhotoEditorStore((s) => s.customPresets)
  const relightConfig = usePhotoEditorStore((s) => s.relightConfig)

  const updateFlash = usePhotoEditorStore((s) => s.updateFlash)
  const updateSkin = usePhotoEditorStore((s) => s.updateSkin)
  const updateAdjustments = usePhotoEditorStore((s) => s.updateAdjustments)
  const updateLut = usePhotoEditorStore((s) => s.updateLut)
  const updateMaskBrush = usePhotoEditorStore((s) => s.updateMaskBrush)
  const pushHistorySnapshot = usePhotoEditorStore((s) => s.pushHistorySnapshot)
  const applyPreset = usePhotoEditorStore((s) => s.applyPreset)
  const applyCustomPreset = usePhotoEditorStore((s) => s.applyCustomPreset)
  const saveCustomPreset = usePhotoEditorStore((s) => s.saveCustomPreset)
  const deleteCustomPreset = usePhotoEditorStore((s) => s.deleteCustomPreset)
  const resetSection = usePhotoEditorStore((s) => s.resetSection)
  const autoAdjust = usePhotoAnalysisStore((s) => s.analysis?.autoAdjust ?? null)
  const [autoNote, setAutoNote] = useState<string | null>(null)
  // "Original" means the unedited photo: clear every section, keep the flash anchor (undoable).
  const resetAll = usePhotoEditorStore((s) => s.resetAll)
  const setRelightConfig = usePhotoEditorStore((s) => s.setRelightConfig)

  const beginDrag = (): void => {
    pushHistorySnapshot()
  }

  const visiblePresets: readonly PhotoPresetDefinition[] =
    presetCategory === 'custom'
      ? []
      : PHOTO_PRESETS.filter((p) => p.category === presetCategory)

  const handleSaveCustom = (): void => {
    if (!presetName.trim()) return
    saveCustomPreset(presetName)
    setPresetName('')
    setSavingPreset(false)
    setPresetCategory('custom')
  }

  return (
    <aside className="photo-editor-inspector flex h-full min-h-0 flex-col" aria-label="Photo editor controls">
      <div className="photo-inspector-tabs shrink-0">
        <Segmented<PhotoInspectorTab>
          role="tablist"
          idPrefix={tabIdPrefix}
          label="Inspector sections"
          size="sm"
          value={tab}
          onChange={onTabChange}
          className="photo-inspector-segmented w-full"
          options={[
            { value: 'presets', label: 'Presets' },
            { value: 'flash', label: 'Spotlight' },
            { value: 'clean', label: 'Clean' },
            { value: 'adjust', label: 'Adjust' },
            { value: 'text', label: 'Text' }
          ]}
        />
      </div>

      <div
        ref={bodyRef}
        id={`${tabIdPrefix}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabIdPrefix}-tab-${tab}`}
        className="photo-inspector-body min-h-0 flex-1 space-y-3 overflow-y-auto"
      >
        {/* ─── TAB 1: PRESETS & 3D LUTS ─────────────────────────────────── */}
        {tab === 'presets' && (
          <>
            <section className="glass-tile space-y-3 rounded-xl p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="eyebrow">Presets</span>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  aria-label="Reset filter"
                  tooltip="Reset preset strength"
                  disabled={!hasImage}
                  onClick={() => resetSection('lut')}
                  icon={<RotateCcw className="h-3.5 w-3.5" />}
                />
              </div>

              <Segmented<PhotoPresetCategory>
                label="Preset category"
                size="sm"
                value={presetCategory}
                onChange={setPresetCategory}
                className="photo-inspector-segmented w-full"
                options={[
                  { value: 'flash', label: 'Spotlight' },
                  { value: 'editorial', label: 'Editorial' },
                  { value: 'looks', label: 'Looks' },
                  { value: 'custom', label: `Saved${customPresets.length ? ` (${customPresets.length})` : ''}` }
                ]}
              />

              {editState.lut.customCubeName && (
                <div className="glass-well flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink">{editState.lut.customCubeName}</p>
                    <p className="text-2xs text-ink-subtle">Imported .cube LUT</p>
                  </div>
                  <Badge tone="accent">Active</Badge>
                </div>
              )}

              <PhotoSlider
                label="Strength"
                value={editState.lut.intensity}
                min={0}
                max={100}
                defaultValue={75}
                unit="%"
                disabled={!hasImage || editState.lut.presetId === 'none'}
                onChangeStart={beginDrag}
                onChange={(intensity) => updateLut({ intensity })}
              />
            </section>

            {presetCategory !== 'custom' ? (
              <div className="photo-preset-grid">
                <button
                  type="button"
                  disabled={!hasImage}
                  onClick={() => resetAll(true)}
                  className={cn(
                    'glass-tile glass-tile-hover group flex min-w-0 flex-col overflow-hidden rounded-xl p-1.5 text-left',
                    activePresetId === 'none' && 'glass-selected'
                  )}
                >
                  <div className="flex aspect-[4/3] w-full items-center justify-center rounded-lg bg-black/40 text-2xs text-ink-subtle">
                    Original
                  </div>
                  <div className="mt-1.5 min-w-0 px-1">
                    <p className="truncate text-xs font-medium text-ink">Original</p>
                    <p className="truncate text-2xs text-ink-subtle">Unedited photo</p>
                  </div>
                </button>

                {visiblePresets.map((preset) => {
                  const selected = activePresetId === preset.id
                  const thumb = thumbnails[preset.id]
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={!hasImage}
                      onClick={() => applyPreset(preset)}
                      title={preset.description}
                      className={cn(
                        'glass-tile glass-tile-hover group flex min-w-0 flex-col overflow-hidden rounded-xl p-1.5 text-left',
                        selected && 'glass-selected'
                      )}
                    >
                      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-black/50">
                        {thumb ? (
                          <img
                            src={thumb}
                            alt=""
                            draggable={false}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-2xs text-ink-faint">
                            {preset.category === 'flash' ? <Zap className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
                          </div>
                        )}
                      </div>
                      <div className="mt-1.5 min-w-0 px-1">
                        <p className="truncate text-xs font-medium text-ink">{preset.name}</p>
                        <p className="truncate text-2xs text-ink-subtle">{preset.subtitle}</p>
                      </div>
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="space-y-2">
                {customPresets.length === 0 ? (
                  <div className="glass-tile rounded-xl p-4 text-center">
                    <p className="text-xs font-medium text-ink">No saved looks yet</p>
                    <p className="mt-1 text-2xs leading-relaxed text-ink-subtle">
                      Dial in Spotlight, skin, and color settings, then save them here to reuse on other photos.
                    </p>
                  </div>
                ) : (
                  customPresets.map((preset) => (
                    <div
                      key={preset.id}
                      className={cn(
                        'glass-tile glass-tile-hover flex items-center justify-between gap-2 rounded-xl px-3 py-2',
                        activePresetId === preset.id && 'glass-selected'
                      )}
                    >
                      <button
                        type="button"
                        disabled={!hasImage}
                        onClick={() => applyCustomPreset(preset)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-xs font-medium text-ink">{preset.name}</p>
                        <p className="truncate text-2xs text-ink-subtle">
                          {preset.state.flash.enabled ? `Spotlight ${preset.state.flash.intensity}% · ` : ''}
                          Look {preset.state.lut.presetId}
                        </p>
                      </button>
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        aria-label={`Delete ${preset.name}`}
                        onClick={() => deleteCustomPreset(preset.id)}
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                      />
                    </div>
                  ))
                )}
              </div>
            )}

            {/* Import .cube & Save Custom Look */}
            <section className="glass-tile space-y-2.5 rounded-xl p-3">
              <span className="eyebrow">Custom looks</span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  className="min-w-0 flex-1"
                  disabled={!hasImage}
                  icon={<FileUp className="h-3.5 w-3.5" />}
                  onClick={onImportCube}
                >
                  Import .cube
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!hasImage}
                  icon={<BookmarkPlus className="h-3.5 w-3.5" />}
                  onClick={() => setSavingPreset((v) => !v)}
                >
                  Save look
                </Button>
              </div>
              {savingPreset && (
                <div className="flex items-center gap-1.5 border-t border-white/[0.08] pt-2.5">
                  <TextInput
                    inputSize="sm"
                    placeholder="Look name…"
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveCustom()
                    }}
                  />
                  <Button size="sm" variant="primary" disabled={!presetName.trim()} onClick={handleSaveCustom}>
                    Save
                  </Button>
                </div>
              )}
            </section>
          </>
        )}

        {/* ─── TAB 2: SPOTLIGHT & MASK BRUSH ────────────────────────────── */}
        {tab === 'flash' && (
          <>
            <section className="glass-tile space-y-3 rounded-xl p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="eyebrow">Spotlight</span>
                  <p className="mt-1 text-2xs leading-relaxed text-ink-subtle">
                    Subject-separated front light with natural 3D contour relief.
                  </p>
                </div>
                <Switch
                  checked={editState.flash.enabled}
                  disabled={!hasImage}
                  label="Enable Spotlight"
                  onChange={(enabled) => updateFlash({ enabled }, true)}
                />
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  className="min-w-0 flex-1"
                  loading={analyzingFlash}
                  disabled={!hasImage}
                  icon={<Zap className="h-3.5 w-3.5" />}
                  onClick={onRunFlashAnalysis}
                >
                  {analyzingFlash ? 'Analyzing subject…' : editState.flash.enabled ? 'Re-run Spotlight' : 'Run Spotlight'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  aria-label="Reset Spotlight"
                  tooltip="Reset Spotlight settings"
                  disabled={!hasImage}
                  onClick={() => resetSection('flash')}
                  icon={<RotateCcw className="h-3.5 w-3.5" />}
                />
              </div>
              {relightStatus && (
                <p className="text-2xs leading-relaxed text-ink-muted">{relightStatus}</p>
              )}
            </section>

            {aiRelight && <AiRelightPanel {...aiRelight} />}

            <section className="glass-tile space-y-3 rounded-xl p-3">
              <span className="eyebrow">Light</span>
              <PhotoSlider
                label="Flash intensity"
                hint="60–80% keeps natural shadow depth (70% default)"
                value={editState.flash.intensity}
                min={0}
                max={100}
                defaultValue={70}
                unit="%"
                sweetSpot={[60, 80]}
                disabled={!hasImage || !editState.flash.enabled}
                onChangeStart={beginDrag}
                onChange={(intensity) => updateFlash({ intensity })}
              />
              <PhotoSlider
                label="3D contour"
                hint="Adds subtle front-light depth across face and shoulders"
                value={editState.flash.contourDepth}
                min={0}
                max={100}
                defaultValue={55}
                unit="%"
                disabled={!hasImage || !editState.flash.enabled}
                onChangeStart={beginDrag}
                onChange={(contourDepth) => updateFlash({ contourDepth })}
              />
              <PhotoSlider
                label="Background depth"
                hint="Keeps dim night and indoor backgrounds moody"
                value={editState.flash.ambientRetention}
                min={0}
                max={100}
                defaultValue={78}
                unit="%"
                disabled={!hasImage || !editState.flash.enabled}
                onChangeStart={beginDrag}
                onChange={(ambientRetention) => updateFlash({ ambientRetention })}
              />
              <PhotoSlider
                label="Edge blend"
                hint="Softens subject edges to prevent cutout halos"
                value={editState.flash.edgeHarmonize}
                min={0}
                max={100}
                defaultValue={65}
                unit="%"
                disabled={!hasImage || !editState.flash.enabled}
                onChangeStart={beginDrag}
                onChange={(edgeHarmonize) => updateFlash({ edgeHarmonize })}
              />
              <PhotoSlider
                label="Flash warmth"
                hint="Cool light (-50) to warm bounce (+50)"
                value={editState.flash.warmth}
                min={-50}
                max={50}
                defaultValue={0}
                disabled={!hasImage || !editState.flash.enabled}
                onChangeStart={beginDrag}
                onChange={(warmth) => updateFlash({ warmth })}
              />
              <PhotoSlider
                label="Beam spread"
                value={Math.round(editState.flash.focusRadius * 100)}
                min={18}
                max={90}
                defaultValue={48}
                unit="%"
                disabled={!hasImage || !editState.flash.enabled}
                onChangeStart={beginDrag}
                onChange={(val) => updateFlash({ focusRadius: val / 100 })}
              />
              <PhotoSlider
                label="Eye catchlights"
                hint="Subtle glint inside detected eyes aligned to the active light angle"
                value={editState.flash.catchlights}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                disabled={!hasImage || !editState.flash.enabled}
                onChangeStart={beginDrag}
                onChange={(catchlights) => updateFlash({ catchlights })}
              />
            </section>

            {/* Light Angle & Focus Point */}
            <section className="glass-tile space-y-3 rounded-xl p-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="eyebrow inline-flex items-center gap-1">
                    <Sun className="h-3 w-3" />
                    Light angle
                  </span>
                  <span className="truncate font-mono text-2xs tabular text-ink-subtle" data-testid="flash-direction-readout">
                    {describeFlashDirection(editState.flash.lightX, editState.flash.lightY)} ({editState.flash.lightX >= 0 ? '+' : ''}
                    {Math.round(editState.flash.lightX * 100)}, {editState.flash.lightY >= 0 ? '+' : ''}
                    {Math.round(editState.flash.lightY * 100)})
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-2xs leading-relaxed text-ink-subtle">
                    Drag the light handle on the canvas to steer face shading.
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!hasImage || !editState.flash.enabled}
                    onClick={onResetFlashDirection}
                  >
                    Center
                  </Button>
                </div>
              </div>

              <div className="space-y-2 border-t border-white/[0.08] pt-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="eyebrow">Focus point</span>
                  <span className="font-mono text-2xs tabular text-ink-subtle">
                    {Math.round(editState.flash.focusX * 100)}%, {Math.round(editState.flash.focusY * 100)}%
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant={pickingFocus ? 'primary' : 'secondary'}
                    className="min-w-0 flex-1"
                    disabled={!hasImage}
                    icon={<Crosshair className="h-3.5 w-3.5" />}
                    onClick={onTogglePickFocus}
                  >
                    {pickingFocus ? 'Click subject…' : 'Set focus point'}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={!hasImage} onClick={onResetFocus}>
                    Auto
                  </Button>
                </div>
              </div>
            </section>

            {/* Selective Mask Brush / Eraser */}
            <section className="glass-tile space-y-3 rounded-xl p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="eyebrow">Mask brush</span>
                  <p className="mt-1 text-2xs leading-relaxed text-ink-subtle">
                    Erase light from clothes or restore the subject.
                  </p>
                </div>
                <Switch
                  checked={maskBrush.active}
                  disabled={!hasImage}
                  label="Toggle mask brush"
                  onChange={(active) => updateMaskBrush({ active })}
                />
              </div>

              <div className="flex items-center gap-2">
                <Segmented<'erase' | 'restore'>
                  label="Mask brush mode"
                  size="sm"
                  value={maskBrush.mode}
                  onChange={(mode) => updateMaskBrush({ mode, active: true })}
                  className="photo-inspector-segmented-2 min-w-0 flex-1"
                  options={[
                    {
                      value: 'erase',
                      label: (
                        <span className="inline-flex items-center gap-1">
                          <Eraser className="h-3 w-3 shrink-0" />
                          Erase
                        </span>
                      )
                    },
                    {
                      value: 'restore',
                      label: (
                        <span className="inline-flex items-center gap-1">
                          <Paintbrush className="h-3 w-3 shrink-0" />
                          Restore
                        </span>
                      )
                    }
                  ]}
                />
                <Button size="sm" variant="ghost" disabled={!hasImage} onClick={onClearMask}>
                  Clear
                </Button>
              </div>

              <PhotoSlider
                label="Brush size"
                value={maskBrush.size}
                min={2}
                max={24}
                defaultValue={8}
                unit="%"
                disabled={!hasImage}
                onChange={(size) => updateMaskBrush({ size })}
              />
              <PhotoSlider
                label="Feather softness"
                value={maskBrush.softness}
                min={0}
                max={100}
                defaultValue={65}
                unit="%"
                disabled={!hasImage}
                onChange={(softness) => updateMaskBrush({ softness })}
              />

              <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] pt-2.5 text-xs">
                <span className="truncate text-ink-muted">Show subject mask overlay</span>
                <Switch
                  checked={maskBrush.showOverlay}
                  disabled={!hasImage}
                  label="Show mask overlay"
                  onChange={(showOverlay) => updateMaskBrush({ showOverlay })}
                />
              </div>
            </section>

            {/* Pluggable Relighting Provider */}
            <section className="glass-tile rounded-xl p-3">
              <button
                type="button"
                onClick={() => setShowProviderPanel((v) => !v)}
                className="flex w-full items-center justify-between gap-2 text-left"
              >
                <span className="eyebrow inline-flex items-center gap-1.5">
                  <Server className="h-3 w-3" />
                  Relighting engine
                </span>
                <Badge tone={relightConfig.mode === 'external-api' ? 'accent' : 'neutral'}>
                  {relightConfig.mode === 'external-api' ? relightConfig.model.toUpperCase() : 'Local GPU'}
                </Badge>
              </button>

              {showProviderPanel && (
                <div className="mt-3 space-y-2.5 border-t border-white/[0.08] pt-3">
                  <Segmented<'local-gpu' | 'external-api'>
                    label="Relighting engine mode"
                    size="sm"
                    value={relightConfig.mode}
                    onChange={(mode) => setRelightConfig({ mode })}
                    className="photo-inspector-segmented-2 w-full"
                    options={[
                      { value: 'local-gpu', label: 'Local GPU' },
                      { value: 'external-api', label: 'Neural API' }
                    ]}
                  />
                  {relightConfig.mode === 'external-api' ? (
                    <>
                      <Callout tone="warning" title={<span className="text-xs">External upload notice</span>} className="p-2.5">
                        <p className="text-2xs leading-relaxed text-ink-muted">
                          Running Neural API uploads a downscaled copy of your current photo to the configured endpoint URL. Keep{' '}
                          <span className="text-ink">Local GPU</span> active for 100% offline editing.
                        </p>
                        <label className="mt-2 flex cursor-pointer items-start gap-2 text-2xs leading-snug text-ink">
                          <input
                            type="checkbox"
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-white/25 bg-black/40 accent-[rgb(var(--accent))]"
                            checked={relightConfig.uploadConsent}
                            onChange={(e) => setRelightConfig({ uploadConsent: e.target.checked })}
                          />
                          <span>I understand my photo will be uploaded to this endpoint</span>
                        </label>
                      </Callout>
                      <Segmented<'ic-light' | 'custom' | 'cft'>
                        label="Neural relighting model"
                        size="sm"
                        value={relightConfig.model}
                        onChange={(model) => setRelightConfig({ model })}
                        className="photo-inspector-segmented-3 w-full"
                        options={[
                          { value: 'ic-light', label: 'IC-Light' },
                          { value: 'custom', label: 'Custom' },
                          { value: 'cft', label: 'CFT' }
                        ]}
                      />
                      <TextInput
                        inputSize="sm"
                        mono
                        aria-label="Neural relighting endpoint URL"
                        placeholder="http://127.0.0.1:8189/relight"
                        value={relightConfig.endpointUrl}
                        onChange={(e) => setRelightConfig({ endpointUrl: e.target.value })}
                      />
                      <div className="glass-well space-y-1.5 rounded-lg p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex min-w-0 items-center gap-1 truncate text-2xs font-medium text-ink-muted">
                            <KeyRound className="h-3 w-3 shrink-0" />
                            Bearer token (main keychain)
                          </span>
                          <Badge tone={keyStatus.hasApiKey ? 'success' : 'neutral'}>
                            {keyStatus.source === 'saved'
                              ? 'Saved'
                              : keyStatus.source === 'env'
                                ? 'Env'
                                : 'None'}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <TextInput
                            inputSize="sm"
                            type="password"
                            aria-label="Set relighting API token"
                            placeholder={keyStatus.hasApiKey ? 'Replace saved token…' : 'Optional API token'}
                            value={draftApiKey}
                            onChange={(e) => setDraftApiKey(e.target.value)}
                          />
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={savingKey || !draftApiKey.trim()}
                            onClick={() => void handleSaveRelightKey(draftApiKey)}
                          >
                            Save
                          </Button>
                          {keyStatus.source === 'saved' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={savingKey}
                              onClick={() => void handleSaveRelightKey('')}
                            >
                              Clear
                            </Button>
                          )}
                        </div>
                        {keyMessage && <p className="text-2xs text-ink-muted">{keyMessage}</p>}
                      </div>
                      <p className="text-2xs leading-relaxed text-ink-subtle">
                        Calls your HTTPS or local worker via the main process with redirects disabled, or stay on Local GPU for offline editing.
                      </p>
                    </>
                  ) : (
                    <p className="text-2xs leading-relaxed text-ink-subtle">
                      Runs locally on your GPU at 60 fps with no downloads or uploads.
                    </p>
                  )}
                </div>
              )}
            </section>
          </>
        )}

        {/* ─── TAB 3: CLEAN SKIN ─────────────────────────────────────────── */}
        {tab === 'clean' && (
          <>
            <section className="glass-tile space-y-3 rounded-xl p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="eyebrow">Skin texture</span>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  aria-label="Reset Clean Skin"
                  tooltip="Reset skin controls"
                  disabled={!hasImage}
                  onClick={() => resetSection('skin')}
                  icon={<RotateCcw className="h-3.5 w-3.5" />}
                />
              </div>

              <PhotoSlider
                label="Skin smooth"
                hint="Evens blotchiness while keeping pores, eyes, brows, and lips sharp"
                value={editState.skin.skinSmoothing}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(skinSmoothing) => updateSkin({ skinSmoothing })}
              />
              <PhotoSlider
                label="Under-eye lift"
                hint="Gently brightens shadows below detected eyes while keeping natural texture"
                value={editState.skin.underEyeLift}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(underEyeLift) => updateSkin({ underEyeLift })}
              />
              <PhotoSlider
                label="Shine control"
                hint="Softens bright specular oil shine on facial highlights"
                value={editState.skin.highlightRollOff}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(highlightRollOff) => updateSkin({ highlightRollOff })}
              />
            </section>

            <section className="glass-tile space-y-3 rounded-xl p-3">
              <span className="eyebrow">Skin tone</span>
              <PhotoSlider
                label="Anti-yellowing"
                hint="Neutralizes yellow-green indoor casts in skin midtones"
                value={editState.skin.deYellow}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(deYellow) => updateSkin({ deYellow })}
              />
              <PhotoSlider
                label="Rosy to porcelain"
                hint="Negative = warm rosy · Positive = cool porcelain"
                value={editState.skin.porcelainTone}
                min={-50}
                max={50}
                defaultValue={0}
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(porcelainTone) => updateSkin({ porcelainTone })}
              />
              <PhotoSlider
                label="Skin clarity"
                hint="Gentle midtone brightness limited to detected skin"
                value={editState.skin.skinClarity}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(skinClarity) => updateSkin({ skinClarity })}
              />
              <PhotoSlider
                label="Skin-tone protection"
                hint="Keeps skin tones natural under strong stylized presets"
                value={editState.skin.skinProtection}
                min={0}
                max={100}
                defaultValue={75}
                unit="%"
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(skinProtection) => updateSkin({ skinProtection })}
              />
            </section>

            <p className="px-1 text-2xs leading-relaxed text-ink-subtle">
              Skin adjustments run before color presets, while skin-tone protection keeps faces natural under bold looks.
            </p>
          </>
        )}

        {/* ─── TAB 4: ADJUST ─────────────────────────────────────────────── */}
        {tab === 'adjust' && (
          <>
            <section className="glass-tile space-y-2.5 rounded-xl p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="eyebrow">Adjust</span>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  aria-label="Reset adjustments"
                  tooltip="Reset all adjustments"
                  disabled={!hasImage}
                  onClick={() => resetSection('adjustments')}
                  icon={<RotateCcw className="h-3.5 w-3.5" />}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 flex-1 text-2xs leading-relaxed text-ink-subtle">
                  Balance exposure and white balance automatically.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Wand2 className="h-3.5 w-3.5" />}
                  disabled={!hasImage || !autoAdjust}
                  tooltip={autoAdjust ? 'Correct exposure and white balance before applying a look. Analysed on this computer.' : 'Available once the photo has been analysed'}
                  onClick={() => {
                    if (!autoAdjust) return
                    const { exposure, temperature, tint, shadows, blacks, whites } = autoAdjust
                    updateAdjustments({ exposure, temperature, tint, shadows, blacks, whites }, true)
                    setAutoNote(autoAdjust.notes.length ? `Auto: ${autoAdjust.notes.join(', ')}` : 'Auto: this photo already looks balanced')
                  }}
                >
                  Auto
                </Button>
              </div>
              {autoNote && (
                <p className="border-t border-white/[0.08] pt-2 text-2xs leading-relaxed text-ink-muted" data-testid="photo-auto-note">
                  {autoNote}
                </p>
              )}
            </section>

            <section className="glass-tile space-y-3 rounded-xl p-3">
              <p className="eyebrow">Light</p>
              <PhotoSlider label="Exposure" value={editState.adjustments.exposure} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(exposure) => updateAdjustments({ exposure })} />
              <PhotoSlider label="Contrast" value={editState.adjustments.contrast} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(contrast) => updateAdjustments({ contrast })} />
              <PhotoSlider label="Highlights" value={editState.adjustments.highlights} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(highlights) => updateAdjustments({ highlights })} />
              <PhotoSlider label="Shadows" value={editState.adjustments.shadows} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(shadows) => updateAdjustments({ shadows })} />
              <PhotoSlider label="Whites" value={editState.adjustments.whites} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(whites) => updateAdjustments({ whites })} />
              <PhotoSlider label="Blacks" value={editState.adjustments.blacks} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(blacks) => updateAdjustments({ blacks })} />
            </section>

            <section className="glass-tile space-y-3 rounded-xl p-3">
              <p className="eyebrow">Color</p>
              <PhotoSlider label="Temperature" value={editState.adjustments.temperature} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(temperature) => updateAdjustments({ temperature })} />
              <PhotoSlider label="Tint" value={editState.adjustments.tint} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(tint) => updateAdjustments({ tint })} />
              <PhotoSlider label="Vibrance" value={editState.adjustments.vibrance} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(vibrance) => updateAdjustments({ vibrance })} />
              <PhotoSlider label="Saturation" value={editState.adjustments.saturation} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(saturation) => updateAdjustments({ saturation })} />
            </section>

            <section className="glass-tile space-y-3 rounded-xl p-3">
              <p className="eyebrow">Detail &amp; finish</p>
              <PhotoSlider label="Clarity" value={editState.adjustments.clarity} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(clarity) => updateAdjustments({ clarity })} />
              <PhotoSlider label="Sharpness" value={editState.adjustments.sharpness} min={0} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(sharpness) => updateAdjustments({ sharpness })} />
              <PhotoSlider label="Halation glow" value={editState.adjustments.halation} min={0} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(halation) => updateAdjustments({ halation })} />
              <PhotoSlider label="Fine grain" value={editState.adjustments.grain} min={0} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(grain) => updateAdjustments({ grain })} />
              <PhotoSlider label="Vignette" value={editState.adjustments.vignette} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(vignette) => updateAdjustments({ vignette })} />
            </section>
          </>
        )}

        {tab === 'text' && textPanel}
      </div>
    </aside>
  )
}
