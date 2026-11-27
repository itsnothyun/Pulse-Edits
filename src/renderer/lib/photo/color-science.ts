import { clamp, lerp, smoothstep, type SubjectAnalysisResult } from './types'

export interface RgbTuple {
  r: number
  g: number
  b: number
}

/** Rec.709 relative luminance for normalized [0, 1] RGB. */
export function rgbLuma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Convert sRGB channel [0, 1] to linear light [0, 1]. */
export function srgbToLinear(c: number): number {
  const v = clamp(c, 0, 1)
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

/** Compute perceptual OkLab lightness L in [0, 1] from normalized sRGB [0, 1]. */
export function rgbToOklabL(r: number, g: number, b: number): number {
  const lr = srgbToLinear(r)
  const lg = srgbToLinear(g)
  const lb = srgbToLinear(b)
  const l = Math.cbrt(Math.max(0, 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb))
  const m = Math.cbrt(Math.max(0, 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb))
  const s = Math.cbrt(Math.max(0, 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb))
  return clamp(0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 0, 1)
}

export interface FaceSkinLuminanceResult {
  /** Per-face median OkLab lightness L (sorted largest face box first, matching WebGL uFaceBox order). */
  faceOkLumas: number[]
  /** Overall median OkLab lightness L over detected skin (or subject fallback). */
  globalSkinOkLuma: number
}

function medianOf(values: number[], fallback: number): number {
  if (values.length === 0) return fallback
  values.sort((a, b) => a - b)
  const mid = values.length >> 1
  return values.length % 2 === 1 ? values[mid] : 0.5 * (values[mid - 1] + values[mid])
}

/**
 * Measure per-face and global skin OkLab lightness L directly from image pixels + subject/skin mask.
 * Runs in <1ms on a 256px-max-dim sample buffer so Pass 2 flash gain adapts to each face's true exposure.
 */
export function measureFaceSkinLuminance(
  photoRgba: Uint8ClampedArray | Uint8Array,
  photoWidth: number,
  photoHeight: number,
  maskRgba: Uint8ClampedArray | Uint8Array,
  maskWidth: number,
  maskHeight: number,
  faces: readonly { box: readonly [number, number, number, number] }[],
  maxFaces = 8
): FaceSkinLuminanceResult {
  const globalSkin: number[] = []
  const globalSubject: number[] = []

  const sampleSkinAt = (x: number, y: number): { subj: number; skin: number } => {
    const mx = Math.min(maskWidth - 1, Math.max(0, Math.floor(((x + 0.5) / Math.max(1, photoWidth)) * maskWidth)))
    const my = Math.min(maskHeight - 1, Math.max(0, Math.floor(((y + 0.5) / Math.max(1, photoHeight)) * maskHeight)))
    const mp = (my * maskWidth + mx) * 4
    return { subj: maskRgba[mp] ?? 0, skin: maskRgba[mp + 1] ?? 0 }
  }

  for (let y = 0; y < photoHeight; y++) {
    for (let x = 0; x < photoWidth; x++) {
      const { subj, skin } = sampleSkinAt(x, y)
      if (skin >= 128 || subj >= 128) {
        const p = (y * photoWidth + x) * 4
        const okL = rgbToOklabL(photoRgba[p] / 255, photoRgba[p + 1] / 255, photoRgba[p + 2] / 255)
        if (skin >= 128) globalSkin.push(okL)
        if (subj >= 128) globalSubject.push(okL)
      }
    }
  }

  const primary = [...faces]
    .sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])
    .slice(0, maxFaces)

  const faceOkLumas: number[] = []
  const faceSkinAll: number[] = []
  for (const face of primary) {
    const [bx, by, bw, bh] = face.box
    const x0 = Math.max(0, Math.floor(bx * photoWidth))
    const y0 = Math.max(0, Math.floor(by * photoHeight))
    const x1 = Math.min(photoWidth, Math.ceil((bx + bw) * photoWidth))
    const y1 = Math.min(photoHeight, Math.ceil((by + bh) * photoHeight))

    const strongSkin: number[] = []
    const softSkin: number[] = []
    const innerBox: number[] = []
    const ix0 = x0 + Math.floor((x1 - x0) * 0.2)
    const ix1 = x1 - Math.floor((x1 - x0) * 0.2)
    const iy0 = y0 + Math.floor((y1 - y0) * 0.2)
    const iy1 = y1 - Math.floor((y1 - y0) * 0.2)

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const { skin } = sampleSkinAt(x, y)
        const p = (y * photoWidth + x) * 4
        const okL = rgbToOklabL(photoRgba[p] / 255, photoRgba[p + 1] / 255, photoRgba[p + 2] / 255)
        if (skin >= 128) {
          strongSkin.push(okL)
          faceSkinAll.push(okL)
        } else if (skin >= 64) {
          softSkin.push(okL)
        }
        if (x >= ix0 && x < ix1 && y >= iy0 && y < iy1) innerBox.push(okL)
      }
    }

    if (strongSkin.length >= 8) {
      faceOkLumas.push(medianOf(strongSkin, 0.55))
    } else if (strongSkin.length + softSkin.length >= 8) {
      faceOkLumas.push(medianOf([...strongSkin, ...softSkin], 0.55))
    } else if (innerBox.length >= 4) {
      faceOkLumas.push(medianOf(innerBox, 0.55))
    } else {
      faceOkLumas.push(0.55)
    }
  }

  // Prefer detected face skin pixels so global reference exposure is never diluted by background/clothing.
  const globalSkinOkLuma = faceSkinAll.length >= 12
    ? medianOf(faceSkinAll, 0.55)
    : globalSkin.length >= 12
      ? medianOf(globalSkin, 0.55)
      : faceOkLumas.length > 0
        ? medianOf(faceOkLumas, 0.55)
        : globalSubject.length >= 12
          ? medianOf(globalSubject, 0.55)
          : 0.55

  return { faceOkLumas, globalSkinOkLuma }
}

