# Collage design notes

Design review of the Stills collage templates, written before the 2026-12 template pass and used to drive it.
It covers the eight carousel layouts the owner supplied as references, our earlier templates, and the rules
that the new templates follow. Geometry lives in `src/renderer/lib/photo/collage/designed.ts`;
`tests/photo-collage.test.cjs` enforces the rules below.

## The canvas

- Every designed template is authored in **whole pixels on 1080 × 1350** (Instagram 4:5), the size Instagram
  stores a portrait post at. Larger uploads are downscaled by Instagram anyway, so 1080 is the honest
  "full resolution". A 2× export (2160 × 2700) is offered for print; all edges stay on whole pixels at 1× and 2×.
- **Safe area.** The profile grid now shows posts cropped to 3:4, which removes 33.75 px from each side of a
  4:5 post. Anything that must survive the grid (captions, small frames) stays at x ≥ 34 and x ≤ 1046.
  Nothing important sits in the top or bottom 64 px either (the feed's overlays).
- **Carousels** are N slides side by side (2160 or 3240 wide) and export as N separate 1080 × 1350 files.

## Critique of the references

The references are good layouts: a quiet, magazine-like look built from one strong photo, a few small frames and
tiny lower-case labels. Measured at 1080 × 1350 (the "before" panels are 411 × 515 px in the source images, so
one source pixel is 2.63 design pixels; positions below are good to about ±3 px):

| # | Layout | What works | What is off |
|---|--------|-----------|-------------|
| 1 | Postcard: photo 0–700, inset 324,842 432×328, captions | Clear hierarchy; inset is centred; generous white | Left caption margin 64, right caption margin 100: two different margins on one page |
| 2 | Side notes: white left half, photo 540–1080 full height, inset 96,522 312×390 | Scattered notes give rhythm; the inset is exactly 4:5 | Notes hang on six different x positions (46, 96, 408, 418, 490); fine as a deliberate "scatter", but the 46 px note is close to the 3:4 grid crop |
| 3 | Twin halves at x = 540 | Simplest possible diptych, exact halves | Six white labels at ~20 px over busy photos fail contrast; we add a soft shadow |
| 4 | Two stacked photos (0–580, 580–1350) with four ~180 px squares on the seam | Strong idea: the strip "stitches" two photos | The row runs 160–944: 12 px right of centre. Gutters measure 20–24 px |
| 5 | White band with four 220×280 frames at y 196, photo from 656 | Frames read as a contact print; numbered labels alternate above/below | 2 px white hairlines between frames read as accidents rather than gutters |
| 6 | 2×2 outlined frames over a photo | Outlines separate small frames from a busy background | Grid sits 15 px right of centre; horizontal gutter ~30 px vs vertical ~24 px |
| 7 | Vertical strip of four outlined frames | Reads as a film strip / photo booth | Strip sits 11 px left of centre; touching frames draw two outlines, so inner lines are twice as thick as outer ones; left labels sit ~70 px from the strip, right labels ~30 px |
| 8 | Column of four ~180 px frames beside a tall photo (424–1080) | Great for phone screenshots on the right | Column is 11 px left of the white area's centre; gaps between frames are 10, 4 and 14 px |

Type: the captions are ~20 px (ascender height 14–16 px), lower case, regular weight, which is about 7 pt on a
phone. That is the smallest a caption should be; we keep 20 px as the default rather than shrinking it, and
nothing designed goes below 16 px (mono marks only).

Outlines: ~4 px dark lines (1 px in the 411 px source). That weight holds up at feed size; 2 px disappears.

## Critique of our earlier templates

- **No shared grid.** The cinematic set positions everything in fractions (0.06, 0.13, 0.285 …) of a 1440 × 1800
  slide, so nothing lands on whole pixels after Instagram's downscale to 1080, and margins differ per template
  (5–10 %).
- **Text type scale is ad hoc** (2.2 %, 2.8 %, 7.5 % of height), with no caption size and no way to restyle text.
- **No layering.** A photo could not sit under framed photos, so the reference "frames on a photo" family was
  impossible; there was no outline, mat or paper colour either.
- **Safe area ignored.** Several frames and the contact sheet's edge print run into the 3:4 crop.
- **Simple templates are good** (edge to edge, no decoration) and stay as they are.

## Rules the new templates follow

1. Whole pixels on 1080 × 1350; edges snap to pixels at every scale (the renderer rounds both edges of a rect,
   so touching frames share an edge exactly).
2. Margins: 64 px on paper layouts (48 px on dense boards); gutters 12, 16 or 24 px and the same both ways
   within a template.
3. Captions: 20 px Geist regular, cap top at the measured y, left/right anchored to a frame edge or margin;
   white captions over photos get a soft shadow (blur 25 % of size, 45 % black).
4. Headings: Instrument Serif italic (editorial) or Schibsted Grotesk (cover lines); marks in Geist Mono 16 px,
   upper case, +12 % tracking, grey.
5. Outlines are centred on the frame edge, so touching frames share one line of the same weight as the outer
   edge (fixes reference 7). 4 px dark on light photos, 3–8 px white on dark ones.
6. Photo 0 is the background or the hero (the largest frame). A multi-selection fills slots in pick order, so
   the first photo picked always lands there.
7. Carousel templates put one image across the slide seams (continuity) but keep small frames and captions
   off the seams.

## Where we deliberately differ from the references

| Template | Reference | Ours | Why |
|----------|-----------|------|-----|
| Film Row | squares 160–944, gaps ~22 | 144–936, 180 px squares, 24 px gaps | centred, equal gutters |
| Window Grid | frames 342–770, h-gap 30, v-gap 24 | 328–752, 200×252, 24 px both ways | centred, equal gutters |
| Film Column | strip 429–628, double inner lines | 440–640, 4 × 252 px, one shared 4 px line | centred, even line weight; labels 32 px from the strip on both sides, centred on their frame |
| Side Reel | column at x 111, gaps 10/4/14 | column at x 122 (centred in the white 424 px), 184 px frames, 12 px gaps | centred, even gaps |
| Contact Band | hairline seams | 220 px frames with 3 px gutters | the same look, but even |
| Postcard | left caption at 65 | 64 | on the 8 px grid |

Everything else keeps the measured positions: photo splits (700, 540, 580, 656, 424), inset sizes and caption
anchors. `tests/photo-collage.test.cjs` pins the main rects.

## The new originals

Editorial: Cover Story (masthead + cover lines on one photo), Editorial Column (tall photo, headline, text
column, figure). Mood boards: Gallery Wall (5 on a 16 px grid), Mood Board (6 in a bento with title). Scrapbook:
Scrapbook (4 tilted polaroid prints with notes), Polaroid Pair (overlapping then/now prints). Film: Photo Booth
(strip on coloured paper), Proof Sheet (9 numbered frames), Negative Strip (3 frames on film with sprockets).
Hero: Hero + 3, Hero + 4, Hero Frames (5 outlined squares on a photo). Carousel: Span Two, Span Three,
Gallery Walk, Seam Frame.

## Filling frames (2026-12-03)

There is no slot tray under the canvas. Each empty frame shows a **+**; clicking it (or the background area, for
a template with a background layer, labelled "Background") opens a small picker anchored there: **Browse files…**,
**Use photo from Edit** when a photo is open in Edit, and the 30 most recent photos (the Stills grid's source).
A recent photo or a file can also be dragged straight onto any frame. A filled frame shows **Replace / Crop /
Swap / Remove** on hover (or while selected): Swap is a grip dragged onto another frame; Crop opens the frame's
zoom, straighten, rotate, flip, fit and fill controls in the side pane, and the photo itself can still be dragged
and scrolled in place. Hover is a soft highlight with the + scaling to 1.05 over ~160 ms (none with reduced
motion). All of it is DOM over the canvas; the preview draws empty frames without their + and exports never
contain any of it. "Make collage" from the library grid and the Edit photo's automatic pickup work as before.

## Owner decisions (2026-12-03)

- **Caption size stays 20 px** on the 1080 px page, as in the references.
- **Captions keep clear of the profile-grid crop, 34 px on each side** of every 4:5 slide (on carousels, of each
  slide). `src/renderer/lib/photo/collage/safe-area.ts` applies the rule to every 4:5 template at load
  (`withSafeCaptions`): a caption's anchor (its left edge, centre or right edge, which is the measured position)
  stays where it was measured unless it lies inside the margin, in which case it moves inward to the margin line;
  a caption box (its maximum width, which the text is fitted or wrapped to) that reaches past the margin is
  narrowed. Square and story templates have no side crop and are unchanged.
- **Checked all 43 templates** (37 of them 4:5; the 24 designed ones all are). No caption anchor was inside the
  margin, so **no caption moved**; the four caption boxes that reached past it were narrowed, positions unchanged:

  | Template | Caption | Box before (px) | Box after (px) |
  |---|---|---|---|
  | Gallery Walk | "No. 2" (left) | 928–1228 | 928–1046 |
  | Gallery Walk | "No. 4" (left, slide 2) | 1900–2200 | 1900–2126 |
  | Seamless Story | title "Somewhere new" (left) | 86–1058 | 86–1046 |
  | Seamless Story | subtitle "We kept driving." (centred at 896) | 248–1544 | 747–1046 |

- **While editing**, a faint dashed guide marks the 34 px margins on every slide, and a free text box dragged on
  the collage is held inside the safe span of the slide it is on (its turned box, not just its centre). Template
  captions are not dragged; their boxes are already inside. Guides are page overlays and never reach an export.
