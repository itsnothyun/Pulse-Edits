# Meitu-Style Photo Relighting & Flash Filter Research

> Technical research and implementation blueprint for the **Photo Editor & Flash Filter Suite** in **Pulse Edits / BridgeClip**.

---

## 1. Why Meitu's Filters Look Clean vs. Generic App / CSS Filters

Most web and mobile photo editors apply filters as **global 2D operations**: a single brightness multiplier, a CSS `filter: contrast() saturate()` chain, or a flat translucent color overlay blended over the entire frame. On portraits—especially night, indoor, or mixed-lighting photos—global transforms fail predictably:

- **Background washout:** Raising global exposure to rescue an underexposed face simultaneously lifts dim restaurant/street backgrounds, turning dark shadows milky grey and destroying nocturnal atmosphere.
- **Skin gamut drift ("orange/green skin"):** Aggressive vintage or stylized color curves shift skin midtones into unnatural orange, olive-green, or grey-magenta territories.
- **Specular clipping & oily sheen:** Uniform highlight boosts blow out reflective facial zones (forehead, nose bridge, cheekbones), turning subtle skin glow into harsh white specular patches.
- **Banding & muddiness:** 8-bit global curves applied sequentially without half-texel 3D LUT trilinear interpolation introduce posterization in smooth gradients (cheeks, sky, dark walls).

By contrast, **Meitu (`meituxiuxiu.com`)** and **MT Lab** combine **semantic scene understanding** with a **multi-pass GPU Framebuffer Object (FBO) pipeline**:

1. **Semantic Decomposition Pass:** Separates foreground subject (face, hair, shoulders, upper clothing) from ambient background, and isolates skin-tone pixels in a perceptually robust chrominance space (YCbCr / HSV / CIELAB).
2. **Physics- & Geometry-Aware Relighting Pass:** Illuminates only the subject with frontal directional contour modeling and inverse-square spatial falloff while preserving ambient background mood.
3. **Clean Skin & Specular Control Pass:** Neutralizes yellow-green indoor lighting casts in skin midtones and compresses harsh specular highlights via a soft-knee HDR roll-off before stylized grading.
4. **3D LUT Color Grading with Skin Gamut Protection:** Applies trilinearly interpolated 3D LUTs packed into 2D tiled GPU textures while constraining skin pixels inside a safe natural gamut, followed by filmic micro-contrast, fine luminance grain, and subtle flash halation.

```mermaid
flowchart LR
  Input["Source Image (Full-Res)"] --> P1["Pass 1: Subject & Skin Mask Analysis (FBO_MASK)"]
  UserMask["User Brush / Eraser Mask"] --> P1
  P1 --> P2["Pass 2: AI Flash / Contour Relighting (FBO_RELIGHT)"]
  Neural["Optional Neural Relight Worker (CFT / IC-Light)"] -.-> P2
  P2 --> P3["Pass 3: Clean Skin (De-Yellow, Oil Roll-Off) & Pro Tone (FBO_TONE)"]
  P1 --> P3
  P3 --> P4["Pass 4: 3D LUT Trilinear Grading + Skin Gamut Protection + Grain/Halation"]
  LUT["2D-Tiled 3D LUT Texture / .cube"] --> P4
  P1 --> P4
  P4 --> Output["60fps Canvas Preview / Full-Res PNG·JPEG·WebP Export"]
```

---

## 2. Mechanism A — AI Flash / Flash Pro Relighting (`Adjust → Light → Flash`)

### 2.1 Two-Stage UX: Neural/Analysis Pass + Real-Time Intensity Blending

In Meitu's `Adjust → Light → Flash` tool, tapping Flash triggers a brief processing pass before presenting an instant **Intensity** slider. That UX reflects a fundamental architectural split:

