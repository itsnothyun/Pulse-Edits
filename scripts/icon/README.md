# Pulse Edits app icon

A black rounded-square app tile with a white pixel (dot-matrix) pulse line inside four pixel crop-frame corners: the pulse is the brand, the crop frame says "editor". Monochrome, pixel grid, legible at 16 px.

## Source and exports

- **Master:** `resources/pulse-edits-icon.png`, 1024 × 1024 RGBA. Generated on 2026-11-29 with Antigravity's image model (`agy -p`, image-generator subagent) using the previous pulse icon as the style reference, then given a transparent outer canvas (the tile keeps its ~9% padding). A copy for docs lives at `docs/brand/pulse-edits-icon.png`.
- **Other options from the same run:** `docs/brand/logo-options/` (playhead, trim brackets, crop frame [chosen], timeline track, split cut) and the prompt used, `docs/brand/logo-options/prompt.txt`.
- **App assets:** `build/icon.png` (1024px), `build/icon.icns` (macOS), and `build/icon.ico` (Windows: 16, 24, 32, 48, 64, 128, 256px).
- **In-app icon:** `src/renderer/assets/brand/pulse-icon.png` (512px, palette PNG), used by the sidebar lockup.
- **Compatibility exports:** `resources/bridgeclip-icon.svg` (1024px) and `resources/bridgeclip-icon-small.svg` (128px) embed PNG data; they are not vector masters.
- **Preview:** open `scripts/icon/icon.html` to inspect 16–128px sizes against dark and light surfaces.

Run `npm run icons` on macOS (Node, sips and iconutil required). All sizes are exported directly from the master, preserving its transparent padding. To revise the artwork, generate a new master, replace `resources/pulse-edits-icon.png`, run the exporter and re-export the in-app PNG. Do not edit generated assets individually.
