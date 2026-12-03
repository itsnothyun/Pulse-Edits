# Pulse Edits app icon

A black rounded-square app tile with a white pixel (dot-matrix) pulse line inside four pixel crop-frame corners: the pulse is the brand, the crop frame says "editor". Monochrome, pixel grid, legible at 16 px.

## Source and exports

- **Master:** `resources/pulse-edits-icon.svg`, an editable vector drawing (1024 × 1024: an 824 px tile with radius 185 and a 20 × 20 dot grid). Redrawn on 2026-12-04 as SVG from the earlier image-model artwork, following the [logo-design skill](https://github.com/kaankiziltug/logo-design-skill) (MIT): same idea, symmetric crop-frame corners, centred with a small optical lift. `docs/brand/symbol.svg` is the black one-colour mark; `docs/brand/icon-full-bleed.svg` is the opaque square version for platforms that apply their own mask (iOS).
- **Raster master:** `resources/pulse-edits-icon.png`, 1024 × 1024 RGBA rendered from the SVG. A copy for docs lives at `docs/brand/pulse-edits-icon.png`; `docs/brand/header.png` is the README header.
- **Earlier options:** `docs/brand/logo-options/` (image-model options from 2026-11-29 and the prompt used).
- **App assets:** `build/icon.png` (1024px), `build/icon.icns` (macOS), and `build/icon.ico` (Windows: 16, 24, 32, 48, 64, 128, 256px).
- **In-app icon:** `src/renderer/assets/brand/pulse-icon.png` (512px, palette PNG), used by the sidebar lockup.
- **Compatibility exports:** `resources/bridgeclip-icon.svg` (1024px) and `resources/bridgeclip-icon-small.svg` (128px) embed PNG data; they are not vector masters.
- **Preview:** open `scripts/icon/icon.html` to inspect 16–128px sizes against dark and light surfaces.

Run `npm run icons` on macOS (Node, sips and iconutil required). All sizes are exported from `resources/pulse-edits-icon.png`. To revise the artwork, edit the SVG master, render it to `resources/pulse-edits-icon.png` at 1024 px, run the exporter and re-export the in-app PNG. Do not edit generated assets individually.