1. **Heavy Analysis / Relighting Pass (one-time per image):** Runs subject matting, 3D facial geometry/normal estimation, and illumination transport to synthesize a fully relit target image $I_{\text{relit}}$.
2. **Real-Time Blend Pass (60fps slider):** Once $I_{\text{relit}}$ (and the subject/skin masks) are resident in GPU textures, scrubbing the intensity slider simply blends original vs. relit pixels in real time:
   $$I_{\text{out}}(x) = (1 - \alpha \cdot M_{\text{subj}}(x)) \cdot I_{\text{orig}}(x) + (\alpha \cdot M_{\text{subj}}(x)) \cdot I_{\text{relit}}(x)$$
   where $\alpha \in [0, 1]$ is the user's Flash Intensity (defaulting to the **60–80% sweet spot**, e.g. **70%**), keeping natural shadow depth intact instead of over-flattening the portrait.

### 2.2 Foreground / Subject Separation (Matting & Segmentation)

A physical on-camera Xenon flash obeys the **inverse-square law**:

$$E(d) \propto \frac{1}{d^2}$$

If a subject stands 1.5 m from the lens while the restaurant wall is 6 m behind them, the flash delivers $16\times$ more illuminance to the subject than to the background. Naive exposure lift breaks this physical cue.

Meitu's subject matting isolates **face, hair, neck, shoulders, and foreground clothing** so that:
- Foreground luminance lifts cleanly with soft alpha transitions along hair and clothing silhouettes.
- Background ambient lighting (warm tungsten lamps, neon reflections, twilight sky) remains moody and rich (`ambientRetention`).
- Users can refine any residual foreground/background overlap (such as bright collars or background bystanders) with a **selective mask eraser / restore brush**.

### 2.3 3D Facial Geometry / Normal-Aware Illumination

Flat 2D brightening over a subject mask still looks artificial because a real frontal flash interacts with 3D surface normals $\mathbf{n}(x)$ via Lambertian + soft specular shading:

$$L_{\text{flash}}(x) = k_d \max(0, \mathbf{n}(x) \cdot \mathbf{l}_{\text{front}}) + k_s \cdot \text{spec}(\mathbf{n}(x), \mathbf{h})$$

- Surfaces facing the camera (**forehead center, nose bridge, upper cheekbones, chin, collarbones**) receive stronger frontal bounce.
- Surfaces curving away (**jawline edges, nose sides, temple falloff, under-chin shadow**) retain subtle sculptural shading so the face keeps 3D depth rather than turning into a flat cutout.
- In BridgeClip's **Pass 2**, when local YuNet face analysis (`photo:analyze`) detects faces and 5-point landmarks, the shader reconstructs a smooth analytical 3D face normal field (ellipsoidal head contour + nose bridge/tip ridge, zygomatic cheekbones, forehead dome, chin prominence, and eye sockets rotated to face roll) driven by a controllable 3D flash direction vector (`lightX, lightY, lightZ`) via wrap Lambertian diffuse + soft Blinn-Phong specular lighting, plus subtle landmark-aligned eye catchlights. When no faces are detected, it falls back gracefully to the radial prior and multi-scale luminance gradient normal.

### 2.4 Identity & Texture Preservation — MT Lab's CFT & External Neural Workers

Early diffusion-based relighting models suffered from **"AI plastic" artifacts**: skin pores vanished, makeup shifted, eyes drifted, or clothing patterns hallucinated.

**MT Lab's Consistent Feature Transport (CFT)** (*ECCV, arXiv:2607.17833*, `github.com/Dixin-Lab/CFT`) proposes solving this inside a **Rectified Flow** framework with **dual-transport trajectory supervision**:

- **Illumination vs. Identity Decoupling:** Separates the flow velocity field governing lighting/shading transport from high-frequency content and identity features.
- **Trajectory-Level Consistency:** Constrains intermediate transport features along the ODE trajectory to stay aligned with the source identity representation.
- **Preserved Micro-Detail:** Skin pores, fine eyelashes, freckles, makeup gradients, and fabric weave pass cleanly through the transport pathway while illumination shifts to match frontal flash lighting.

> **Pretrained Weights Availability Note:** As of this implementation, **MT Lab's CFT (`github.com/Dixin-Lab/CFT`) has no publicly released pretrained weights yet**. Consequently, BridgeClip's optional external neural relighting endpoint currently targets models with publicly released weights (such as **IC-Light** or compatible custom HTTP relighting workers), while our local 4-pass WebGL2 engine provides zero-download, zero-network analytical 3D face-normal relighting, frequency-separated skin smoothing, under-eye lift, and catchlights out of the box (with no automatic multi-GB model downloads).