/**
 * Convert normalized RGB [0, 1] to HSV (h in [0, 360), s in [0, 1], v in [0, 1]).
 */
export function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d > 1e-6) {
    if (max === r) h = 60 * (((g - b) / d) % 6)
    else if (max === g) h = 60 * ((b - r) / d + 2)
    else h = 60 * ((r - g) / d + 4)
  }
  if (h < 0) h += 360
  const s = max > 1e-6 ? d / max : 0
  return { h, s, v: max }
}

/**
 * Smooth YCbCr + HSV skin-tone probability mask in [0, 1].
 * Mirrors Pass 1 of the WebGL shader so CPU analysis and automated tests match GPU behavior.
 * Covers fair-to-deep complexions while rejecting blue/green/neon background pixels.
 */
export function computeSkinProbability(r: number, g: number, b: number): number {
  const cr = clamp(r, 0, 1)
  const cg = clamp(g, 0, 1)
  const cb = clamp(b, 0, 1)

  // BT.601 YCbCr in [0, 255] scale for well-established skin ellipse thresholds
  const y = 16 + 65.481 * cr + 128.553 * cg + 24.966 * cb
  const cbVal = 128 - 37.797 * cr - 74.203 * cg + 112.0 * cb
  const crVal = 128 + 112.0 * cr - 93.786 * cg - 18.214 * cb

  // Smooth elliptical distance in (Cb, Cr) centered around natural human skin (105, 151)
  const dCb = (cbVal - 104.0) / 22.0
  const dCr = (crVal - 150.0) / 21.0
  const chromaDist2 = dCb * dCb + dCr * dCr
  const ycbcrScore = Math.exp(-0.55 * chromaDist2)

  // Luminance gate: exclude pitch black and clipped pure white
  const lumaGate = smoothstep(26, 56, y) * (1 - smoothstep(236, 252, y))

  // HSV hue & saturation check to prevent oversaturated orange/red props from triggering
  const { h, s } = rgbToHsv(cr, cg, cb)
  // Wrap hue around 0 degrees so slightly rosy tones (345..360) also qualify
  const wrappedHue = h > 300 ? h - 360 : h
  const hueScore = smoothstep(-18, 4, wrappedHue) * (1 - smoothstep(38, 56, wrappedHue))
  const satScore = smoothstep(0.05, 0.14, s) * (1 - smoothstep(0.68, 0.88, s))

  // Red channel should exceed blue for natural skin under normal/warm lighting
  const rbGate = smoothstep(-0.02, 0.05, cr - cb)

  return clamp(ycbcrScore * lumaGate * (0.45 + 0.55 * hueScore * satScore) * rbGate, 0, 1)
}

