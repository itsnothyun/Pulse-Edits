/**
 * The text tool's font library: open-licence display faces bundled with the app
 * (woff2 in src/renderer/assets/fonts/text, latin subset, licences in ./licenses).
 * Nothing is fetched at runtime. Families are registered under a "Stills " prefix
 * (see text-fonts.css) so a same-named system font can never stand in for them.
 */

export type TextFontCategory = 'pixel' | 'serif' | 'display' | 'mono' | 'hand'

export const TEXT_FONT_CATEGORIES: readonly { id: TextFontCategory; label: string }[] = [
  { id: 'pixel', label: 'Pixel' },
  { id: 'serif', label: 'Editorial serif' },
  { id: 'display', label: 'Display & grotesk' },
  { id: 'mono', label: 'Mono & typewriter' },
  { id: 'hand', label: 'Handwritten' }
]

export interface TextFont {
  id: string
  /** Display name (the family's real name). */
  name: string
  category: TextFontCategory
  /** Weights the font really has; a variable font lists useful steps inside its range. */
  weights: number[]
  /** Weights that also have a true italic. */
  italic?: number[]
  /**
   * Bitmap-style fonts drawn on a square grid: the font size, in pixels, at which one
   * design pixel is exactly one screen pixel. Crisp sizes are whole multiples of it.
   */
  pixelEm?: number
  licence: 'OFL-1.1' | 'Apache-2.0'
  /** Upstream project (licence provenance; not shown in the UI). */
  source: string
}

const VAR = (from: number, to: number): number[] => [100, 200, 300, 400, 500, 600, 700, 800, 900].filter((w) => w >= from && w <= to)

export const TEXT_FONTS: readonly TextFont[] = [
  // Pixel / bitmap
  { id: 'silkscreen', name: 'Silkscreen', category: 'pixel', weights: [400, 700], pixelEm: 8, licence: 'OFL-1.1', source: 'github.com/googlefonts/silkscreen' },
  { id: 'pixelify-sans', name: 'Pixelify Sans', category: 'pixel', weights: VAR(400, 700), licence: 'OFL-1.1', source: 'github.com/eifetx/Pixelify-Sans' },
  { id: 'press-start-2p', name: 'Press Start 2P', category: 'pixel', weights: [400], pixelEm: 8, licence: 'OFL-1.1', source: 'github.com/codeman38/PressStart2P' },
  { id: 'vt323', name: 'VT323', category: 'pixel', weights: [400], licence: 'OFL-1.1', source: 'github.com/phoikoi/VT323' },
  { id: 'jersey-10', name: 'Jersey 10', category: 'pixel', weights: [400], pixelEm: 1400 / 75, licence: 'OFL-1.1', source: 'github.com/scfried/soft-type-jersey' },
  { id: 'tiny5', name: 'Tiny5', category: 'pixel', weights: [400], pixelEm: 8, licence: 'OFL-1.1', source: 'github.com/Gissio/font_tiny5' },
  { id: 'dotgothic16', name: 'DotGothic16', category: 'pixel', weights: [400], licence: 'OFL-1.1', source: 'github.com/fontworks-fonts/DotGothic16' },
  { id: 'micro-5', name: 'Micro 5', category: 'pixel', weights: [400], pixelEm: 11, licence: 'OFL-1.1', source: 'github.com/scfried/soft-type-micro' },
  // Editorial serif
  { id: 'instrument-serif', name: 'Instrument Serif', category: 'serif', weights: [400], italic: [400], licence: 'OFL-1.1', source: 'github.com/Instrument/instrument-serif' },
  { id: 'fraunces', name: 'Fraunces', category: 'serif', weights: VAR(100, 900), italic: VAR(100, 900), licence: 'OFL-1.1', source: 'github.com/undercasetype/Fraunces' },
  { id: 'dm-serif-display', name: 'DM Serif Display', category: 'serif', weights: [400], italic: [400], licence: 'OFL-1.1', source: 'github.com/googlefonts/dm-fonts' },
  { id: 'gloock', name: 'Gloock', category: 'serif', weights: [400], licence: 'OFL-1.1', source: 'github.com/duartp/gloock' },
  { id: 'young-serif', name: 'Young Serif', category: 'serif', weights: [400], licence: 'OFL-1.1', source: 'github.com/noirblancrouge/YoungSerif' },
  { id: 'bodoni-moda', name: 'Bodoni Moda', category: 'serif', weights: VAR(400, 900), italic: VAR(400, 900), licence: 'OFL-1.1', source: 'github.com/indestructible-type/Bodoni' },
  { id: 'italiana', name: 'Italiana', category: 'serif', weights: [400], licence: 'OFL-1.1', source: 'github.com/googlefonts/italiana' },
  // Display / grotesk
  { id: 'syne', name: 'Syne', category: 'display', weights: VAR(400, 800), licence: 'OFL-1.1', source: 'gitlab.com/bonjour-monde/fonderie/syne-typeface' },
  { id: 'unbounded', name: 'Unbounded', category: 'display', weights: VAR(200, 900), licence: 'OFL-1.1', source: 'github.com/googlefonts/unbounded' },
  { id: 'bricolage-grotesque', name: 'Bricolage Grotesque', category: 'display', weights: VAR(200, 800), licence: 'OFL-1.1', source: 'github.com/ateliertriay/bricolage' },
  { id: 'space-grotesk', name: 'Space Grotesk', category: 'display', weights: VAR(300, 700), licence: 'OFL-1.1', source: 'github.com/floriankarsten/space-grotesk' },
  { id: 'big-shoulders-display', name: 'Big Shoulders Display', category: 'display', weights: VAR(100, 900), licence: 'OFL-1.1', source: 'github.com/xotypeco/big_shoulders' },
  { id: 'climate-crisis', name: 'Climate Crisis', category: 'display', weights: [400], licence: 'OFL-1.1', source: 'github.com/dancoull/ClimateCrisis' },
  { id: 'bagel-fat-one', name: 'Bagel Fat One', category: 'display', weights: [400], licence: 'OFL-1.1', source: 'github.com/JAMO-TYPEFACE/BagelFat' },
  { id: 'rubik-mono-one', name: 'Rubik Mono One', category: 'display', weights: [400], licence: 'OFL-1.1', source: 'github.com/googlefonts/rubik' },
  { id: 'major-mono-display', name: 'Major Mono Display', category: 'display', weights: [400], licence: 'OFL-1.1', source: 'github.com/googlefonts/majormono' },
  { id: 'monoton', name: 'Monoton', category: 'display', weights: [400], licence: 'OFL-1.1', source: 'fonts.google.com/specimen/Monoton' },
  // Mono / typewriter
  { id: 'space-mono', name: 'Space Mono', category: 'mono', weights: [400, 700], italic: [400], licence: 'OFL-1.1', source: 'github.com/googlefonts/spacemono' },
  { id: 'ibm-plex-mono', name: 'IBM Plex Mono', category: 'mono', weights: [400, 700], italic: [400], licence: 'OFL-1.1', source: 'github.com/IBM/plex' },
  { id: 'courier-prime', name: 'Courier Prime', category: 'mono', weights: [400, 700], italic: [400], licence: 'OFL-1.1', source: 'github.com/quoteunquoteapps/CourierPrime' },
  { id: 'special-elite', name: 'Special Elite', category: 'mono', weights: [400], licence: 'Apache-2.0', source: 'fonts.google.com/specimen/Special+Elite' },
  // Handwritten / script
  { id: 'reenie-beanie', name: 'Reenie Beanie', category: 'hand', weights: [400], licence: 'OFL-1.1', source: 'fonts.google.com/specimen/Reenie+Beanie' },
  { id: 'homemade-apple', name: 'Homemade Apple', category: 'hand', weights: [400], licence: 'Apache-2.0', source: 'fonts.google.com/specimen/Homemade+Apple' },
  { id: 'nothing-you-could-do', name: 'Nothing You Could Do', category: 'hand', weights: [400], licence: 'OFL-1.1', source: 'fonts.google.com/specimen/Nothing+You+Could+Do' },
  { id: 'caveat-brush', name: 'Caveat Brush', category: 'hand', weights: [400], licence: 'OFL-1.1', source: 'github.com/googlefonts/caveat' },
  { id: 'gochi-hand', name: 'Gochi Hand', category: 'hand', weights: [400], licence: 'OFL-1.1', source: 'fonts.google.com/specimen/Gochi+Hand' },
  { id: 'permanent-marker', name: 'Permanent Marker', category: 'hand', weights: [400], licence: 'Apache-2.0', source: 'fonts.google.com/specimen/Permanent+Marker' }
]

