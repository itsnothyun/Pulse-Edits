import { create } from 'zustand'
import {
  cloneEditState,
  createDefaultEditState,
  DEFAULT_CLEAN_SKIN_SETTINGS,
  DEFAULT_FLASH_SETTINGS,
  DEFAULT_LUT_SETTINGS,
  DEFAULT_TONE_ADJUSTMENTS,
  type CleanSkinSettings,
  type CustomPhotoPreset,
  type FlashSettings,
  type LutSettings,
  type MaskBrushSettings,
  type PhotoEditState,
  type RelightProviderConfig,
  type ToneAdjustments
} from '../lib/photo/types'
import { buildStateFromPreset, type PhotoPresetDefinition } from '../lib/photo/presets'
import { applyPhotoEditRecipe, createPhotoEditRecipe, type PhotoEditRecipe } from '../lib/photo/recipe'

const CUSTOM_PRESETS_KEY = 'bridgeclip.photo.customPresets.v1'
const RELIGHT_CONFIG_KEY = 'bridgeclip.photo.relightConfig.v1'
const MAX_HISTORY = 50

function readStorage<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeStorage(key: string, value: unknown): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Ignore quota/sandboxed storage errors
  }
}

function loadSanitizedRelightConfig(): RelightProviderConfig {
  const fallback: RelightProviderConfig = {
    mode: 'local-gpu',
    endpointUrl: '',
    model: 'ic-light',
    uploadConsent: false
  }
  const raw = readStorage<Record<string, unknown> | null>(RELIGHT_CONFIG_KEY, null)
  if (!raw || typeof raw !== 'object') return fallback
  const sanitized: RelightProviderConfig = {
    mode: raw.mode === 'external-api' ? 'external-api' : 'local-gpu',
    endpointUrl: typeof raw.endpointUrl === 'string' ? raw.endpointUrl : '',
    model: raw.model === 'cft' || raw.model === 'ic-light' || raw.model === 'custom' ? raw.model : 'ic-light',
    uploadConsent: raw.uploadConsent === true
  }
  // Scrub any legacy plaintext apiKey that older builds may have persisted in localStorage.
  if (Object.hasOwn(raw, 'apiKey')) {
    writeStorage(RELIGHT_CONFIG_KEY, sanitized)
  }
  return sanitized
}

function normalizeCustomPresets(presets: CustomPhotoPreset[]): CustomPhotoPreset[] {
  const base = createDefaultEditState()
  return presets.map((preset) => ({
    ...preset,
    state: {
      flash: { ...base.flash, ...(preset.state?.flash ?? {}) },
      skin: { ...base.skin, ...(preset.state?.skin ?? {}) },
      adjustments: { ...base.adjustments, ...(preset.state?.adjustments ?? {}) },
      lut: { ...base.lut, ...(preset.state?.lut ?? {}) }
    }
  }))
}

export interface PendingPhotoImport {
  dataUrl: string
  name: string
}

interface PhotoEditorStore {
  editState: PhotoEditState
  past: PhotoEditState[]
  future: PhotoEditState[]
  activePresetId: string
  maskBrush: MaskBrushSettings
  customPresets: CustomPhotoPreset[]
  relightConfig: RelightProviderConfig
  copiedRecipe: PhotoEditRecipe | null
  pendingImport: PendingPhotoImport | null

  // Direct updates (used during smooth 60fps slider dragging without spamming history)
  updateFlash: (patch: Partial<FlashSettings>, recordHistory?: boolean) => void
  updateSkin: (patch: Partial<CleanSkinSettings>, recordHistory?: boolean) => void
  updateAdjustments: (patch: Partial<ToneAdjustments>, recordHistory?: boolean) => void
  updateLut: (patch: Partial<LutSettings>, recordHistory?: boolean) => void
  updateMaskBrush: (patch: Partial<MaskBrushSettings>) => void

  // Snapshot / Undo / Redo
  pushHistorySnapshot: (snapshot?: PhotoEditState) => void
  undo: () => void
  redo: () => void
  canUndo: () => boolean
  canRedo: () => boolean

  // Presets & Reset
  applyPreset: (preset: PhotoPresetDefinition) => void
  applyCustomPreset: (preset: CustomPhotoPreset) => void
  saveCustomPreset: (name: string) => CustomPhotoPreset
  deleteCustomPreset: (id: string) => void
  resetSection: (section: 'flash' | 'skin' | 'adjustments' | 'lut') => void
  resetAll: (preserveFocus?: boolean) => void
  /** Puts back a saved session's edits (no undo history). */
  restoreEditState: (state: unknown) => void