/**
 * Targeted Anti-Yellowing / De-Yellowing (去黄) for clean luminous skin.
 * Neutralizes muddy yellow-green indoor lighting casts in skin midtones while allowing
 * optional porcelain cool-pink (+porcelainTone) or warm-rosy (-porcelainTone) undertone balance.
 */
export function applyDeYellow(
  r: number,
  g: number,
  b: number,
  skinProb: number,
  amount: number,
  porcelainTone = 0
): RgbTuple {
  const strength = clamp(amount, 0, 1)
  const tone = clamp(porcelainTone, -1, 1)
  if (strength <= 1e-4 && Math.abs(tone) <= 1e-4) {
    return { r, g, b }
  }

  const luma = rgbLuma(r, g, b)
  // Bell curve strongest in skin midtones; protects deep shadows and near-white highlights
  const midtoneWeight = smoothstep(0.08, 0.30, luma) * (1 - smoothstep(0.84, 0.99, luma))
  const mask = clamp(skinProb, 0, 1) * midtoneWeight

  // Measure yellow-green excess: yellow = avg(r,g) - b, green cast = g - 0.5*(r + b)
  const yellowExcess = Math.max(0, 0.5 * (r + g) - b)
  const greenExcess = Math.max(0, g - (0.56 * r + 0.44 * b))

  // Clean yellow & green cast while preserving luminance
  let outR = r + mask * strength * (0.045 * yellowExcess)
  let outG = g - mask * strength * (0.14 * yellowExcess + 0.22 * greenExcess)
  let outB = b + mask * strength * (0.28 * yellowExcess + 0.08 * greenExcess)

  // Optional porcelain (+: clean cool-pink clarity) vs rosy (-: warm translucent blush)
  if (Math.abs(tone) > 1e-4) {
    const cool = Math.max(0, tone)
    const warm = Math.max(0, -tone)
    outR += mask * (0.045 * warm + 0.025 * cool)
    outG += mask * (-0.018 * warm - 0.012 * cool)
    outB += mask * (-0.025 * warm + 0.055 * cool)
  }

  // Restore original luminance plus a subtle clean luminous lift proportional to de-yellowing
  const newLuma = rgbLuma(outR, outG, outB)
  const targetLuma = clamp(luma + mask * strength * 0.032, 0, 1)
  if (newLuma > 1e-4) {
    const scale = targetLuma / newLuma
    // Blend 65% toward luma-matched scale so highlights don't oversaturate
    const blendedScale = lerp(1, scale, 0.65)
    outR *= blendedScale
    outG *= blendedScale
    outB *= blendedScale
  }

  return {
    r: clamp(outR, 0, 1),
    g: clamp(outG, 0, 1),
    b: clamp(outB, 0, 1)
  }
}

/**
 * Soft-knee HDR highlight roll-off / specular oil control (高光压制).
 * Smoothly compresses bright specular hotspots (weighted stronger on skin) via a tanh shoulder
 * so direct flash highlights stay pearl-smooth instead of harshly clipped or oily.
 */
