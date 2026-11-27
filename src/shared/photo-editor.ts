export interface PhotoRelightRequest {
  endpointUrl: string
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

export interface PhotoRelightKeyStatus {
  hasApiKey: boolean
  source: 'saved' | 'env' | 'none'
}

export interface PhotoSetRelightKeyResponse {
  ok: boolean
  status?: PhotoRelightKeyStatus
  error?: string
}

export interface PhotoSaveExportRequest {
  /** Encoded image bytes (preferred: no base64 inflation, no data-URL size cap). */
  bytes?: Uint8Array
  /** Legacy: a data:image/...;base64 URL. */
  dataUrl?: string
  defaultFileName: string
  format: 'image/png' | 'image/jpeg' | 'image/webp'
}

export interface PhotoSaveExportResponse {
  saved: boolean
  canceled?: boolean
  path?: string
  error?: string
}
