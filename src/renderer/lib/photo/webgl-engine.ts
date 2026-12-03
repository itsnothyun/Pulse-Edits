import type { PhotoFace } from '../../../shared/photo-analysis'
import type { ExportOptions, Lut3DData, PhotoEditState, SubjectAnalysisResult } from './types'
import { clamp } from './types'
import { getBuiltinLut } from './lut'
import type { PhotoPresetDefinition } from './presets'
import { buildStateFromPreset } from './presets'
import { cropPixels } from './export-frames'

const MAX_SHADER_FACES = 8

export interface RenderViewOptions {
  /** Split compare divider position in [0, 1]. Null disables split mode. */
  splitPosition: number | null
  /** Show untouched original (Hold-to-compare). */
  showOriginal: boolean
  /** Visualize subject/foreground mask overlay (useful while brushing). */
  showMaskOverlay: boolean
}

const VERTEX_SHADER = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

// Pass 1: Subject / Foreground Mask, Smooth Skin-Tone Mask (YCbCr+HSV), Specular Hotspot Map, & Luma
const PASS1_MASK_FRAGMENT = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSourceTex;
uniform sampler2D uAutoSubjectTex;
uniform sampler2D uUserMaskTex;
uniform vec2 uFocusPoint;   // GL UV space (0..1, origin bottom-left)
uniform float uFocusRadius;
uniform float uAspect;      // width / height
// 1 when uAutoSubjectTex holds the local face analysis (R = person matte,
// G = skin fitted to the detected faces); 0 for the colour-only estimate.
uniform float uFaceAware;
// 1 when the skin channel (G) of uAutoSubjectTex is authoritative: fitted to the
// detected faces, or all zero because the photo has no faces (food, scenery).
uniform float uSkinFromMask;

vec3 rgbToHsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-6;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

float computeSkinProb(vec3 rgb) {
  vec3 c = clamp(rgb, 0.0, 1.0);
  float y  = 16.0  + 65.481 * c.r + 128.553 * c.g + 24.966 * c.b;
  float cb = 128.0 - 37.797 * c.r -  74.203 * c.g + 112.0  * c.b;
  float cr = 128.0 + 112.0  * c.r -  93.786 * c.g -  18.214 * c.b;

  float dCb = (cb - 104.0) / 22.0;
  float dCr = (cr - 150.0) / 21.0;
  float ycbcrScore = exp(-0.55 * (dCb * dCb + dCr * dCr));
  float lumaGate = smoothstep(26.0, 56.0, y) * (1.0 - smoothstep(236.0, 252.0, y));

  vec3 hsv = rgbToHsv(c);
  float hDeg = hsv.x * 360.0;
  float wrappedHue = hDeg > 300.0 ? hDeg - 360.0 : hDeg;
  float hueScore = smoothstep(-18.0, 4.0, wrappedHue) * (1.0 - smoothstep(38.0, 56.0, wrappedHue));
  float satScore = smoothstep(0.05, 0.14, hsv.y) * (1.0 - smoothstep(0.68, 0.88, hsv.y));
  float rbGate = smoothstep(-0.02, 0.05, c.r - c.b);

  return clamp(ycbcrScore * lumaGate * (0.45 + 0.55 * hueScore * satScore) * rbGate, 0.0, 1.0);
}

void main() {
  vec3 src = texture(uSourceTex, vUv).rgb;
  float luma = dot(src, vec3(0.2126, 0.7152, 0.0722));
  vec4 autoTex = texture(uAutoSubjectTex, vUv);
  float skinMask = mix(computeSkinProb(src), autoTex.g, uSkinFromMask);

  // Auto-analyzed subject mask from CPU multi-cue segmentation
  float autoSubj = autoTex.r;

  // Interactive radial portrait falloff anchored at user/auto focus point
  vec2 delta = vUv - uFocusPoint;
  delta.x *= uAspect;
  float rad = max(0.14, uFocusRadius);
  float radialDist = length(delta) / rad;
  float radialPrior = exp(-0.85 * radialDist * radialDist);

  // Blend analyzed subject silhouette with interactive focus point falloff
  float heuristicMask = clamp(mix(autoSubj, max(autoSubj * 0.78 + 0.22 * radialPrior, radialPrior * (0.55 + 0.45 * skinMask)), 0.45), 0.0, 1.0);
  // With a real matte the person is lit edge to edge and the background is not;
  // the radial term only grades flash falloff down the body, as a real flash does.
  float faceAwareMask = autoSubj * (0.72 + 0.28 * radialPrior);
  float subjectMask = mix(heuristicMask, faceAwareMask, uFaceAware);

  // Apply user Mask Brush / Eraser overrides:
  // uUserMaskTex.r = 0.5 neutral, < 0.5 erased toward 0, > 0.5 restored toward 1
  float userDelta = (texture(uUserMaskTex, vUv).r - 0.5) * 2.0;
  if (userDelta < -0.004) {
    subjectMask *= clamp(1.0 + userDelta, 0.0, 1.0);
  } else if (userDelta > 0.004) {
    subjectMask = mix(subjectMask, 1.0, clamp(userDelta, 0.0, 1.0));
  }

  // Specular / oily highlight hotspot detection on bright low-saturation skin pixels
  float maxC = max(src.r, max(src.g, src.b));
  float minC = min(src.r, min(src.g, src.b));
  float sat = maxC > 1e-4 ? (maxC - minC) / maxC : 0.0;
  float specularMask = smoothstep(0.62, 0.92, luma) * (1.0 - smoothstep(0.18, 0.55, sat)) * (0.35 + 0.65 * skinMask);

  fragColor = vec4(subjectMask, skinMask, specularMask, luma);
}
`

// Pass 2: AI Flash / Exposure-Adaptive OkLab 3D Portrait Relighting, Interactive Direction, Edge Harmonization & Catchlights
const PASS2_RELIGHT_FRAGMENT = `#version 300 es
precision highp float;

const int MAX_FACES = 8;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSourceTex;
uniform sampler2D uRelitTex;
uniform sampler2D uMaskTex;
uniform vec2 uTexelSize;
uniform vec2 uFocusPoint;
uniform float uFocusRadius;
uniform float uAspect;
uniform vec3 uBgAmbient;

uniform float uFlashEnabled;      // 0 or 1
uniform float uHasNeuralRelit;    // 0 or 1
uniform float uFlashIntensity;    // 0..1
uniform float uContourDepth;      // 0..1
uniform float uAmbientRetention;  // 0..1
uniform float uEdgeHarmonize;     // 0..1
uniform float uFlashWarmth;       // -1..1
uniform vec3 uFlashLightDir;      // Normalized 3D flash light vector
uniform float uCatchlights;       // 0..1

// Detected face geometry in GL UV space (origin bottom-left) + measured OkLab skin lightness
uniform int uFaceCount;
uniform vec4 uFaceBox[MAX_FACES];      // (cx, cy, w, h)
uniform vec4 uFaceEyes[MAX_FACES];     // (rightEyeX, rightEyeY, leftEyeX, leftEyeY)
uniform vec4 uFaceNoseRoll[MAX_FACES]; // (noseX, noseY, cosRoll, sinRoll)
uniform vec4 uFaceMouth[MAX_FACES];    // (mouthRightX, mouthRightY, mouthLeftX, mouthLeftY)
uniform float uFaceLuma[MAX_FACES];    // Per-face median OkLab lightness L (0..1)
uniform float uGlobalSkinLuma;         // Overall skin/subject median OkLab lightness L (0..1)

vec3 srgbToLinear(vec3 c) {
  vec3 cc = clamp(c, 0.0, 1.0);
  vec3 lo = cc / 12.92;
  vec3 hi = pow((cc + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), cc));
}

vec3 linearToSrgb(vec3 c) {
  vec3 cc = max(c, vec3(0.0));
  vec3 lo = cc * 12.92;
  vec3 hi = 1.055 * pow(cc, vec3(1.0 / 2.4)) - 0.055;
  return clamp(mix(lo, hi, step(vec3(0.0031308), cc)), 0.0, 1.0);
}

