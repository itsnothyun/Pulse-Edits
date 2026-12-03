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
| Side Reel | 5 | 1080 × 1350 | 1080 × 1920 | 1 | Strip spans the band: four 240 × 298 frames (phone-screen shape) 300–1528, labels at its ends |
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
  narrowed. Square templates have no side crop and are unchanged; Stories keep the same 34 px side margin (see "Stories" below).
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

## Stories (9:16, 2026-12-03)

Owner's request: every collage template also comes as an Instagram Story. The Collage pane has a **4:5 Post /
9:16 Story** switch; the gallery thumbnails follow it, and the choice is saved with the session.

### How a Story version is made

- **Authored, not stretched.** Each template has its own Story geometry in whole pixels on **1080 × 1920**
  (`src/renderer/lib/photo/collage/story.ts`), recomposed for the tall canvas the way a designer would: no
  stretching, no letterbox bars. Name, category, paper and grain come from the post template; the background
  only changes where the Story needs it.
- **Same slots, same order.** A Story version has the same photo slots, the **same cells in the same order**
  (with the same photo and layer per cell) and the **same caption keys**. So switching ratio keeps every photo in
  its frame, every crop (crops are stored per template and cell, and zoom/centre are relative to the cell, so
  they carry over to the new frame shape), every caption's text and style, and the paper colour.
- **Same character.** Postcard keeps its photo, inset and two captions; Film Column is still a strip of four
  outlined frames with labels beside it; Side Reel is still a thin column beside one tall photo; carousels still
  continue a picture across slide edges. The table below says what changed for each.

### Safe zones

Instagram draws the profile row and progress bar over the **top ~250 px** and the reply bar over the **bottom
~340 px** of a 1080 × 1920 story.

1. **Frames** (anything that is not a full-bleed photo) and **all text and marks** sit inside the band
   **y 250–1580**. Mats, rotation and caption line height are counted.
2. **Full-bleed photos** (a background layer, or a photo touching the top or bottom edge) and **large frames
   running to the page margin** may run under the bars, but keep at least 300 px between them (a margin frame also
   keeps at least half its height there). Small frames (strips, insets, prints) stay inside the band. Their default crop centres the photo's focus (faces, else the centre)
   on the part of the frame **inside** the band (`safeAnchor` in `layout.ts`), so the subject is not under the
   profile row or reply bar. Simple stacks give each row the **same visible height inside the band** (the outer
   rows are taller on the file, the part under the bars is extra).
3. **Text keeps the 34 px side margin** on Stories too (`safe-area.ts`: 4:5 and 9:16 both; square has none).
4. **No letterboxing.** A Story is not the 4:5 layout shrunk into the middle with empty paper above and below:
   paper layouts run their large frames to the page margin under the bars (Gallery Wall, Editorial Column,
   Mood Board, Hero + 3, Diptych) and strips span the band (Side Reel). Text never goes under the bars.
5. **While editing**, the two zones are shaded faintly with a dashed edge (page overlays, never in an export), and a
   free text box dragged on a Story stays inside the band and the side margins.

`tests/photo-collage-story.test.cjs` enforces rules 1–3 for all 43 templates, plus whole pixels at 1× and 2×,
no accidental overlaps, matching slots/cells/keys, and seam-crossing on every story sequence.

### Switching ratio

- Photos, crops, captions, caption styles and paper stay in their slots (see above).
- Caption **sizes stay the same in pixels against the width** (a 28 px caption on the 1080 px post is 28 px on the
  1080 px Story; the 1440 px cinematic posts scale by 1080/1440). Styles are stored once, in the post's units.
- **Free text boxes** keep their place as a fraction of the page (same slide, same relative height), keep their
  size against the width, and are then pulled inside the new shape's safe area: side margins, and on a Story the
  band with a **24 px gap** from each bar (so the box never sits on the line). On a Story they are also **nudged off
  the template's titles and captions** (16 px clear): the nearest clear place below first, then above.
  Choosing another template while on a Story fits the boxes again. `ratio.ts` (`mapTextLayer`, `clampTextLayer`,
  `captionRects`); `tests/photo-collage-story.test.cjs` checks seven boxes on every story of all 43 templates.
