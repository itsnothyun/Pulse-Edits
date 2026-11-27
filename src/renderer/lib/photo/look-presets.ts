import type { PhotoPresetDefinition } from './presets'

/**
 * Presets for Stills' "Looks" (see looks.ts). Each is a colour grade at
 * 70% — the strength photo guides call most natural — plus the slider recipe
 * the look is known for (grain, glow, vignette), with skin protection tuned to
 * how much the look should touch faces.
 */
const look = (
  id: string, name: string, subtitle: string, description: string,
  extras: Pick<PhotoPresetDefinition, 'skin' | 'adjustments'> & { lutIntensity?: number } = {}
): PhotoPresetDefinition => ({
  id, name, subtitle, category: 'looks', description,
  lutId: `look-${id}`, lutIntensity: extras.lutIntensity ?? 70,
  flash: { enabled: false },
  skin: { skinProtection: 80, ...extras.skin },
  adjustments: extras.adjustments
})

export const LOOK_PRESETS: readonly PhotoPresetDefinition[] = [
  look('street-negative', 'Street Negative', 'Film · Negative', 'Classic negative film: teal shadows, amber highlights, olive greens and deep reds.',
    { adjustments: { grain: 14, clarity: 6 } }),
  look('instant-fade', 'Instant Fade', 'Film · Instant', 'Instant-film print: punchy mids, milky faded blacks and creamy warm whites.',
    { adjustments: { grain: 12, vignette: 16 } }),
  look('retro-summer', 'Retro Summer', 'Film · Retro', 'Warm, contrasty and heavily desaturated retro film with strong grain.',
    { lutIntensity: 75, adjustments: { grain: 40, sharpness: 20 } }),
  look('soft-glow', 'Soft Glow', 'Film · Glow', 'Gentle, luminous grade: pulled highlights, low contrast, warm with a film glow.',
    { adjustments: { halation: 45, clarity: -12 } }),
  look('autumn-field', 'Autumn Field', 'Film · Warm', 'Warm film for autumn portraits: amber light and olive-orange foliage.',
    { adjustments: { grain: 12 } }),
  look('airy-daylight', 'Airy Daylight', 'Airy · Light', 'Bright, low-contrast Japanese airy look with clean cool whites and soft pastels.',
    { skin: { porcelainTone: 6 } }),
  look('magazine', 'Magazine', 'Airy · Print', 'Faded magazine print: desaturated, green-cyan shadows, warm paper whites.',
    { adjustments: { grain: 10 } }),
  look('cream', 'Cream', 'Soft · Cream', 'Milky ivory tones with soft contrast and peachy skin.',
    { adjustments: { halation: 18, clarity: -8 } }),
  look('hazy-afternoon', 'Hazy Afternoon', 'Mood · Haze', 'Warm, hazy afternoon light with softened contrast and a touch of noise.',
    { adjustments: { halation: 30, grain: 6, clarity: -10 } }),
  look('blue-summer', 'Blue Summer', 'Mood · Cool', 'Fresh cool tones for sea and sky.'),
  look('fresh', 'Fresh', 'Mood · Bright', 'Bright and clean, with lively greens and skies.'),
  look('tasty', 'Tasty', 'Scene · Food', 'Warm, appetising reds, oranges and yellows for food.',
    { skin: { skinProtection: 55 }, adjustments: { clarity: 12 } }),
  look('vivid-scenery', 'Vivid Scenery', 'Scene · Landscape', 'Deeper skies, vivid foliage and crisp contrast for landscapes.',
    { skin: { skinProtection: 60 }, adjustments: { clarity: 18 } }),
  look('noir', 'Noir', 'Mono · Black & white', 'Black and white with a red-filter mix: darker skies, brighter skin.',
    { lutIntensity: 100, skin: { skinProtection: 0 }, adjustments: { grain: 18 } }),
  look('peach', 'Peach', 'Soft · Peach', 'Rosy-peach highlights, soft contrast and pastel greens.',
    { adjustments: { halation: 14 } }),
  look('matcha', 'Matcha', 'Soft · Green', 'Muted matcha greens with cream highlights; quiet and calm.',
    { adjustments: { grain: 8 } }),
  look('golden-hour', 'Golden Hour', 'Mood · Sunset', 'Amber sunlight, warm shadows and teal-leaning skies.',
    { adjustments: { halation: 20 } }),
  look('pastel', 'Pastel', 'Soft · Candy', 'Bright and soft, every colour lightened towards candy tones.',
    { adjustments: { clarity: -8 } }),
  look('neon-city', 'Neon City', 'Mood · Night', 'Teal shadows, magenta highlights and electric blues for city nights.',
    { skin: { skinProtection: 88 }, adjustments: { halation: 16 } }),
  look('sepia', 'Sepia', 'Mono · Warm', 'Warm brown monochrome with cream paper highlights.',
    { lutIntensity: 100, skin: { skinProtection: 0 }, adjustments: { grain: 16, vignette: 14 } }),
  look('sakura', 'Sakura', 'Mood · Blossom', 'Pink blossom highlights and minty greens, bright and fresh.'),
  look('winter-clear', 'Winter Clear', 'Mood · Cold', 'Cool, bright and crisp: clean whites and clear blues.',
    { adjustments: { clarity: 8 } }),
  look('vermilion-ink', 'Vermilion Ink', 'Colour · Ink', 'Traditional-colour palette: muted ink and jade with vermilion reds kept alive.',
    { adjustments: { grain: 8 } })
]