vec3 linearToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;

  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);

  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinearRaw(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;

  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;

  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

// Smoothly maps OkLab (L, a, b) into non-negative linear RGB gamut by reducing chroma only when a channel goes negative.
vec3 oklabToLinearGamutSafe(vec3 lab) {
  vec3 lin = oklabToLinearRaw(lab);
  float minC = min(lin.r, min(lin.g, lin.b));
  if (minC < 0.0) {
    float gray = lab.x * lab.x * lab.x;
    float s = clamp(gray / max(gray - minC, 1.0e-5), 0.0, 1.0);
    vec3 safeLab = vec3(lab.x, lab.yz * s);
    lin = oklabToLinearRaw(safeLab);
    float minC2 = min(lin.r, min(lin.g, lin.b));
    if (minC2 < 0.0) {
      float s2 = clamp(gray / max(gray - minC2, 1.0e-5), 0.0, 1.0);
      lin = oklabToLinearRaw(vec3(lab.x, safeLab.yz * s2));
    }
  }
  return max(lin, vec3(0.0));
}

// Channel-ratio-preserving soft-knee: scales R, G, B uniformly so the Red channel never clips alone.
vec3 softKneePreserveRatio(vec3 rgb, float knee, float ceiling) {
  float peak = max(rgb.r, max(rgb.g, rgb.b));
  if (peak <= knee) return rgb;
  float span = max(1.0e-4, ceiling - knee);
  float excess = (peak - knee) / span;
  float compressedPeak = knee + span * (excess / (1.0 + excess));
  return rgb * (compressedPeak / max(peak, 1.0e-5));
}

void main() {
  vec3 src = texture(uSourceTex, vUv).rgb;
  if (uFlashEnabled < 0.5 || uFlashIntensity <= 0.001) {
    // Alpha channel carries normalized applied flash gain (0 when flash is off)
    fragColor = vec4(src, 0.0);
    return;
  }

  vec4 mask = texture(uMaskTex, vUv);
  float subjectMask = mask.r;
  float skinMask = mask.g;
  float luma = mask.a;

  // Subtle flash tint for catchlights / specular glints
  vec3 flashTint = vec3(
    1.0 + uFlashWarmth * 0.08,
    1.0 + uFlashWarmth * 0.02,
    1.0 - uFlashWarmth * 0.09
  );

  vec3 relit;
  if (uHasNeuralRelit > 0.5) {
    // External neural relighting pass (IC-Light / CFT / custom) blended through subject mask
    vec3 neural = texture(uRelitTex, vUv).rgb;
    float neuralMask = mix(1.0, subjectMask, uAmbientRetention * 0.85);
    relit = mix(src, neural, neuralMask);
  } else {
    // Local GPU Physics + Analytical 3D Face-Normal Exposure-Adaptive OkLab Flash Relighting
    vec2 p = vec2(vUv.x * uAspect, vUv.y);
    vec3 baseLightDir = normalize(uFlashLightDir);

    // 1. Inverse-square radial flash beam shifted subtly toward the active flash origin
    vec2 beamCenter = uFocusPoint + vec2(baseLightDir.x * 0.10 / max(uAspect, 0.25), baseLightDir.y * 0.10);
    vec2 d = vUv - beamCenter;
    d.x *= uAspect;
    float rNorm = length(d) / max(0.16, uFocusRadius);
    float invSquare = 1.0 / (1.0 + 1.35 * rNorm * rNorm);

    // 2. Resolution-independent multi-scale luminance gradient normal (fallback & micro-relief)
    vec2 step1 = vec2(0.0022 / max(uAspect, 0.25), 0.0022);
    vec2 step2 = vec2(0.0065 / max(uAspect, 0.25), 0.0065);
    float lL = 0.6 * texture(uMaskTex, vUv - vec2(step1.x, 0.0)).a + 0.4 * texture(uMaskTex, vUv - vec2(step2.x, 0.0)).a;
    float lR = 0.6 * texture(uMaskTex, vUv + vec2(step1.x, 0.0)).a + 0.4 * texture(uMaskTex, vUv + vec2(step2.x, 0.0)).a;
    float lD = 0.6 * texture(uMaskTex, vUv - vec2(0.0, step1.y)).a + 0.4 * texture(uMaskTex, vUv - vec2(0.0, step2.y)).a;
    float lU = 0.6 * texture(uMaskTex, vUv + vec2(0.0, step1.y)).a + 0.4 * texture(uMaskTex, vUv + vec2(0.0, step2.y)).a;
    vec3 gradNormal = normalize(vec3((lL - lR) * 2.6, (lD - lU) * 2.6, 0.72));

    // 3. Analytical 3D face normal reconstruction, inner-face specular gate & per-face exposure lookup
    vec3 faceNormalAccum = vec3(0.0);
    float faceWeightAccum = 0.0;
    float faceLumaAccum = 0.0;
    float faceLumaWeight = 0.0;
    float faceInnerSkinGate = 0.0;
    float faceFeatureProtect = 1.0;
    float catchlightSum = 0.0;

    for (int i = 0; i < MAX_FACES; i++) {
      if (i >= uFaceCount) break;

      vec4 fBox = uFaceBox[i];
      vec4 fEyes = uFaceEyes[i];
      vec4 fNose = uFaceNoseRoll[i];
      vec4 fMouth = uFaceMouth[i];

      vec2 eR = vec2(fEyes.x * uAspect, fEyes.y);
      vec2 eL = vec2(fEyes.z * uAspect, fEyes.w);
      vec2 eyeVec = eL - eR;
      float rawIod = length(eyeVec);
      float iod = max(rawIod, max(fBox.z * uAspect * 0.25, 0.015));
      vec2 rightDir = rawIod > 1.0e-4 ? eyeVec / rawIod : vec2(fNose.z, -fNose.w);
      vec2 upDir = vec2(-rightDir.y, rightDir.x);

      vec2 boxCenter = vec2(fBox.x * uAspect, fBox.y);
      vec2 eyeMid = 0.5 * (eR + eL);
      vec2 nosePt = vec2(fNose.x * uAspect, fNose.y);
      vec2 mR = vec2(fMouth.x * uAspect, fMouth.y);
      vec2 mL = vec2(fMouth.z * uAspect, fMouth.w);
      vec2 mouthMid = 0.5 * (mR + mL);

      float rx = max(fBox.z * uAspect * 0.56, iod * 1.15);
      float ry = max(fBox.w * 0.56, iod * 1.45);
      vec2 rel = p - boxCenter;
      float lx = dot(rel, rightDir);
      float ly = dot(rel, upDir);
      float nx = lx / rx;
      float ny = ly / ry;
      float rEllip = length(vec2(nx, ny));
      float wFace = 1.0 - smoothstep(0.70, 1.38, rEllip);
      float wFaceWide = 1.0 - smoothstep(0.95, 2.05, rEllip);
      faceInnerSkinGate = max(faceInnerSkinGate, 1.0 - smoothstep(0.68, 1.05, rEllip));

      if (wFaceWide > 0.001) {
        faceLumaAccum += uFaceLuma[i] * wFaceWide;
        faceLumaWeight += wFaceWide;
      }

      if (wFace > 0.001) {
        // Tapered 3D head ellipsoid normal (forehead wider, chin softly tapered)
        float chinTaper = mix(1.0, 1.24, smoothstep(0.0, -0.85, ny));
        float ex = clamp(nx * chinTaper, -0.95, 0.95);
        float ey = clamp(ny * 0.90, -0.95, 0.95);
        float ez = sqrt(max(0.10, 1.0 - min(0.90, ex * ex + ey * ey)));
        vec3 nLocal = vec3(ex, ey, ez);

        // Nose bridge & tip anatomical ridge
        vec2 toNose = p - nosePt;
        float nX = dot(toNose, rightDir) / (0.18 * iod);
        float nY = dot(toNose, upDir) / (0.36 * iod);
        float noseBridgeW = exp(-0.5 * nX * nX) * smoothstep(-0.35, 0.08, nY) * (1.0 - smoothstep(0.85, 1.35, nY));
        float noseTipW = exp(-0.5 * (nX * nX * 1.25 + nY * nY * 3.0));
        nLocal.x += clamp(nX, -1.5, 1.5) * 0.44 * noseBridgeW;
        nLocal.y += clamp(nY, -1.0, 1.0) * 0.22 * noseTipW;
        nLocal.z += 0.20 * max(noseBridgeW, noseTipW);

        // Broad, gentle zygomatic cheekbone planes (smooth diffuse contour without circular hot spots)
        for (int sIdx = 0; sIdx < 2; sIdx++) {
          float side = sIdx == 0 ? -1.0 : 1.0;
          vec2 cheekPt = eyeMid + rightDir * (side * 0.56 * iod) - upDir * (0.34 * iod);
          vec2 cRel = p - cheekPt;
          float cx = dot(cRel, rightDir) / (0.50 * iod);
          float cy = dot(cRel, upDir) / (0.42 * iod);
          float cw = exp(-0.5 * (cx * cx + cy * cy));
          nLocal.x += cx * 0.08 * cw;
          nLocal.y += (cy + 0.10) * 0.07 * cw;
          nLocal.z += 0.05 * cw;
        }

        // Forehead dome
        vec2 fhPt = eyeMid + upDir * (0.58 * iod);
        vec2 fhRel = p - fhPt;
        float fhx = dot(fhRel, rightDir) / (0.72 * iod);
        float fhy = dot(fhRel, upDir) / (0.36 * iod);
        float fhw = exp(-0.5 * (fhx * fhx + fhy * fhy));
        nLocal.y += (0.12 + 0.08 * fhy) * fhw;

        // Chin prominence
        vec2 chinPt = mouthMid - upDir * (0.36 * iod);
        vec2 chRel = p - chinPt;
        float chx = dot(chRel, rightDir) / (0.36 * iod);
        float chy = dot(chRel, upDir) / (0.24 * iod);
        float chw = exp(-0.5 * (chx * chx + chy * chy));
        nLocal.x += chx * 0.12 * chw;
        nLocal.y += chy * 0.12 * chw;
        nLocal.z += 0.10 * chw;

        // Subtle eye socket recess + feature exclusion so sclera/teeth aren't treated as skin specular
        for (int eIdx = 0; eIdx < 2; eIdx++) {
          vec2 eyePt = eIdx == 0 ? eR : eL;
          vec2 eRel = p - eyePt;
          float exLoc = dot(eRel, rightDir);
          float eyLoc = dot(eRel, upDir);
          float sx = exLoc / (0.28 * iod);
          float sy = eyLoc / (0.18 * iod);
          float sw = exp(-0.5 * (sx * sx + sy * sy));
          nLocal.y -= 0.12 * sw;
          float eyeExcl = length(vec2(exLoc / (0.34 * iod), eyLoc / (0.20 * iod)));
          faceFeatureProtect *= smoothstep(0.65, 1.15, eyeExcl);
        }
        float mouthHalfW = max(0.5 * length(mL - mR), 0.34 * iod);
        vec2 mRel = p - mouthMid;
        float mouthExcl = length(vec2(dot(mRel, rightDir) / (mouthHalfW * 1.15), dot(mRel, upDir) / max(0.22 * iod, mouthHalfW * 0.46)));
        faceFeatureProtect *= smoothstep(0.65, 1.15, mouthExcl);

        nLocal = normalize(nLocal);
        vec3 worldN = normalize(vec3(nLocal.x * rightDir + nLocal.y * upDir, nLocal.z));
        faceNormalAccum += worldN * wFace;
        faceWeightAccum += wFace;
      }

      // Subtle resolution-independent eye catchlights offset toward active flash direction
      if (uCatchlights > 0.001) {
        vec2 dirOffset = clamp(baseLightDir.xy, vec2(-0.75), vec2(0.75)) * (0.055 * iod) + upDir * (0.022 * iod);
        float glintRad = max(0.0012, 0.032 * iod);
        for (int eIdx = 0; eIdx < 2; eIdx++) {
          vec2 eyePt = eIdx == 0 ? eR : eL;
          vec2 glintPos = eyePt + dirOffset;
          float gd = length(p - glintPos) / glintRad;
          float spot = exp(-gd * gd * 3.0) * (1.0 - smoothstep(0.95, 1.65, gd));
          catchlightSum = max(catchlightSum, spot);
        }
      }
    }

    float hasFaceHere = clamp(faceWeightAccum, 0.0, 1.0);
    vec3 surfNormal = hasFaceHere > 0.001
      ? normalize(mix(gradNormal, normalize(faceNormalAccum / max(faceWeightAccum, 1.0e-4)), hasFaceHere * 0.80))
      : gradNormal;

    // Include desaturated bright specular highlights on cheeks/forehead inside the face oval
    // (away from eyes & teeth) so highlight roll-off never leaves circular bright spots where skinMask dips.
    float faceSpecFill = faceInnerSkinGate * faceFeatureProtect * smoothstep(0.65, 0.86, luma)
      * smoothstep(0.45, 0.72, subjectMask) * smoothstep(-0.04, 0.02, src.r - src.b);
    float skinMaskWithSpec = max(skinMask, faceSpecFill);

    // 4. Pure diffuse Lambertian wrap contour from controllable 3D flash direction
    // (no synthetic Blinn-Phong specular lobe on skin so cheeks never show oily circular shine spots)
    vec3 lightDir = normalize(baseLightDir + vec3(-d.x * 0.16, -d.y * 0.14, 0.0));
    float rawNdotL = dot(surfNormal, lightDir);
    float wrapDiffuse = clamp((rawNdotL + 0.34) / 1.34, 0.0, 1.0);
    float ndotl = clamp(rawNdotL, 0.0, 1.0);
    float diffuseTerm = mix(ndotl, wrapDiffuse, 0.65);

    float contourLow = mix(0.64, 0.54, hasFaceHere);
    float contourSpan = mix(0.48, 0.62, hasFaceHere);
    float contourFactor = mix(1.0, contourLow + contourSpan * diffuseTerm, uContourDepth);

    // 5. Exposure-Adaptive Per-Face OkLab Pure-Luminance Flash Lift (chroma held, headroom-scaled)
    float localRefOkL = faceLumaWeight > 0.001
      ? mix(uGlobalSkinLuma, faceLumaAccum / faceLumaWeight, clamp(faceLumaWeight, 0.0, 1.0))
      : uGlobalSkinLuma;
    // Target natural skin lightness (~0.58-0.61 perceptual sRGB luma -> ~0.675 OkLab L)
    float targetOkL = 0.675;
    float headroom = clamp(targetOkL - localRefOkL, 0.0, 0.55);

    // 6. Strict Subject-Matte Gating (zero un-gated radial spill into background ring outside mask.r)
    // Remap the outer low-alpha guided-filter tail (<0.42) cleanly to 0 on normal/well-lit photos to
    // prevent outer glow halos, while allowing backlit dark subjects lifted toward/past a brighter
    // background to blend monotonically across antialiased boundary pixels with zero dark "sticker" trough.
    vec3 srcLin = srgbToLinear(src);
    vec3 srcOk = linearToOklab(srcLin);
    float srcL = srcOk.x;
    vec2 srcAB = srcOk.yz;
    float bgOkL = linearToOklab(srgbToLinear(uBgAmbient)).x;

    float matteGate = smoothstep(0.44, 0.70, subjectMask);
    float innerSkinBoost = smoothstep(0.38, 0.62, subjectMask) * smoothstep(0.25, 0.60, skinMask);
    float fgDarkerThanBg = smoothstep(0.10, 0.28, bgOkL - localRefOkL);
    float strongLift = smoothstep(0.18, 0.34, headroom);
    float pxDarkerThanBg = smoothstep(0.015, 0.095, bgOkL - srcL);
    float headProximity = clamp(faceLumaWeight, 0.0, 1.0);
    float backlitAlpha = clamp((subjectMask - 0.02) / 0.90, 0.0, 1.0);
    float backlitEdgeGate = backlitAlpha * fgDarkerThanBg * strongLift * pxDarkerThanBg * headProximity;
    float effectiveMatte = max(max(matteGate, innerSkinBoost), backlitEdgeGate);
    float flashWeight = effectiveMatte * (0.55 + 0.45 * invSquare);

    // Scale multiplicative OkLab L lift strictly by remaining per-face headroom
    float desiredRefL = localRefOkL + headroom * 1.08;
    float liftRatio = clamp(desiredRefL / max(localRefOkL, 0.16), 1.0, 2.70);
    // Damp lift on pixels that are already bright so highlights keep smooth gradation
    float pxHeadroom = 1.0 - smoothstep(0.64, 0.88, srcL);

    // On antialiased backlit boundary pixels around the head (0 < subjectMask < 0.88), srcL is mixed
    // with the brighter background; lift only the foreground's own pre-flash luminance so the
    // boundary transitions monotonically from background to lifted face with zero dark trough and zero bright rim.
    float matteCore = smoothstep(0.62, 0.90, subjectMask);
    float fgOnlyL = mix(min(srcL, localRefOkL * 1.12), srcL, matteCore);
    float liftBaseL = mix(srcL, fgOnlyL, fgDarkerThanBg * strongLift * headProximity);

    // Keep deep non-skin hair/clothing slightly gentler than face skin under heavy night gain so dark
    // suits/hair stay rich (preserving silhouette contrast and avoiding chalky glowing hairlines).
    float nonSkinLiftScale = mix(1.0, mix(0.62, 1.0, smoothstep(0.08, 0.45, skinMask)), smoothstep(0.10, 0.26, headroom));
    float baseLiftL = liftBaseL * (liftRatio - 1.0) * contourFactor * (0.42 + 0.58 * pxHeadroom) * nonSkinLiftScale;
    float fillFloor = headroom * 0.15 * (1.0 - smoothstep(0.06, 0.52, liftBaseL)) * contourFactor * (0.55 + 0.45 * skinMask) * nonSkinLiftScale;
    // Softly cap positive per-pixel lift against remaining OkLab headroom so bright edges never overshoot
    float rawPosLift = max(0.0, baseLiftL + fillFloor);
    float maxPxLift = max(0.0, 0.77 - srcL);
    float cappedPosLift = maxPxLift > 1.0e-4 ? maxPxLift * tanh(rawPosLift / maxPxLift) : 0.0;

    // Zero-centered subtle 3D diffuse contour modeling for already well-lit faces (damped on bright highlights)
    float wellLitWeight = 1.0 - smoothstep(0.06, 0.22, headroom);
    float studioContour = (diffuseTerm - 0.64) * uContourDepth * mix(0.045, 0.095, hasFaceHere) * wellLitWeight * (0.25 + 0.75 * pxHeadroom);

    float deltaL = (cappedPosLift + studioContour) * flashWeight;
    float liftedL = clamp(srcL + deltaL, 0.0, 0.94);

    // Preserve moody background depth uniformly outside effectiveMatte, easing on pure high-key
    // skies (>0.84 OkLab L) and already well-lit studio scenes so silhouette contrast stays crisp without halos.
    float skyEase = 1.0 - 0.62 * smoothstep(0.84, 0.95, srcL);
    float wellLitBgEase = mix(0.68, 1.0, smoothstep(0.02, 0.18, headroom));
    float bgDarken = (1.0 - effectiveMatte) * uAmbientRetention * 0.12 * skyEase * wellLitBgEase;
    liftedL *= (1.0 - bgDarken);

    // Hold chroma (a, b) constant during luminance lift so dim faces never turn orange
    vec2 litAB = srcAB * (1.0 - bgDarken * 0.60);
    // Optional gentle color temperature bias only when warmth slider is non-zero
    vec2 warmthShift = vec2(uFlashWarmth * 0.008, uFlashWarmth * 0.022)
      * flashWeight
      * smoothstep(0.05, 0.32, liftedL)
      * (1.0 - smoothstep(0.76, 0.94, liftedL));
    litAB += warmthShift;

    // Cap skin OkLab chroma in Pass 2 so flash lift never inflates chroma above source
    float srcChroma = length(srcAB);
    float litChroma = length(litAB);
    float pass2ChromaLimit = max(srcChroma * (1.03 + max(0.0, uFlashWarmth) * 0.25), 0.015);
    if (skinMask > 0.004 && litChroma > pass2ChromaLimit) {
      vec2 cappedAB = litAB * (pass2ChromaLimit / max(litChroma, 1.0e-5));
      litAB = mix(litAB, cappedAB, skinMask);
    }

    vec3 lit = linearToSrgb(oklabToLinearGamutSafe(vec3(liftedL, litAB)));

    // Channel-ratio-preserving soft-knee on flash-lit subject & skin speculars (never crushes unlifted background sky)
    float knee = mix(0.84, 0.77, skinMaskWithSpec);
    float ceiling = mix(0.97, 0.92, skinMaskWithSpec);
    float kneeGate = max(effectiveMatte, skinMaskWithSpec);
    lit = mix(lit, softKneePreserveRatio(lit, knee, ceiling), kneeGate);

    // 7. Luma-preserving edge harmonization strictly on the tight silhouette boundary (zero outer halo bleed)
    float edgeBand = 4.0 * effectiveMatte * (1.0 - effectiveMatte);
    float litLuma = dot(lit, vec3(0.2126, 0.7152, 0.0722));
    float ambLuma = max(dot(uBgAmbient, vec3(0.2126, 0.7152, 0.0722)), 0.05);
    vec3 ambientTint = clamp(uBgAmbient * (litLuma / ambLuma), 0.0, 1.0);
    lit = mix(lit, mix(lit, ambientTint, 0.20), edgeBand * uEdgeHarmonize);

    // 8. Subtle studio eye catchlights (gated on detected faces)
    if (catchlightSum > 0.001) {
      float irisGate = 1.0 - smoothstep(0.45, 0.85, luma) * 0.50;
      lit = clamp(lit + flashTint * catchlightSum * uCatchlights * 0.45 * irisGate, 0.0, 1.0);
    }

    relit = clamp(lit, 0.0, 1.0);
  }

  vec3 blended = mix(src, relit, uFlashIntensity);
  // Encode actual applied per-pixel flash luminance gain in alpha for Pass 3 gain-scaled skin denoising
  float srcY = dot(src, vec3(0.2126, 0.7152, 0.0722));
  float outY = dot(blended, vec3(0.2126, 0.7152, 0.0722));
  float appliedRatio = outY / max(srcY, 0.04);
  float gainNorm = clamp((appliedRatio - 1.06) / 1.65, 0.0, 1.0);
  fragColor = vec4(clamp(blended, 0.0, 1.0), gainNorm);
}
`

// Pass 3: Frequency-Separated Skin Smoothing, Gain-Scaled Night Denoise, Landmark Under-Eye Lift, Clean Skin & Pro Adjustments
const PASS3_TONE_FRAGMENT = `#version 300 es
precision highp float;

const int MAX_FACES = 8;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uRelightTex;
uniform sampler2D uMaskTex;
uniform sampler2D uSourceTex;
uniform vec2 uTexelSize;
uniform float uAspect;
uniform float uFlashActive;       // 0..1 (flash intensity when enabled, else 0)

// Clean Skin Controls
uniform float uDeYellow;          // 0..1
uniform float uPorcelainTone;     // -1..1
uniform float uHighlightRollOff;  // 0..1
uniform float uSkinClarity;       // 0..1
uniform float uSkinSmoothing;     // 0..1
uniform float uUnderEyeLift;      // 0..1

// Detected face landmarks in GL UV space (origin bottom-left)
uniform int uFaceCount;
uniform vec4 uFaceBox[MAX_FACES];
uniform vec4 uFaceEyes[MAX_FACES];
uniform vec4 uFaceNoseRoll[MAX_FACES];
uniform vec4 uFaceMouth[MAX_FACES];

// Pro Adjustments (-1..1 unless noted)
uniform float uExposure;
uniform float uContrast;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uTemperature;
uniform float uTint;
uniform float uVibrance;
uniform float uSaturation;
uniform float uClarity;
uniform float uSharpness;         // 0..1

float getLuma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 srgbToLinear(vec3 c) {
  vec3 cc = clamp(c, 0.0, 1.0);
  vec3 lo = cc / 12.92;
  vec3 hi = pow((cc + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), cc));
}

