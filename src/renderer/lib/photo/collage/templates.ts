/**
 * Collage templates for Stills.
 *
 * A template is a canvas of one or more slides laid side by side (a carousel
 * swipes across them, so frames may cross slide edges and connect), with photo
 * cells and text layers. All geometry is in slide units: x in [0, slides],
 * y in [0, 1], so 0.5 is half a slide's width or height. Lengths that are not
 * positions (text size, outline width, mats) are in slide-height units.
 *
 * Two families live here: the cinematic set (film language that fits stills
 * pulled from clips) and the designed set in ./designed.ts, which is authored
 * in exact pixels on a 1080 × 1350 grid and converted to slide units once.
 */

import { DESIGNED_TEMPLATES, pxTemplate } from './designed'
import { withSafeCaptions } from './safe-area'
import { STORY_DESIGNS, STORY_HEIGHT, STORY_SAFE_BOTTOM, STORY_SAFE_TOP, STORY_WIDTH } from './story'

export type CollageFont = 'title' | 'subtitle' | 'mono' | 'display' | 'label' | 'caption' | 'grotesk' | 'serif'

export type CollageCategory = 'simple' | 'editorial' | 'film' | 'frames' | 'scrapbook' | 'moodboard' | 'hero' | 'carousel' | 'cinematic'

/** A card under a photo (polaroid, print border), in slide-height units around the photo. */
export interface CollageMat {
  top: number
  right: number
  bottom: number
  left: number
  color: string
  /** Soft drop shadow under the card. */
  shadow?: boolean
}

export interface CollageCell {
  x: number
  y: number
  w: number
  h: number
  /** Corner radius in slide-width units. */
  radius?: number
  /** Which photo fills this cell (index into the photo slots). */
  photo: number
  /** 'background' cells are drawn first, under everything else (full-bleed photos under insets). */
  layer?: 'background'
  /** A thin frame line, centred on the cell edge so touching frames share one line. */
  outline?: { width: number; color: string }
  /** Degrees clockwise, around the cell centre (scrapbook prints). */
  angle?: number
  mat?: CollageMat
}

export interface CollageText {
  /** Slot key, so the user's text survives switching templates that share it. */
  key: string
  /** Shown in the text editor; defaults to a name derived from the key. */
  label?: string
  default: string
  /** Anchor x: the left edge, centre or right edge of the text, by `align`. */
  x: number
  /** Centre line of the text, or its cap top when `anchor` is 'top'. */
  y: number
  /** Max width in slide units; text is fitted (shrunk) or wrapped to it. */
  w: number
  /** Font size in slide-height units. */
  size: number
  font: CollageFont
  align: 'left' | 'center' | 'right'
  color: string
  /** Letter spacing in em. */
  tracking?: number
  uppercase?: boolean
  /** Black shadow for text drawn over photos: true for subtitles, 'soft' for small labels. */
  shadow?: boolean | 'soft'
  /** 'top': `y` is where the capitals start (designed templates measure captions this way). */
  anchor?: 'middle' | 'top'
  /** Wrap onto more lines inside `w` instead of shrinking. */
  wrap?: boolean
  /** Line height as a multiple of the size. */
  lineHeight?: number
  /** Degrees clockwise around the anchor point. */
  angle?: number
  /** A font from the text tool's library (lib/text/fonts), in place of `font`. */
  fontId?: string
}

/** The user's style for one text: what the caption editor changes. */
export interface CollageTextStyle {
  font?: CollageFont
  /** A library font chosen in the caption editor; clear it to go back to `font`. */
  fontId?: string | null
  /** Slide-height units, like CollageText.size. */
  size?: number
  align?: CollageText['align']
  color?: string
}

/** Decorations drawn by the compositor (timecodes, frame numbers, sprocket holes, paper panels). */
export interface CollageDecor {
  kind: 'timecode' | 'frame-number' | 'sprockets' | 'edge-print' | 'panel'
  x: number
  y: number
  w: number
  h: number
  /** For per-cell marks: the cell they label. */
  cell?: number
  /** Fill for panels, ink for marks. */
  color?: string
  /** Soft drop shadow under a panel. */
  shadow?: boolean
}

export type CollageFormat = 'post' | 'square' | 'story'