### 2.5 Edge Harmonization & Intensity Sweet Spot

Lighting a segmented subject in isolation creates a telltale **"sticker halo"** if lit foreground edges meet dark ambient backgrounds abruptly. Edge harmonization detects the mask boundary band $B(x) = 4 M(x)(1 - M(x))$ and blends a subtle ambient color-temperature wrap along the silhouette so the subject sits naturally inside the scene's light field. Pairing this with a **60–80% default intensity** (70% in BridgeClip) preserves natural facial shadow contrast and prevents an over-processed look.

---

## 3. Mechanism B — Clean Stylized & Flash Color Filters (`Filters → Flash`)

### 3.1 3D LUT Color Grading on the GPU

Instead of stacking crude per-channel 1D curves, professional color filters bake complex cross-channel interactions (e.g., desaturating yellows only in midtones while cooling deep shadows and warming skin highlights) into a **3D Lookup Table (3D LUT)** of size $N \times N \times N$ (typically $32^3$ or $64^3$).

Because WebGL fragment shaders work universally with 2D textures, the 3D cube is packed into a **2D tiled texture** (for example, $32^3$ packed into $256 \times 128$ as an $8 \times 4$ tile grid, or $64^3$ packed into $512 \times 512$ as an $8 \times 8$ tile grid).

To eliminate banding and slice-boundary color bleeding, the shader performs **trilinear interpolation with half-texel offset correction**:

```glsl
// Given normalized RGB in [0, 1], cube size N, and grid (cols x rows):
float blueSlice = clamp(rgb.b, 0.0, 1.0) * (N - 1.0);
float slice0 = floor(blueSlice);
float slice1 = min(slice0 + 1.0, N - 1.0);
float sliceFrac = blueSlice - slice0;

// Half-texel offset inside each N x N tile prevents bleeding across adjacent tiles:
float uLocal = (0.5 + clamp(rgb.r, 0.0, 1.0) * (N - 1.0)) / N;
float vLocal = (0.5 + clamp(rgb.g, 0.0, 1.0) * (N - 1.0)) / N;

// Sample slice0 and slice1 using hardware bilinear filtering, then lerp along B:
vec3 c0 = texture(uLutTex, tileUV(slice0, uLocal, vLocal)).rgb;
vec3 c1 = texture(uLutTex, tileUV(slice1, uLocal, vLocal)).rgb;
vec3 graded = mix(c0, c1, sliceFrac);
```

### 3.2 Skin-Tone Gamut Protection

Stylized LUTs frequently push warm hues toward amber/orange or cool shadows toward teal/green. Skin tones occupy a narrow perceptual corridor in chrominance space—specifically around:
- **YCbCr:** $C_b \in [77, 127]/255$, $C_r \in [133, 173]/255$ (smoothed with Gaussian/smoothstep falloff across diverse skin lightness values).
- **HSV:** Hue centered in $[0^\circ, 46^\circ]$ with moderate saturation.

In **Pass 4**, we compute a smooth skin probability $M_{\text{skin}}(x) \in [0, 1]$ and blend the LUT's chromatic shift back toward the clean pre-LUT skin hue/chroma while retaining the LUT's luminance contrast curve:

$$C_{\text{protected}} = \text{mix}\!\left(C_{\text{graded}},\, C_{\text{luma-matched clean}},\, s_{\text{protect}} \cdot M_{\text{skin}}(x)\right)$$

This allows strong stylized moods (like cool cinema shadows or punchy Ricoh street contrast) without turning skin grey, jaundiced, or neon orange.

### 3.3 Anti-Yellowing / Color-Cast Neutralization (去黄)

Indoor tungsten, fluorescent, and mixed LED lighting commonly inject a muddy yellow-green cast into skin midtones ($Y \in [0.22, 0.85]$). Anti-yellowing targets the yellow-green chrominance lobe specifically inside the skin mask:

