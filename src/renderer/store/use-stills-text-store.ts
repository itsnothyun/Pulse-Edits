import { create } from 'zustand'
import type { TextLayer } from '../lib/text/layers'

/**
 * Text boxes over photos in Stills → Edit, per photo, for this session (like the rest of
 * Edit's state). They stay live layers, never baked into the photo until export, so
 * reopening a photo brings its text back editable.
 */
interface StillsTextStore {
  byPhoto: Record<string, TextLayer[]>
  setLayers: (photoKey: string, change: (layers: TextLayer[]) => TextLayer[]) => void
}

export const useStillsTextStore = create<StillsTextStore>((set) => ({
  byPhoto: {},
  setLayers: (photoKey, change) => set((s) => ({ byPhoto: { ...s.byPhoto, [photoKey]: change(s.byPhoto[photoKey] ?? []) } }))
}))

const EMPTY: TextLayer[] = []
export function useStillsTextLayers(photoKey: string | null): TextLayer[] {
  return useStillsTextStore((s) => (photoKey ? s.byPhoto[photoKey] ?? EMPTY : EMPTY))
}