export interface CollageTemplate {
  id: string
  name: string
  description: string
  format: CollageFormat
  category: CollageCategory
  /** Slides side by side; > 1 is an Instagram carousel that swipes seamlessly. */
  slides: number
  background: string
  /** The background is plain paper the user may recolour (no full-bleed photo covers it). */
  paper?: boolean
  /** Number of distinct photos the template takes. Photo 0 is the background or hero when there is one. */
  photos: number
  cells: CollageCell[]
  texts: CollageText[]
  decor?: CollageDecor[]
  /** Film grain over the whole canvas, 0..1. */
  grain?: number
  /** Plain edge-to-edge layouts, listed first. */
  simple?: boolean
  /** Slide size in pixels when it is not the format's default (designed templates: 1080 × 1350). */
  size?: { width: number; height: number }
  /** Frames may overlap on purpose (scrapbook prints). */
  overlap?: boolean
  /**
   * Stories: the band (top, bottom in slide-height units) clear of Instagram's overlays.
   * A frame reaching past it is cropped so the photo's focus lands inside the band.
   */
  safeBand?: [number, number]
}

/** The two shapes a collage can be made in: a 4:5 feed post (or the template's own square) and a 9:16 Story. */
export type CollageRatio = 'post' | 'story'

/** Slide size in pixels per format (Instagram's recommended sizes, at 1440 wide). */
export const SLIDE_SIZE: Record<CollageFormat, { width: number; height: number }> = {
  post: { width: 1440, height: 1800 },
  square: { width: 1440, height: 1440 },
  story: { width: 1440, height: 2560 }
}

const SCOPE = 2.39 // anamorphic widescreen
const WIDE = 16 / 9
const BLACK = '#0a0a0b'
const WHITE = '#f4f2ee'
const SUB = '#fff7d6' // warm subtitle white

/** A frame of the given aspect ratio, `w` slide-widths wide, on a slide of `slideAspect` (w/h). */
function frame(x: number, y: number, w: number, aspect: number, slideAspect: number, photo: number, radius = 0): CollageCell {
  return { x, y, w, h: (w / aspect) * slideAspect, photo, radius }
}

const POST = 1440 / 1800
const STORY = 1440 / 2560

/** Edge-to-edge rows (stack) or columns, no gaps. */
function strips(n: number, direction: 'rows' | 'columns'): CollageCell[] {
  return Array.from({ length: n }, (_, i) => direction === 'rows'
    ? { x: 0, y: i / n, w: 1, h: 1 / n, photo: i }
    : { x: i / n, y: 0, w: 1 / n, h: 1, photo: i })
}

/** Edge-to-edge grid, filled row by row, no gaps. */
function grid(cols: number, rows: number): CollageCell[] {
  return Array.from({ length: cols * rows }, (_, i) => ({ x: (i % cols) / cols, y: Math.floor(i / cols) / rows, w: 1 / cols, h: 1 / rows, photo: i }))
}

function simple(id: string, name: string, description: string, format: CollageFormat, cells: CollageCell[]): CollageTemplate {
  return { id, name, description, format, category: 'simple', slides: 1, background: BLACK, photos: cells.length, cells, texts: [], simple: true }
}

const SIMPLE_TEMPLATES: CollageTemplate[] = [
  simple('stack-2', 'Stack 2', 'Two photos stacked edge to edge.', 'post', strips(2, 'rows')),
  simple('stack-3', 'Stack 3', 'Three photos stacked edge to edge.', 'post', strips(3, 'rows')),
  simple('stack-4', 'Stack 4', 'Four photos stacked edge to edge.', 'post', strips(4, 'rows')),
  simple('side-by-side', 'Side by Side', 'Two photos side by side, no gap.', 'square', strips(2, 'columns')),
  simple('columns-3', 'Three Columns', 'Three tall photos side by side, no gap.', 'post', strips(3, 'columns')),
  simple('grid-4', 'Grid 4', 'Four photos in a 2 × 2 grid, no gaps.', 'square', grid(2, 2)),
  simple('one-plus-two', 'One + Two', 'One large photo on top, two below, no gaps.', 'post', [
    { x: 0, y: 0, w: 1, h: 0.6, photo: 0 }, { x: 0, y: 0.6, w: 0.5, h: 0.4, photo: 1 }, { x: 0.5, y: 0.6, w: 0.5, h: 0.4, photo: 2 }
  ]),
  simple('grid-6', 'Grid 6', 'Six photos in a 2 × 3 grid, no gaps.', 'post', grid(2, 3)),
  simple('story-stack-3', 'Story Stack', 'Three photos stacked edge to edge on a story.', 'story', strips(3, 'rows'))
]