export function applyHighlightRollOff(
  r: number,
  g: number,
  b: number,
  skinProb: number,
  amount: number
): RgbTuple {
  const strength = clamp(amount, 0, 1)
  if (strength <= 1e-4) return { r, g, b }

  const luma = rgbLuma(r, g, b)
  const skinWeight = 0.35 + 0.65 * clamp(skinProb, 0, 1)
  const effStrength = strength * skinWeight

  // Lower knee as strength rises so oily forehead/nose hotspots compress cleanly
  const knee = lerp(0.84, 0.58, effStrength)
  if (luma <= knee) return { r, g, b }

  const headroom = Math.max(1e-4, 1.0 - knee)
  const excess = (luma - knee) / headroom
  // C1-continuous soft-knee shoulder: derivative=1 at knee, strictly compresses highlights above knee
  const k = 1.0 + effStrength * 1.65
  const compressedLuma = knee + headroom * (Math.tanh(excess * k) / k)
  const ratio = compressedLuma / Math.max(1e-4, luma)

  let outR = r * ratio
  let outG = g * ratio
  let outB = b * ratio

  // Subtle specular hue-stabilization: very bright oily patches get a touch cleaner/less yellow
  const specWeight = smoothstep(knee, 0.98, luma) * effStrength * clamp(skinProb, 0, 1)
  const outLuma = rgbLuma(outR, outG, outB)
  outR = lerp(outR, outLuma * 1.015, specWeight * 0.14)
  outG = lerp(outG, outLuma * 0.995, specWeight * 0.14)
  outB = lerp(outB, outLuma * 0.99, specWeight * 0.14)

  return {
    r: clamp(outR, 0, 1),
    g: clamp(outG, 0, 1),
    b: clamp(outB, 0, 1)
  }
}

/**
 * Skin-tone gamut protection when stylized 3D LUTs are applied.
 * Keeps the graded pixel's luminance/contrast while constraining skin chrominance toward
 * the natural pre-LUT skin hue/saturation so aggressive filters don't turn skin orange/green/grey.
 */
export function applySkinGamutProtection(
  cleanR: number,
  cleanG: number,
  cleanB: number,
  gradedR: number,
  gradedG: number,
  gradedB: number,
  skinProb: number,
  protectionStrength: number
): RgbTuple {
  const protect = clamp(protectionStrength, 0, 1) * clamp(skinProb, 0, 1)
  if (protect <= 1e-4) {
    return { r: gradedR, g: gradedG, b: gradedB }
  }

  const cleanLuma = Math.max(1e-4, rgbLuma(cleanR, cleanG, cleanB))
  const gradedLuma = rgbLuma(gradedR, gradedG, gradedB)

  // Preserve the graded contrast/luminance curve while restoring clean skin chrominance
  const lumaRatio = clamp(gradedLuma / cleanLuma, 0.45, 1.85)
  const chromaPreservedR = clamp(cleanR * lumaRatio, 0, 1)
  const chromaPreservedG = clamp(cleanG * lumaRatio, 0, 1)
  const chromaPreservedB = clamp(cleanB * lumaRatio, 0, 1)

  // Allow 20% of the stylized LUT tint through even at 100% protection so the portrait sits cohesively
  const mixFactor = protect * 0.80
  return {
    r: clamp(lerp(gradedR, chromaPreservedR, mixFactor), 0, 1),
    g: clamp(lerp(gradedG, chromaPreservedG, mixFactor), 0, 1),
    b: clamp(lerp(gradedB, chromaPreservedB, mixFactor), 0, 1)
  }
}

/**
 * Strict subject-matte gating used by Pass 2 Spotlight/Key Light relighting.
 * Mirrors PASS2_RELIGHT_FRAGMENT: zeros out outer low-alpha guided-filter matte bleed (<0.42)
 * on normal/well-lit scenes so foreground flash lift never creates a glowing halo, while
 * smoothly bridging antialiased dark-subject silhouette pixels on strongly lifted backlit photos
 * so no dark "sticker" outline trough forms between foreground and background.
 */
export function computeFlashMatteGate(
  subjectMask: number,
  skinMask: number,
  backlitContext?: { srcOkL: number; bgOkL: number; localRefOkL: number; headroom: number; headProximity?: number }
): number {
  const sm = clamp(subjectMask, 0, 1)
  const sk = clamp(skinMask, 0, 1)
  const matteGate = smoothstep(0.44, 0.70, sm)
  const innerSkinBoost = smoothstep(0.38, 0.62, sm) * smoothstep(0.25, 0.60, sk)
  let backlitEdgeGate = 0
  if (backlitContext) {
    const fgDarkerThanBg = smoothstep(0.10, 0.28, backlitContext.bgOkL - backlitContext.localRefOkL)
    const strongLift = smoothstep(0.18, 0.34, backlitContext.headroom)
    const pxDarkerThanBg = smoothstep(0.015, 0.095, backlitContext.bgOkL - backlitContext.srcOkL)
    const headProximity = clamp(backlitContext.headProximity ?? 1, 0, 1)
    const backlitAlpha = clamp((sm - 0.02) / 0.90, 0, 1)
    backlitEdgeGate = backlitAlpha * fgDarkerThanBg * strongLift * pxDarkerThanBg * headProximity
  }
  return Math.max(matteGate, innerSkinBoost, backlitEdgeGate)
}

