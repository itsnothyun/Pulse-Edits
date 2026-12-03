/**
 * Instagram Story (9:16) versions of every collage template, authored in whole pixels on
 * a 1080 × 1920 slide. Each one is a recomposition of its 4:5 (or square) template for the
 * tall canvas, not a stretch: the same character, the same photo slots in the same order,
 * the same cells in the same order (so a frame's crop carries over) and the same text keys.
 *
 * Story safe zones: Instagram draws the profile row and progress bar over the top ~250 px
 * and the reply bar over the bottom ~340 px. Small frames, captions and text sit inside the
 * band between (y 250–1580) and 34 px from each side; only full-bleed photos (photos that
 * touch the canvas edge) run under the bars, and their crop centres on the band
 * (`safeBand`, see layout.ts). docs/collage-design-notes.md has the rules and the table.
 *
 * Carousel templates become story sequences: N slides of 1080 × 1920 side by side, exported
 * as one file per story, with the wide picture continuing from story to story.
 */
import { cap, onPhoto, print, run, type Design, type PxCell, type PxDecor, type PxText } from './designed'

export const STORY_WIDTH = 1080
export const STORY_HEIGHT = 1920
/** Top of the band clear of Instagram's profile row and progress bar. */
export const STORY_SAFE_TOP = 250
/** Bottom of the band clear of the reply bar (1920 − 340). */
export const STORY_SAFE_BOTTOM = 1580

/** What a Story version sets; name, description, category and paper come from the 4:5 template. */
export type StoryDesign = Pick<Design, 'cells'> & Partial<Pick<Design, 'texts' | 'decor' | 'background' | 'grain' | 'slides'>>

const WHITE = '#ffffff'
const BLACK = '#0a0a0b'
const CINE_WHITE = '#f4f2ee'
const SUB = '#fff7d6'
const GREY = '#6b6b6b'
const BAND = STORY_SAFE_BOTTOM - STORY_SAFE_TOP

/** Row edges that give `n` rows equal height inside the safe band; the outer rows bleed to the canvas edges. */
function safeRows(n: number): number[] {
  return [0, ...Array.from({ length: n - 1 }, (_, k) => Math.round(STORY_SAFE_TOP + ((k + 1) * BAND) / n)), STORY_HEIGHT]
}
function rows(n: number): PxCell[] {
  const e = safeRows(n)
  return Array.from({ length: n }, (_, i) => ({ x: 0, y: e[i], w: STORY_WIDTH, h: e[i + 1] - e[i], photo: i }))
}
function columns(n: number): PxCell[] {
  const w = STORY_WIDTH / n
  return Array.from({ length: n }, (_, i) => ({ x: Math.round(i * w), y: 0, w: Math.round((i + 1) * w) - Math.round(i * w), h: STORY_HEIGHT, photo: i }))
}
function grid(cols: number, n: number): PxCell[] {
  const e = safeRows(n), w = STORY_WIDTH / cols
  return Array.from({ length: cols * n }, (_, i) => {
    const c = i % cols, r = Math.floor(i / cols)
    return { x: Math.round(c * w), y: e[r], w: Math.round((c + 1) * w) - Math.round(c * w), h: e[r + 1] - e[r], photo: i }
  })
}
const mono = (key: string, label: string, text: string, x: number, y: number, opts: Partial<PxText> = {}): PxText =>
  ({ key, label, text, x, y, w: 400, size: 16, font: 'mono', uppercase: true, tracking: 0.12, color: GREY, ...opts })

const SCRAPBOOK = [
  print(0, 96, 314, 400, 400, -4, 'note1', 'us, again'),
  print(1, 584, 394, 400, 400, 3, 'note2', 'the view'),
  print(2, 116, 904, 400, 400, 2.5, 'note3', 'dinner'),
  print(3, 572, 980, 400, 400, -3.5, 'note4', 'home')
]
const PAIR = [
  print(0, 120, 330, 440, 520, -5, 'note1', 'then'),
  print(1, 520, 920, 440, 520, 4, 'note2', 'now')
]
const STORYBOARD_ROWS = [460, 799, 1138]
const STRIP_Y = [252, 584, 916, 1248]
const SPROCKET: Omit<PxDecor, 'x'> = { kind: 'sprockets', y: 0, w: 76, h: STORY_HEIGHT }

