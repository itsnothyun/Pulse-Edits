/**
 * Designed collage templates, authored in exact pixels on a 1080 × 1350 grid
 * (Instagram 4:5) and converted to slide units once, at load.
 *
 * The first eight recreate the geometry of common carousel layouts measured
 * from reference slides (positions, proportions, caption placement); the rest
 * are our own. docs/collage-design-notes.md has the measurements, the design
 * critique behind them and every place we corrected the references (centring,
 * equal gutters, shared frame lines).
 *
 * Conventions: photo 0 is the background or hero (selections fill it first);
 * captions are 20 px Geist with their cap top at `y`; margins sit outside the
 * 34 px each side that Instagram's 3:4 profile grid crops from a 4:5 post.
 */
import type { CollageCategory, CollageCell, CollageDecor, CollageFont, CollageTemplate, CollageText } from './templates'

export const DESIGN_WIDTH = 1080
export const DESIGN_HEIGHT = 1350

/** Ink for captions on paper, and the paper itself. */
const INK = '#1c1c1c'
const WHITE = '#ffffff'
const LINE = '#111111'
const CAPTION = 20

export interface PxCell {
  x: number; y: number; w: number; h: number
  photo: number
  layer?: 'background'
  /** Frame line width in px. */
  outline?: number
  outlineColor?: string
  angle?: number
  /** Corner radius in px. */
  radius?: number
  /** Polaroid-style card around the photo, px. */
  mat?: { top: number; right: number; bottom: number; left: number; color: string; shadow?: boolean }
}

export interface PxText {
  key: string
  label?: string
  text: string
  /** Left edge, centre or right edge by `align`. */
  x: number
  /** Cap top (anchor 'top', the default) or centre line. */
  y: number
  w: number
  /** px */
  size?: number
  font?: CollageFont
  align?: CollageText['align']
  color?: string
  shadow?: boolean | 'soft'
  wrap?: boolean
  lineHeight?: number
  angle?: number
  tracking?: number
  uppercase?: boolean
  anchor?: 'top' | 'middle'
}

export interface PxDecor { kind: CollageDecor['kind']; x: number; y: number; w: number; h: number; cell?: number; color?: string; shadow?: boolean }

export interface Design {
  id: string
  name: string
  description: string
  category: CollageCategory
  slides?: number
  background: string
  paper?: boolean
  overlap?: boolean
  grain?: number
  cells: PxCell[]
  texts?: PxText[]
  decor?: PxDecor[]
}

/**
 * A template authored in whole pixels on a `width` × `height` slide, converted to slide units.
 * Post designs use 1080 × 1350; Story versions (./story.ts) use 1080 × 1920.
 */
export function pxTemplate(d: Design, canvas: { width: number; height: number; format: CollageTemplate['format'] }): CollageTemplate {
  const X = (v: number): number => v / canvas.width
  const Y = (v: number): number => v / canvas.height
  const cells: CollageCell[] = d.cells.map((c) => ({
    x: X(c.x), y: Y(c.y), w: X(c.w), h: Y(c.h), photo: c.photo,
    ...(c.layer && { layer: c.layer }),
    ...(c.outline && { outline: { width: Y(c.outline), color: c.outlineColor ?? LINE } }),
    ...(c.angle && { angle: c.angle }),
    ...(c.radius && { radius: X(c.radius) }),
    ...(c.mat && { mat: { top: Y(c.mat.top), right: Y(c.mat.right), bottom: Y(c.mat.bottom), left: Y(c.mat.left), color: c.mat.color, shadow: c.mat.shadow } })
  }))
  const texts: CollageText[] = (d.texts ?? []).map((t) => ({
    key: t.key, label: t.label, default: t.text,
    x: X(t.x), y: Y(t.y), w: X(t.w), size: Y(t.size ?? CAPTION),
    font: t.font ?? 'caption', align: t.align ?? 'left', color: t.color ?? INK,
    anchor: t.anchor ?? 'top',
    ...(t.shadow && { shadow: t.shadow }),
    ...(t.wrap && { wrap: true }),
    ...(t.lineHeight && { lineHeight: t.lineHeight }),
    ...(t.angle && { angle: t.angle }),
    ...(t.tracking && { tracking: t.tracking }),
    ...(t.uppercase && { uppercase: true })
  }))
  const decor: CollageDecor[] = (d.decor ?? []).map((k) => ({ kind: k.kind, x: X(k.x), y: Y(k.y), w: X(k.w), h: Y(k.h), cell: k.cell, color: k.color, shadow: k.shadow }))
  return {
    id: d.id, name: d.name, description: d.description, category: d.category,
    format: canvas.format, size: { width: canvas.width, height: canvas.height },
    slides: d.slides ?? 1, background: d.background, paper: d.paper, overlap: d.overlap, grain: d.grain,
    photos: new Set(d.cells.map((c) => c.photo)).size,
    cells, texts, ...(decor.length > 0 && { decor })
  }
}

