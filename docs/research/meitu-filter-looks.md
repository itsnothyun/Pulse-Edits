# Meitu-style filter looks

How BridgeClip's **Looks** presets (`src/renderer/lib/photo/looks.ts`, `look-presets.ts`) relate to the filter families in Meitu (美图秀秀), and how they are checked.

## What Meitu publishes

Meitu does not publish curves, LUTs or colour data for its filters. What is public:

- **Families.** The app groups 200+ filters (10,000+ in the Chinese app, updated weekly) by scene and style: Basic/Untouched, Portrait (人像), Film (胶片), Japanese (日系) and magazine (日杂), Cream (奶油), Fresh (清新/元气), Retro (复古) and Digicam/CCD (2000s compact cameras), Night, Cinematic, Food (美食), Scenery (风景), Black & white, and Traditional Colours (中国传统色, 12 filters launched in 2021). [Meitu App Store listing](https://apps.apple.com/app/id416048305), [Meitu media](https://www.meitu.com/en/media/357), [pc-meitu guide](https://www.pc-meitu.com/archives/269).
- **Named looks, described qualitatively.** A classic-negative film look recommended at about 70%; an instant-film look ("more depth, a little aged, cinematic"); a phone-camera look ("soft light, delicate colour contrast, Japanese light-and-clear", 70%); an autumn warm film (秋野); a cool blue summer (蓝调夏日). [beauty321](https://www.beauty321.com/post/67993), [pc-meitu](https://www.pc-meitu.com/archives/269).
- **User recipes with numbers** (filter plus sliders):
  - Hazy: soft-film light 60%, brightness −10, contrast −5, saturation −8, noise +6.
  - Retro summer film: brightness +20, contrast +22, sharpen +20, grain +55, warmth +21, saturation −50.
  - Soft glow: contrast −38, exposure +4, highlights −58, saturation −28, warmth +6, reds/magentas up, film soft-light +45.
  [beauty321](https://www.beauty321.com/post/67993)
- **Principles.** Natural strength is 45–70%, applied "light before colour"; skin should be protected; and current looks have converged on cool blue, warm yellowing and film grain. [pc-meitu](https://www.pc-meitu.com/archives/269), [Meitu academy](https://www.meituxiuxiu.com/academy/mastering-photo-filters-with-meitu-a-beginners-guide).

These are influencer and user sources, not Meitu documentation. We use them for direction, not as ground truth.

## Our looks

Every look is BridgeClip's own grade with its own name. We don't copy Meitu's filter names or use camera brands (Fuji, iPhone).

| Look | Family | Built from |
| --- | --- | --- |
| Street Negative | Film | Classic-negative description: teal shadows, amber highlights, olive greens, deep reds |
| Instant Fade | Film | Instant-film description: punchy mids, faded milky blacks, cream whites; vignette and grain |
| Retro Summer | Film | Retro summer recipe above (warmth, contrast, −50% saturation, grain, sharpen) |
| Soft Glow | Film | Soft glow recipe above (highlight pull, low contrast, warm, glow) |
| Autumn Field | Film | 秋野 description: warm film for autumn portraits |
| Airy Daylight | Japanese | Phone-camera / 日系轻透 description |
| Magazine | Japanese | 日杂: faded, desaturated, green-cyan shadows, paper whites |
| Cream | Soft | 奶油: milky ivory lift, peach skin |
| Hazy Afternoon | Mood | Hazy recipe above |
| Blue Summer | Mood | 蓝调夏日 description |
| Fresh | Mood | 清新/元气 |
| Tasty | Scene | 美食: warm, saturated reds/oranges/yellows |
| Vivid Scenery | Scene | 风景: deeper skies, vivid foliage |
| Noir | Mono | Red-filter black and white |
| Vermilion Ink | Colour | Traditional-colours family: muted ink/jade, vermilion kept |

Presets apply the grade at 70%, the natural strength the guides recommend (Noir at 100%). Sliders (grain, glow, vignette, clarity) come from each look's recipe. Skin protection is 80% for portrait looks, lower for food and scenery, and 0 for Noir.

## Engineering rules that keep them clean

- **Selective colour (HSL bands)** uses smooth cosine falloff, weighted by saturation so greys stay neutral.
- **Saturation boosts** are asymptotic (`1 − (1 − s)^m`). A linear boost clips bright colours into flat, posterised patches.
- **Gamma and negative contrast** use a finite slope at black. A pure power curve is near-vertical there and amplifies shadow noise in night photos.
- **Photos without people:** skin protection is off when face analysis finds no faces. Otherwise warm food, wood and sand would be "protected" from the grade.

`tests/photo-looks.test.cjs` enforces these rules:

- **Tonal order** is kept on a grey ramp.
- **Smoothness:** neighbouring LUT cells stay within a local gain of 3.3×, so there is no banding.
- **Skin stays skin:** light, medium and deep skin tones keep a skin hue and moderate saturation without protection.
- **Neutral noir:** Noir output is neutral grey.
- **Distinctness:** every look is distinct from the original and from every other look.
- **LUT accuracy:** the baked 32³ LUTs match the grade.

## Second set (more Looks and Spotlight presets)

More Looks for popular families: Peach (蜜桃), Matcha, Golden Hour, Pastel (马卡龙), Neon City (夜景), Sepia (复古棕), Sakura (樱花) and Winter Clear. Sepia, like Noir, turns skin protection off because it is monochrome.

Meitu also has a **Flash (闪光) filter category**. A creator tutorial describes its 理光 filter, used at about 90%, as giving a CCD-camera look where "the subject stands out and the background becomes clearer and airier" (通透). The same tutorial mentions a blue-toned flash filter (闪光蓝调) at about 70% ([Douyin tutorial](https://www.douyin.com/shipin/7328486580539377691), [beauty321](https://www.beauty321.com/post/67993)). The names 闪光冷白 and 闪光佳能 used in our first research draft could not be verified.

Six more Spotlight presets combine a relight with a grade (`spotlight-looks.ts`, `spotlight-presets.ts`):

| Preset | Built from |
| --- | --- |
| Airy Flash | The described 理光 behaviour: subject pops, background airy (low ambient retention lifts it), faint CCD cyan |
| Blue Flash | The blue-toned flash family |
| Party Flash | Direct on-camera flash at night: flat frontal light, dark room, punchy colour |
| Daylight Fill | Fill for backlit outdoor portraits, sky kept |
| Neon Night | Violet-and-pink city night (distinct from the teal/magenta Neon City look) |
| Disposable | Film camera with flash: warm, contrasty, greenish faded shadows, heavy grain |

**Street Flash is not Meitu's 理光.** Street Flash is a hard street-flash grade with crushed blacks, which leaves the background moody and dark. The published description of 理光 is the opposite treatment of the background (airy), so Airy Flash is the preset that follows it. Neither is, or can be, identical: Meitu publishes no colour data.