- Attenuates excess yellow ($R+G$ over $B$) and green tint ($G$ over $R/B$) proportionally to $M_{\text{skin}}(x)$ and a midtone bell weight $w_{\text{mid}}(Y) = \text{smoothstep}(0.12, 0.35, Y) \cdot (1 - \text{smoothstep}(0.82, 0.98, Y))$.
- Restores subtle blue/pink clarity (`porcelainTone`) so skin looks freshly illuminated and translucent rather than dull or sallow.

### 3.4 Highlight Roll-Off & Specular / Oil Control (高光压制)

Direct flash creates bright specular reflections on oil-prone facial zones (forehead, nose tip, cheeks). Hard clipping at `1.0` looks harsh and sweaty. Instead, a **soft-knee HDR shoulder curve** compresses high luminance smoothly above a threshold $k$ (weighted higher on skin pixels):

$$Y' = \begin{cases} Y & Y \le k \\ k + (1 - k) \tanh\!\left(\dfrac{Y - k}{1 - k}\right) & Y > k \end{cases}$$

Rescaling chrominance smoothly along $Y'/Y$ with gentle specular desaturation turns oily glare into a soft, luminous pearl sheen.

### 3.5 Signature Spotlight Presets & Color Science

| BridgeClip Preset | Meitu Style Reference | Color Science & Processing Recipe |
| --- | --- | --- |
| **Spotlight** (`ai-flash`) | `Adjust → Light → Flash` | Subject-aware frontal relighting at **70% default intensity**, 78% background ambient retention, subtle de-yellowing (22%), soft highlight roll-off (38%), high skin protection (82%). |
| **Key Light** (`flash-pro`) | `Flash Pro` | Stronger 3D contour modeling (72%), crisp micro-contrast (+16 clarity, +22 sharpness, masked off skin cheeks), deeper highlight roll-off (54%), cleaner de-yellowing (34%). |
| **Clear Light** (`cool-white-flash`) | `闪光冷白` | Aggressive yellow-green cast removal (64%), cool porcelain-pink undertone (+36), lifted luminous upper midtones, crisp specular control (48%). |
| **Pocket Flash** (`canon-flash`) | `闪光佳能` | Balanced saturation, warm translucent rosy blood-tone undertone (-18 porcelain, +14 warmth), nostalgic Y2K compact direct-flash highlight bloom (+24 halation). |
| **Street Flash** (`ricoh-flash`) | `理光闪光` | High tonal contrast (+26), deep crushed blacks (-22), strong background separation (88% ambient retention), crisp micro-contrast (+28 clarity), fine luminance grain (+26) for nocturnal street-flash grit. |
| **Night Fill** (`night-fill`) | Low-light recovery | Gentle 58% fill flash with shadow lift (+24) and warm ambient retention (70%) for dim indoor/restaurant portraits without harsh flash look. |

---

## 4. Architecture & Implementation Blueprint in BridgeClip Stills

BridgeClip Stills implements a **two-tier hybrid architecture** that gives instant 60fps local GPU editing with zero cloud/API requirements while remaining cleanly pluggable for external neural relighting models (such as **MT Lab CFT** or **IC-Light**).

### Tier 1 — Real-Time 4-Pass WebGL2 GPU Engine (`src/renderer/lib/photo/`)