vec3 linearToSrgb(vec3 c) {
  vec3 cc = max(c, vec3(0.0));
  vec3 lo = cc * 12.92;
  vec3 hi = 1.055 * pow(cc, vec3(1.0 / 2.4)) - 0.055;
  return clamp(mix(lo, hi, step(vec3(0.0031308), cc)), 0.0, 1.0);
}

vec3 linearToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;

  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);

  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinearRaw(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;

  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;

  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

vec3 oklabToLinearGamutSafe(vec3 lab) {
  vec3 lin = oklabToLinearRaw(lab);
  float minC = min(lin.r, min(lin.g, lin.b));
  if (minC < 0.0) {
    float gray = lab.x * lab.x * lab.x;
    float s = clamp(gray / max(gray - minC, 1.0e-5), 0.0, 1.0);
    vec3 safeLab = vec3(lab.x, lab.yz * s);
    lin = oklabToLinearRaw(safeLab);
    float minC2 = min(lin.r, min(lin.g, lin.b));
    if (minC2 < 0.0) {
      float s2 = clamp(gray / max(gray - minC2, 1.0e-5), 0.0, 1.0);
      lin = oklabToLinearRaw(vec3(lab.x, safeLab.yz * s2));
    }
  }
  return max(lin, vec3(0.0));
}

vec3 softKneePreserveRatio(vec3 rgb, float knee, float ceiling) {
  float peak = max(rgb.r, max(rgb.g, rgb.b));
  if (peak <= knee) return rgb;
  float span = max(1.0e-4, ceiling - knee);
  float excess = (peak - knee) / span;
  float compressedPeak = knee + span * (excess / (1.0 + excess));
  return rgb * (compressedPeak / max(peak, 1.0e-5));
}

vec3 applyDeYellowFn(vec3 rgb, float skinProb, float amount, float tone) {
  if (amount <= 0.001 && abs(tone) <= 0.001) return rgb;
  float luma = getLuma(rgb);
  float midWeight = smoothstep(0.08, 0.30, luma) * (1.0 - smoothstep(0.84, 0.99, luma));
  float mask = skinProb * midWeight;

  float yellowExcess = max(0.0, 0.5 * (rgb.r + rgb.g) - rgb.b);
  float greenExcess = max(0.0, rgb.g - (0.56 * rgb.r + 0.44 * rgb.b));

  vec3 outC = rgb;
  outC.r += mask * amount * (0.045 * yellowExcess);
  outC.g -= mask * amount * (0.14 * yellowExcess + 0.22 * greenExcess);
  outC.b += mask * amount * (0.28 * yellowExcess + 0.08 * greenExcess);

  float cool = max(0.0, tone);
  float warm = max(0.0, -tone);
  outC += mask * vec3(
    0.045 * warm + 0.025 * cool,
    -0.018 * warm - 0.012 * cool,
    -0.025 * warm + 0.055 * cool
  );

  float newLuma = getLuma(outC);
  float targetLuma = clamp(luma + mask * amount * 0.032, 0.0, 1.0);
  if (newLuma > 1e-4) {
    float scale = mix(1.0, targetLuma / newLuma, 0.65);
    outC *= scale;
  }
  return clamp(outC, 0.0, 1.0);
}

vec3 applyRollOffFn(vec3 rgb, float skinProb, float specMask, float amount) {
  if (amount <= 0.001) return rgb;
  float luma = getLuma(rgb);
  float peak = max(rgb.r, max(rgb.g, rgb.b));
  // Channel-ratio-preserving driver: protect peak channel (Red on skin) as well as luminance
  float driver = mix(luma, max(luma, peak), skinProb);
  float weight = 0.08 + 0.92 * max(skinProb, specMask);
  float eff = amount * weight;
  float knee = mix(0.84, 0.58, eff);
  if (driver <= knee) return rgb;

  float headroom = max(1e-4, 1.0 - knee);
  float excess = (driver - knee) / headroom;
  float k = 1.0 + eff * 1.65;
  float compressed = knee + headroom * (tanh(excess * k) / k);
  vec3 outC = rgb * (compressed / max(1e-4, driver));

  float specW = smoothstep(knee, 0.98, driver) * eff * skinProb;
  float outL = getLuma(outC);
  outC = mix(outC, vec3(outL * 1.015, outL * 0.995, outL * 0.99), specW * 0.14);
  return clamp(outC, 0.0, 1.0);
}

void main() {
  vec4 relightSample = texture(uRelightTex, vUv);
  vec3 c = relightSample.rgb;
  float flashGainNorm = relightSample.a * step(0.001, uFlashActive);
  vec4 mask = texture(uMaskTex, vUv);
  // mask.g is authoritative from Pass 1 (fitted per-face skin mask or 0 when uSkinFromMask == 1).
  float skinProb = mask.g;
  float specMask = mask.b;
  float safeAspect = max(uAspect, 0.25);

  // 0. Landmark feature protection (eyes, eyelashes, brows, lips), inner-face specular gate & under-eye crescent mask
  float featureProtect = 1.0;
  float underEyeMask = 0.0;
  float activeFaceIod = 0.0;
  float faceInnerGate = 0.0;

  if (uFaceCount > 0 && (uSkinSmoothing > 0.001 || uUnderEyeLift > 0.001 || uFlashActive > 0.001 || uHighlightRollOff > 0.001)) {
    vec2 p = vec2(vUv.x * safeAspect, vUv.y);
    for (int i = 0; i < MAX_FACES; i++) {
      if (i >= uFaceCount) break;

      vec4 fBox = uFaceBox[i];
      vec4 fEyes = uFaceEyes[i];
      vec4 fNose = uFaceNoseRoll[i];
      vec4 fMouth = uFaceMouth[i];

      vec2 eR = vec2(fEyes.x * safeAspect, fEyes.y);
      vec2 eL = vec2(fEyes.z * safeAspect, fEyes.w);
      vec2 eyeVec = eL - eR;
      float rawIod = length(eyeVec);
      float iod = max(rawIod, max(fBox.z * safeAspect * 0.25, 0.015));
      vec2 rightDir = rawIod > 1.0e-4 ? eyeVec / rawIod : vec2(fNose.z, -fNose.w);
      vec2 upDir = vec2(-rightDir.y, rightDir.x);

      vec2 boxCenter = vec2(fBox.x * safeAspect, fBox.y);
      vec2 boxRel = p - boxCenter;
      float rx = max(fBox.z * safeAspect * 0.56, iod * 1.15);
      float ry = max(fBox.w * 0.56, iod * 1.45);
      float lx = dot(boxRel, rightDir);
      float ly = dot(boxRel, upDir);
      if (abs(lx) < max(fBox.z * safeAspect, iod * 2.4) &&
          abs(ly) < max(fBox.w, iod * 2.8)) {
        activeFaceIod = max(activeFaceIod, iod);
      }
      faceInnerGate = max(faceInnerGate, 1.0 - smoothstep(0.68, 1.05, length(vec2(lx / rx, ly / ry))));

      // Eyes, lashes & eyebrows exclusion zones + under-eye crescent lift zones
      for (int eIdx = 0; eIdx < 2; eIdx++) {
        vec2 eyePt = eIdx == 0 ? eR : eL;
        vec2 eRel = p - eyePt;
        float ex = dot(eRel, rightDir);
        float ey = dot(eRel, upDir);

        // Eye & eyelashes protection ellipse (razor sharp even at 100% skin smoothing)
        float eyeDist = length(vec2(ex / (0.36 * iod), ey / (0.22 * iod)));
        featureProtect *= smoothstep(0.62, 1.15, eyeDist);

        // Eyebrow protection ellipse above each eye
        float browDist = length(vec2(ex / (0.44 * iod), (ey - 0.27 * iod) / (0.14 * iod)));
        featureProtect *= smoothstep(0.60, 1.15, browDist);

        // Under-eye crescent zone directly below eye landmark (rotated by face roll, scaled to iod)
        if (uUnderEyeLift > 0.001) {
          float crescentOuter = 1.0 - smoothstep(0.50, 1.05, length(vec2(ex / (0.38 * iod), (ey + 0.24 * iod) / (0.17 * iod))));
          float eyeExclude = smoothstep(0.76, 1.12, length(vec2(ex / (0.31 * iod), ey / (0.16 * iod))));
          float belowEye = smoothstep(0.06 * iod, 0.17 * iod, -ey);
          underEyeMask = max(underEyeMask, crescentOuter * eyeExclude * belowEye);
        }
      }

      // Lips / mouth protection ellipse
      vec2 mR = vec2(fMouth.x * safeAspect, fMouth.y);
      vec2 mL = vec2(fMouth.z * safeAspect, fMouth.w);
      vec2 mouthMid = 0.5 * (mR + mL);
      float mouthHalfW = max(0.5 * length(mL - mR), 0.34 * iod);
      vec2 mRel = p - mouthMid;
      float mx = dot(mRel, rightDir) / (mouthHalfW * 1.18);
      float my = dot(mRel, upDir) / max(0.22 * iod, mouthHalfW * 0.46);
      featureProtect *= smoothstep(0.62, 1.15, length(vec2(mx, my)));

      // Subtle nostril edge preservation
      vec2 nosePt = vec2(fNose.x * safeAspect, fNose.y) - upDir * (0.04 * iod);
      vec2 nRel = p - nosePt;
      float noseDist = length(vec2(dot(nRel, rightDir) / (0.18 * iod), dot(nRel, upDir) / (0.11 * iod)));
      featureProtect *= mix(0.35, 1.0, smoothstep(0.55, 1.15, noseDist));
    }
  }

  // Cover desaturated bright specular highlights on cheeks/forehead inside the face oval (excluding eyes/mouth)
  // so highlight roll-off & soft-knee never carve bright circular spots where skinProb dips on speculars.
  float cInitLuma = getLuma(c);
  float faceSpecFill = faceInnerGate * featureProtect * smoothstep(0.65, 0.86, cInitLuma)
    * smoothstep(0.45, 0.72, mask.r) * smoothstep(-0.04, 0.02, c.r - c.b);
  float skinProbWithSpec = max(skinProb, faceSpecFill);

  // 0a. Resolution-independent Edge-Aware Luma-Guided Bilateral Skin Smoothing + Gain-Scaled Night Denoising
  // Strictly gated by mask.g (and mask.r when flash is active so skin smoothing never bleeds outside the matte).
  float skinMaskStrong = smoothstep(0.15, 0.48, skinProb);
  float denoiseStrength = clamp(flashGainNorm * 1.15, 0.0, 1.0);
  float effectiveSmooth = max(uSkinSmoothing, denoiseStrength * 0.96);
  float lumaEdgeProtect = 1.0;
  float contourEdge = 0.0;
  float subjGrad = 0.0;

  // Coherent 3x3 Sobel luma gradient + matte boundary gradient at resolution-independent facial contour scale
  if (effectiveSmooth > 0.001 || uSharpness > 0.001 || abs(uClarity) > 0.001) {
    float rGrad = activeFaceIod > 0.0 ? clamp(activeFaceIod * 0.020, 0.0015, 0.0038) : 0.0022;
    vec2 gxOff = vec2(rGrad / safeAspect, 0.0);
    vec2 gyOff = vec2(0.0, rGrad);
    vec2 mL = texture(uMaskTex, clamp(vUv - gxOff, vec2(0.0), vec2(1.0))).rg;
    vec2 mR = texture(uMaskTex, clamp(vUv + gxOff, vec2(0.0), vec2(1.0))).rg;
    vec2 mD = texture(uMaskTex, clamp(vUv - gyOff, vec2(0.0), vec2(1.0))).rg;
    vec2 mU = texture(uMaskTex, clamp(vUv + gyOff, vec2(0.0), vec2(1.0))).rg;
    subjGrad = length(vec2(mR.x - mL.x, mU.x - mD.x));

    if (skinProb > 0.004) {
      vec2 gd1 = vec2(rGrad * 0.707 / safeAspect, rGrad * 0.707);
      vec2 gd2 = vec2(-rGrad * 0.707 / safeAspect, rGrad * 0.707);

      float lNW = getLuma(texture(uRelightTex, clamp(vUv + gd2, vec2(0.0), vec2(1.0))).rgb);
      float lN  = getLuma(texture(uRelightTex, clamp(vUv + gyOff, vec2(0.0), vec2(1.0))).rgb);
      float lNE = getLuma(texture(uRelightTex, clamp(vUv + gd1, vec2(0.0), vec2(1.0))).rgb);
      float lW  = getLuma(texture(uRelightTex, clamp(vUv - gxOff, vec2(0.0), vec2(1.0))).rgb);
      float lE  = getLuma(texture(uRelightTex, clamp(vUv + gxOff, vec2(0.0), vec2(1.0))).rgb);
      float lSW = getLuma(texture(uRelightTex, clamp(vUv - gd1, vec2(0.0), vec2(1.0))).rgb);
      float lS  = getLuma(texture(uRelightTex, clamp(vUv - gyOff, vec2(0.0), vec2(1.0))).rgb);
      float lSE = getLuma(texture(uRelightTex, clamp(vUv - gd2, vec2(0.0), vec2(1.0))).rgb);
      float sobelX = (lNE + 2.0 * lE + lSE) - (lNW + 2.0 * lW + lSW);
      float sobelY = (lNW + 2.0 * lN + lNE) - (lSW + 2.0 * lS + lSE);
      float localGrad = length(vec2(sobelX, sobelY)) * 0.25;

      float skinGrad = length(vec2(mR.y - mL.y, mU.y - mD.y));
      // Raise gradient threshold under heavy night gain so amplified cheek grain doesn't defeat denoising,
      // while keeping strong jawlines and matte silhouette boundaries strictly protected.
      float gradLo = mix(0.058, 0.115, denoiseStrength);
      float gradHi = mix(0.160, 0.230, denoiseStrength);
      contourEdge = max(
        smoothstep(gradLo, gradHi, localGrad),
        max(smoothstep(0.10, 0.30, subjGrad), smoothstep(0.20, 0.48, skinGrad))
      );
      lumaEdgeProtect = 1.0 - contourEdge * 0.92;
    }
  }

  float flashMatteStay = mix(1.0, smoothstep(0.36, 0.62, mask.r), step(0.001, uFlashActive));

  if (effectiveSmooth > 0.001 && skinProb > 0.004 && featureProtect > 0.004 && flashMatteStay > 0.004) {
    // All radii are fractions of image height / face inter-ocular distance (Preview == Full-Res Export)
    float rLow = activeFaceIod > 0.0 ? clamp(activeFaceIod * 0.078, 0.0044, 0.0130) : 0.0068;
    float rMid = activeFaceIod > 0.0 ? clamp(activeFaceIod * 0.036, 0.0025, 0.0056) : 0.0034;
    float rNear = activeFaceIod > 0.0 ? clamp(activeFaceIod * 0.016, 0.0012, 0.0025) : 0.0016;
    float rFine = rMid * 0.55;

    // Luma-guided range sigma: tight on contours to preserve jawlines, calibrated on flat night cheeks to crush grain
    float baseSigmaL = 0.048 + 0.024 * uSkinSmoothing + 0.108 * denoiseStrength;
    float sigmaL = mix(0.026, baseSigmaL, lumaEdgeProtect);
    float invTwoSigmaL2 = 1.0 / (2.0 * sigmaL * sigmaL);
    float sigmaC = 0.075 + 0.045 * uSkinSmoothing + 0.125 * denoiseStrength;
    float invTwoSigmaC2 = 1.0 / (2.0 * sigmaC * sigmaC);

    float cY0 = getLuma(c);
    vec3 cChr0 = c - vec3(cY0);

    float wCenter = mix(1.0, 0.04, denoiseStrength * lumaEdgeProtect);
    vec3 accum = c * wCenter;
    float wSum = wCenter;

    // 16-tap three-ring luma-guided bilateral filter (matte-aware so background never mixes across jawline)
    vec2 taps[16];
    taps[0]  = vec2( 1.000,  0.000) * rNear;
    taps[1]  = vec2(-1.000,  0.000) * rNear;
    taps[2]  = vec2( 0.000,  1.000) * rNear;
    taps[3]  = vec2( 0.000, -1.000) * rNear;
    taps[4]  = vec2( 0.707,  0.707) * rMid;
    taps[5]  = vec2(-0.707,  0.707) * rMid;
    taps[6]  = vec2( 0.707, -0.707) * rMid;
    taps[7]  = vec2(-0.707, -0.707) * rMid;
    taps[8]  = vec2( 1.000,  0.000) * rLow;
    taps[9]  = vec2(-1.000,  0.000) * rLow;
    taps[10] = vec2( 0.000,  1.000) * rLow;
    taps[11] = vec2( 0.000, -1.000) * rLow;
    taps[12] = vec2( 0.707,  0.707) * rLow;
    taps[13] = vec2(-0.707,  0.707) * rLow;
    taps[14] = vec2( 0.707, -0.707) * rLow;
    taps[15] = vec2(-0.707, -0.707) * rLow;

    for (int t = 0; t < 16; t++) {
      vec2 uvOff = vec2(taps[t].x / safeAspect, taps[t].y);
      vec2 sampleUv = clamp(vUv + uvOff, vec2(0.0), vec2(1.0));
      vec3 sCol = texture(uRelightTex, sampleUv).rgb;
      vec2 sMask = texture(uMaskTex, sampleUv).rg;
      float sSubj = sMask.x;
      float sSkin = sMask.y;
      float sY = getLuma(sCol);
      float dY = sY - cY0;
      vec3 dChr = (sCol - vec3(sY)) - cChr0;
      float dSubj = sSubj - mask.r;
      // Sharp luma + matte edge stop keeps jawlines, nose bridges & silhouettes intact
      float rangeW = exp(-(dY * dY) * invTwoSigmaL2 - dot(dChr, dChr) * invTwoSigmaC2 - dSubj * dSubj * 22.0);
      float spatialW = t < 4 ? (0.70 + 0.85 * denoiseStrength) : (t < 8 ? (0.85 + 0.25 * denoiseStrength) : 0.48);
      float sSkinGate = mix(sSkin, smoothstep(0.14, 0.48, sSkin), denoiseStrength);
      float maskW = 0.06 + 0.94 * sSkinGate;
      float w = spatialW * rangeW * maskW;
      accum += sCol * w;
      wSum += w;
    }
    vec3 bilatLow = accum / max(wSum, 1.0e-4);

    // Extract fine micro-texture (natural skin pores) at resolution-independent scale
    vec2 fineX = vec2(rFine / safeAspect, 0.0);
    vec2 fineY = vec2(0.0, rFine);
    vec3 microAvg = (
      texture(uRelightTex, clamp(vUv + fineX, vec2(0.0), vec2(1.0))).rgb +
      texture(uRelightTex, clamp(vUv - fineX, vec2(0.0), vec2(1.0))).rgb +
      texture(uRelightTex, clamp(vUv + fineY, vec2(0.0), vec2(1.0))).rgb +
      texture(uRelightTex, clamp(vUv - fineY, vec2(0.0), vec2(1.0))).rgb
    ) * 0.25;
    vec3 highFreq = clamp(c - microAvg, vec3(-0.075), vec3(0.075));

    // Suppress pore re-injection on heavily amplified flat night cheeks while keeping edge detail intact
    float porePreserve = mix(0.56, 0.0, smoothstep(0.10, 0.45, denoiseStrength));
    vec3 freqSeparated = clamp(bilatLow + highFreq * porePreserve, 0.0, 1.0);
    float smoothAlpha = clamp(
      max(uSkinSmoothing * 0.88 * skinProb, denoiseStrength * 0.98 * skinMaskStrong) * featureProtect * lumaEdgeProtect * flashMatteStay,
      0.0,
      0.97
    );
    c = mix(c, freqSeparated, smoothAlpha);

    // Edge-guided chroma-noise suppression on heavily lifted night skin (cleans color speckle without softening contours)
    if (denoiseStrength > 0.08) {
      float cY = getLuma(c);
      float bY = getLuma(bilatLow);
      vec3 cChroma = c - vec3(cY);
      vec3 bChroma = bilatLow - vec3(bY);
      float chromaEdgeProtect = mix(0.55, 1.0, lumaEdgeProtect);
      float chromaSmoothW = clamp(denoiseStrength * 0.90 * skinMaskStrong * featureProtect * chromaEdgeProtect * flashMatteStay, 0.0, 0.92);
      c = clamp(vec3(cY) + mix(cChroma, bChroma, chromaSmoothW), 0.0, 1.0);
    }
  }

  // 0b. Landmark-Guided Under-Eye Lift (lifts & de-darkens tear trough while preserving micro-texture)
  if (uUnderEyeLift > 0.001 && underEyeMask > 0.002) {
    float ueLuma = getLuma(c);
    float shadowDepth = 1.0 - smoothstep(0.22, 0.78, ueLuma);
    float ueGate = max(skinProb, 0.45 * mask.r);
    float lift = uUnderEyeLift * underEyeMask * ueGate * (0.14 + 0.36 * shadowDepth);
    // Multiplicative luminance lift + subtle warm-neutral de-purple in dark under-eye shadows
    c = clamp(c * (1.0 + lift * 0.65) + vec3(0.040, 0.036, 0.024) * lift * shadowDepth, 0.0, 1.0);
  }

  // 1. Clean Skin Engine (runs before stylized contrast so casts & oily speculars are clean)
  c = applyDeYellowFn(c, skinProb, uDeYellow, uPorcelainTone);
  float subjectSpecMask = specMask * smoothstep(0.35, 0.70, mask.r);
  c = applyRollOffFn(c, skinProbWithSpec, subjectSpecMask, uHighlightRollOff);

  if (uSkinClarity > 0.001) {
    float l = getLuma(c);
    float mid = smoothstep(0.12, 0.45, l) * (1.0 - smoothstep(0.75, 0.98, l));
    c = clamp(c + vec3(0.065, 0.062, 0.068) * uSkinClarity * skinProb * mid, 0.0, 1.0);
  }

  // 2. Exposure (-2EV to +2EV)
  if (abs(uExposure) > 0.001) {
    c = clamp(c * exp2(uExposure * 2.0), 0.0, 1.0);
  }

  // 3. White Balance: Temperature & Tint
  if (abs(uTemperature) > 0.001 || abs(uTint) > 0.001) {
    vec3 wb = vec3(
      1.0 + uTemperature * 0.16 + uTint * 0.07,
      1.0 - uTint * 0.12,
      1.0 - uTemperature * 0.18 + uTint * 0.07
    );
    c = clamp(c * wb, 0.0, 1.0);
  }

  // 4. Highlights, Shadows, Whites, Blacks
  float luma = getLuma(c);
  if (abs(uHighlights) > 0.001 || abs(uShadows) > 0.001 || abs(uWhites) > 0.001 || abs(uBlacks) > 0.001) {
    float hiMask = smoothstep(0.45, 0.95, luma);
    float shMask = 1.0 - smoothstep(0.05, 0.55, luma);
    float whMask = smoothstep(0.72, 1.0, luma);
    float blMask = 1.0 - smoothstep(0.0, 0.28, luma);
    float delta = hiMask * uHighlights * 0.28 + shMask * uShadows * 0.32 + whMask * uWhites * 0.24 + blMask * uBlacks * 0.22;
    c = clamp(c + delta * (0.45 + 0.55 * c), 0.0, 1.0);
  }

  // 5. Filmic Contrast around mid-grey (keep full punch on flash-lit subject; gently ease
  // background positive contrast expansion so backdrop vignettes never create ring/far halos)
  if (abs(uContrast) > 0.001) {
    float bgContrastScale = uContrast > 0.0
      ? mix(1.0, mix(0.45, 1.0, smoothstep(0.15, 0.65, mask.r)), step(0.001, uFlashActive))
      : 1.0;
    float k = 1.0 + uContrast * 0.72 * bgContrastScale;
    c = clamp((c - 0.5) * k + 0.5, 0.0, 1.0);
  }

  // 6. Clarity (midtone local contrast) & Sharpness (masked off flash-lit skin & edge-stopped across silhouettes)
  if (abs(uClarity) > 0.001 || uSharpness > 0.001) {
    vec2 t1 = vec2(0.0012 / safeAspect, 0.0012);
    vec3 origSample = relightSample.rgb;
    float origL = getLuma(origSample);
    float flashOn = step(0.001, uFlashActive);

    // Matte- and luma-edge-aware small blur when flash is active so sharpening boosts fine detail
    // without casting bright/dark unsharp-mask halos across high-contrast silhouette boundaries.
    vec2 shOff[4];
    shOff[0] = vec2( t1.x,  0.0);
    shOff[1] = vec2(-t1.x,  0.0);
    shOff[2] = vec2( 0.0,  t1.y);
    shOff[3] = vec2( 0.0, -t1.y);
    vec3 shAcc = origSample * mix(0.0, 0.15, flashOn);
    float shW = mix(0.0, 0.15, flashOn);
    for (int si = 0; si < 4; si++) {
      vec2 sUv = clamp(vUv + shOff[si], vec2(0.0), vec2(1.0));
      vec3 sRgb = texture(uRelightTex, sUv).rgb;
      float mDiff = abs(texture(uMaskTex, sUv).r - mask.r);
      float lDiff = getLuma(sRgb) - origL;
      float w = mix(1.0, exp(-mDiff * mDiff * 48.0 - lDiff * lDiff * 24.0), flashOn);
      shAcc += sRgb * w;
      shW += w;
    }
    vec3 blurSmall = shW > 1.0e-4 ? (shAcc / shW) : origSample;

    float seamSuppress = smoothstep(0.06, 0.22, subjGrad) * flashOn;
    // On heavily lifted night skin, suppress sharpening/clarity across amplified cheek noise while preserving true contours
    float sharpEdgeGate = mix(lumaEdgeProtect, 1.0 - smoothstep(0.84, 0.97, contourEdge), smoothstep(0.18, 0.55, denoiseStrength));

    if (uSharpness > 0.001) {
      float rawSharpDelta = getLuma(origSample - blurSmall);
      float sharpDelta = flashOn > 0.5 ? 0.055 * tanh(rawSharpDelta / 0.055) : rawSharpDelta;
      // Suppress sharpening on flash-lit skin cheeks & silhouette matte seams while keeping eyes, brows, lips & contours crisp
      float skinSharpSuppress = max(
        skinMaskStrong * featureProtect * sharpEdgeGate * clamp(uFlashActive * 1.45 + flashGainNorm * 0.75, 0.0, 1.0),
        seamSuppress * 0.92
      );
      c = clamp(c + sharpDelta * uSharpness * 1.15 * (1.0 - skinSharpSuppress), 0.0, 1.0);
    }

    if (abs(uClarity) > 0.001) {
      vec2 t2 = vec2(0.0045 / safeAspect, 0.0045);
      // Edge-stopped matte- and luma-bilateral clarity blur so high-contrast dark objects (hair, helmet collars)
      // never bleed into bright background rings and create unsharp clarity halos.
      vec2 clOff[4];
      clOff[0] = vec2( t2.x,  t2.y);
      clOff[1] = vec2(-t2.x,  t2.y);
      clOff[2] = vec2( t2.x, -t2.y);
      clOff[3] = vec2(-t2.x, -t2.y);
      vec3 clAcc = origSample * 0.25;
      float clW = 0.25;
      float maxClMaskDiff = 0.0;
      for (int ci = 0; ci < 4; ci++) {
        vec2 cUv = clamp(vUv + clOff[ci], vec2(0.0), vec2(1.0));
        vec3 cRgb = texture(uRelightTex, cUv).rgb;
        float mDiff = abs(texture(uMaskTex, cUv).r - mask.r);
        float lDiff = getLuma(cRgb) - origL;
        maxClMaskDiff = max(maxClMaskDiff, mDiff);
        float w = mix(1.0, exp(-mDiff * mDiff * 48.0 - lDiff * lDiff * 28.0), flashOn);
        clAcc += cRgb * w;
        clW += w;
      }
      vec3 blurWide = clAcc / max(clW, 1.0e-4);
      float clLuma = getLuma(c);
      float midGate = smoothstep(0.08, 0.35, clLuma) * (1.0 - smoothstep(0.70, 0.96, clLuma));
      float rawDetail = getLuma(origSample - blurWide);
      float detail = flashOn > 0.5 ? 0.065 * tanh(rawDetail / 0.065) : rawDetail;
      float wideSeamSuppress = max(seamSuppress, smoothstep(0.08, 0.28, maxClMaskDiff) * flashOn);
      float skinSoft = uClarity > 0.0
        ? (1.0 - max(skinMaskStrong * featureProtect * sharpEdgeGate * clamp(0.35 + uFlashActive * 1.05 + flashGainNorm * 0.65, 0.0, 1.0), wideSeamSuppress * 0.92))
        : (1.0 - 0.35 * skinProb);
      c = clamp(c + detail * uClarity * 0.95 * midGate * skinSoft, 0.0, 1.0);
    }
  }

  // 7. Vibrance (skin-aware) & Saturation
  if (abs(uVibrance) > 0.001 || abs(uSaturation) > 0.001) {
    float l = getLuma(c);
    float maxC = max(c.r, max(c.g, c.b));
    float minC = min(c.r, min(c.g, c.b));
    float sat = maxC - minC;
    float vibBoost = uVibrance * (1.0 - sat) * (1.0 - 0.55 * skinProb) * 0.65;
    float satFactor = max(0.0, 1.0 + uSaturation * 0.85 + vibBoost);
    c = clamp(mix(vec3(l), c, satFactor), 0.0, 1.0);
  }

  // 8. Flash Skin Guard: cap OkLab skin chroma against source pixel & apply final channel-ratio-preserving soft-knee
  if (uFlashActive > 0.001 && skinProbWithSpec > 0.004) {
    float flashGuard = skinMaskStrong * clamp(uFlashActive * 1.35, 0.0, 1.0);
    float flashKneeGuard = smoothstep(0.15, 0.48, skinProbWithSpec) * clamp(uFlashActive * 1.35, 0.0, 1.0);
    if (flashGuard > 0.001) {
      vec3 srcOk = linearToOklab(srgbToLinear(texture(uSourceTex, vUv).rgb));
      vec3 curOk = linearToOklab(srgbToLinear(c));
      float srcChroma = length(srcOk.yz);
      float curChroma = length(curOk.yz);
      // Keep pre-LUT skin chroma <= 1.03x source (so even after Pass 4 LUT contrast/sat, final chroma stays <= 1.12x)
      float chromaCap = max(srcChroma * (1.03 + max(0.0, uSaturation) * 0.65 + max(0.0, uVibrance) * 0.35), 0.018);
      if (curChroma > chromaCap) {
        vec3 capped = linearToSrgb(oklabToLinearGamutSafe(vec3(curOk.x, curOk.yz * (chromaCap / max(curChroma, 1.0e-5)))));
        c = mix(c, capped, flashGuard);
      }
    }

    // Channel-ratio-preserving soft-knee after contrast/tone (covers bright cheek specular peaks via skinProbWithSpec)
    vec3 kneeSafe = softKneePreserveRatio(c, 0.77, 0.915);
    c = mix(c, kneeSafe, flashKneeGuard);
  }

  fragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`

// Pass 4: 3D LUT Color Grading (trilinear + half-texel offset), Skin Gamut Protection, Halation, Grain, Vignette, Compare
const PASS4_FINAL_FRAGMENT = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uToneTex;
uniform sampler2D uSourceTex;
uniform sampler2D uMaskTex;
uniform sampler2D uLutTex;
uniform vec2 uTexelSize;

uniform float uLutSize;
uniform float uLutCols;
uniform float uLutRows;
uniform float uLutIntensity;      // 0..1
uniform float uSkinProtection;    // 0..1

uniform float uHalation;          // 0..1
uniform float uGrain;             // 0..1
uniform float uVignette;          // -1..1

uniform float uSplitPos;          // < 0 disables split compare; 0..1 active divider
uniform float uShowOriginal;      // 0 or 1
uniform float uShowMaskOverlay;   // 0 or 1

float getLuma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// Trilinear 3D LUT lookup packed in 2D tiled texture with half-texel offset correction
vec3 sampleLut3D(vec3 rgb) {
  vec3 c = clamp(rgb, 0.0, 1.0);
  float maxIdx = uLutSize - 1.0;
  float bCoord = c.b * maxIdx;
  float slice0 = floor(bCoord);
  float slice1 = min(slice0 + 1.0, maxIdx);
  float frac = bCoord - slice0;

  float texW = uLutCols * uLutSize;
  float texH = uLutRows * uLutSize;

  float col0 = mod(slice0, uLutCols);
  float row0 = floor(slice0 / uLutCols);
  float col1 = mod(slice1, uLutCols);
  float row1 = floor(slice1 / uLutCols);

  float uOff = 0.5 + c.r * maxIdx;
  float vOff = 0.5 + c.g * maxIdx;

  vec2 uv0 = vec2((col0 * uLutSize + uOff) / texW, (row0 * uLutSize + vOff) / texH);
  vec2 uv1 = vec2((col1 * uLutSize + uOff) / texW, (row1 * uLutSize + vOff) / texH);

  vec3 s0 = texture(uLutTex, uv0).rgb;
  vec3 s1 = texture(uLutTex, uv1).rgb;
  return mix(s0, s1, frac);
}

// Fast deterministic fine luminance grain
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 original = texture(uSourceTex, vUv).rgb;
  if (uShowOriginal > 0.5 || (uSplitPos >= 0.0 && vUv.x < uSplitPos)) {
    fragColor = vec4(original, 1.0);
    return;
  }

  vec3 clean = texture(uToneTex, vUv).rgb;
  vec4 mask = texture(uMaskTex, vUv);
  float subjectMask = mask.r;
  float skinProb = mask.g;

  vec3 color = clean;

  // 1. Apply 3D LUT + Skin-Tone Gamut Protection
  if (uLutIntensity > 0.001) {
    vec3 lutColor = sampleLut3D(clean);
    vec3 graded = mix(clean, lutColor, uLutIntensity);

    // Constrain skin chrominance toward clean pre-LUT skin gamut while keeping graded luminance contrast
    float protect = clamp(uSkinProtection, 0.0, 1.0) * skinProb * uLutIntensity;
    if (protect > 0.001) {
      float cleanL = max(1e-4, getLuma(clean));
      float gradedL = getLuma(graded);
      float ratio = clamp(gradedL / cleanL, 0.45, 1.85);
      vec3 skinPreserved = clamp(clean * ratio, 0.0, 1.0);
      graded = mix(graded, skinPreserved, protect * 0.80);
    }
    color = graded;
  }

  // 2. Subtle Flash Halation / Bloom around bright highlights
  if (uHalation > 0.001) {
    vec3 bloom = vec3(0.0);
    vec2 rad1 = uTexelSize * 5.0;
    vec2 rad2 = uTexelSize * 11.0;
    vec2 dirs[8];
    dirs[0] = vec2( 1.0,  0.0);
    dirs[1] = vec2(-1.0,  0.0);
    dirs[2] = vec2( 0.0,  1.0);
    dirs[3] = vec2( 0.0, -1.0);
    dirs[4] = vec2( 0.707,  0.707);
    dirs[5] = vec2(-0.707,  0.707);
    dirs[6] = vec2( 0.707, -0.707);
    dirs[7] = vec2(-0.707, -0.707);
    for (int i = 0; i < 8; i++) {
      vec3 s1 = texture(uToneTex, vUv + dirs[i] * rad1).rgb;
      vec3 s2 = texture(uToneTex, vUv + dirs[i] * rad2).rgb;
      bloom += max(s1 - 0.72, vec3(0.0)) * 0.65 + max(s2 - 0.76, vec3(0.0)) * 0.35;
    }
    bloom /= 8.0;
    // Slight warm-pearl halation tint
    color = clamp(color + bloom * vec3(1.06, 0.99, 0.94) * uHalation * 0.85, 0.0, 1.0);
  }

  // 3. Fine Luminance Grain (midtone-weighted film grain)
  if (uGrain > 0.001) {
    vec2 px = vUv / max(uTexelSize, vec2(1e-5));
    float n = (hash12(floor(px)) + hash12(floor(px) + 17.3) - 1.0);
    float l = getLuma(color);
    float midWeight = 0.35 + 0.65 * smoothstep(0.05, 0.35, l) * (1.0 - smoothstep(0.75, 1.0, l));
    color = clamp(color + n * uGrain * 0.09 * midWeight, 0.0, 1.0);
  }

  // 4. Vignette
  if (abs(uVignette) > 0.001) {
    vec2 centered = (vUv - 0.5) * 2.0;
    float dist2 = dot(centered, centered);
    float vig = smoothstep(0.35, 1.85, dist2);
    if (uVignette > 0.0) {
      color *= (1.0 - vig * uVignette * 0.65);
    } else {
      color = mix(color, vec3(1.0), vig * (-uVignette) * 0.32);
    }
  }

  // 5. Optional Subject Mask Overlay Preview (accent blue tint over active subject mask)
  if (uShowMaskOverlay > 0.5) {
    vec3 tint = vec3(0.16, 0.50, 0.98);
    color = mix(color, tint, subjectMask * 0.42);
  }

  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`

interface PassTarget {
  fbo: WebGLFramebuffer
  tex: WebGLTexture
  width: number
  height: number
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('WebGL failed to allocate shader object')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'Unknown shader compile error'
    gl.deleteShader(shader)
    throw new Error(`Shader compilation failed: ${log}`)
  }
  return shader
}

function createProgram(gl: WebGL2RenderingContext, vsSource: string, fsSource: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource)
  const program = gl.createProgram()
  if (!program) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    throw new Error('WebGL failed to allocate program')
  }
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'Unknown program link error'
    gl.deleteProgram(program)
    throw new Error(`Shader link failed: ${log}`)
  }
  return program
}

