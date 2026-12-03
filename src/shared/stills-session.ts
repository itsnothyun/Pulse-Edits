/** Stills keeps its Edit and Collage sessions across restarts (see src/main/stills-session.ts). */
export type StillsSessionPart = 'edit' | 'collage'

/** A photo copied into the session folder: its id (file name) and readable path. */
export interface StillsSessionFile { id: string; path: string }

export interface StillsSessionSnapshot {
  edit: unknown
  collage: unknown
  /** Session file id → readable path, for every file the saved parts refer to that still exists. */
  files: Record<string, string>
}