function designed(d: Design): CollageTemplate {
  return pxTemplate(d, { width: DESIGN_WIDTH, height: DESIGN_HEIGHT, format: 'post' })
}

/** A small caption: 20 px Geist, cap top at y. Dark on paper; white with a soft shadow on photos. */
export function cap(key: string, text: string, x: number, y: number, opts: Partial<PxText> = {}): PxText {
  return { key, text, x, y, w: 320, ...opts }
}
export function onPhoto(key: string, text: string, x: number, y: number, opts: Partial<PxText> = {}): PxText {
  return cap(key, text, x, y, { color: WHITE, shadow: 'soft', ...opts })
}

/** `n` cells in a row or column at a fixed pitch. */
export function run(n: number, first: number, x: number, y: number, w: number, h: number, step: number, axis: 'x' | 'y', extra: Partial<PxCell> = {}): PxCell[] {
  return Array.from({ length: n }, (_, i) => ({ x: axis === 'x' ? x + i * step : x, y: axis === 'y' ? y + i * step : y, w, h, photo: first + i, ...extra }))
}

export const POLAROID = { top: 20, right: 20, bottom: 84, left: 20, color: '#fbfbf8', shadow: true }

/** A rotated print with a caption written on its bottom margin, both turned about the photo's centre. */
export function print(photo: number, x: number, y: number, w: number, h: number, angle: number, key: string, text: string): { cell: PxCell; text: PxText } {
  const cx = x + w / 2, cy = y + h / 2
  const px = cx, py = y + h + POLAROID.bottom / 2
  const t = (angle * Math.PI) / 180
  const tx = cx + (px - cx) * Math.cos(t) - (py - cy) * Math.sin(t)
  const ty = cy + (px - cx) * Math.sin(t) + (py - cy) * Math.cos(t)
  return {
    cell: { x, y, w, h, photo, angle, mat: POLAROID },
    text: { key, text, x: Math.round(tx), y: Math.round(ty), w: w - 24, size: 30, font: 'title', align: 'center', color: '#2a2a2a', anchor: 'middle', angle }
  }
}

const SCRAPBOOK = [
  print(0, 96, 104, 400, 400, -4, 'note1', 'us, again'),
  print(1, 584, 170, 400, 400, 3, 'note2', 'the view'),
  print(2, 116, 712, 400, 400, 2.5, 'note3', 'dinner'),
  print(3, 572, 762, 400, 400, -3.5, 'note4', 'home')
]
const PAIR = [
  print(0, 120, 150, 440, 520, -5, 'note1', 'then'),
  print(1, 520, 600, 440, 520, 4, 'note2', 'now')
]

