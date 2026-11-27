import { useEffect, useState } from 'react'
import {
  AlertTriangle,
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
  Zap,
  Wand2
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
import { TextInput } from '../ui/Field'
import { PhotoSlider } from './PhotoSlider'

export type PhotoInspectorTab = 'presets' | 'flash' | 'clean' | 'adjust'

interface PhotoInspectorProps {
  tab: PhotoInspectorTab
  onTabChange: (tab: PhotoInspectorTab) => void
  hasImage: boolean
  thumbnails: Record<string, string>
  analyzingFlash: boolean
  relightStatus: string | null
  pickingFocus: boolean
  onTogglePickFocus: () => void
  onResetFocus: () => void
  onResetFlashDirection: () => void
  onRunFlashAnalysis: () => void
  onClearMask: () => void
  onImportCube: () => void
}

function describeFlashDirection(lightX: number, lightY: number): string {
  const horiz = lightX < -0.22 ? 'Left' : lightX > 0.22 ? 'Right' : ''
  const vert = lightY > 0.35 ? 'High' : lightY < -0.2 ? 'Low' : ''
  if (!horiz && !vert) return 'Frontal'
  if (horiz && vert) return `${vert}-${horiz}`
  return horiz ? `Side ${horiz}` : `${vert} Frontal`
}

export function PhotoInspector({
  tab,
  onTabChange,
  hasImage,
  thumbnails,
  analyzingFlash,
  relightStatus,
  pickingFocus,
  onTogglePickFocus,
  onResetFocus,
  onResetFlashDirection,
  onRunFlashAnalysis,
  onClearMask,
  onImportCube
}: PhotoInspectorProps): React.JSX.Element {
  const [presetCategory, setPresetCategory] = useState<PhotoPresetCategory>('flash')
  const [savingPreset, setSavingPreset] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [showProviderPanel, setShowProviderPanel] = useState(false)
  const [keyStatus, setKeyStatus] = useState<PhotoRelightKeyStatus>({ hasApiKey: false, source: 'none' })
  const [draftApiKey, setDraftApiKey] = useState('')
  const [keyMessage, setKeyMessage] = useState<string | null>(null)
  const [savingKey, setSavingKey] = useState(false)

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
      setKeyMessage('Secure key storage requires the BridgeClip desktop app.')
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
    <aside className="photo-editor-inspector" aria-label="Photo editor controls">
      <div className="photo-inspector-tabs" role="tablist" aria-label="Inspector sections">
        {(
          [
            ['presets', 'Presets'],
            ['flash', 'Flash'],
            ['clean', 'Clean'],
            ['adjust', 'Adjust']
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={cn(tab === id && 'selected')}
            onClick={() => onTabChange(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="photo-inspector-body space-y-4">
        {/* ─── TAB 1: PRESETS & 3D LUTS ─────────────────────────────────── */}
        {tab === 'presets' && (
          <>
            <div className="flex items-center justify-between gap-2">
              <Segmented<PhotoPresetCategory>
                label="Preset category"
                size="sm"
                value={presetCategory}
                onChange={setPresetCategory}
                options={[
                  { value: 'flash', label: 'Flash' },
                  { value: 'editorial', label: 'Editorial' },
                  { value: 'looks', label: 'Looks' },
                  { value: 'custom', label: `Saved${customPresets.length ? ` (${customPresets.length})` : ''}` }
                ]}
              />
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                aria-label="Reset filter"
                tooltip="Reset 3D LUT filter"
                disabled={!hasImage}
                onClick={() => resetSection('lut')}
                icon={<RotateCcw className="h-3.5 w-3.5" />}
              />
            </div>

            {editState.lut.customCubeName && (
              <div className="glass-tile flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{editState.lut.customCubeName}</p>
                  <p className="text-2xs text-ink-subtle">Imported 3D .cube LUT</p>
                </div>
                <Badge tone="accent">Active</Badge>
              </div>
            )}

            <PhotoSlider
              label="Filter Intensity"
              value={editState.lut.intensity}
              min={0}
              max={100}
              defaultValue={75}
              unit="%"
              disabled={!hasImage || editState.lut.presetId === 'none'}
              onChangeStart={beginDrag}
              onChange={(intensity) => updateLut({ intensity })}
            />

            {presetCategory !== 'custom' ? (
              <div className="photo-preset-grid">
                <button
                  type="button"
                  disabled={!hasImage}
                  onClick={() => resetAll(true)}
                  className={cn(
                    'glass-tile glass-tile-hover group flex flex-col overflow-hidden rounded-xl p-1.5 text-left',
                    activePresetId === 'none' && 'glass-selected'
                  )}
                >
                  <div className="flex aspect-[4/3] w-full items-center justify-center rounded-lg bg-black/40 text-2xs text-ink-subtle">
                    Original
                  </div>
                  <div className="mt-1.5 px-1">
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
                        'glass-tile glass-tile-hover group flex flex-col overflow-hidden rounded-xl p-1.5 text-left',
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
                      <div className="mt-1.5 px-1">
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
                    <p className="text-xs font-medium text-ink">No saved presets yet</p>
                    <p className="mt-1 text-2xs text-ink-subtle">
                      Dial in a Flash, Clean Skin, and LUT recipe, then save it here for reuse.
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
                          {preset.state.flash.enabled ? `Flash ${preset.state.flash.intensity}% · ` : ''}
                          LUT {preset.state.lut.presetId}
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

            {/* Import .cube & Save Custom Preset actions */}
            <div className="space-y-2 border-t border-white/[0.07] pt-3">
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  className="flex-1"
                  disabled={!hasImage}
                  icon={<FileUp className="h-3.5 w-3.5" />}
                  onClick={onImportCube}
                >
                  Import .cube LUT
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
                <div className="flex items-center gap-1.5">
                  <TextInput
                    inputSize="sm"
                    placeholder="Preset name…"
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
            </div>
          </>
        )}

        {/* ─── TAB 2: AI FLASH & MASK BRUSH ─────────────────────────────── */}
        {tab === 'flash' && (
          <>
            <div className="glass-tile rounded-xl p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-ink">AI Flash Relighting</p>
                  <p className="text-2xs text-ink-subtle">
                    Subject-separated frontal light with 3D contour relief
                  </p>
                </div>
                <Switch
                  checked={editState.flash.enabled}
                  disabled={!hasImage}
                  label="Enable AI Flash"
                  onChange={(enabled) => updateFlash({ enabled }, true)}
                />
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  className="flex-1"
                  loading={analyzingFlash}
                  disabled={!hasImage}
                  icon={<Zap className="h-3.5 w-3.5" />}
                  onClick={onRunFlashAnalysis}
                >
                  {analyzingFlash ? 'Analyzing subject…' : editState.flash.enabled ? 'Re-run Flash Pass' : 'Run AI Flash'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  aria-label="Reset Flash"
                  tooltip="Reset Flash settings"
                  disabled={!hasImage}
                  onClick={() => resetSection('flash')}
                  icon={<RotateCcw className="h-3.5 w-3.5" />}
                />
              </div>
              {relightStatus && (
                <p className="mt-2 text-2xs leading-relaxed text-ink-muted">{relightStatus}</p>
              )}
            </div>

            <div className="space-y-3">
              <PhotoSlider
                label="Flash Intensity"
                hint="60–80% preserves natural shadow depth (70% default)"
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
                label="3D Contour Pop"
                hint="Normal-aware frontal lighting relief across face & shoulders"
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
                label="Background Retention"
                hint="Keeps dim nightlife / indoor ambiance dark and moody"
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
                label="Edge Harmonization"
                hint="Softens foreground silhouette wrap to avoid cutout halos"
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
                label="Flash Warmth"
                hint="Cool xenon (-50) to warm bounce (+50)"
                value={editState.flash.warmth}
                min={-50}
                max={50}
                defaultValue={0}
                disabled={!hasImage || !editState.flash.enabled}
                onChangeStart={beginDrag}
                onChange={(warmth) => updateFlash({ warmth })}
              />
              <PhotoSlider
                label="Flash Beam Spread"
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
                label="Eye Catchlights"
                hint="Subtle specular glint inside detected eyes aligned to the active flash angle"
                value={editState.flash.catchlights}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                disabled={!hasImage || !editState.flash.enabled}
                onChangeStart={beginDrag}
                onChange={(catchlights) => updateFlash({ catchlights })}
              />
            </div>

            {/* Interactive 3D Flash Light Direction */}
            <div className="glass-tile space-y-2 rounded-xl p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="eyebrow inline-flex items-center gap-1">
                  <Sun className="h-3 w-3" />
                  3D Flash Angle
                </span>
                <span className="font-mono text-2xs tabular text-ink-subtle" data-testid="flash-direction-readout">
                  {describeFlashDirection(editState.flash.lightX, editState.flash.lightY)} ({editState.flash.lightX >= 0 ? '+' : ''}
                  {Math.round(editState.flash.lightX * 100)}, {editState.flash.lightY >= 0 ? '+' : ''}
                  {Math.round(editState.flash.lightY * 100)})
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-2xs leading-relaxed text-ink-subtle">
                  Drag the light handle on the canvas to steer 3D face shading.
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

            {/* Interactive Face Focus Point */}
            <div className="glass-tile space-y-2 rounded-xl p-3">
              <div className="flex items-center justify-between">
                <span className="eyebrow">Flash Focus Point</span>
                <span className="font-mono text-2xs tabular text-ink-subtle">
                  {Math.round(editState.flash.focusX * 100)}%, {Math.round(editState.flash.focusY * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant={pickingFocus ? 'primary' : 'secondary'}
                  className="flex-1"
                  disabled={!hasImage}
                  icon={<Crosshair className="h-3.5 w-3.5" />}
                  onClick={onTogglePickFocus}
                >
                  {pickingFocus ? 'Click subject on canvas…' : 'Set focus point'}
                </Button>
                <Button size="sm" variant="ghost" disabled={!hasImage} onClick={onResetFocus}>
                  Auto
                </Button>
              </div>
            </div>

            {/* Selective Mask Brush / Eraser */}
            <div className="glass-tile space-y-3 rounded-xl p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-ink">Mask Brush &amp; Eraser</p>
                  <p className="text-2xs text-ink-subtle">Erase flash off clothes or restore subject</p>
                </div>
                <Switch
                  checked={maskBrush.active}
                  disabled={!hasImage}
                  label="Toggle mask brush"
                  onChange={(active) => updateMaskBrush({ active })}
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <Segmented<'erase' | 'restore'>
                  label="Mask brush mode"
                  size="sm"
                  value={maskBrush.mode}
                  onChange={(mode) => updateMaskBrush({ mode, active: true })}
                  options={[
                    {
                      value: 'erase',
                      label: (
                        <span className="inline-flex items-center gap-1">
                          <Eraser className="h-3 w-3" />
                          Erase
                        </span>
                      )
                    },
                    {
                      value: 'restore',
                      label: (
                        <span className="inline-flex items-center gap-1">
                          <Paintbrush className="h-3 w-3" />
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
                label="Brush Size"
                value={maskBrush.size}
                min={2}
                max={24}
                defaultValue={8}
                unit="%"
                disabled={!hasImage}
                onChange={(size) => updateMaskBrush({ size })}
              />
              <PhotoSlider
                label="Feather Softness"
                value={maskBrush.softness}
                min={0}
                max={100}
                defaultValue={65}
                unit="%"
                disabled={!hasImage}
                onChange={(softness) => updateMaskBrush({ softness })}
              />

              <div className="flex items-center justify-between text-xs">
                <span className="text-ink-muted">Show subject mask overlay</span>
                <Switch
                  checked={maskBrush.showOverlay}
                  disabled={!hasImage}
                  label="Show mask overlay"
                  onChange={(showOverlay) => updateMaskBrush({ showOverlay })}
                />
              </div>
            </div>

            {/* Pluggable Neural Relighting Provider */}
            <div className="glass-tile rounded-xl p-3">
              <button
                type="button"
                onClick={() => setShowProviderPanel((v) => !v)}
                className="flex w-full items-center justify-between gap-2 text-left"
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink">
                  <Server className="h-3.5 w-3.5 text-ink-subtle" />
                  Relighting Engine
                </span>
                <Badge tone={relightConfig.mode === 'external-api' ? 'accent' : 'neutral'}>
                  {relightConfig.mode === 'external-api' ? relightConfig.model.toUpperCase() : 'Local GPU'}
                </Badge>
              </button>

              {showProviderPanel && (
                <div className="mt-3 space-y-2.5 border-t border-white/[0.07] pt-3">
                  <Segmented<'local-gpu' | 'external-api'>
                    label="Relighting engine mode"
                    size="sm"
                    value={relightConfig.mode}
                    onChange={(mode) => setRelightConfig({ mode })}
                    options={[
                      { value: 'local-gpu', label: 'Local GPU' },
                      { value: 'external-api', label: 'Neural API' }
                    ]}
                  />
                  {relightConfig.mode === 'external-api' ? (
                    <>
                      <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 p-2.5 text-2xs leading-relaxed text-ink">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                          <div>
                            <p className="font-medium text-ink">External Upload Notice</p>
                            <p className="mt-0.5 text-ink-muted">
                              Running Neural API uploads a downscaled copy of your current photo to the configured endpoint URL. Keep{' '}
                              <span className="text-ink">Local GPU</span> active for 100% offline editing.
                            </p>
                          </div>
                        </div>
                        <label className="mt-2 flex cursor-pointer items-center gap-2 text-2xs text-ink">
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 rounded border-white/25 bg-black/40 accent-[rgb(var(--accent))]"
                            checked={relightConfig.uploadConsent}
                            onChange={(e) => setRelightConfig({ uploadConsent: e.target.checked })}
                          />
                          <span>I understand my photo will be uploaded to this endpoint</span>
                        </label>
                      </div>
                      <Segmented<'ic-light' | 'custom' | 'cft'>
                        label="Neural relighting model"
                        size="sm"
                        value={relightConfig.model}
                        onChange={(model) => setRelightConfig({ model })}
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
                      <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-black/25 p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-2xs font-medium text-ink-muted">
                            <KeyRound className="h-3 w-3" />
                            Bearer Token (Main Keychain)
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
                        Calls your HTTPS or local loopback worker via Electron main-process IPC with redirects disabled. MT Lab CFT weights are not publicly released yet; use IC-Light or a compatible HTTP worker, or rely on Local GPU.
                      </p>
                    </>
                  ) : (
                    <p className="text-2xs leading-relaxed text-ink-subtle">
                      Zero-download 4-pass WebGL2 analytical 3D face-normal relighting runs locally at 60fps.
                    </p>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* ─── TAB 3: CLEAN SKIN ENGINE (MEITU CLEAN LOOK) ──────────────── */}
        {tab === 'clean' && (
          <>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-ink">Clean Skin &amp; Tone Engine</p>
                <p className="text-2xs text-ink-subtle">De-yellowing, specular oil control &amp; skin gamut guard</p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                aria-label="Reset Clean Skin"
                tooltip="Reset Clean Skin controls"
                disabled={!hasImage}
                onClick={() => resetSection('skin')}
                icon={<RotateCcw className="h-3.5 w-3.5" />}
              />
            </div>

            <div className="space-y-3.5">
              <PhotoSlider
                label="Skin Smooth"
                hint="Frequency-separated smoothing that evens blotchiness while keeping pores, eyes, brows, and lips razor sharp"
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
                label="Under-Eye Lift"
                hint="Gently lifts and de-darkens the crescent zone below detected eyes while preserving natural skin texture"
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
                label="Anti-Yellowing (去黄)"
                hint="Neutralizes muddy yellow-green indoor casts in skin midtones"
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
                label="Rosy ↔ Porcelain Tone"
                hint="Negative = Canon rosy warmth · Positive = Cool White porcelain clarity"
                value={editState.skin.porcelainTone}
                min={-50}
                max={50}
                defaultValue={0}
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(porcelainTone) => updateSkin({ porcelainTone })}
              />
              <PhotoSlider
                label="Highlight Roll-Off / Oil Control"
                hint="Soft-knee HDR compression on bright facial specular hotspots"
                value={editState.skin.highlightRollOff}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(highlightRollOff) => updateSkin({ highlightRollOff })}
              />
              <PhotoSlider
                label="Skin-Tone Protection (肤色保护)"
                hint="Keeps skin inside a natural gamut under aggressive stylized 3D LUTs"
                value={editState.skin.skinProtection}
                min={0}
                max={100}
                defaultValue={75}
                unit="%"
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(skinProtection) => updateSkin({ skinProtection })}
              />
              <PhotoSlider
                label="Skin Luminous Clarity"
                hint="Gentle midtone lift localized strictly to detected skin regions"
                value={editState.skin.skinClarity}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                disabled={!hasImage}
                onChangeStart={beginDrag}
                onChange={(skinClarity) => updateSkin({ skinClarity })}
              />
            </div>

            <div className="glass-tile rounded-xl p-3 text-2xs leading-relaxed text-ink-subtle">
              Clean Skin runs in <span className="text-ink-muted">Pass 3</span> before stylized 3D LUT grading, while{' '}
              <span className="text-ink-muted">Skin-Tone Protection</span> guards skin chrominance in{' '}
              <span className="text-ink-muted">Pass 4</span> so stylized presets stay crisp and natural.
            </div>
          </>
        )}

        {/* ─── TAB 4: PRO ADJUSTMENTS ───────────────────────────────────── */}
        {tab === 'adjust' && (
          <>
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-ink">Pro Adjustments</p>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                aria-label="Reset adjustments"
                tooltip="Reset all pro adjustments"
                disabled={!hasImage}
                onClick={() => resetSection('adjustments')}
                icon={<RotateCcw className="h-3.5 w-3.5" />}
              />
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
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
              {autoNote && <span className="truncate text-2xs text-ink-subtle" data-testid="photo-auto-note">{autoNote}</span>}
            </div>

            <section className="space-y-2.5">
              <p className="eyebrow">Light</p>
              <PhotoSlider label="Exposure" value={editState.adjustments.exposure} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(exposure) => updateAdjustments({ exposure })} />
              <PhotoSlider label="Contrast" value={editState.adjustments.contrast} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(contrast) => updateAdjustments({ contrast })} />
              <PhotoSlider label="Highlights" value={editState.adjustments.highlights} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(highlights) => updateAdjustments({ highlights })} />
              <PhotoSlider label="Shadows" value={editState.adjustments.shadows} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(shadows) => updateAdjustments({ shadows })} />
              <PhotoSlider label="Whites" value={editState.adjustments.whites} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(whites) => updateAdjustments({ whites })} />
              <PhotoSlider label="Blacks" value={editState.adjustments.blacks} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(blacks) => updateAdjustments({ blacks })} />
            </section>

            <section className="space-y-2.5 border-t border-white/[0.07] pt-3">
              <p className="eyebrow">Color</p>
              <PhotoSlider label="Temperature" value={editState.adjustments.temperature} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(temperature) => updateAdjustments({ temperature })} />
              <PhotoSlider label="Tint" value={editState.adjustments.tint} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(tint) => updateAdjustments({ tint })} />
              <PhotoSlider label="Vibrance" value={editState.adjustments.vibrance} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(vibrance) => updateAdjustments({ vibrance })} />
              <PhotoSlider label="Saturation" value={editState.adjustments.saturation} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(saturation) => updateAdjustments({ saturation })} />
            </section>

            <section className="space-y-2.5 border-t border-white/[0.07] pt-3">
              <p className="eyebrow">Detail &amp; Finish</p>
              <PhotoSlider label="Clarity" value={editState.adjustments.clarity} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(clarity) => updateAdjustments({ clarity })} />
              <PhotoSlider label="Sharpness" value={editState.adjustments.sharpness} min={0} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(sharpness) => updateAdjustments({ sharpness })} />
              <PhotoSlider label="Flash Halation / Glow" value={editState.adjustments.halation} min={0} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(halation) => updateAdjustments({ halation })} />
              <PhotoSlider label="Fine Grain" value={editState.adjustments.grain} min={0} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(grain) => updateAdjustments({ grain })} />
              <PhotoSlider label="Vignette" value={editState.adjustments.vignette} min={-100} max={100} disabled={!hasImage} onChangeStart={beginDrag} onChange={(vignette) => updateAdjustments({ vignette })} />
            </section>
          </>
        )}
      </div>
    </aside>
  )
}