/**
 * Edge-aware luma-gradient protection factor used by Pass 3 gain-scaled night denoising.
 * Mirrors PASS3_TONE_FRAGMENT: returns ~1.0 on flat noisy cheeks (full grain suppression) and drops
 * sharply toward ~0.08 along strong luminance or matte boundaries (preserving jawlines & facial contours).
 */
export function computeEdgeAwareDenoiseProtect(
  localLumaGrad: number,
  subjectMatteGrad: number,
  skinMaskGrad: number,
  denoiseStrength: number
): number {
  const dn = clamp(denoiseStrength, 0, 1)
  const gradLo = lerp(0.058, 0.115, dn)
  const gradHi = lerp(0.160, 0.230, dn)
  const contourEdge = Math.max(
    smoothstep(gradLo, gradHi, Math.max(0, localLumaGrad)),
    smoothstep(0.10, 0.30, Math.max(0, subjectMatteGrad)),
    smoothstep(0.20, 0.48, Math.max(0, skinMaskGrad))
  )
  return 1 - contourEdge * 0.92
}

/**
 * Fast client-side multi-cue portrait/foreground subject analyzer (<10ms on 128x128 buffer).
 * Estimates:
 *  - dominant face/skin focus centroid (focusX, focusY) and spread radius
 *  - ambient border background color statistics
 *  - smooth foreground subject mask combining skin anchor, border-background color separation,
 *    and vertical head-to-shoulders portrait prior.
 */
