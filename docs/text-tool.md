# Stills text tool

Free text boxes in Stills, in both modes:

- **Edit**: text over the photo. Toolbar **Text** (or the inspector's **Text** tab) adds a box.
- **Collage**: text anywhere on the page, on top of the template and its captions. Pane tab **Text**;
  the template's own captions moved to the **Captions** tab (their defaults are unchanged).

## Boxes

Drag to move, corner handles scale (size and wrap width together), side handles change the wrap width, the
knob above rotates (snaps to quarter turns within 4°, Shift for 15° steps, double-click resets). Double-click
or Enter types in place; Escape or ⌘Enter finishes, and a box left empty is removed. Delete/Backspace deletes,
⌘D duplicates, arrow keys nudge (Shift ×10). The pane lists boxes top first, with front/forward/backward/back.

In Collage a dragged box snaps (6 screen px) its centre or edges to the page edges and centre, and on carousels
to every slide's edges and centre; a pink guide shows what caught. Hold Alt to drag without snapping. In Edit it
snaps to the photo's edges and centre.

Style: font (picker grouped by style, each name in its own font, searchable), weight and italic only where the
font really has them (no faux bold or slant), size, colour (swatches, custom, eyedropper where the platform has
the EyeDropper API), alignment, letter spacing, line height, uppercase, opacity, rotation, and optional shadow,
outline and per-line highlight (a pill at roundness 60 % and up). "Restyle as…" applies a preset to the selected
box without moving or retyping it.

Presets: Film caption, Magazine title, Pixel tag, Handwritten note, Date stamp, Poster, Sticker, Editorial label
(`TEXT_PRESETS` in `src/renderer/lib/text/layers.ts`).

## Geometry and rendering

A box is stored relative to its page (`TextLayer` in `lib/text/layers.ts`): centre and wrap width as fractions of
the page width/height, size as a fraction of the page height. Edit's page is the photo in pixels; Collage's is the
whole canvas at scale 1 (1080 × 1350 per designed slide, slides side by side). The same 2D-canvas code draws the
preview and the export, so exports match the preview at any scale (1×, 2×, carousel slides, social crops).

Pixel fonts with a square design grid (Silkscreen, Press Start 2P, Tiny5: 8 px/em; Micro 5: 11; Jersey 10: 18⅔)
have **Crisp pixels** on by default: the size snaps to whole multiples of the grid, letter spacing and line height
snap to the grid, the glyphs are drawn at whole-pixel positions and their alpha is thresholded, so every design
pixel is a hard-edged block at 1× and 2×. That is exact only for an unrotated box; a rotated one is resampled. VT323,
Pixelify Sans and DotGothic16 have no regular grid and render smoothly.

Edit exports (Export, Post to Instagram) draw the boxes over the full-resolution pixels before encoding, offset
by the crop. The copy of the Edit photo that Collage uses (picked up automatically, or "Use photo from Edit" in a
frame's picker) **includes** Edit's text, drawn into the frame's image the same way, and follows later text edits
like the photo edits: the frame refreshes when Collage is shown again, keeping its own crop and zoom. Collage
exports offer JPG or PNG and 1× or 2×.

On the collage a dragged box stays inside the slide's area clear of Instagram's profile-grid crop (34 px each side
of a 4:5 slide), shown by faint dashed guides while editing; see docs/collage-design-notes.md.

## Persistence

Edit and Collage sessions survive quitting the app (owner's decision, 2026-12-03). `src/main/stills-session.ts`
keeps them in `<userData>/stills-session/`: `session.json` holds the state and `photos/` a private copy of every
photo a session uses (originals may move; only files in that folder are authorized for reading back).

- **Edit**: the open photo, its edits, its mask brush strokes (a small PNG), every photo's text boxes, the Edit or
  Collage mode and whether the library grid was showing. On launch the photo reopens with its edits and text.
  Not kept: an AI relight result, an imported custom .cube LUT, and undo history.
- **Collage**: template, photos (each frame's photo, framing, crop, zoom and rotation), captions and their styles,
  paper colours, free text boxes, export format and size, and which frame follows the Edit photo.
- Saves are debounced (about half a second after a change). Copies no session uses any more are deleted at the
  next launch. **New collage** (Collage footer, confirms first) clears photos, captions, text and framing and
  keeps the layout; Edit's own reset is **Reset** in the Edit toolbar, and **All photos** goes back to the library.

## Fonts

35 families, bundled as woff2 in `src/renderer/assets/fonts/text` and registered as `"Stills <name>"` in
`text-fonts.css`, so no system font can stand in and nothing loads from the network. Licences and the credits
table: `src/renderer/assets/fonts/text/licenses/` (packaged as `text-fonts-licenses/`).
