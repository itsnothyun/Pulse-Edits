/** Create → Montage: shared contract between the renderer, main and the montage worker. */

export const MONTAGE_ASPECTS = ['9:16', '4:5', '1:1', '16:9'] as const
export type MontageAspect = (typeof MONTAGE_ASPECTS)[number]
/** 0 = the sound's own (trimmed) length. */
export const MONTAGE_TARGETS = [15000, 30000, 60000, 0] as const
export type MontageCodec = 'h264' | 'hevc'
export const MONTAGE_MAX_INPUTS = 24
export const MONTAGE_VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi'] as const
export const MONTAGE_PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'] as const

export interface MontageInput { path: string; kind: 'video' | 'photo' }

export interface MontageStartRequest {
  inputs: MontageInput[]
  sound: string
  targetMs: number
  aspect: MontageAspect
  punch: boolean
  ramp: boolean
}

export type MontageSlotKind = 'opening' | 'phrase' | 'drop' | 'high' | 'low'

export interface MontageShot {
  index: number
  start_ms: number
  end_ms: number
  start_frame: number
  end_frame: number
  start_beat: number
  end_beat: number
  slot_kind: MontageSlotKind
  energy: number
  hit: boolean
  punch: boolean
  ramp: boolean
  moment: string
  source: number
  kind: 'video' | 'photo'
  crop: number[]
  locked: boolean
  score: number
  src_start_ms: number
  src_ms: number
  ramp_at_ms: number | null
  speed_after: number
}

export interface MontagePlan {
  version: 1
  aspect: MontageAspect
  fps: number
  size: [number, number]
  seed: number
  target_ms: number
  duration_ms: number
  frames: number
  music: { bpm: number; period_ms: number; beats: number[]; downbeat_phase: number; drops: number[]; phrases: number[] }
  shots: MontageShot[]
  alternatives: string[]
}

export interface MontageMoment {
  id: string
  source: number
  kind: 'video' | 'photo'
  peak_ms: number
  score: number
  signals: Record<string, number>
  /** data: URL of a small JPEG, or null. */
  thumb: string | null
}

export interface MontageSourceInfo {
  index: number
  path: string
  kind: 'video' | 'photo'
  duration_ms: number
  width: number
  height: number
  sampled: boolean
}

export interface MontageSession {
  plan: MontagePlan
  moments: Record<string, MontageMoment>
  sources: MontageSourceInfo[]
  /** What analysis found, for the summary line. */
  summary?: { moments: number; bpm: number; soundMs: number; beats: number; drops: number }
}

export type MontagePhase = 'music' | 'analyze' | 'plan' | 'preview' | 'export'
export interface MontageProgress { phase: MontagePhase; percent: number }

export const MONTAGE_ERROR_CODES = ['invalid', 'no_inputs', 'no_moments', 'no_audio', 'unreadable', 'render_failed',
  'cancelled', 'engine_unavailable', 'busy', 'failed'] as const
export type MontageErrorCode = (typeof MONTAGE_ERROR_CODES)[number]
export const MONTAGE_ERROR_MESSAGES: Record<MontageErrorCode, string> = {
  invalid: 'Those inputs could not be used. Pick videos or photos and a sound again.',
  no_inputs: 'Add at least one video (or two photos).',
  no_moments: 'No usable moments were found. The footage may be too dark, too short or frozen.',
  no_audio: 'This sound has no audio the beat detector can read.',
  unreadable: 'One of the inputs could not be read. Remove it and try again.',
  render_failed: 'Rendering failed. Try again, or remove the shot that failed.',
  cancelled: 'Cancelled.',
  engine_unavailable: 'The local engine is not available. Open Settings and run System check.',
  busy: 'A montage is already being made.',
  failed: 'Something went wrong while making the montage.'
}

export type MontageResult<T> = { ok: true; value: T } | { ok: false; code: MontageErrorCode; message: string }

export interface MontageExport { outputDir: string; path: string; durationMs: number; title: string }

/** Plain checks the renderer and main share. */
export function isMontageAspect(value: unknown): value is MontageAspect {
  return (MONTAGE_ASPECTS as readonly unknown[]).includes(value)
}

export function montageInputKind(path: string): 'video' | 'photo' | null {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if ((MONTAGE_VIDEO_EXTENSIONS as readonly string[]).includes(ext)) return 'video'
  if ((MONTAGE_PHOTO_EXTENSIONS as readonly string[]).includes(ext)) return 'photo'
  return null
}

/**
 * Review-screen edits on a plan. Slots keep their beat timing; edits only
 * change which moment fills a slot, lock it, or remove it (its time joins the
 * previous shot so every cut stays on a beat). Main re-times the result.
 */
export function swapMoment(plan: MontagePlan, index: number, moment: string): MontagePlan {
  const shots = plan.shots.map((s) => s.index === index ? { ...s, moment } : s)
  const used = new Set(shots.map((s) => s.moment))
  const previous = plan.shots.find((s) => s.index === index)?.moment
  const alternatives = plan.alternatives.filter((a) => !used.has(a))
  if (previous && !used.has(previous)) alternatives.push(previous)
  return { ...plan, shots, alternatives }
}

/** Exchange the moments (not the timing) of two neighbouring shots. */
export function moveShot(plan: MontagePlan, index: number, delta: -1 | 1): MontagePlan {
  const i = plan.shots.findIndex((s) => s.index === index)
  const j = i + delta
  if (i < 0 || j < 0 || j >= plan.shots.length) return plan
  const shots = plan.shots.slice()
  const a = shots[i], b = shots[j]
  shots[i] = { ...a, moment: b.moment, source: b.source, kind: b.kind, locked: b.locked }
  shots[j] = { ...b, moment: a.moment, source: a.source, kind: a.kind, locked: a.locked }
  return { ...plan, shots }
}

export function toggleLock(plan: MontagePlan, index: number): MontagePlan {
  return { ...plan, shots: plan.shots.map((s) => s.index === index ? { ...s, locked: !s.locked } : s) }
}

export function removeShot(plan: MontagePlan, index: number): MontagePlan {
  if (plan.shots.length <= 1) return plan
  const at = plan.shots.findIndex((s) => s.index === index)
  if (at < 0) return plan
  const removed = plan.shots[at]
  const shots = plan.shots.filter((s) => s.index !== index).map((s) => ({ ...s }))
  if (at === 0) { shots[0].start_frame = 0; shots[0].start_ms = 0; shots[0].start_beat = -1 }
  else { shots[at - 1].end_frame = removed.end_frame; shots[at - 1].end_ms = removed.end_ms; shots[at - 1].end_beat = removed.end_beat }
  const alternatives = shots.some((s) => s.moment === removed.moment) ? plan.alternatives : [removed.moment, ...plan.alternatives]
  return { ...plan, shots: shots.map((s, i) => ({ ...s, index: i })), alternatives }
}

/** Locked shots as (start frame, moment): Regenerate keeps them on the slot that starts there. */
export function lockedMoments(plan: MontagePlan): Array<{ frame: number; moment: string }> {
  return plan.shots.filter((s) => s.locked).map((s) => ({ frame: s.start_frame, moment: s.moment }))
}