const ALL_TEMPLATES: readonly CollageTemplate[] = [
  ...SIMPLE_TEMPLATES,
  ...DESIGNED_TEMPLATES,
  {
    id: 'widescreen-trio',
    name: 'Widescreen Trio',
    description: 'Three widescreen frames stacked on black, each with a line of dialogue.',
    format: 'post', category: 'cinematic', slides: 1, background: BLACK, photos: 3, grain: 0.18,
    // Three 2.39:1 frames, 0.8 wide (0.268 tall), each with a subtitle line below.
    cells: [0, 1, 2].map((i) => frame(0.1, 0.05 + i * 0.315, 0.8, SCOPE, POST, i)),
    texts: [0, 1, 2].map((i) => ({
      key: (['subtitle1', 'subtitle2', 'subtitle3'] as const)[i], default: ['I wasn’t ready.', 'Neither was I.', 'Then let’s go.'][i],
      x: 0.5, y: 0.05 + i * 0.315 + 0.8 / SCOPE * POST + 0.026, w: 0.86, size: 0.022, font: 'subtitle', align: 'center', color: SUB
    } satisfies CollageText))
  },
  {
    id: 'opening-title',
    name: 'Opening Title',
    description: 'One widescreen frame with a serif title above and a credit line below.',
    format: 'post', category: 'cinematic', slides: 1, background: BLACK, photos: 1, grain: 0.2,
    cells: [frame(0.05, 0.3, 0.9, SCOPE, POST, 0)],
    texts: [
      { key: 'title', default: 'The Long Weekend', x: 0.5, y: 0.2, w: 0.86, size: 0.075, font: 'title', align: 'center', color: WHITE },
      { key: 'credit', default: 'A film by you', x: 0.5, y: 0.3 + 0.9 / SCOPE * POST + 0.06, w: 0.8, size: 0.018, font: 'label', align: 'center', color: '#b9b6ae', tracking: 0.35, uppercase: true }
    ]
  },
  {
    id: 'storyboard',
    name: 'Storyboard',
    description: 'Six 16:9 panels with timecodes and a scene header, like a shot list.',
    format: 'post', category: 'cinematic', slides: 1, background: '#f1eee6', photos: 6,
    cells: [0, 1, 2, 3, 4, 5].map((i) => frame(0.06 + (i % 2) * 0.46, 0.13 + Math.floor(i / 2) * 0.285, 0.42, WIDE, POST, i, 0.008)),
    texts: [
      { key: 'scene', default: 'Scene 01 · Interior · Night', x: 0.06, y: 0.075, w: 0.88, size: 0.022, font: 'mono', align: 'left', color: '#2a2a2a', uppercase: true, tracking: 0.08 }
    ],
    decor: [0, 1, 2, 3, 4, 5].map((i) => ({ kind: 'timecode' as const, cell: i, x: 0.06 + (i % 2) * 0.46, y: 0.13 + Math.floor(i / 2) * 0.285 + 0.42 / WIDE * POST + 0.012, w: 0.42, h: 0.02 }))
  },
  {
    id: 'two-shot',
    name: 'Two Shot',
    description: 'Two 16:9 frames with subtitles over the picture, like a scene in conversation.',
    format: 'post', category: 'cinematic', slides: 1, background: BLACK, photos: 2, grain: 0.16,
    cells: [frame(0, 0.06, 1, WIDE, POST, 0), frame(0, 0.06 + 1 / WIDE * POST + 0.02, 1, WIDE, POST, 1)],
    texts: [
      { key: 'subtitle1', default: 'Did you see that?', x: 0.5, y: 0.06 + 1 / WIDE * POST - 0.05, w: 0.86, size: 0.028, font: 'subtitle', align: 'center', color: SUB, shadow: true },
      { key: 'subtitle2', default: 'I saw everything.', x: 0.5, y: 0.06 + 2 / WIDE * POST + 0.02 - 0.05, w: 0.86, size: 0.028, font: 'subtitle', align: 'center', color: SUB, shadow: true }
    ]
  },
  {
    id: 'film-strip',
    name: 'Film Strip',
    description: 'Four frames on a strip of film with sprocket holes and frame numbers, for stories.',
    format: 'story', category: 'cinematic', slides: 1, background: '#121110', photos: 4, grain: 0.22,
    // Four 3:2 frames, 0.6 wide (0.225 tall), 0.245 apart.
    cells: [0, 1, 2, 3].map((i) => frame(0.2, 0.02 + i * 0.245, 0.6, 3 / 2, STORY, i, 0.006)),
    texts: [],
    decor: [
      { kind: 'sprockets', x: 0.04, y: 0, w: 0.07, h: 1 },
      { kind: 'sprockets', x: 0.89, y: 0, w: 0.07, h: 1 },
      ...[0, 1, 2, 3].map((i) => ({ kind: 'frame-number' as const, cell: i, x: 0.2, y: 0.02 + i * 0.245 + 0.6 / 1.5 * STORY + 0.002, w: 0.6, h: 0.014 }))
    ]
  },
  {
    id: 'diptych',
    name: 'Diptych',
    description: 'Two tall frames side by side with a thin gap and a small caption.',
    format: 'square', category: 'cinematic', slides: 1, background: BLACK, photos: 2, grain: 0.12,
    cells: [{ x: 0.04, y: 0.06, w: 0.45, h: 0.8, photo: 0 }, { x: 0.51, y: 0.06, w: 0.45, h: 0.8, photo: 1 }],
    texts: [{ key: 'caption', default: 'Before / After', x: 0.5, y: 0.92, w: 0.9, size: 0.03, font: 'title', align: 'center', color: WHITE }]
  },
  {
    id: 'contact-sheet',
    name: 'Contact Sheet',
    description: 'Twelve small frames with frame numbers and edge print, like a developed roll.',
    format: 'post', category: 'cinematic', slides: 1, background: '#0d0d0c', photos: 12, grain: 0.2,
    cells: Array.from({ length: 12 }, (_, i) => frame(0.05 + (i % 3) * 0.305, 0.08 + Math.floor(i / 3) * 0.215, 0.29, 3 / 2, POST, i)),
    texts: [],
    decor: [
      { kind: 'edge-print', x: 0.05, y: 0.035, w: 0.9, h: 0.02 },
      ...Array.from({ length: 12 }, (_, i) => ({ kind: 'frame-number' as const, cell: i, x: 0.05 + (i % 3) * 0.305, y: 0.08 + Math.floor(i / 3) * 0.215 + 0.29 / 1.5 * POST + 0.008, w: 0.29, h: 0.014 }))
    ]
  },
  {
    id: 'reel-cover',
    name: 'Reel Cover',
    description: 'A widescreen frame centred on a tall cover with a bold title, for Reels and stories.',
    format: 'story', category: 'cinematic', slides: 1, background: BLACK, photos: 1, grain: 0.16,
    cells: [frame(0, 0.36, 1, SCOPE, STORY, 0)],
    texts: [
      { key: 'title', default: 'NIGHT SHIFT', x: 0.5, y: 0.3, w: 0.9, size: 0.06, font: 'display', align: 'center', color: WHITE, tracking: 0.02 },
      { key: 'credit', default: 'Episode one', x: 0.5, y: 0.36 + 1 / SCOPE * STORY + 0.04, w: 0.8, size: 0.018, font: 'label', align: 'center', color: '#b9b6ae', tracking: 0.3, uppercase: true }
    ]
  },
  {
    id: 'panorama',
    name: 'Panorama',
    description: 'One photo across three slides that swipe as a single seamless picture.',
    format: 'post', category: 'carousel', slides: 3, background: BLACK, photos: 1,
    cells: [{ x: 0, y: 0, w: 3, h: 1, photo: 0 }],
    texts: []
  },
  {
    id: 'seamless-story',
    name: 'Seamless Story',
    description: 'A three-slide carousel where frames cross the slide edges, so each swipe continues the scene.',
    format: 'post', category: 'carousel', slides: 3, background: BLACK, photos: 3, grain: 0.16,
    // Frame 1 spans slides 1–2, frame 2 spans slides 2–3, frame 3 closes on slide 3.
    cells: [
      frame(0.08, 0.16, 1.5, WIDE, POST, 0),
      frame(1.66, 0.08, 0.9, WIDE, POST, 1),
      frame(2.3, 0.5, 0.6, 1, POST, 2)
    ],
    texts: [
      { key: 'title', default: 'Somewhere new', x: 0.08, y: 0.09, w: 0.9, size: 0.05, font: 'title', align: 'left', color: WHITE },
      { key: 'subtitle1', default: 'We kept driving.', x: 0.83, y: 0.16 + 1.5 / WIDE * POST + 0.05, w: 1.2, size: 0.026, font: 'subtitle', align: 'center', color: SUB }
    ]
  }
]