const BY_ID = new Map(TEXT_FONTS.map((f) => [f.id, f]))

export const DEFAULT_TEXT_FONT_ID = 'instrument-serif'

export function getTextFont(id: string | undefined): TextFont {
  return (id && BY_ID.get(id)) || BY_ID.get(DEFAULT_TEXT_FONT_ID)!
}

/** The CSS family name the font is registered under (text-fonts.css). */
export function textFontFamily(font: TextFont): string {
  return `"Stills ${font.name}"`
}

/** Nearest weight the font really has (no faux bold). */
export function nearestWeight(font: TextFont, weight: number): number {
  return font.weights.reduce((best, w) => (Math.abs(w - weight) < Math.abs(best - weight) ? w : best), font.weights[0])
}

/** True when the font has a real italic at that weight (no faux slant). */
export function hasItalic(font: TextFont, weight: number): boolean {
  return Boolean(font.italic?.includes(nearestWeight(font, weight)))
}

/** A canvas/CSS font shorthand for this font. */
export function textFontShorthand(font: TextFont, weight: number, italic: boolean, sizePx: number): string {
  const w = nearestWeight(font, weight)
  return `${italic && hasItalic(font, w) ? 'italic' : 'normal'} ${w} ${sizePx}px ${textFontFamily(font)}`
}

/** Crisp sizes for a pixel font: whole multiples of its pixel em, between min and max. */
export function crispSizes(font: TextFont, min = 6, max = 640): number[] {
  if (!font.pixelEm) return []
  const out: number[] = []
  for (let k = 1; k * font.pixelEm <= max; k++) if (k * font.pixelEm >= min) out.push(Math.round(k * font.pixelEm * 1000) / 1000)
  return out
}

/** Snap a size to the nearest crisp size for a pixel font; other fonts keep the size. */
export function snapCrispSize(font: TextFont, size: number): number {
  if (!font.pixelEm) return size
  const k = Math.max(1, Math.round(size / font.pixelEm))
  return Math.round(k * font.pixelEm * 1000) / 1000
}

/** Load every face of the given fonts (all of them by default) so canvases can draw them. */
export async function loadTextFonts(fonts: readonly TextFont[] = TEXT_FONTS): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return
  const jobs: Promise<unknown>[] = []
  for (const f of fonts) {
    for (const w of f.weights) jobs.push(document.fonts.load(`normal ${w} 32px ${textFontFamily(f)}`).catch(() => []))
    for (const w of f.italic ?? []) jobs.push(document.fonts.load(`italic ${w} 32px ${textFontFamily(f)}`).catch(() => []))
  }
  await Promise.all(jobs)
}