  // Portable Edit Recipes (Copy / Paste across photos)
  copyRecipe: () => PhotoEditRecipe
  pasteRecipe: (recipe?: PhotoEditRecipe | null) => boolean

  // External Neural Relight config & Video-to-Photo handoff
  setRelightConfig: (patch: Partial<RelightProviderConfig>) => void
  queuePhotoImport: (item: PendingPhotoImport) => void
  consumePendingImport: () => PendingPhotoImport | null
}

function statesEqual(a: PhotoEditState, b: PhotoEditState): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export const usePhotoEditorStore = create<PhotoEditorStore>((set, get) => ({
  editState: createDefaultEditState(),
  past: [],
  future: [],
  activePresetId: 'none',
  maskBrush: {
    active: false,
    mode: 'erase',
    size: 8,
    softness: 65,
    showOverlay: false
  },
  customPresets: normalizeCustomPresets(readStorage<CustomPhotoPreset[]>(CUSTOM_PRESETS_KEY, [])),
  relightConfig: loadSanitizedRelightConfig(),
  copiedRecipe: null,
  pendingImport: null,

  pushHistorySnapshot: (snapshot) => {
    const current = snapshot ?? get().editState
    set((s) => {
      const prev = s.past[s.past.length - 1]
      if (prev && statesEqual(prev, current)) return s
      const nextPast = [...s.past, cloneEditState(current)].slice(-MAX_HISTORY)
      return { past: nextPast, future: [] }
    })
  },

  updateFlash: (patch, recordHistory = false) => {
    set((s) => {
      const nextState: PhotoEditState = {
        ...s.editState,
        flash: { ...s.editState.flash, ...patch }
      }
      if (!recordHistory) return { editState: nextState }
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      return { editState: nextState, past: nextPast, future: [] }
    })
  },

  updateSkin: (patch, recordHistory = false) => {
    set((s) => {
      const nextState: PhotoEditState = {
        ...s.editState,
        skin: { ...s.editState.skin, ...patch }
      }
      if (!recordHistory) return { editState: nextState }
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      return { editState: nextState, past: nextPast, future: [] }
    })
  },

  updateAdjustments: (patch, recordHistory = false) => {
    set((s) => {
      const nextState: PhotoEditState = {
        ...s.editState,
        adjustments: { ...s.editState.adjustments, ...patch }
      }
      if (!recordHistory) return { editState: nextState }
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      return { editState: nextState, past: nextPast, future: [] }
    })
  },

  updateLut: (patch, recordHistory = false) => {
    set((s) => {
      const nextState: PhotoEditState = {
        ...s.editState,
        lut: { ...s.editState.lut, ...patch }
      }
      const nextPresetId = patch.presetId !== undefined ? patch.presetId : s.activePresetId
      if (!recordHistory) return { editState: nextState, activePresetId: nextPresetId }
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      return { editState: nextState, activePresetId: nextPresetId, past: nextPast, future: [] }
    })
  },

  updateMaskBrush: (patch) => {
    set((s) => ({ maskBrush: { ...s.maskBrush, ...patch } }))
  },

  undo: () => {
    set((s) => {
      if (s.past.length === 0) return s
      const previous = s.past[s.past.length - 1]
      const nextPast = s.past.slice(0, -1)
      const nextFuture = [cloneEditState(s.editState), ...s.future].slice(0, MAX_HISTORY)
      return {
        editState: cloneEditState(previous),
        past: nextPast,
        future: nextFuture,
        activePresetId: previous.lut.presetId
      }
    })
  },

  redo: () => {
    set((s) => {
      if (s.future.length === 0) return s
      const [next, ...rest] = s.future
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      return {
        editState: cloneEditState(next),
        past: nextPast,
        future: rest,
        activePresetId: next.lut.presetId
      }
    })
  },

  canUndo: () => get().past.length > 0,
  canRedo: () => get().future.length > 0,

  applyPreset: (preset) => {
    set((s) => {
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      const nextState = buildStateFromPreset(preset, {
        focusX: s.editState.flash.focusX,
        focusY: s.editState.flash.focusY,
        focusRadius: s.editState.flash.focusRadius
      })
      return {
        editState: nextState,
        past: nextPast,
        future: [],
        activePresetId: preset.id
      }
    })
  },

  applyCustomPreset: (preset) => {
    set((s) => {
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      const nextState = cloneEditState(preset.state)
      // Preserve current image's detected face/subject focus point
      nextState.flash.focusX = s.editState.flash.focusX
      nextState.flash.focusY = s.editState.flash.focusY
      nextState.flash.focusRadius = s.editState.flash.focusRadius
      return {
        editState: nextState,
        past: nextPast,
        future: [],
        activePresetId: preset.id
      }
    })
  },

  saveCustomPreset: (name) => {
    const trimmed = name.trim() || 'Custom Look'
    const created: CustomPhotoPreset = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: trimmed.slice(0, 48),
      createdAt: new Date().toISOString(),
      state: cloneEditState(get().editState)
    }
    set((s) => {
      const next = [created, ...s.customPresets].slice(0, 32)
      writeStorage(CUSTOM_PRESETS_KEY, next)
      return { customPresets: next, activePresetId: created.id }
    })
    return created
  },

  deleteCustomPreset: (id) => {
    set((s) => {
      const next = s.customPresets.filter((p) => p.id !== id)
      writeStorage(CUSTOM_PRESETS_KEY, next)
      return {
        customPresets: next,
        activePresetId: s.activePresetId === id ? 'none' : s.activePresetId
      }
    })
  },

  resetSection: (section) => {
    set((s) => {
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      const nextState = cloneEditState(s.editState)
      if (section === 'flash') {
        nextState.flash = {
          ...DEFAULT_FLASH_SETTINGS,
          focusX: s.editState.flash.focusX,
          focusY: s.editState.flash.focusY,
          focusRadius: s.editState.flash.focusRadius
        }
      } else if (section === 'skin') {
        nextState.skin = { ...DEFAULT_CLEAN_SKIN_SETTINGS }
      } else if (section === 'adjustments') {
        nextState.adjustments = { ...DEFAULT_TONE_ADJUSTMENTS }
      } else if (section === 'lut') {
        nextState.lut = { ...DEFAULT_LUT_SETTINGS }
      }
      return {
        editState: nextState,
        past: nextPast,
        future: [],
        activePresetId: section === 'lut' ? 'none' : s.activePresetId
      }
    })
  },

  restoreEditState: (raw) => {
    const base = createDefaultEditState()
    const saved = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof PhotoEditState, unknown>>
    const section = <K extends keyof PhotoEditState>(key: K): PhotoEditState[K] => {
      const value = saved[key]
      return { ...base[key], ...(value && typeof value === 'object' ? value : {}) } as PhotoEditState[K]
    }
    const editState: PhotoEditState = { flash: section('flash'), skin: section('skin'), adjustments: section('adjustments'), lut: section('lut') }
    set({ editState, activePresetId: editState.lut.presetId ?? 'none', past: [], future: [] })
  },

  resetAll: (preserveFocus = true) => {
    set((s) => {
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      const fresh = createDefaultEditState()
      if (preserveFocus) {
        fresh.flash.focusX = s.editState.flash.focusX
        fresh.flash.focusY = s.editState.flash.focusY
        fresh.flash.focusRadius = s.editState.flash.focusRadius
      }
      return {
        editState: fresh,
        past: nextPast,
        future: [],
        activePresetId: 'none'
      }
    })
  },

  copyRecipe: () => {
    const { editState, activePresetId } = get()
    const recipe = createPhotoEditRecipe(editState, activePresetId)
    set({ copiedRecipe: recipe })
    return recipe
  },

  pasteRecipe: (incoming) => {
    const recipe = incoming ?? get().copiedRecipe
    if (!recipe) return false
    set((s) => {
      const nextPast = [...s.past, cloneEditState(s.editState)].slice(-MAX_HISTORY)
      const nextState = applyPhotoEditRecipe(s.editState, recipe)
      return {
        editState: nextState,
        past: nextPast,
        future: [],
        activePresetId: recipe.activePresetId,
        copiedRecipe: recipe
      }
    })
    return true
  },

  setRelightConfig: (patch) => {
    set((s) => {
      const next: RelightProviderConfig = {
        mode: patch.mode ?? s.relightConfig.mode,
        endpointUrl: patch.endpointUrl ?? s.relightConfig.endpointUrl,
        model: patch.model ?? s.relightConfig.model,
        uploadConsent: patch.uploadConsent ?? s.relightConfig.uploadConsent
      }
      writeStorage(RELIGHT_CONFIG_KEY, next)
      return { relightConfig: next }
    })
  },

  queuePhotoImport: (item) => set({ pendingImport: item }),

  consumePendingImport: () => {
    const current = get().pendingImport
    if (current) set({ pendingImport: null })
    return current
  }
}))