| Module | Responsibility |
| --- | --- |
| `src/renderer/lib/photo/types.ts` | Non-destructive `PhotoEditState`, defaults, clamping, and provider/preset schemas. |
| `src/renderer/lib/photo/color-science.ts` | Pure mathematical implementations of YCbCr+HSV skin probability, per-face OkLab lightness measurement (`measureFaceSkinLuminance`), multi-cue foreground/subject analysis (`analyzeImageSubject`), anti-yellowing, soft-knee highlight roll-off, and skin gamut protection. |
| `src/renderer/lib/photo/lut.ts` | 2D-tiled 3D LUT texture packing, CPU reference trilinear sampler with half-texel offset, `.cube` 3D LUT file parser, and procedural 3D LUT generator for all built-in presets. |
| `src/renderer/lib/photo/presets.ts` | Curated Spotlight (`Spotlight`, `Key Light`, `Clear Light`, `Pocket Flash`, `Street Flash`, `Night Fill`) and Editorial (`Untouched Clean`, `Porcelain Dew`, `Soft Studio`, `Warm Night`, `CCD 2004`, `Film Glow`, `Cinema Cool`) preset definitions. |
| `src/renderer/lib/photo/webgl-engine.ts` | `StillsEngine` 4-pass WebGL2 FBO pipeline (`FBO_MASK` → `FBO_RELIGHT` → `FBO_TONE` → `SCREEN / EXPORT_FBO`), live preset thumbnail renderer, interactive split-compare & mask overlay, and full-native-resolution PNG/JPEG/WebP export. |
| `src/renderer/lib/photo/relight-provider.ts` | Pluggable `RelightProvider` interface supporting both zero-config local GPU subject-aware relighting and external neural endpoints with automatic fallback. |
| `src/renderer/store/use-photo-editor-store.ts` | Non-destructive editing state, 50-step Undo/Redo history stack, section/full reset, custom preset persistence, and still-frame handoff from BridgeClip's video library & clip editor. |

### Tier 2 — Pluggable Neural Relighting Backend (`src/main/photo-editor.ts`)

Because BridgeClip's sandboxed renderer enforces `connect-src 'none'` via Content Security Policy, external neural relighting requests are mediated cleanly through Electron's main process (`photo:relight` IPC channel). Because **MT Lab's CFT has no publicly released pretrained weights yet**, external workers currently target models with released weights such as **IC-Light** or compatible HTTP relighting servers (while BridgeClip's local 4-pass WebGL2 engine provides zero-download face-normal relighting out of the box):

- **Protocol:** `POST <endpointUrl>` with JSON payload `{ image: "data:image/png;base64,...", model: "ic-light" | "custom" | "cft", strength: 0.7, preserve_background: 0.78 }` and an optional `Authorization: Bearer <token>` header injected strictly in the main process.
- **Expected Response:** JSON `{ image: "data:image/png;base64,..." }` (or `{ image_base64: "..." }`) containing the relit portrait at matching dimensions.
- **Graceful Fallback:** If no external endpoint is configured, if upload disclosure consent has not been confirmed, or if the worker is offline / times out, BridgeClip reports the status cleanly and falls back automatically to the built-in 4-pass WebGL2 analytical 3D face-normal flash relighting engine.
- **Security Hardening:**
  - **Main-process-only credentials:** API tokens are never held in renderer state or sent over `photo:relight` IPC; they are stored encrypted in the OS keychain (`safeStorage`) or read from `BRIDGECLIP_RELIGHT_API_KEY` in the main process, exposing only a boolean status (`photo:relightKeyStatus`).
  - **SSRF & Redirect Protection:** Remote endpoints must use HTTPS and resolve strictly to public routable addresses (`network-policy.ts`), while plain HTTP is restricted to explicit loopback workers (`127.0.0.1`, `::1`, `localhost`). Fetch enforces `redirect: 'error'` and rejects 3xx responses so redirects can never bypass SSRF checks or leak auth headers.
  - **Bounded Response Stream:** Responses are streamed with a strict 32 MB byte cap before JSON parsing to prevent memory exhaustion.
  - **Explicit Upload Disclosure:** The UI discloses external photo upload and requires explicit user consent before sending pixels off-device.

### Connecting a Local IC-Light or Compatible HTTP GPU Worker (Optional)

To plug in a local GPU server running IC-Light (or a future CFT release once pretrained weights are published):

1. Expose a `POST /relight` endpoint (e.g., `http://127.0.0.1:8189/relight`) accepting `{ image, strength, preserve_background, model }` and returning `{ image: "data:image/png;base64,..." }`.
2. Open BridgeClip → **Photo** (`⌘8`) → **Flash** tab → **Relighting Engine** → switch to **Neural API**, review and confirm the external upload notice, enter the endpoint URL (and optionally save a Bearer token to the OS keychain), and click **Run AI Flash**.
3. Once the relit frame returns, BridgeClip uploads it into `uRelitTex` and the **Flash Intensity** slider blends original vs. neural-relit pixels on the GPU at 60fps with full mask-brush refinement support.
