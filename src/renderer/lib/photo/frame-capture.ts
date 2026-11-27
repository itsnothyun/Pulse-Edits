import { getApi } from '../ipc'

function bytesToDataUrl(bytes: Uint8Array, type: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Could not read frame')))
    reader.onerror = () => reject(reader.error ?? new Error('Could not read frame'))
    reader.readAsDataURL(new Blob([bytes as BlobPart], { type }))
  })
}

/**
 * A still of the clip editor's current frame for the photo editor, as a data URL.
 * The editor plays a <=720p preview proxy, so ask main for the frame from the
 * full-resolution source first; fall back to the preview frame on screen.
 */
export async function captureEditorStill(run: string, video: HTMLVideoElement): Promise<{ dataUrl: string; fullResolution: boolean }> {
  const capture = getApi()?.photoAnalysis?.captureEditorFrame
  if (capture) {
    try {
      return { dataUrl: await bytesToDataUrl(await capture(run, Math.round(video.currentTime * 1000)), 'image/png'), fullResolution: true }
    } catch (error) {
      console.warn('[photo] full-resolution frame capture failed; using the preview frame', error)
    }
  }
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D unavailable')
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
  return { dataUrl: canvas.toDataURL('image/png'), fullResolution: false }
}