const STORY_BAND: [number, number] = [STORY_SAFE_TOP / STORY_HEIGHT, STORY_SAFE_BOTTOM / STORY_HEIGHT]

/** The Story version of a template: its own 1080 × 1920 geometry (story.ts) with the template's name and look. */
function storyVersion(t: CollageTemplate): CollageTemplate {
  const d = STORY_DESIGNS[t.id]
  if (!d) throw new Error(`Collage template ${t.id} has no Story version`)
  const built = pxTemplate({ id: t.id, name: t.name, description: t.description, category: t.category, background: d.background ?? t.background, paper: t.paper, overlap: t.overlap, grain: d.grain ?? t.grain, slides: d.slides ?? t.slides, cells: d.cells, texts: d.texts, decor: d.decor }, { width: STORY_WIDTH, height: STORY_HEIGHT, format: 'story' })
  return withSafeCaptions({ ...built, ...(t.simple && { simple: true }), safeBand: STORY_BAND })
}

/**
 * Every template, its captions kept clear of the profile-grid crop (safe-area.ts). Templates
 * that were always Stories are their Story version in both ratios.
 */
export const COLLAGE_TEMPLATES: readonly CollageTemplate[] = ALL_TEMPLATES.map((t) => (t.format === 'story' ? storyVersion(t) : withSafeCaptions(t)))