export const DESIGNED_TEMPLATES: readonly CollageTemplate[] = [
  // ── Measured from the reference slides (see docs/collage-design-notes.md) ──
  designed({
    id: 'postcard', name: 'Postcard', category: 'editorial', background: WHITE, paper: true,
    description: 'A full-width photo over white, a centred inset below, and two small captions.',
    cells: [{ x: 0, y: 0, w: 1080, h: 700, photo: 0 }, { x: 324, y: 842, w: 432, h: 328, photo: 1 }],
    texts: [
      cap('caption1', 'slow mornings by the water,\nnowhere else to be.', 64, 794, { w: 360, wrap: true, lineHeight: 1.55, label: 'Caption above' }),
      cap('caption2', 'and the salt in the air.', 980, 1222, { align: 'right', label: 'Caption below' })
    ]
  }),
  designed({
    id: 'side-notes', name: 'Side Notes', category: 'editorial', background: WHITE, paper: true,
    description: 'White left half with scattered notes and a small inset; a full-height photo on the right.',
    cells: [{ x: 540, y: 0, w: 540, h: 1350, photo: 0 }, { x: 96, y: 522, w: 312, h: 390, photo: 1 }],
    texts: [
      cap('note1', 'sunday', 46, 48),
      cap('note2', 'late', 418, 260, { align: 'right' }),
      cap('note3', 'the gallery', 96, 496),
      cap('note4', 'room four', 408, 922, { align: 'right' }),
      cap('note5', 'old town', 96, 1108),
      cap('note6', '4 p.m.', 490, 1300, { align: 'right' })
    ]
  }),
  designed({
    id: 'twin-halves', name: 'Twin Halves', category: 'editorial', background: WHITE,
    description: 'Two full-height halves with small labels placed over the pictures.',
    cells: [{ x: 0, y: 0, w: 540, h: 1350, photo: 0 }, { x: 540, y: 0, w: 540, h: 1350, photo: 1 }],
    texts: [
      onPhoto('label1', 'iced latte', 82, 720),
      onPhoto('label2', 'refill', 432, 892, { w: 100 }),
      onPhoto('label3', 'second cup', 62, 976),
      onPhoto('label4', 'upstairs', 652, 466),
      onPhoto('label5', 'the counter', 766, 566, { w: 240 }),
      onPhoto('label6', 'later', 922, 662, { w: 120 })
    ]
  }),
  designed({
    id: 'film-row', name: 'Film Row', category: 'frames', background: '#111111',
    description: 'A background photo on top, a large photo below, and a row of four squares across the seam.',
    cells: [
      { x: 0, y: 0, w: 1080, h: 580, photo: 0, layer: 'background' },
      { x: 0, y: 580, w: 1080, h: 770, photo: 1, layer: 'background' },
      ...run(4, 2, 144, 580, 180, 180, 204, 'x')
    ],
    texts: [
      onPhoto('label1', 'arrival', 144, 556),
      onPhoto('label2', 'the walk', 348, 772),
      onPhoto('label3', 'detail', 552, 556),
      onPhoto('label4', 'last light', 756, 772, { w: 280 })
    ]
  }),
  designed({
    id: 'contact-band', name: 'Contact Band', category: 'film', background: WHITE, paper: true,
    description: 'Four numbered frames on a white band over a full-width photo.',
    cells: [{ x: 0, y: 656, w: 1080, h: 694, photo: 0 }, ...run(4, 1, 96, 196, 220, 280, 223, 'x')],
    texts: [
      cap('label1', '(1) morning', 96, 486),
      cap('label2', '(2) market', 319, 176),
      cap('label3', '(3) harbour', 542, 486),
      cap('label4', '(4) home', 765, 176, { w: 280 })
    ]
  }),
  designed({
    id: 'window-grid', name: 'Window Grid', category: 'frames', background: '#111111',
    description: 'Four outlined frames in a centred 2 × 2 grid over a background photo.',
    cells: [
      { x: 0, y: 0, w: 1080, h: 1350, photo: 0, layer: 'background' },
      { x: 328, y: 424, w: 200, h: 252, photo: 1, outline: 4 },
      { x: 552, y: 424, w: 200, h: 252, photo: 2, outline: 4 },
      { x: 328, y: 700, w: 200, h: 252, photo: 3, outline: 4 },
      { x: 552, y: 700, w: 200, h: 252, photo: 4, outline: 4 }
    ],
    texts: [
      onPhoto('label1', 'this week', 328, 400),
      onPhoto('label2', 'a few', 110, 681),
      onPhoto('label3', 'favourites', 970, 681, { align: 'right' }),
      onPhoto('label4', 'and food', 752, 964, { align: 'right' })
    ]
  }),
  designed({
    id: 'film-column', name: 'Film Column', category: 'film', background: '#111111',
    description: 'A centred strip of four outlined frames over a background photo, labels beside it.',
    cells: [{ x: 0, y: 0, w: 1080, h: 1350, photo: 0, layer: 'background' }, ...run(4, 1, 440, 171, 200, 252, 252, 'y', { outline: 4 })],
    texts: [
      onPhoto('label1', 'what I wore', 408, 290, { align: 'right' }),
      onPhoto('label2', 'the project', 672, 542),
      onPhoto('label3', 'posing', 408, 794, { align: 'right' }),
      onPhoto('label4', 'green tea', 672, 1046)
    ]
  }),
  designed({
    id: 'side-reel', name: 'Side Reel', category: 'hero', background: WHITE, paper: true,
    description: 'A thin column of four small frames beside one tall photo (good for phone screenshots).',
    cells: [{ x: 424, y: 0, w: 656, h: 1350, photo: 0 }, ...run(4, 1, 122, 298, 180, 184, 196, 'y')],
    texts: [
      cap('label1', 'on repeat', 122, 274),
      cap('label2', 'lately', 302, 1080, { align: 'right', w: 240 })
    ]
  }),

  // ── Our own, on the same grid ──
  designed({
    id: 'cover-story', name: 'Cover Story', category: 'editorial', background: '#111111',
    description: 'A magazine cover: one photo, a large masthead and two cover lines.',
    cells: [{ x: 0, y: 0, w: 1080, h: 1350, photo: 0, layer: 'background' }],
    texts: [
      { key: 'title', label: 'Masthead', text: 'Weekend', x: 540, y: 64, w: 952, size: 176, font: 'title', align: 'center', color: WHITE, shadow: 'soft' },
      { key: 'kicker', label: 'Issue line', text: 'Issue 04 — Winter', x: 540, y: 262, w: 600, size: 18, font: 'mono', align: 'center', color: WHITE, shadow: 'soft', uppercase: true, tracking: 0.2 },
      { key: 'headline', label: 'Cover line', text: 'The quiet\nseason', x: 64, y: 1112, w: 640, size: 56, font: 'grotesk', color: WHITE, shadow: 'soft', wrap: true, lineHeight: 1.05 },
      onPhoto('caption', 'Twelve places to slow down', 64, 1262, { w: 640, label: 'Caption' })
    ]
  }),
  designed({
    id: 'editorial-column', name: 'Editorial Column', category: 'editorial', background: '#f5f2ec', paper: true,
    description: 'A tall photo with a headline, a short text column and a second photo beside it.',
    cells: [{ x: 64, y: 64, w: 616, h: 1222, photo: 0 }, { x: 712, y: 830, w: 304, h: 456, photo: 1 }],
    texts: [
      { key: 'headline', label: 'Headline', text: 'Notes from\nthe coast', x: 712, y: 72, w: 304, size: 60, font: 'title', wrap: true, lineHeight: 1.0 },
      cap('body', 'Three days, one camera, and the long way home along the water.', 712, 236, { w: 296, wrap: true, lineHeight: 1.55, label: 'Text' }),
      { key: 'figure', label: 'Figure label', text: 'Fig. 2', x: 712, y: 804, w: 304, size: 16, font: 'mono', uppercase: true, tracking: 0.12, color: '#6b6b6b' }
    ]
  }),
  designed({
    id: 'gallery-wall', name: 'Gallery Wall', category: 'moodboard', background: WHITE, paper: true,
    description: 'Five photos hung on a 16 px grid with even white margins.',
    cells: [
      { x: 64, y: 64, w: 560, h: 700, photo: 0 },
      { x: 640, y: 64, w: 376, h: 340, photo: 1 },
      { x: 640, y: 420, w: 376, h: 344, photo: 2 },
      { x: 64, y: 780, w: 376, h: 506, photo: 3 },
      { x: 456, y: 780, w: 560, h: 506, photo: 4 }
    ]
  }),
  designed({
    id: 'mood-board', name: 'Mood Board', category: 'moodboard', background: '#efebe4', paper: true,
    description: 'Six photos in an asymmetric board with a title and a volume mark.',
    cells: [
      { x: 48, y: 140, w: 590, h: 700, photo: 0 },
      { x: 650, y: 140, w: 382, h: 344, photo: 1 },
      { x: 650, y: 496, w: 382, h: 344, photo: 2 },
      { x: 48, y: 852, w: 290, h: 450, photo: 3 },
      { x: 350, y: 852, w: 288, h: 450, photo: 4 },
      { x: 650, y: 852, w: 382, h: 450, photo: 5 }
    ],
    texts: [
      { key: 'title', label: 'Title', text: 'Mood, December', x: 48, y: 56, w: 700, size: 56, font: 'title' },
      { key: 'mark', label: 'Volume mark', text: 'Vol. 01', x: 1032, y: 76, w: 240, size: 16, font: 'mono', align: 'right', uppercase: true, tracking: 0.12, color: '#6b6b6b' }
    ]
  }),
  designed({
    id: 'scrapbook', name: 'Scrapbook', category: 'scrapbook', background: '#f3efe6', paper: true, overlap: true,
    description: 'Four tilted prints with handwritten-style notes on their margins.',
    cells: SCRAPBOOK.map((p) => p.cell),
    texts: SCRAPBOOK.map((p) => p.text)
  }),
  designed({
    id: 'polaroid-pair', name: 'Polaroid Pair', category: 'scrapbook', background: '#d8d0c2', paper: true, overlap: true,
    description: 'Two overlapping prints, then and now, on coloured paper.',
    cells: PAIR.map((p) => p.cell),
    texts: PAIR.map((p) => p.text)
  }),
  designed({
    id: 'photo-booth', name: 'Photo Booth', category: 'film', background: '#a8322d', paper: true,
    description: 'Four frames on a photo-booth strip with a date line at the bottom.',
    cells: run(4, 0, 408, 94, 264, 264, 276, 'y'),
    texts: [{ key: 'date', label: 'Date line', text: 'Sat 9:41 pm', x: 540, y: 1230, w: 260, size: 18, font: 'mono', align: 'center', anchor: 'middle', uppercase: true, tracking: 0.15, color: '#3a3a3a' }],
    decor: [{ kind: 'panel', x: 390, y: 76, w: 300, h: 1198, color: '#fbfbf8', shadow: true }]
  }),
  designed({
    id: 'proof-sheet', name: 'Proof Sheet', category: 'film', background: '#f4f2ee', paper: true,
    description: 'Nine numbered frames on a paper proof sheet with a roll header.',
    cells: Array.from({ length: 9 }, (_, i) => ({ x: 64 + (i % 3) * 326, y: 112 + Math.floor(i / 3) * 392, w: 300, h: 340, photo: i })),
    texts: [
      { key: 'roll', label: 'Roll', text: 'Roll 01 — 36 exp', x: 64, y: 64, w: 500, size: 16, font: 'mono', uppercase: true, tracking: 0.12, color: '#6b6b6b' },
      { key: 'stock', label: 'Film stock', text: 'Stills 400', x: 1016, y: 64, w: 400, size: 16, font: 'mono', align: 'right', uppercase: true, tracking: 0.12, color: '#6b6b6b' }
    ],
    decor: Array.from({ length: 9 }, (_, i) => ({ kind: 'frame-number' as const, cell: i, x: 64 + (i % 3) * 326, y: 112 + Math.floor(i / 3) * 392 + 352, w: 300, h: 16, color: '#8a8a8a' }))
  }),
  designed({
    id: 'hero-three', name: 'Hero + 3', category: 'hero', background: WHITE, paper: true,
    description: 'One large photo over three equal ones, 12 px gutters.',
    cells: [{ x: 48, y: 48, w: 984, h: 820, photo: 0 }, ...run(3, 1, 48, 880, 320, 422, 332, 'x')]
  }),
  designed({
    id: 'hero-four', name: 'Hero + 4', category: 'hero', background: '#f4f2ee', paper: true,
    description: 'A full-bleed photo on top, four squares and a title line below.',
    cells: [{ x: 0, y: 0, w: 1080, h: 900, photo: 0 }, ...run(4, 1, 48, 924, 237, 237, 249, 'x')],
    texts: [
      { key: 'title', label: 'Title', text: 'Field notes', x: 48, y: 1204, w: 640, size: 36, font: 'grotesk' },
      cap('caption', 'vol. 2', 1032, 1212, { align: 'right', label: 'Caption' })
    ]
  }),
  designed({
    id: 'hero-frames', name: 'Hero Frames', category: 'frames', background: '#111111',
    description: 'A background photo with a title and a row of five outlined squares.',
    cells: [{ x: 0, y: 0, w: 1080, h: 1350, photo: 0, layer: 'background' }, ...run(5, 1, 108, 1086, 160, 160, 176, 'x', { outline: 3, outlineColor: WHITE })],
    texts: [{ key: 'title', label: 'Title', text: 'the long way round', x: 540, y: 968, w: 900, size: 64, font: 'title', align: 'center', color: WHITE, shadow: 'soft' }]
  }),
  designed({
    id: 'negative-strip', name: 'Negative Strip', category: 'film', background: '#ece7dd', paper: true,
    description: 'Three frames on a strip of film across the middle, with a title above.',
    cells: run(3, 0, 44, 522, 320, 306, 336, 'x'),
    texts: [
      { key: 'title', label: 'Title', text: 'Roll one', x: 64, y: 160, w: 700, size: 72, font: 'title' },
      cap('caption', 'Three frames from a walk through town.', 64, 268, { w: 520, wrap: true, lineHeight: 1.55, label: 'Caption' }),
      { key: 'stock', label: 'Film stock', text: 'ISO 400 · 35 mm', x: 1016, y: 1240, w: 400, size: 16, font: 'mono', align: 'right', uppercase: true, tracking: 0.12, color: '#6b6b6b' }
    ],
    decor: [
      { kind: 'panel', x: 0, y: 470, w: 1080, h: 410, color: '#121212' },
      { kind: 'sprockets', x: 0, y: 482, w: 1080, h: 28 },
      { kind: 'sprockets', x: 0, y: 840, w: 1080, h: 28 }
    ]
  }),
  designed({
    id: 'span-two', name: 'Span Two', category: 'carousel', slides: 2, background: WHITE, paper: true,
    description: 'One wide photo across two slides, with a photo and a caption under each half.',
    cells: [{ x: 0, y: 0, w: 2160, h: 760, photo: 0 }, { x: 560, y: 824, w: 456, h: 462, photo: 1 }, { x: 1144, y: 824, w: 456, h: 462, photo: 2 }],
    texts: [
      { key: 'title', label: 'Title', text: 'Two days\nby the sea', x: 64, y: 832, w: 440, size: 64, font: 'title', wrap: true, lineHeight: 1.0 },
      cap('caption1', 'Swipe for the rest of the coast.', 64, 1000, { w: 420, wrap: true, lineHeight: 1.55, label: 'Caption, slide 1' }),
      cap('caption2', 'Low tide, late light.', 1632, 832, { w: 464, wrap: true, lineHeight: 1.55, label: 'Caption, slide 2' }),
      { key: 'count', label: 'Slide count', text: '02 / 02', x: 2096, y: 1270, w: 200, size: 16, font: 'mono', align: 'right', tracking: 0.12, color: '#6b6b6b' }
    ]
  }),
  designed({
    id: 'span-three', name: 'Span Three', category: 'carousel', slides: 3, background: '#111111',
    description: 'A panorama across three slides with one framed photo on each slide.',
    cells: [
      { x: 0, y: 0, w: 3240, h: 1350, photo: 0, layer: 'background' },
      { x: 120, y: 760, w: 360, h: 450, photo: 1, outline: 6, outlineColor: WHITE },
      { x: 1440, y: 200, w: 360, h: 450, photo: 2, outline: 6, outlineColor: WHITE },
      { x: 2760, y: 760, w: 360, h: 450, photo: 3, outline: 6, outlineColor: WHITE }
    ],
    texts: [
      { key: 'title', label: 'Title', text: 'Wide open', x: 120, y: 160, w: 840, size: 96, font: 'title', color: WHITE, shadow: 'soft' },
      onPhoto('label1', 'one', 120, 1230),
      onPhoto('label2', 'two', 1440, 168),
      onPhoto('label3', 'three', 2760, 1230)
    ]
  }),
  designed({
    id: 'gallery-walk', name: 'Gallery Walk', category: 'carousel', slides: 3, background: '#f4f2ee', paper: true,
    description: 'Five photos hung across three slides; two cross the seams so each swipe continues the wall.',
    cells: [
      { x: 64, y: 160, w: 800, h: 1000, photo: 0 },
      { x: 928, y: 420, w: 420, h: 520, photo: 1 },
      { x: 1412, y: 140, w: 560, h: 700, photo: 2 },
      { x: 1900, y: 900, w: 600, h: 380, photo: 3 },
      { x: 2580, y: 160, w: 596, h: 1000, photo: 4 }
    ],
    texts: [
      { key: 'title', label: 'Title', text: 'In the gallery', x: 64, y: 64, w: 800, size: 56, font: 'title' },
      ...[[64, 1176], [928, 956], [1412, 856], [1900, 1296], [2580, 1176]].map(([x, y], i) => ({
        key: `no${i + 1}`, label: `Label ${i + 1}`, text: `No. ${i + 1}`, x, y, w: 300, size: 16, font: 'mono' as const, uppercase: true, tracking: 0.12, color: '#6b6b6b'
      }))
    ]
  }),
  designed({
    id: 'seam-frame', name: 'Seam Frame', category: 'carousel', slides: 2, background: '#111111',
    description: 'One photo across two slides with a framed photo sitting on the seam.',
    cells: [{ x: 0, y: 0, w: 2160, h: 1350, photo: 0, layer: 'background' }, { x: 840, y: 375, w: 480, h: 600, photo: 1, outline: 8, outlineColor: WHITE }],
    texts: [onPhoto('label1', 'before', 64, 1266), onPhoto('label2', 'after', 2096, 1266, { align: 'right' })]
  })
]