function createTexture(gl: WebGL2RenderingContext, filter: number = gl.LINEAR): WebGLTexture {
  const tex = gl.createTexture()
  if (!tex) throw new Error('WebGL failed to allocate texture')
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return tex
}

/**
 * 4-Pass WebGL2 FBO Photo Engine for BridgeClip Stills.
 * Runs at 60fps for interactive editing and renders at full native image resolution for exports.
 */
export class StillsEngine {
  private readonly canvas: HTMLCanvasElement
  private readonly gl: WebGL2RenderingContext
  private readonly vao: WebGLVertexArrayObject
  private readonly quadVbo: WebGLBuffer

  private readonly pass1Prog: WebGLProgram
  private readonly pass2Prog: WebGLProgram
  private readonly pass3Prog: WebGLProgram
  private readonly pass4Prog: WebGLProgram

  private readonly sourceTex: WebGLTexture
  private readonly relitTex: WebGLTexture
  private readonly autoSubjectTex: WebGLTexture
  private readonly userMaskTex: WebGLTexture
  private readonly lutTex: WebGLTexture

  private maskTarget: PassTarget | null = null
  private relightTarget: PassTarget | null = null
  private toneTarget: PassTarget | null = null

  private sourceWidth = 0
  private sourceHeight = 0
  private hasNeuralRelit = false
  private bgAmbient: [number, number, number] = [0.12, 0.11, 0.14]
  private faceAware = false
  private skinFromMask = false
  private faceCount = 0
  private readonly faceBoxes = new Float32Array(MAX_SHADER_FACES * 4)
  private readonly faceEyes = new Float32Array(MAX_SHADER_FACES * 4)
  private readonly faceNoseRoll = new Float32Array(MAX_SHADER_FACES * 4)
  private readonly faceMouth = new Float32Array(MAX_SHADER_FACES * 4)
  private readonly faceLumas = new Float32Array(MAX_SHADER_FACES).fill(0.55)
  private globalSkinLuma = 0.55
  private activeLutMeta = { size: 32, cols: 6, rows: 6 }
  private activeLutKey = ''
  private customLut: Lut3DData | null = null
  private readonly maxTexSize: number
  private disposed = false

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      premultipliedAlpha: false,
      powerPreference: 'high-performance'
    })
    if (!gl) {
      throw new Error('WebGL2 is not available in this graphics context.')
    }
    this.gl = gl
    this.maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number

    this.pass1Prog = createProgram(gl, VERTEX_SHADER, PASS1_MASK_FRAGMENT)
    this.pass2Prog = createProgram(gl, VERTEX_SHADER, PASS2_RELIGHT_FRAGMENT)
    this.pass3Prog = createProgram(gl, VERTEX_SHADER, PASS3_TONE_FRAGMENT)
    this.pass4Prog = createProgram(gl, VERTEX_SHADER, PASS4_FINAL_FRAGMENT)

    const vao = gl.createVertexArray()
    const vbo = gl.createBuffer()
    if (!vao || !vbo) throw new Error('WebGL2 failed to create fullscreen quad geometry')
    this.vao = vao
    this.quadVbo = vbo

    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)

    this.sourceTex = createTexture(gl)
    this.relitTex = createTexture(gl)
    this.autoSubjectTex = createTexture(gl)
    this.userMaskTex = createTexture(gl)
    this.lutTex = createTexture(gl)

    // Initialize neutral 1x1 defaults so every sampler unit is valid immediately
    this.uploadSolidTexture(this.sourceTex, [0, 0, 0, 255])
    this.uploadSolidTexture(this.relitTex, [0, 0, 0, 255])
    this.uploadSolidTexture(this.autoSubjectTex, [160, 0, 0, 255])
    this.uploadSolidTexture(this.userMaskTex, [128, 128, 128, 255])
    this.uploadLut(getBuiltinLut('none'))
  }

  private uploadSolidTexture(tex: WebGLTexture, rgba: [number, number, number, number]): void {
    const { gl } = this
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba))
  }

  private ensureTarget(existing: PassTarget | null, width: number, height: number): PassTarget {
    const { gl } = this
    if (existing && existing.width === width && existing.height === height) return existing
    if (existing) {
      gl.deleteFramebuffer(existing.fbo)
      gl.deleteTexture(existing.tex)
    }
    const tex = createTexture(gl, gl.LINEAR)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    const fbo = gl.createFramebuffer()
    if (!fbo) throw new Error('WebGL2 failed to allocate framebuffer')
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return { fbo, tex, width, height }
  }

  private ensurePassTargets(width: number, height: number): void {
    this.maskTarget = this.ensureTarget(this.maskTarget, width, height)
    this.relightTarget = this.ensureTarget(this.relightTarget, width, height)
    this.toneTarget = this.ensureTarget(this.toneTarget, width, height)
  }

  setSourceImage(source: TexImageSource, naturalWidth: number, naturalHeight: number): { width: number; height: number } {
    const { gl } = this
    // Respect GPU max texture size while keeping full native resolution whenever supported
    const scale = Math.min(1, this.maxTexSize / Math.max(1, naturalWidth, naturalHeight))
    const width = Math.max(1, Math.round(naturalWidth * scale))
    const height = Math.max(1, Math.round(naturalHeight * scale))

    this.sourceWidth = width
    this.sourceHeight = height
    this.hasNeuralRelit = false
    this.faceCount = 0
    this.faceLumas.fill(0.55)
    this.globalSkinLuma = 0.55

    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    if (scale < 1 && typeof document !== 'undefined') {
      const tmp = document.createElement('canvas')
      tmp.width = width
      tmp.height = height
      const ctx = tmp.getContext('2d')
      if (ctx) {
        ctx.drawImage(source as CanvasImageSource, 0, 0, width, height)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, tmp)
      }
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)
    }

    // Also initialize relit texture with source as safe fallback
    gl.bindTexture(gl.TEXTURE_2D, this.relitTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)

    return { width, height }
  }

  /** `faceAware`: the mask came from the local face analysis (see face-analysis.ts). */
  setSubjectAnalysis(analysis: SubjectAnalysisResult, faceAware = false, skinFromMask = faceAware): void {
    const { gl } = this
    this.faceAware = faceAware
    this.skinFromMask = skinFromMask
    this.bgAmbient = [analysis.bgMeanR, analysis.bgMeanG, analysis.bgMeanB]
    gl.bindTexture(gl.TEXTURE_2D, this.autoSubjectTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      analysis.maskWidth,
      analysis.maskHeight,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      analysis.maskRgba
    )
  }

  /**
   * Upload detected face boxes & 5-point facial landmarks (converted into GL UV space, origin bottom-left)
   * to drive Pass 2 analytical 3D face-normal flash + catchlights and Pass 3 feature protection + under-eye lift.
   */
  setFaces(faces: readonly PhotoFace[]): void {
    const primary = [...faces]
      .sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])
      .slice(0, MAX_SHADER_FACES)
    this.faceCount = primary.length
    this.faceBoxes.fill(0)
    this.faceEyes.fill(0)
    this.faceNoseRoll.fill(0)
    this.faceMouth.fill(0)

    for (let i = 0; i < primary.length; i++) {
      const face = primary[i]
      const [bx, by, bw, bh] = face.box
      const cx = clamp(bx + bw * 0.5, 0, 1)
      const cy = 1.0 - clamp(by + bh * 0.5, 0, 1)
      const base = i * 4
      this.faceBoxes[base] = cx
      this.faceBoxes[base + 1] = cy
      this.faceBoxes[base + 2] = clamp(bw, 0.01, 1)
      this.faceBoxes[base + 3] = clamp(bh, 0.01, 1)

      const re = face.landmarks.right_eye
      const le = face.landmarks.left_eye
      this.faceEyes[base] = clamp(re[0], 0, 1)
      this.faceEyes[base + 1] = 1.0 - clamp(re[1], 0, 1)
      this.faceEyes[base + 2] = clamp(le[0], 0, 1)
      this.faceEyes[base + 3] = 1.0 - clamp(le[1], 0, 1)

      const nose = face.landmarks.nose
      const rollRad = (face.roll * Math.PI) / 180
      this.faceNoseRoll[base] = clamp(nose[0], 0, 1)
      this.faceNoseRoll[base + 1] = 1.0 - clamp(nose[1], 0, 1)
      this.faceNoseRoll[base + 2] = Math.cos(rollRad)
      this.faceNoseRoll[base + 3] = Math.sin(rollRad)

      const mr = face.landmarks.mouth_right
      const ml = face.landmarks.mouth_left
      this.faceMouth[base] = clamp(mr[0], 0, 1)
      this.faceMouth[base + 1] = 1.0 - clamp(mr[1], 0, 1)
      this.faceMouth[base + 2] = clamp(ml[0], 0, 1)
      this.faceMouth[base + 3] = 1.0 - clamp(ml[1], 0, 1)
    }
  }

  /**
   * Upload measured per-face and global skin OkLab lightness L (0..1) so Pass 2 flash
   * gain scales strictly by each face's remaining exposure headroom.
   */
  setFaceLumas(faceOkLumas: readonly number[], globalSkinOkLuma: number): void {
    const safeGlobal = clamp(globalSkinOkLuma, 0.04, 0.95)
    this.globalSkinLuma = safeGlobal
    this.faceLumas.fill(safeGlobal)
    for (let i = 0; i < Math.min(faceOkLumas.length, MAX_SHADER_FACES); i++) {
      this.faceLumas[i] = clamp(faceOkLumas[i], 0.04, 0.95)
    }
  }

  private uploadFaceUniforms(program: WebGLProgram, includeLumas = false): void {
    const { gl } = this
    gl.uniform1i(gl.getUniformLocation(program, 'uFaceCount'), this.faceCount)
    if (includeLumas) {
      gl.uniform1f(gl.getUniformLocation(program, 'uGlobalSkinLuma'), this.globalSkinLuma)
    }
    if (this.faceCount > 0) {
      gl.uniform4fv(gl.getUniformLocation(program, 'uFaceBox[0]'), this.faceBoxes)
      gl.uniform4fv(gl.getUniformLocation(program, 'uFaceEyes[0]'), this.faceEyes)
      gl.uniform4fv(gl.getUniformLocation(program, 'uFaceNoseRoll[0]'), this.faceNoseRoll)
      gl.uniform4fv(gl.getUniformLocation(program, 'uFaceMouth[0]'), this.faceMouth)
      if (includeLumas) {
        gl.uniform1fv(gl.getUniformLocation(program, 'uFaceLuma[0]'), this.faceLumas)
      }
    }
  }

  setUserMaskCanvas(maskCanvas: HTMLCanvasElement): void {
    const { gl } = this
    gl.bindTexture(gl.TEXTURE_2D, this.userMaskTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, maskCanvas)
  }

  clearUserMask(): void {
    this.uploadSolidTexture(this.userMaskTex, [128, 128, 128, 255])
  }

  setNeuralRelitImage(image: TexImageSource | null): void {
    if (!image) {
      this.hasNeuralRelit = false
      return
    }
    const { gl } = this
    gl.bindTexture(gl.TEXTURE_2D, this.relitTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image)
    this.hasNeuralRelit = true
  }

  setCustomLut(lut: Lut3DData | null): void {
    this.customLut = lut
    this.activeLutKey = ''
  }

  private uploadLut(lut: Lut3DData): void {
    const { gl } = this
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex)
    // 2D-tiled 3D LUT layout uses top-down rows directly in the shader
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, lut.width, lut.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut.data)
    this.activeLutMeta = { size: lut.size, cols: lut.cols, rows: lut.rows }
  }

  private syncLut(state: PhotoEditState): void {
    const isCustom = state.lut.presetId === 'custom' && this.customLut
    const key = isCustom ? `custom:${this.customLut!.title}` : `builtin:${state.lut.presetId}`
    if (key === this.activeLutKey) return
    this.activeLutKey = key
    if (isCustom) {
      this.uploadLut(this.customLut!)
    } else {
      this.uploadLut(getBuiltinLut(state.lut.presetId))
    }
  }

  /** Execute all 4 WebGL2 passes to the canvas at targetWidth x targetHeight. */
  render(
    state: PhotoEditState,
    view: RenderViewOptions,
    targetWidth?: number,
    targetHeight?: number,
    /** Draw the final pass into this offscreen target instead of the canvas. */
    output?: PassTarget
  ): void {
    if (this.disposed || this.sourceWidth === 0 || this.sourceHeight === 0) return
    const { gl } = this

    const width = Math.max(1, Math.round(targetWidth ?? this.sourceWidth))
    const height = Math.max(1, Math.round(targetHeight ?? this.sourceHeight))

    if (!output && (this.canvas.width !== width || this.canvas.height !== height)) {
      this.canvas.width = width
      this.canvas.height = height
    }

    this.ensurePassTargets(width, height)
    this.syncLut(state)

    const focusUvX = clamp(state.flash.focusX, 0, 1)
    const focusUvY = 1.0 - clamp(state.flash.focusY, 0, 1)
    const focusRadius = clamp(state.flash.focusRadius, 0.14, 0.95)
    const aspect = width / Math.max(1, height)

    gl.bindVertexArray(this.vao)
    gl.viewport(0, 0, width, height)

    // ─── PASS 1: Subject / Skin / Specular Mask ─────────────────────────────
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskTarget!.fbo)
    gl.useProgram(this.pass1Prog)
    this.bindSampler(this.pass1Prog, 'uSourceTex', 0, this.sourceTex)
    this.bindSampler(this.pass1Prog, 'uAutoSubjectTex', 1, this.autoSubjectTex)
    this.bindSampler(this.pass1Prog, 'uUserMaskTex', 2, this.userMaskTex)
    gl.uniform2f(gl.getUniformLocation(this.pass1Prog, 'uFocusPoint'), focusUvX, focusUvY)
    gl.uniform1f(gl.getUniformLocation(this.pass1Prog, 'uFocusRadius'), focusRadius)
    gl.uniform1f(gl.getUniformLocation(this.pass1Prog, 'uAspect'), aspect)
    gl.uniform1f(gl.getUniformLocation(this.pass1Prog, 'uFaceAware'), this.faceAware ? 1 : 0)
    gl.uniform1f(gl.getUniformLocation(this.pass1Prog, 'uSkinFromMask'), this.skinFromMask ? 1 : 0)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    // ─── PASS 2: AI Flash / Directional Portrait Relighting ─────────────────
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.relightTarget!.fbo)
    gl.useProgram(this.pass2Prog)
    this.bindSampler(this.pass2Prog, 'uSourceTex', 0, this.sourceTex)
    this.bindSampler(this.pass2Prog, 'uRelitTex', 1, this.relitTex)
    this.bindSampler(this.pass2Prog, 'uMaskTex', 2, this.maskTarget!.tex)
    gl.uniform2f(gl.getUniformLocation(this.pass2Prog, 'uTexelSize'), 1 / width, 1 / height)
    gl.uniform2f(gl.getUniformLocation(this.pass2Prog, 'uFocusPoint'), focusUvX, focusUvY)
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uFocusRadius'), focusRadius)
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uAspect'), aspect)
    gl.uniform3f(gl.getUniformLocation(this.pass2Prog, 'uBgAmbient'), this.bgAmbient[0], this.bgAmbient[1], this.bgAmbient[2])
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uFlashEnabled'), state.flash.enabled ? 1.0 : 0.0)
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uHasNeuralRelit'), this.hasNeuralRelit ? 1.0 : 0.0)
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uFlashIntensity'), clamp(state.flash.intensity, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uContourDepth'), clamp(state.flash.contourDepth, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uAmbientRetention'), clamp(state.flash.ambientRetention, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uEdgeHarmonize'), clamp(state.flash.edgeHarmonize, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uFlashWarmth'), clamp(state.flash.warmth, -50, 50) / 50)
    const lx = clamp(state.flash.lightX, -1, 1)
    const ly = clamp(state.flash.lightY, -1, 1)
    const lz = clamp(state.flash.lightZ, 0.35, 1.5)
    const lLen = Math.hypot(lx, ly, lz) || 1
    gl.uniform3f(gl.getUniformLocation(this.pass2Prog, 'uFlashLightDir'), lx / lLen, ly / lLen, lz / lLen)
    gl.uniform1f(gl.getUniformLocation(this.pass2Prog, 'uCatchlights'), clamp(state.flash.catchlights, 0, 100) / 100)
    this.uploadFaceUniforms(this.pass2Prog, true)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    // ─── PASS 3: Clean Skin & Pro Tone Engine ───────────────────────────────
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.toneTarget!.fbo)
    gl.useProgram(this.pass3Prog)
    this.bindSampler(this.pass3Prog, 'uRelightTex', 0, this.relightTarget!.tex)
    this.bindSampler(this.pass3Prog, 'uMaskTex', 1, this.maskTarget!.tex)
    this.bindSampler(this.pass3Prog, 'uSourceTex', 2, this.sourceTex)
    gl.uniform2f(gl.getUniformLocation(this.pass3Prog, 'uTexelSize'), 1 / width, 1 / height)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uAspect'), aspect)
    const flashActive = state.flash.enabled ? clamp(state.flash.intensity, 0, 100) / 100 : 0.0
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uFlashActive'), flashActive)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uDeYellow'), clamp(state.skin.deYellow, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uPorcelainTone'), clamp(state.skin.porcelainTone, -50, 50) / 50)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uHighlightRollOff'), clamp(state.skin.highlightRollOff, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uSkinClarity'), clamp(state.skin.skinClarity, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uSkinSmoothing'), clamp(state.skin.skinSmoothing, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uUnderEyeLift'), clamp(state.skin.underEyeLift, 0, 100) / 100)
    this.uploadFaceUniforms(this.pass3Prog)

    const adj = state.adjustments
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uExposure'), clamp(adj.exposure, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uContrast'), clamp(adj.contrast, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uHighlights'), clamp(adj.highlights, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uShadows'), clamp(adj.shadows, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uWhites'), clamp(adj.whites, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uBlacks'), clamp(adj.blacks, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uTemperature'), clamp(adj.temperature, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uTint'), clamp(adj.tint, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uVibrance'), clamp(adj.vibrance, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uSaturation'), clamp(adj.saturation, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uClarity'), clamp(adj.clarity, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass3Prog, 'uSharpness'), clamp(adj.sharpness, 0, 100) / 100)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    // ─── PASS 4: 3D LUT + Skin Gamut Protection + Finish + Compare ──────────
    gl.bindFramebuffer(gl.FRAMEBUFFER, output ? output.fbo : null)
    gl.useProgram(this.pass4Prog)
    this.bindSampler(this.pass4Prog, 'uToneTex', 0, this.toneTarget!.tex)
    this.bindSampler(this.pass4Prog, 'uSourceTex', 1, this.sourceTex)
    this.bindSampler(this.pass4Prog, 'uMaskTex', 2, this.maskTarget!.tex)
    this.bindSampler(this.pass4Prog, 'uLutTex', 3, this.lutTex)
    gl.uniform2f(gl.getUniformLocation(this.pass4Prog, 'uTexelSize'), 1 / width, 1 / height)
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uLutSize'), this.activeLutMeta.size)
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uLutCols'), this.activeLutMeta.cols)
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uLutRows'), this.activeLutMeta.rows)
    const lutActive = state.lut.presetId !== 'none'
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uLutIntensity'), lutActive ? clamp(state.lut.intensity, 0, 100) / 100 : 0.0)
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uSkinProtection'), clamp(state.skin.skinProtection, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uHalation'), clamp(adj.halation, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uGrain'), clamp(adj.grain, 0, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uVignette'), clamp(adj.vignette, -100, 100) / 100)
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uSplitPos'), view.splitPosition === null ? -1.0 : clamp(view.splitPosition, 0, 1))
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uShowOriginal'), view.showOriginal ? 1.0 : 0.0)
    gl.uniform1f(gl.getUniformLocation(this.pass4Prog, 'uShowMaskOverlay'), view.showMaskOverlay ? 1.0 : 0.0)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    gl.bindVertexArray(null)
  }

  /**
   * Render at full native image resolution (never downscaled to viewport preview) and return
   * an encoded data URL ready for native Save Dialog or browser download.
   */
  /**
   * Full native resolution export, encoded to bytes.
   *
   * The final pass goes to an offscreen texture, not the canvas: Chromium caps a
   * WebGL canvas's drawing buffer (~33 MP) and silently allocates a smaller one,
   * so a 48 MP photo exported through the canvas came out at 4988x6651.
   * Textures are bounded only by MAX_TEXTURE_SIZE, which setSourceImage respects.
   */
  async exportFullResolutionBytes(
    state: PhotoEditState,
    options: ExportOptions,
    /** Drawn over the finished pixels before encoding (text boxes); `rect` is the crop in photo pixels. */
    overlay?: (ctx: CanvasRenderingContext2D, rect: { x: number; y: number; w: number; h: number }) => void
  ): Promise<{ bytes: Uint8Array; width: number; height: number }> {
    const { gl } = this
    const fullW = this.sourceWidth, fullH = this.sourceHeight
    // Only the crop is read back and encoded (a 9:16 crop of a 48 MP photo is < half of it).
    const rect = options.crop ? cropPixels(options.crop, fullW, fullH) : { x: 0, y: 0, w: fullW, h: fullH }
    const width = rect.w, height = rect.h
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D unavailable for export')
    const image = ctx.createImageData(width, height)
    const pixels = image.data
    const output = this.ensureTarget(null, fullW, fullH)
    try {
      this.render(state, { splitPosition: null, showOriginal: false, showMaskOverlay: false }, fullW, fullH, output)
      gl.bindFramebuffer(gl.FRAMEBUFFER, output.fbo)
      // Read in bands to keep each transfer bounded; GL rows are bottom-up.
      const rowBytes = width * 4
      const band = Math.max(1, Math.min(height, Math.floor((64 * 1024 * 1024) / rowBytes)))
      const scratch = new Uint8Array(rowBytes * band)
      // GL rows are bottom-up: the crop's bottom edge is at fullH - (rect.y + height).
      const glBottom = fullH - (rect.y + height)
      for (let y = 0; y < height; y += band) {
        const rows = Math.min(band, height - y)
        gl.readPixels(rect.x, glBottom + y, width, rows, gl.RGBA, gl.UNSIGNED_BYTE, scratch, 0)
        for (let r = 0; r < rows; r++) {
          pixels.set(scratch.subarray(r * rowBytes, (r + 1) * rowBytes), (height - 1 - (y + r)) * rowBytes)
        }
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    } finally {
      gl.deleteFramebuffer(output.fbo)
      gl.deleteTexture(output.tex)
    }
    ctx.putImageData(image, 0, 0)
    overlay?.(ctx, rect)
    const quality = options.format === 'image/png' ? undefined : clamp(options.quality, 0.5, 1.0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, options.format, quality))
    canvas.width = canvas.height = 0
    if (!blob) throw new Error('This photo is too large to encode in this format. Try JPEG.')
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height }
  }

  exportFullResolution(state: PhotoEditState, options: ExportOptions): { dataUrl: string; width: number; height: number } {
    const prevWidth = this.canvas.width
    const prevHeight = this.canvas.height

    this.render(
      state,
      { splitPosition: null, showOriginal: false, showMaskOverlay: false },
      this.sourceWidth,
      this.sourceHeight
    )

    const quality = options.format === 'image/png' ? undefined : clamp(options.quality, 0.5, 1.0)
    const dataUrl = this.canvas.toDataURL(options.format, quality)
    const exportedWidth = this.sourceWidth
    const exportedHeight = this.sourceHeight

    // Restore preview canvas dimensions cleanly on next frame
    if (prevWidth > 0 && prevHeight > 0 && (prevWidth !== exportedWidth || prevHeight !== exportedHeight)) {
      this.canvas.width = prevWidth
      this.canvas.height = prevHeight
    }

    return { dataUrl, width: exportedWidth, height: exportedHeight }
  }

  /**
   * Generate live WebGL-graded thumbnail data URLs for the entire preset library using the user's current photo.
   */
  renderPresetThumbnails(
    presets: readonly PhotoPresetDefinition[],
    focus: { focusX: number; focusY: number; focusRadius: number },
    thumbMaxDim = 136
  ): Record<string, string> {
    if (this.disposed || this.sourceWidth === 0 || this.sourceHeight === 0) return {}
    const aspect = this.sourceWidth / Math.max(1, this.sourceHeight)
    const tw = aspect >= 1 ? thumbMaxDim : Math.max(48, Math.round(thumbMaxDim * aspect))
    const th = aspect >= 1 ? Math.max(48, Math.round(thumbMaxDim / aspect)) : thumbMaxDim

    const prevW = this.canvas.width
    const prevH = this.canvas.height
    const results: Record<string, string> = {}

    for (const preset of presets) {
      const presetState = buildStateFromPreset(preset, focus)
      this.render(presetState, { splitPosition: null, showOriginal: false, showMaskOverlay: false }, tw, th)
      results[preset.id] = this.canvas.toDataURL('image/jpeg', 0.82)
    }

    if (prevW > 0 && prevH > 0) {
      this.canvas.width = prevW
      this.canvas.height = prevH
    }
    return results
  }

  getSourceDimensions(): { width: number; height: number } {
    return { width: this.sourceWidth, height: this.sourceHeight }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const { gl } = this
    for (const target of [this.maskTarget, this.relightTarget, this.toneTarget]) {
      if (target) {
        gl.deleteFramebuffer(target.fbo)
        gl.deleteTexture(target.tex)
      }
    }
    gl.deleteTexture(this.sourceTex)
    gl.deleteTexture(this.relitTex)
    gl.deleteTexture(this.autoSubjectTex)
    gl.deleteTexture(this.userMaskTex)
    gl.deleteTexture(this.lutTex)
    gl.deleteProgram(this.pass1Prog)
    gl.deleteProgram(this.pass2Prog)
    gl.deleteProgram(this.pass3Prog)
    gl.deleteProgram(this.pass4Prog)
    gl.deleteBuffer(this.quadVbo)
    gl.deleteVertexArray(this.vao)
  }

  private bindSampler(program: WebGLProgram, name: string, unit: number, texture: WebGLTexture): void {
    const { gl } = this
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.uniform1i(gl.getUniformLocation(program, name), unit)
  }
}
