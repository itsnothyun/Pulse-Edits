import type { PhotoPresetDefinition } from './presets'

/**
 * Presets for the Meitu-style "Looks" (see looks.ts). Each is a colour grade at
 * 70% — the strength Meitu guides call most natural — plus the slider recipe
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
  look('street-negative', 'Street Negative', 'Film · 胶片', 'Classic negative film: teal shadows, amber highlights, olive greens and deep reds.',
    { adjustments: { grain: 14, clarity: 6 } }),
  look('instant-fade', 'Instant Fade', 'Film · 拍立得', 'Instant-film print: punchy mids, milky faded blacks and creamy warm whites.',
    { adjustments: { grain: 12, vignette: 16 } }),
  look('retro-summer', 'Retro Summer', 'Film · 复古', 'Warm, contrasty and heavily desaturated retro film with strong grain.',
    { lutIntensity: 75, adjustments: { grain: 40, sharpness: 20 } }),
  look('soft-glow', 'Soft Glow', 'Film · 柔光', 'Gentle, luminous grade: pulled highlights, low contrast, warm with a film glow.',
    { adjustments: { halation: 45, clarity: -12 } }),
  look('autumn-field', 'Autumn Field', 'Film · 暖调', 'Warm film for autumn portraits: amber light and olive-orange foliage.',
    { adjustments: { grain: 12 } }),
  look('airy-daylight', 'Airy Daylight', 'Japanese · 日系', 'Bright, low-contrast Japanese airy look with clean cool whites and soft pastels.',
    { skin: { porcelainTone: 6 } }),
  look('magazine', 'Magazine', 'Japanese · 日杂', 'Faded magazine print: desaturated, green-cyan shadows, warm paper whites.',
    { adjustments: { grain: 10 } }),
  look('cream', 'Cream', 'Soft · 奶油', 'Milky ivory tones with soft contrast and peachy skin.',
    { adjustments: { halation: 18, clarity: -8 } }),
  look('hazy-afternoon', 'Hazy Afternoon', 'Mood · 朦胧', 'Warm, hazy afternoon light with softened contrast and a touch of noise.',
    { adjustments: { halation: 30, grain: 6, clarity: -10 } }),
  look('blue-summer', 'Blue Summer', 'Mood · 蓝调', 'Fresh cool tones for sea and sky.'),
  look('fresh', 'Fresh', 'Mood · 清新', 'Bright and clean, with lively greens and skies.'),
  look('tasty', 'Tasty', 'Scene · 美食', 'Warm, appetising reds, oranges and yellows for food.',
    { skin: { skinProtection: 55 }, adjustments: { clarity: 12 } }),
  look('vivid-scenery', 'Vivid Scenery', 'Scene · 风景', 'Deeper skies, vivid foliage and crisp contrast for landscapes.',
    { skin: { skinProtection: 60 }, adjustments: { clarity: 18 } }),
  look('noir', 'Noir', 'Mono · 黑白', 'Black and white with a red-filter mix: darker skies, brighter skin.',
    { lutIntensity: 100, skin: { skinProtection: 0 }, adjustments: { grain: 18 } }),
  look('vermilion-ink', 'Vermilion Ink', 'Colour · 传统色', 'Traditional-colour palette: muted ink and jade with vermilion reds kept alive.',
    { adjustments: { grain: 8 } })
]