export function analyzeImageSubject(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number
): SubjectAnalysisResult {
  const pixelCount = width * height
  const skinMap = new Float32Array(pixelCount)

  // 1. Compute skin map & border background color stats
  let bgSumR = 0
  let bgSumG = 0
  let bgSumB = 0
  let bgCount = 0

  let skinSumX = 0
  let skinSumY = 0
  let skinWeightSum = 0

  const borderX = Math.max(2, Math.floor(width * 0.12))
  const borderY = Math.max(2, Math.floor(height * 0.10))

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x
      const p = idx * 4
      const r = rgba[p] / 255
      const g = rgba[p + 1] / 255
      const b = rgba[p + 2] / 255

      const skin = computeSkinProbability(r, g, b)
      skinMap[idx] = skin

      const nx = (x + 0.5) / width
      const ny = (y + 0.5) / height

      // Center-weighted skin accumulation (faces sit more often in upper-middle 70% of portraits)
      if (skin > 0.25) {
        const spatialPrior = Math.exp(-((nx - 0.5) ** 2 / 0.18 + (ny - 0.38) ** 2 / 0.22))
        const w = skin * (0.35 + 0.65 * spatialPrior)
        skinSumX += nx * w
        skinSumY += ny * w
        skinWeightSum += w
      }

      // Sample outer left/right/top edges as background ambient estimate
      const isBorder = x < borderX || x >= width - borderX || y < borderY
      if (isBorder && skin < 0.35) {
        bgSumR += r
        bgSumG += g
        bgSumB += b
        bgCount++
      }
    }
  }

  const bgMeanR = bgCount > 0 ? bgSumR / bgCount : 0.12
  const bgMeanG = bgCount > 0 ? bgSumG / bgCount : 0.11
  const bgMeanB = bgCount > 0 ? bgSumB / bgCount : 0.14

  const skinCoverage = skinWeightSum / Math.max(1, pixelCount)
  const hasStrongSkin = skinWeightSum > pixelCount * 0.008

  const focusX = hasStrongSkin ? clamp(skinSumX / skinWeightSum, 0.18, 0.82) : 0.5
  const focusY = hasStrongSkin ? clamp(skinSumY / skinWeightSum, 0.16, 0.72) : 0.42

  // Compute spatial spread of detected skin to adapt flash radius automatically
  let varSum = 0
  if (hasStrongSkin) {
    for (let y = 0; y < height; y++) {
      const ny = (y + 0.5) / height
      for (let x = 0; x < width; x++) {
        const w = skinMap[y * width + x]
        if (w > 0.25) {
          const nx = (x + 0.5) / width
          const d2 = (nx - focusX) ** 2 + (ny - focusY) ** 2
          varSum += d2 * w
        }
      }
    }
  }
  const skinStd = hasStrongSkin ? Math.sqrt(varSum / Math.max(1e-4, skinWeightSum)) : 0.22
  const focusRadius = clamp(0.28 + skinStd * 1.15, 0.32, 0.72)

  // 2. Build multi-cue foreground/subject probability map
  const rawSubject = new Float32Array(pixelCount)
  for (let y = 0; y < height; y++) {
    const ny = (y + 0.5) / height
    for (let x = 0; x < width; x++) {
      const idx = y * width + x
      const p = idx * 4
      const r = rgba[p] / 255
      const g = rgba[p + 1] / 255
      const b = rgba[p + 2] / 255
      const nx = (x + 0.5) / width

      const skin = skinMap[idx]

      // Color contrast against background border distribution
      const dr = r - bgMeanR
      const dg = g - bgMeanG
      const db = b - bgMeanB
      const colorDist = Math.sqrt(dr * dr + dg * dg + db * db)
      const fgColorCue = smoothstep(0.08, 0.34, colorDist)

      // Head + shoulders portrait spatial silhouette prior anchored at (focusX, focusY)
      const headDx = (nx - focusX) / (focusRadius * 0.68)
      const headDy = (ny - focusY) / (focusRadius * 0.82)
      const headPrior = Math.exp(-0.75 * (headDx * headDx + headDy * headDy))

      // Torso/shoulders extend downward below face centroid
      const torsoY = clamp(focusY + focusRadius * 0.85, 0.45, 0.96)
      const torsoDx = (nx - focusX) / (focusRadius * 1.15)
      const torsoDy = (ny - torsoY) / (focusRadius * 1.10)
      const torsoPrior = ny > focusY ? Math.exp(-0.65 * (torsoDx * torsoDx + torsoDy * torsoDy)) * 0.82 : 0

      const spatialPrior = Math.max(headPrior, torsoPrior)
      const combined = Math.max(
        skin * (0.45 + 0.55 * spatialPrior),
        spatialPrior * (0.42 + 0.58 * fgColorCue)
      )
      rawSubject[idx] = clamp(combined, 0, 1)
    }
  }

  // 3. Fast separable 2-pass box blur (radius 3) for soft feathered subject boundaries
  const temp = new Float32Array(pixelCount)
  const smooth = new Float32Array(pixelCount)
  const rad = 3
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      let acc = 0
      let cnt = 0
      for (let k = -rad; k <= rad; k++) {
        const sx = clamp(x + k, 0, width - 1)
        acc += rawSubject[row + sx]
        cnt++
      }
      temp[row + x] = acc / cnt
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0
      let cnt = 0
      for (let k = -rad; k <= rad; k++) {
        const sy = clamp(y + k, 0, height - 1)
        acc += temp[sy * width + x]
        cnt++
      }
      smooth[y * width + x] = acc / cnt
    }
  }

  const maskRgba = new Uint8Array(pixelCount * 4)
  for (let i = 0; i < pixelCount; i++) {
    const p = i * 4
    maskRgba[p] = Math.round(clamp(smooth[i], 0, 1) * 255)
    maskRgba[p + 1] = Math.round(clamp(skinMap[i], 0, 1) * 255)
    maskRgba[p + 2] = 0
    maskRgba[p + 3] = 255
  }

  return {
    focusX,
    focusY,
    focusRadius,
    bgMeanR,
    bgMeanG,
    bgMeanB,
    skinCoverage,
    maskWidth: width,
    maskHeight: height,
    maskRgba
  }
}