/** Story versions by id (same ids, slots, cells and text keys as the 4:5 templates). */
const STORY_TEMPLATES: ReadonlyMap<string, CollageTemplate> = new Map(COLLAGE_TEMPLATES.map((t) => [t.id, t.format === 'story' ? t : storyVersion(t)]))

export function getCollageTemplate(id: string, ratio: CollageRatio = 'post'): CollageTemplate | undefined {
  const t = COLLAGE_TEMPLATES.find((x) => x.id === id)
  return t && templateForRatio(t, ratio)
}

/** The template in the chosen ratio: itself for a post, its Story version for a Story. */
export function templateForRatio(t: CollageTemplate, ratio: CollageRatio): CollageTemplate {
  return ratio === 'story' ? STORY_TEMPLATES.get(t.id) ?? t : t
}

/** True for templates that are Stories in both ratios (they were designed as Stories). */
export function isStoryOnly(t: CollageTemplate): boolean {
  return ALL_TEMPLATES.some((x) => x.id === t.id && x.format === 'story')
}

/** Gallery sections, in order. */
export const COLLAGE_CATEGORIES: readonly { id: CollageCategory; label: string }[] = [
  { id: 'simple', label: 'Simple' },
  { id: 'editorial', label: 'Editorial' },
  { id: 'frames', label: 'Framed on a photo' },
  { id: 'film', label: 'Film strips & contact sheets' },
  { id: 'hero', label: 'Hero + photos' },
  { id: 'moodboard', label: 'Mood boards' },
  { id: 'scrapbook', label: 'Scrapbook' },
  { id: 'carousel', label: 'Carousel' },
  { id: 'cinematic', label: 'Cinematic' }
]

/**
 * Templates ordered for a set of `count` photos: exact fits first (designed
 * ones before the rest), then the nearest counts that use every photo, then
 * those that leave photos out.
 */
export function templatesForCount(count: number, templates: readonly CollageTemplate[] = COLLAGE_TEMPLATES): CollageTemplate[] {
  const rank = (t: CollageTemplate): number => {
    if (t.photos === count) return t.size && t.format === 'post' ? 0 : 1
    if (t.photos > count) return 2 + (t.photos - count)
    return 100 + (count - t.photos)
  }
  return [...templates].sort((a, b) => rank(a) - rank(b))
}
