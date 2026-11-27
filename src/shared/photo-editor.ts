export interface PhotoRelightRequest {
  endpointUrl: string
  apiKey?: string
  model: 'cft' | 'ic-light' | 'custom'
  imageDataUrl: string
  strength: number
  preserveBackground: number
}

export interface PhotoRelightResponse {
  ok: boolean
  relitImageDataUrl?: string
  error?: string
}

export interface PhotoSaveExportRequest {
  dataUrl: string
  defaultFileName: string
  format: 'image/png' | 'image/jpeg' | 'image/webp'
}

export interface PhotoSaveExportResponse {
  saved: boolean
  canceled?: boolean
  path?: string
  error?: string
}
