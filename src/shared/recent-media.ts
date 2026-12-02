/** Local media the app finds on open: recent videos for Create and Library, recent photos for Stills. */
export type RecentMediaKind = 'video' | 'photo'

export interface RecentMediaItem {
  /** Canonical absolute path. Videos and JPEG/PNG/WebP photos are authorized for local-file:// reads. */
  path: string
  name: string
  kind: RecentMediaKind
  /** Short label for the folder it came from, e.g. "Pictures" or "Library". */
  source: string
  size: number
  modifiedMs: number
}

export interface RecentMediaPreview {
  /** A cached JPEG thumbnail, or null when no frame could be read. */
  thumbnail: string | null
  /** Seconds, videos only, when ffprobe could read it. */
  durationSeconds: number | null
}

export const RECENT_VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'flv'] as const
export const RECENT_PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'tif', 'tiff'] as const

/** macOS privacy-protected folders the recent scan uses. */
export type ProtectedFolderName = 'Downloads' | 'Desktop'

export interface FolderAccessStatus {
  platform: string
  /** False until the user has taken the one-time "Allow access" step (macOS only). */
  asked: boolean
  folders: { name: ProtectedFolderName; state: 'unknown' | 'granted' | 'denied' | 'missing' }[]
}