- Templates that were designed as Stories (Story Stack, Film Strip, Reel Cover) are the same in both ratios and
  are marked "Story" in the 4:5 gallery. They were re-authored on 1080 × 1920 inside the safe zones (they used
  to be 1440 × 2560 with frames under the bars).

### Export and posting

- A Story exports at **1080 × 1920**, or **2160 × 3840** at 2× (JPG or PNG).
- A carousel template becomes a **story sequence**: N stories side by side while editing, exported as **one
  1080 × 1920 file per story** (`<name> - 01.jpg` …), the wide picture continuing from story to story.
- **Post to Instagram** opens with **Story** chosen for a Story collage. A story sequence is posted as **N separate
  Story posts, one after another, in order** (Zernio takes one image per Story post); scheduled ones are spaced a
  minute apart so they publish in order. If one fails, the ones before it stay posted and **Post** again sends the
  rest. Not yet tried against a live Zernio workspace (no key in the test app); the single-image Story path is the
  one already in use.

### All templates

Post size is the template's 4:5 (or square) export at 1×; every Story is 1080 × 1920 per story. "Bleeds" = photos
that run under Instagram's bars (cropped onto the safe band).

| Template | Photos | Post | Story | Bleeds | Story recomposition |
|---|---|---|---|---|---|
| Stack 2 | 2 | 1440 × 1800 | 1080 × 1920 | 2 | Two rows, split at 915 so each shows 665 px between the bars |
| Stack 3 | 3 | 1440 × 1800 | 1080 × 1920 | 2 | Rows split at 693 / 1137: three equal 443 px views in the band |
| Stack 4 | 4 | 1440 × 1800 | 1080 × 1920 | 2 | Rows split at 583 / 915 / 1248 (332 px each in the band) |
| Side by Side | 2 | 1440 × 1440 | 1080 × 1920 | 2 | Two full-height halves |
| Three Columns | 3 | 1440 × 1800 | 1080 × 1920 | 3 | Three full-height columns |
| Grid 4 | 4 | 1440 × 1440 | 1080 × 1920 | 4 | 2 × 2, rows split at the band's middle (915) |
| One + Two | 3 | 1440 × 1800 | 1080 × 1920 | 3 | Large photo keeps 60 % of the band (0–1048), two below |
| Grid 6 | 6 | 1440 × 1800 | 1080 × 1920 | 4 | 2 × 3, rows split at 693 / 1137 |
| Story Stack | 3 | Story only | 1080 × 1920 | 2 | Same split as Stack 3 (was equal thirds under the bars) |
| Postcard | 2 | 1080 × 1350 | 1080 × 1920 | 1 | Photo 0–980, caption at 1036, larger inset 504 × 384 at y 1110, lower caption on the inset's right edge |
| Side Notes | 2 | 1080 × 1350 | 1080 × 1920 | 1 | Photo full height on the right; inset centred on the band; the six notes re-spaced 282–1540 |
| Twin Halves | 2 | 1080 × 1350 | 1080 × 1920 | 2 | Full-height halves; labels mapped into the band |
| Film Row | 6 | 1080 × 1350 | 1080 × 1920 | 2 | Seam at 860 (squares hang 860–1040 around the band's centre); labels alternate as before |
| Contact Band | 5 | 1080 × 1350 | 1080 × 1920 | 1 | Band of four frames at 330–610, photo from 790 to the bottom edge |
| Window Grid | 5 | 1080 × 1350 | 1080 × 1920 | 1 | Same 2 × 2 grid, centred on the band (651–1179) |
| Film Column | 5 | 1080 × 1350 | 1080 × 1920 | 1 | Longer strip: four 240 × 300 frames, 315–1515, one shared 4 px line |
| Side Reel | 5 | 1080 × 1350 | 1080 × 1920 | 1 | Strip spans the band: four 240 × 298 frames (phone-screen shape) 300–1528, labels at its ends |
| Cover Story | 1 | 1080 × 1350 | 1080 × 1920 | 1 | Masthead at 284 (below the profile row), cover lines end at 1550 |
| Editorial Column | 2 | 1080 × 1350 | 1080 × 1920 | 2 | 64 px margins all round: tall photo 64–1856, figure 1086–1856 (both under the bars), text in the band |
| Gallery Wall | 5 | 1080 × 1350 | 1080 × 1920 | 4 | Same 16 px wall on 64 px margins, filling the page 64–1856; outer rows under the bars |
| Mood Board | 6 | 1080 × 1350 | 1080 × 1920 | 3 | Title at 266, board 350–1856, bottom row under the reply bar |
| Scrapbook | 4 | 1080 × 1350 | 1080 × 1920 | 0 | Same four tilted prints, spread over the band |
| Polaroid Pair | 2 | 1080 × 1350 | 1080 × 1920 | 0 | Then/now prints further apart vertically, still overlapping |
| Photo Booth | 4 | 1080 × 1350 | 1080 × 1920 | 0 | Bigger strip (300 px frames) filling the band, date line at the foot |
| Proof Sheet | 9 | 1080 × 1350 | 1080 × 1920 | 0 | Taller 300 × 370 frames, header at 266 |
| Hero + 3 | 4 | 1080 × 1350 | 1080 × 1920 | 4 | 48 px margins all round: hero 48–1152, three 320 × 692 frames to 1856 |
| Hero + 4 | 5 | 1080 × 1350 | 1080 × 1920 | 1 | Full-bleed hero 0–1180, squares at 1204, title line at 1484 |
| Hero Frames | 6 | 1080 × 1350 | 1080 × 1920 | 1 | Title at 1254, row of five squares 1372–1532 |
| Negative Strip | 3 | 1080 × 1350 | 1080 × 1920 | 0 | Strip on the band's centre line (710–1120), title the same distance above |
| Span Two | 3 | 1080 × 1350 × 2 | 1080 × 1920 × 2 stories | 1 | Wide photo 0–1000 across both stories, photos and captions below |
| Span Three | 4 | 1080 × 1350 × 3 | 1080 × 1920 × 3 stories | 1 | Panorama across three stories, larger 400 × 500 framed photos |
| Gallery Walk | 5 | 1080 × 1350 × 3 | 1080 × 1920 × 3 stories | 0 | Taller frames; No. 2 and No. 4 still cross the story edges |
| Seam Frame | 2 | 1080 × 1350 × 2 | 1080 × 1920 × 2 stories | 1 | Larger 560 × 700 frame on the seam, centred on the band |
| Widescreen Trio | 3 | 1440 × 1800 | 1080 × 1920 | 0 | Three 900 px scope frames 256–1521, subtitles under each |
| Opening Title | 1 | 1440 × 1800 | 1080 × 1920 | 0 | Scope frame centred on the band, title above, credit below |
| Storyboard | 6 | 1440 × 1800 | 1080 × 1920 | 0 | Bigger 486 × 273 panels, 2 × 3 with timecodes, header at 390 |
| Two Shot | 2 | 1440 × 1800 | 1080 × 1920 | 0 | Two full-width 16:9 frames stacked in the band, subtitles over them |
| Film Strip | 4 | Story only | 1080 × 1920 | 0 | Four 462 × 308 frames in the band, sprocket rows running the full height |
| Diptych | 2 | 1440 × 1440 | 1080 × 1920 | 2 | Two tall 486 × 1397 frames from the 43 px top margin, caption at 1508 |
| Contact Sheet | 12 | 1440 × 1800 | 1080 × 1920 | 0 | 3 × 4 frames on a 330 px pitch, edge print at 262 |
| Reel Cover | 1 | Story only | 1080 × 1920 | 0 | Re-authored at 1080 × 1920 (title, frame and credit already in the band) |
| Panorama | 1 | 1440 × 1800 × 3 | 1080 × 1920 × 3 stories | 1 | One photo across three stories, cropped onto the band |
| Seamless Story | 3 | 1440 × 1800 × 3 | 1080 × 1920 × 3 stories | 0 | Frames still cross story 1→2 and 2→3; square close on story 3 |
