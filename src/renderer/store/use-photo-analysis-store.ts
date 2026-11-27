import { create } from 'zustand'
import type { PhotoAnalysis } from '../../shared/photo-analysis'

/**
 * The local face analysis of the photo open in the editor: auto-correct
 * suggestions and smart crops. Kept apart from the edit store (edits, history,
 * recipes): analysis describes the photo, it is not an edit.
 */
interface PhotoAnalysisState {
  analysis: Omit<PhotoAnalysis, 'skinMask' | 'subjectMask'> | null
  setAnalysis: (analysis: PhotoAnalysis | null) => void
}

export const usePhotoAnalysisStore = create<PhotoAnalysisState>((set) => ({
  analysis: null,
  setAnalysis: (analysis) => set({
    analysis: analysis
      ? { width: analysis.width, height: analysis.height, faces: analysis.faces, skinModel: analysis.skinModel, smartCrops: analysis.smartCrops, autoAdjust: analysis.autoAdjust }
      : null
  })
}))