export const STORY_DESIGNS: Readonly<Record<string, StoryDesign>> = {
  // ── Simple: edge to edge; rows split the safe band evenly, the outer ones bleed under the bars ──
  'stack-2': { cells: rows(2) },
  'stack-3': { cells: rows(3) },
  'stack-4': { cells: rows(4) },
  'side-by-side': { cells: columns(2) },
  'columns-3': { cells: columns(3) },
  'grid-4': { cells: grid(2, 2) },
  'one-plus-two': {
    // The large photo keeps 60 % of the band, as on the post.
    cells: [{ x: 0, y: 0, w: 1080, h: 1048, photo: 0 }, { x: 0, y: 1048, w: 540, h: 872, photo: 1 }, { x: 540, y: 1048, w: 540, h: 872, photo: 2 }]
  },
  'grid-6': { cells: grid(2, 3) },
  'story-stack-3': { cells: rows(3) },

  // ── Measured family ──
  postcard: {
    cells: [{ x: 0, y: 0, w: 1080, h: 980, photo: 0 }, { x: 288, y: 1110, w: 504, h: 384, photo: 1 }],
    texts: [
      cap('caption1', 'slow mornings by the water,\nnowhere else to be.', 64, 1036, { w: 360, wrap: true, lineHeight: 1.55, label: 'Caption above' }),
      cap('caption2', 'and the salt in the air.', 792, 1530, { align: 'right', label: 'Caption below' })
    ]
  },
  'side-notes': {
    cells: [{ x: 540, y: 0, w: 540, h: 1920, photo: 0 }, { x: 96, y: 720, w: 312, h: 390, photo: 1 }],
    texts: [
      cap('note1', 'sunday', 64, 282),
      cap('note2', 'late', 418, 470, { align: 'right' }),
      cap('note3', 'the gallery', 96, 694),
      cap('note4', 'room four', 408, 1120, { align: 'right' }),
      cap('note5', 'old town', 96, 1330),
      cap('note6', '4 p.m.', 490, 1540, { align: 'right' })
    ]
  },
  'twin-halves': {
    cells: [{ x: 0, y: 0, w: 540, h: 1920, photo: 0 }, { x: 540, y: 0, w: 540, h: 1920, photo: 1 }],
    texts: [
      onPhoto('label1', 'iced latte', 82, 959),
      onPhoto('label2', 'refill', 432, 1129, { w: 100 }),
      onPhoto('label3', 'second cup', 62, 1212),
      onPhoto('label4', 'upstairs', 652, 709),
      onPhoto('label5', 'the counter', 766, 808, { w: 240 }),
      onPhoto('label6', 'later', 922, 902, { w: 120 })
    ]
  },
  'film-row': {
    // The seam sits on the band's centre line; the squares hang from it as on the post.
    cells: [
      { x: 0, y: 0, w: 1080, h: 860, photo: 0, layer: 'background' },
      { x: 0, y: 860, w: 1080, h: 1060, photo: 1, layer: 'background' },
      ...run(4, 2, 144, 860, 180, 180, 204, 'x')
    ],
    texts: [
      onPhoto('label1', 'arrival', 144, 836),
      onPhoto('label2', 'the walk', 348, 1052),
      onPhoto('label3', 'detail', 552, 836),
      onPhoto('label4', 'last light', 756, 1052, { w: 280 })
    ]
  },
  'contact-band': {
    cells: [{ x: 0, y: 790, w: 1080, h: 1130, photo: 0 }, ...run(4, 1, 96, 330, 220, 280, 223, 'x')],
    texts: [
      cap('label1', '(1) morning', 96, 620),
      cap('label2', '(2) market', 319, 310),
      cap('label3', '(3) harbour', 542, 620),
      cap('label4', '(4) home', 765, 310, { w: 280 })
    ]
  },
  'window-grid': {
    cells: [
      { x: 0, y: 0, w: 1080, h: 1920, photo: 0, layer: 'background' },
      { x: 328, y: 651, w: 200, h: 252, photo: 1, outline: 4 },
      { x: 552, y: 651, w: 200, h: 252, photo: 2, outline: 4 },
      { x: 328, y: 927, w: 200, h: 252, photo: 3, outline: 4 },
      { x: 552, y: 927, w: 200, h: 252, photo: 4, outline: 4 }
    ],
    texts: [
      onPhoto('label1', 'this week', 328, 627),
      onPhoto('label2', 'a few', 110, 908),
      onPhoto('label3', 'favourites', 970, 908, { align: 'right' }),
      onPhoto('label4', 'and food', 752, 1191, { align: 'right' })
    ]
  },
  'film-column': {
    // The tall canvas takes a longer strip: four 240 × 300 frames, one shared 4 px line.
    cells: [{ x: 0, y: 0, w: 1080, h: 1920, photo: 0, layer: 'background' }, ...run(4, 1, 420, 315, 240, 300, 300, 'y', { outline: 4 })],
    texts: [
      onPhoto('label1', 'what I wore', 388, 455, { align: 'right' }),
      onPhoto('label2', 'the project', 692, 755),
      onPhoto('label3', 'posing', 388, 1055, { align: 'right' }),
      onPhoto('label4', 'green tea', 692, 1355)
    ]
  },
  'side-reel': {
    // The column runs the band's full height: four 240 × 298 frames (phone-screen shape) from
    // just under the top label to just over the bottom one, centred in the white 424 px.
    cells: [{ x: 424, y: 0, w: 656, h: 1920, photo: 0 }, ...run(4, 1, 92, 300, 240, 298, 310, 'y')],
    texts: [
      cap('label1', 'on repeat', 92, 268),
      cap('label2', 'lately', 332, 1540, { align: 'right', w: 240 })
    ]
  },

  // ── Our own ──
  'cover-story': {
    cells: [{ x: 0, y: 0, w: 1080, h: 1920, photo: 0, layer: 'background' }],
    texts: [
      { key: 'title', label: 'Masthead', text: 'Weekend', x: 540, y: 284, w: 952, size: 176, font: 'title', align: 'center', color: WHITE, shadow: 'soft' },
      { key: 'kicker', label: 'Issue line', text: 'Issue 04 — Winter', x: 540, y: 482, w: 600, size: 18, font: 'mono', align: 'center', color: WHITE, shadow: 'soft', uppercase: true, tracking: 0.2 },
      { key: 'headline', label: 'Cover line', text: 'The quiet\nseason', x: 64, y: 1380, w: 640, size: 56, font: 'grotesk', color: WHITE, shadow: 'soft', wrap: true, lineHeight: 1.05 },
      onPhoto('caption', 'Twelve places to slow down', 64, 1530, { w: 640, label: 'Caption' })
    ]
  },
  'editorial-column': {
    // The page keeps the post's 64 px margins all round: the tall photo runs the full page
    // (under both bars, its crop centred on the band) and the figure ends with it on the
    // bottom margin. Headline, text and figure label stay inside the band.
    cells: [{ x: 64, y: 64, w: 616, h: 1792, photo: 0 }, { x: 712, y: 1086, w: 304, h: 770, photo: 1 }],
    texts: [
      { key: 'headline', label: 'Headline', text: 'Notes from\nthe coast', x: 712, y: 290, w: 304, size: 60, font: 'title', wrap: true, lineHeight: 1.0 },
      cap('body', 'Three days, one camera, and the long way home along the water.', 712, 454, { w: 296, wrap: true, lineHeight: 1.55, label: 'Text' }),
      { key: 'figure', label: 'Figure label', text: 'Fig. 2', x: 712, y: 1060, w: 304, size: 16, font: 'mono', uppercase: true, tracking: 0.12, color: GREY }
    ]
  },
  'gallery-wall': {
    // The same 16 px wall on 64 px margins all round, filling the whole page: the outer rows
    // run under the bars (each keeps over 60 % of its height in the band, crop centred there).
    cells: [
      { x: 64, y: 64, w: 560, h: 1000, photo: 0 },
      { x: 640, y: 64, w: 376, h: 492, photo: 1 },
      { x: 640, y: 572, w: 376, h: 492, photo: 2 },
      { x: 64, y: 1080, w: 376, h: 776, photo: 3 },
      { x: 456, y: 1080, w: 560, h: 776, photo: 4 }
    ]
  },
  'mood-board': {
    // Title in the band, the board below it running down to the 64 px bottom margin under the
    // reply bar (the bottom row keeps 60 % of its height in the band).
    cells: [
      { x: 48, y: 350, w: 590, h: 800, photo: 0 },
      { x: 650, y: 350, w: 382, h: 394, photo: 1 },
      { x: 650, y: 756, w: 382, h: 394, photo: 2 },
      { x: 48, y: 1162, w: 290, h: 694, photo: 3 },
      { x: 350, y: 1162, w: 288, h: 694, photo: 4 },
      { x: 650, y: 1162, w: 382, h: 694, photo: 5 }
    ],
    texts: [
      { key: 'title', label: 'Title', text: 'Mood, December', x: 48, y: 266, w: 700, size: 56, font: 'title' },
      { key: 'mark', label: 'Volume mark', text: 'Vol. 01', x: 1032, y: 286, w: 240, size: 16, font: 'mono', align: 'right', uppercase: true, tracking: 0.12, color: GREY }
    ]
  },
  scrapbook: { cells: SCRAPBOOK.map((p) => p.cell), texts: SCRAPBOOK.map((p) => p.text) },
  'polaroid-pair': { cells: PAIR.map((p) => p.cell), texts: PAIR.map((p) => p.text) },
  'photo-booth': {
    // A longer, wider strip that fills the band: four 300 px frames.
    cells: run(4, 0, 390, 268, 300, 300, 312, 'y'),
    texts: [{ key: 'date', label: 'Date line', text: 'Sat 9:41 pm', x: 540, y: 1530, w: 280, size: 18, font: 'mono', align: 'center', anchor: 'middle', uppercase: true, tracking: 0.15, color: '#3a3a3a' }],
    decor: [{ kind: 'panel', x: 372, y: 250, w: 336, h: 1330, color: '#fbfbf8', shadow: true }]
  },
  'proof-sheet': {
    cells: Array.from({ length: 9 }, (_, i) => ({ x: 64 + (i % 3) * 326, y: 314 + Math.floor(i / 3) * 422, w: 300, h: 370, photo: i })),
    texts: [
      mono('roll', 'Roll', 'Roll 01 — 36 exp', 64, 266, { w: 500 }),
      mono('stock', 'Film stock', 'Stills 400', 1016, 266, { align: 'right' })
    ],
    decor: Array.from({ length: 9 }, (_, i) => ({ kind: 'frame-number' as const, cell: i, x: 64 + (i % 3) * 326, y: 314 + Math.floor(i / 3) * 422 + 382, w: 300, h: 16, color: '#8a8a8a' }))
  },
  'hero-three': {
    // The post's 48 px margins on all four sides: hero from the top margin, three tall frames to
    // the bottom one; both run under the bars with their crops centred on the band.
    cells: [{ x: 48, y: 48, w: 984, h: 1104, photo: 0 }, ...run(3, 1, 48, 1164, 320, 692, 332, 'x')]
  },
  'hero-four': {
    cells: [{ x: 0, y: 0, w: 1080, h: 1180, photo: 0 }, ...run(4, 1, 48, 1204, 237, 237, 249, 'x')],
    texts: [
      { key: 'title', label: 'Title', text: 'Field notes', x: 48, y: 1484, w: 640, size: 36, font: 'grotesk' },
      cap('caption', 'vol. 2', 1032, 1492, { align: 'right', label: 'Caption' })
    ]
  },
  'hero-frames': {
    cells: [{ x: 0, y: 0, w: 1080, h: 1920, photo: 0, layer: 'background' }, ...run(5, 1, 108, 1372, 160, 160, 176, 'x', { outline: 3, outlineColor: WHITE })],
    texts: [{ key: 'title', label: 'Title', text: 'the long way round', x: 540, y: 1254, w: 900, size: 64, font: 'title', align: 'center', color: WHITE, shadow: 'soft' }]
  },
  'negative-strip': {
    // The strip sits on the band's centre line, the title the same 310 px above it as on the post.
    cells: run(3, 0, 44, 762, 320, 306, 336, 'x'),
    texts: [
      { key: 'title', label: 'Title', text: 'Roll one', x: 64, y: 400, w: 700, size: 72, font: 'title' },
      cap('caption', 'Three frames from a walk through town.', 64, 508, { w: 520, wrap: true, lineHeight: 1.55, label: 'Caption' }),
      mono('stock', 'Film stock', 'ISO 400 · 35 mm', 1016, 1540, { align: 'right' })
    ],
    decor: [
      { kind: 'panel', x: 0, y: 710, w: 1080, h: 410, color: '#121212' },
      { kind: 'sprockets', x: 0, y: 722, w: 1080, h: 28 },
      { kind: 'sprockets', x: 0, y: 1080, w: 1080, h: 28 }
    ]
  },
  'span-two': {
    slides: 2,
    cells: [{ x: 0, y: 0, w: 2160, h: 1000, photo: 0 }, { x: 560, y: 1064, w: 456, h: 462, photo: 1 }, { x: 1144, y: 1064, w: 456, h: 462, photo: 2 }],
    texts: [
      { key: 'title', label: 'Title', text: 'Two days\nby the sea', x: 64, y: 1072, w: 440, size: 64, font: 'title', wrap: true, lineHeight: 1.0 },
      cap('caption1', 'Tap for the rest of the coast.', 64, 1240, { w: 420, wrap: true, lineHeight: 1.55, label: 'Caption, story 1' }),
      cap('caption2', 'Low tide, late light.', 1632, 1072, { w: 414, wrap: true, lineHeight: 1.55, label: 'Caption, story 2' }),
      { key: 'count', label: 'Story count', text: '02 / 02', x: 2096, y: 1540, w: 200, size: 16, font: 'mono', align: 'right', tracking: 0.12, color: GREY }
    ]
  },
  'span-three': {
    slides: 3,
    cells: [
      { x: 0, y: 0, w: 3240, h: 1920, photo: 0, layer: 'background' },
      { x: 120, y: 960, w: 400, h: 500, photo: 1, outline: 6, outlineColor: WHITE },
      { x: 1440, y: 350, w: 400, h: 500, photo: 2, outline: 6, outlineColor: WHITE },
      { x: 2760, y: 960, w: 400, h: 500, photo: 3, outline: 6, outlineColor: WHITE }
    ],
    texts: [
      { key: 'title', label: 'Title', text: 'Wide open', x: 120, y: 300, w: 840, size: 96, font: 'title', color: WHITE, shadow: 'soft' },
      onPhoto('label1', 'one', 120, 1480),
      onPhoto('label2', 'two', 1440, 318),
      onPhoto('label3', 'three', 2760, 1480)
    ]
  },
  'gallery-walk': {
    slides: 3,
    cells: [
      { x: 64, y: 360, w: 800, h: 1100, photo: 0 },
      { x: 928, y: 680, w: 420, h: 560, photo: 1 },
      { x: 1412, y: 340, w: 560, h: 700, photo: 2 },
      { x: 1900, y: 1110, w: 600, h: 380, photo: 3 },
      { x: 2580, y: 360, w: 596, h: 1100, photo: 4 }
    ],
    texts: [
      { key: 'title', label: 'Title', text: 'In the gallery', x: 64, y: 266, w: 800, size: 56, font: 'title' },
      ...[[64, 1476, 300], [928, 1256, 118], [1412, 1056, 300], [1900, 1506, 226], [2580, 1476, 300]].map(([x, y, w], i) =>
        mono(`no${i + 1}`, `Label ${i + 1}`, `No. ${i + 1}`, x, y, { w }))
    ]
  },
  'seam-frame': {
    slides: 2,
    cells: [{ x: 0, y: 0, w: 2160, h: 1920, photo: 0, layer: 'background' }, { x: 800, y: 570, w: 560, h: 700, photo: 1, outline: 8, outlineColor: WHITE }],
    texts: [onPhoto('label1', 'before', 64, 1540), onPhoto('label2', 'after', 2096, 1540, { align: 'right' })]
  },

  // ── Cinematic ──
  'widescreen-trio': {
    cells: [0, 1, 2].map((i) => ({ x: 90, y: 256 + i * 444, w: 900, h: 377, photo: i })),
    texts: [0, 1, 2].map((i) => ({
      key: `subtitle${i + 1}`, text: ['I wasn’t ready.', 'Neither was I.', 'Then let’s go.'][i],
      x: 540, y: 256 + i * 444 + 377 + 30, w: 928, size: 30, font: 'subtitle' as const, align: 'center' as const, color: SUB, anchor: 'middle' as const
    }))
  },
  'opening-title': {
    cells: [{ x: 54, y: 712, w: 972, h: 407, photo: 0 }],
    texts: [
      { key: 'title', text: 'The Long Weekend', x: 540, y: 590, w: 928, size: 100, font: 'title', align: 'center', color: CINE_WHITE, anchor: 'middle' },
      { key: 'credit', text: 'A film by you', x: 540, y: 1200, w: 864, size: 24, font: 'label', align: 'center', color: '#b9b6ae', tracking: 0.35, uppercase: true, anchor: 'middle' }
    ]
  },
  storyboard: {
    cells: [0, 1, 2, 3, 4, 5].map((i) => ({ x: 40 + (i % 2) * 514, y: STORYBOARD_ROWS[Math.floor(i / 2)], w: 486, h: 273, photo: i, radius: 9 })),
    texts: [{ key: 'scene', text: 'Scene 01 · Interior · Night', x: 40, y: 390, w: 1000, size: 30, font: 'mono', align: 'left', color: '#2a2a2a', uppercase: true, tracking: 0.08, anchor: 'middle' }],
    decor: [0, 1, 2, 3, 4, 5].map((i) => ({ kind: 'timecode' as const, cell: i, x: 40 + (i % 2) * 514, y: STORYBOARD_ROWS[Math.floor(i / 2)] + 285, w: 486, h: 24 }))
  },
  'two-shot': {
    cells: [{ x: 0, y: 295, w: 1080, h: 608, photo: 0 }, { x: 0, y: 927, w: 1080, h: 608, photo: 1 }],
    texts: [
      { key: 'subtitle1', text: 'Did you see that?', x: 540, y: 836, w: 928, size: 38, font: 'subtitle', align: 'center', color: SUB, shadow: true, anchor: 'middle' },
      { key: 'subtitle2', text: 'I saw everything.', x: 540, y: 1468, w: 928, size: 38, font: 'subtitle', align: 'center', color: SUB, shadow: true, anchor: 'middle' }
    ]
  },
  'film-strip': {
    // Four 3:2 frames down a strip whose sprocket rows run the full height (decor may bleed).
    background: '#121110',
    cells: STRIP_Y.map((y, i) => ({ x: 309, y, w: 462, h: 308, photo: i, radius: 6 })),
    decor: [
      { ...SPROCKET, x: 209 },
      { ...SPROCKET, x: 795 },
      ...STRIP_Y.map((y, i) => ({ kind: 'frame-number' as const, cell: i, x: 309, y: y + 312, w: 462, h: 16 }))
    ]
  },
  diptych: {
    // Two tall frames from the 43 px top margin (under the profile row, crop centred on the band), caption below.
    cells: [{ x: 43, y: 43, w: 486, h: 1397, photo: 0 }, { x: 551, y: 43, w: 486, h: 1397, photo: 1 }],
    texts: [{ key: 'caption', text: 'Before / After', x: 540, y: 1508, w: 972, size: 40, font: 'title', align: 'center', color: CINE_WHITE, anchor: 'middle' }]
  },
  'contact-sheet': {
    cells: Array.from({ length: 12 }, (_, i) => ({ x: 54 + (i % 3) * 329, y: 310 + Math.floor(i / 3) * 330, w: 313, h: 209, photo: i })),
    decor: [
      { kind: 'edge-print', x: 54, y: 262, w: 972, h: 20 },
      ...Array.from({ length: 12 }, (_, i) => ({ kind: 'frame-number' as const, cell: i, x: 54 + (i % 3) * 329, y: 310 + Math.floor(i / 3) * 330 + 219, w: 313, h: 16 }))
    ]
  },
  'reel-cover': {
    background: BLACK,
    cells: [{ x: 0, y: 690, w: 1080, h: 452, photo: 0 }],
    texts: [
      { key: 'title', text: 'NIGHT SHIFT', x: 540, y: 576, w: 972, size: 115, font: 'display', align: 'center', color: CINE_WHITE, tracking: 0.02, anchor: 'middle' },
      { key: 'credit', text: 'Episode one', x: 540, y: 1222, w: 864, size: 35, font: 'label', align: 'center', color: '#b9b6ae', tracking: 0.3, uppercase: true, anchor: 'middle' }
    ]
  },
  panorama: { slides: 3, cells: [{ x: 0, y: 0, w: 3240, h: 1920, photo: 0 }] },
  'seamless-story': {
    // Frame 1 runs from story 1 into story 2, frame 2 from story 2 into story 3, frame 3 closes on story 3.
    slides: 3,
    cells: [
      { x: 86, y: 420, w: 1620, h: 911, photo: 0 },
      { x: 1793, y: 300, w: 972, h: 547, photo: 1 },
      { x: 2484, y: 880, w: 648, h: 648, photo: 2 }
    ],
    texts: [
      { key: 'title', text: 'Somewhere new', x: 86, y: 320, w: 960, size: 68, font: 'title', align: 'left', color: CINE_WHITE, anchor: 'middle' },
      { key: 'subtitle1', text: 'We kept driving.', x: 896, y: 1400, w: 298, size: 35, font: 'subtitle', align: 'center', color: SUB, anchor: 'middle' }
    ]
  }
}
