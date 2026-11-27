import type { RelightProviderConfig } from './types'

export interface RelightExecutionInput {
  /** Base64 data URL of the source photo (scaled cleanly for API transport if needed). */
  imageDataUrl: string
  strength: number           // 0..1
  ambientRetention: number   // 0..1
  warmth: number             // -1..1
  config: RelightProviderConfig
}

export interface RelightExecutionResult {
  provider: 'local-gpu' | 'external-api'
  /** Optional relit image data URL returned by an external neural model (CFT / IC-Light). */
  relitImageDataUrl: string | null
  fallbackUsed: boolean
  message: string
}

export interface RelightProvider {
  readonly id: 'local-gpu' | 'external-api'
  readonly label: string
  relight: (input: RelightExecutionInput) => Promise<RelightExecutionResult>
}

export const localGpuRelightProvider: RelightProvider = {
  id: 'local-gpu',
  label: 'Local GPU Subject Flash',
  async relight(): Promise<RelightExecutionResult> {
    return {
      provider: 'local-gpu',
      relitImageDataUrl: null,
      fallbackUsed: false,
      message: 'Subject mask & 3D contour relighting ready on local GPU.'
    }
  }
}

export const externalNeuralRelightProvider: RelightProvider = {
  id: 'external-api',
  label: 'External Neural Relight API',
  async relight(input: RelightExecutionInput): Promise<RelightExecutionResult> {
    const endpoint = input.config.endpointUrl.trim()
    if (!endpoint) {
      return {
        provider: 'local-gpu',
        relitImageDataUrl: null,
        fallbackUsed: true,
        message: 'No external relighting endpoint configured. Using local GPU subject-aware flash.'
      }
    }

    if (!input.config.uploadConsent) {
      return {
        provider: 'local-gpu',
        relitImageDataUrl: null,
        fallbackUsed: true,
        message: 'Confirm the external upload disclosure in Relighting Engine before uploading a photo. Using local GPU flash.'
      }
    }

    const bridgePhoto = typeof window !== 'undefined' ? window.bridgeclip?.photo : undefined
    if (!bridgePhoto?.relight) {
      return {
        provider: 'local-gpu',
        relitImageDataUrl: null,
        fallbackUsed: true,
        message: 'External relighting requires Electron main-process IPC. Using local GPU subject-aware flash.'
      }
    }

    try {
      const response = await bridgePhoto.relight({
        endpointUrl: endpoint,
        model: input.config.model,
        imageDataUrl: input.imageDataUrl,
        strength: input.strength,
        preserveBackground: input.ambientRetention
      })
      if (response.ok && response.relitImageDataUrl) {
        return {
          provider: 'external-api',
          relitImageDataUrl: response.relitImageDataUrl,
          fallbackUsed: false,
          message: `Neural relighting complete (${input.config.model.toUpperCase()}). Blend with the Intensity slider.`
        }
      }
      return {
        provider: 'local-gpu',
        relitImageDataUrl: null,
        fallbackUsed: true,
        message: `${response.error ?? 'Neural endpoint unavailable.'} Fell back to local GPU subject-aware flash.`
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'External relight request failed'
      return {
        provider: 'local-gpu',
        relitImageDataUrl: null,
        fallbackUsed: true,
        message: `${reason}. Fell back to local GPU subject-aware flash.`
      }
    }
  }
}

export async function runRelightPass(input: RelightExecutionInput): Promise<RelightExecutionResult> {
  if (input.config.mode === 'external-api') {
    return externalNeuralRelightProvider.relight(input)
  }
  return localGpuRelightProvider.relight(input)
}
