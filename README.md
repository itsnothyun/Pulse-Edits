<p align="center">
  <img src="docs/brand/header.png" width="640" alt="Pulse Edits: app icon and dot-matrix name" />
</p>

<h1 align="center">Pulse Edits</h1>

<p align="center"><strong>Turn long videos into captioned short-form clips and edit your photos, on your own computer, with your own AI keys.</strong></p>

<p align="center">
  <a href="LICENSE">MIT licence</a> ·
  Electron + React + Python ·
  macOS, Windows and Linux
</p>

Pulse Edits is a desktop studio for short-form content. Give it a long video and it finds the strongest moments, frames them for vertical or horizontal formats, and exports captioned clips you can refine in a timeline editor. A built-in photo studio, **Stills**, handles colour, relighting, smart crops and collages. Rendering, face analysis and photo processing all run locally; AI features use the accounts and keys you connect. In the app it appears as **Pulse Edit**.

## Screenshots

| Create clips | Stills photo studio |
| --- | --- |
| ![Create page: choose Automatic or Review & edit, then pick a video](docs/assets/screenshots/create.png) | ![Stills: a portrait open in the editor with Spotlight presets](docs/assets/screenshots/stills.png) |

![Chat assistant: ask in plain words to clip, organise, post or automate](docs/assets/screenshots/chat.png)

## Features

### Clip long videos

- Add a local video file, a public YouTube link or a finished public Twitch VOD.
- Choose a workflow. **Automatic** finds moments, frames them and exports captioned clips. **Review & edit** opens the candidates in an editor so you can refine them before export.
- Pick **Quality**, **Economy** or **Advanced** mode. Advanced lets you choose your own models.
- Use the optional editorial review, source research and visual context checks for each run.
- **Highlight intelligence** (opt-in) finds highlights from audio, motion and visual signals, not just the transcript. Set the content type and edit style, and cuts can land on the music beat. See [docs/HIGHLIGHT_INTELLIGENCE.md](docs/HIGHLIGHT_INTELLIGENCE.md).
- **Soundtrack from a link**: in Create → Clips → Highlight intelligence, choose **Paste link** (or paste a TikTok or YouTube link anywhere on the Create page). Pulse Edit shows the title, creator, length and thumbnail, then saves only the audio to `Soundtracks` in your library, lets you trim it on a beat-snapped waveform, and uses it as the clip's soundtrack: cuts land on its beats. Imported sounds stay in **Recent sounds**. **Use audio you have the rights to.** Pulse Edit never posts a sound anywhere on its own, and uses no cookies or browser logins. See [docs/soundtrack-links.md](docs/soundtrack-links.md).
- **Sounds panel**: under Background music, tabs **Trending · Saved · Recent**. Trending shows a sound chart by country (default Philippines) for 7, 30 or 120 days with previews, a bookmark to Saved and **Use** (runs the link import, trim and beat flow). TikTok has retired its free public Creative Center chart, so Trending shows the last saved chart until a keyed source is added under **Source**. Saved keeps your own names, tags and order. See [docs/trending-sounds.md](docs/trending-sounds.md).

### Edit clips

- Trim, split and extend cuts, with source and output previews kept in sync.
- Adjust the crop and choose a full-frame, split or fit layout. Inspect suggested camera changes and beat-change markers.
- Correct and position captions, or turn them off for selected sections. There are several animated caption styles.
- Export vertical **9:16** or horizontal **16:9** clips. Framing follows faces and allows for screen shares.
- Remove dead air and export at **1×–2×** speed. Voice pitch and caption timing are preserved.
- Edits save automatically.

### Stills photo studio

- Open a photo, or capture a full-resolution frame from a video with **Frame → Photo**.
- Local face, skin and subject analysis drives the edits and smart crops.
- **Auto-correct** runs before any look is applied. **Looks** are colour grades, and some are backed by bundled 3D LUT cubes.
- **Spotlight** offers flash and relight presets: Spotlight, Key Light, Clear Light, Pocket Flash, Street Flash and Night Fill, plus Airy Flash, Blue Flash, Party Flash, Daylight Fill, Neon Night and Disposable. They render on the GPU through a multi-pass WebGL2 engine with face-aware flash, skin smoothing and edge-aware night denoise.
- **AI relight** has two options. One uses cloud image models through your OpenRouter key. The other is an opt-in local relighting worker (IC-Light) that downloads its own Python environment and weights only after you agree. Both keep the original photo's detail and take only the new light.
- Copy an edit as a **recipe** and paste it onto other photos.
- **Collage** mode includes cinematic templates (for example Storyboard, Film Strip, Contact Sheet, Reel Cover and Panorama) and simple edge-to-edge grids. You can crop, zoom and rotate each frame.
- Export the original or smart crops at **9:16 Story**, **4:5 Post**, **1:1 Square** and **16:9 Wide**. Saved stills go to `Stills/<date>` in your output folder.

### Organise and publish

- In the Library you can bookmark runs, search clips, track what has been posted and manage exports.
- Draft titles, captions and tags for each platform, and review them before applying.
- Post or schedule clips to your connected social accounts and manage the queues. You can also post stills as single photos, carousels or Stories.
- Daily automations post new clips on a schedule while the app is open.

### Chat assistant

- Ask in plain words. The assistant uses the app's own tools to start clipping jobs, tidy the Library, export clips, build automations, post or schedule, and change settings.
- It runs on your signed-in Claude Code or Codex CLI, or on any OpenRouter model with your key. You choose the model for each message.
- Anything that publishes, deletes or spends credit shows an approval card first. The assistant has no shell or file access.

### Understand each run

- Jobs shows each processing stage, candidate progress and a saved breakdown of where the time went.
- Inspect transcripts, edit decisions and editorial reviews, including for failed runs.
- See model usage and provider-reported costs. Totals that are incomplete are labelled.

## Accounts and keys

| Service | Used for | Required |
| --- | --- | --- |
| [OpenRouter](https://openrouter.ai/keys) API key with credit | Transcription, clip planning, reviews, cloud AI relight, the OpenRouter assistant | Yes, for live clipping jobs |
| [Zernio](https://zernio.com) API key | Publishing and scheduling to social accounts | Optional |
| Claude Code or Codex CLI, signed in | Assistant on a Claude or ChatGPT subscription | Optional |

Keys are kept in the operating system's secure storage. Tests do not need any keys. See [docs/ai-and-privacy.md](docs/ai-and-privacy.md) for what data goes to each provider.

## Requirements

- **Node.js 22**
- **Python 3.12**
- **FFmpeg** built with the libass `ass` filter, for captions. On macOS, `brew install ffmpeg` is enough for development. Building the bundled FFmpeg for packaging also needs `brew install pkgconf libass`. Check it with `ffmpeg -hide_banner -filters | grep -E '[[:space:]]ass[[:space:]]'`.
- macOS only, for the native window-glass module: **Xcode 26+ command line tools**. Without the module, or on macOS before 26, the window falls back to Electron's vibrancy.

## Set up

```bash
git clone https://github.com/itsnothyun/Pulse-Edits.git
cd Pulse-Edits
python3.12 -m venv engine/.venv
engine/.venv/bin/pip install --require-hashes -r engine/requirements.lock
npm ci
npm run build:native   # macOS: builds native/pulse_glass.node (skipped elsewhere)
```

The app finds the in-repo engine and `engine/.venv` on its own. In development it uses FFmpeg from `engine-bin/` if that folder exists, and otherwise the one on your `PATH`. **Settings → System check** checks Python, yt-dlp, FFmpeg and the engine.

On Windows, create the venv with `python -m venv engine/.venv` and use `engine/.venv/Scripts/python.exe -m pip install --require-hashes -r engine/requirements.lock`.

## Run in development

```bash
npm run dev
```

This starts Electron with hot reload. After changing main-process or startup code, restart the app: a renderer refresh only reloads the UI.

## Test

```bash
npm run typecheck      # main process and renderer
npm run lint
npm test               # main, renderer, social posting, Python bridge and release checks
npm run build          # production build into out/
```

| Command | Checks |
| --- | --- |
| `npm run test:main` | Desktop security, pipeline, editor and assistant |
| `npm run test:renderer` | Renderer state, parsing and the Stills photo engine |
| `npm run test:zernio` | Social accounts, uploads and posting, against local mocks |
| `npm run test:bridge` | Python bridge workers (clip, editor, photo, relight) |
| `npm run test:release` | Release artifacts and updater metadata |
| `npm run test:e2e` | End-to-end UI flows in Electron |
| `engine/.venv/bin/python -m pytest -q engine/tests` | Clipping engine (install `pytest` in the venv first) |

## Build and package

```bash
bash scripts/prepare-resources.sh arm64   # or x64 on Intel: bundles Python, FFmpeg and yt-dlp
npm run build:native
npm run dist:mac                          # packages the current architecture into dist/
```

Signed and notarised builds need a Developer ID. If you build without one, the app is ad-hoc signed and needs the `cs.disable-library-validation` entitlement so the bundled Python libraries can load. [docs/RELEASING.md](docs/RELEASING.md) covers signing, notarisation, Windows and Linux packages, and how to verify a build. `npm run icons` regenerates the app icons from `resources/pulse-edits-icon.png`.

Windows and Linux packages use `npm run dist:win-x64` and `npm run dist:linux-x64` after preparing resources for that platform.

## Project structure

```
src/main/          Electron main process: settings, job pipeline, IPC, clip and photo editors,
                   AI and local relighting, Stills library, automations, assistant, social posting
src/preload/       Typed API exposed to the renderer
src/renderer/      React UI: Create, Library, Jobs, Stills, Chat, Accounts, Posts, Automations, Settings
  lib/photo/       Stills engine: WebGL2 passes, looks, LUTs, face analysis, light transfer, collages
src/shared/        Types and constants shared by main and renderer
bridge/            Python worker protocol (clip, editor, photo, relight runners) and network guard
engine/            Python clipping engine, assets, locked dependencies and tests
native/            macOS window-glass Node-API module (source; the .node binary is built locally)
scripts/           Resource preparation, release, icon and licence tooling
tests/             Node test suites and Electron end-to-end tests
docs/              User, editor, assistant, architecture and release guides
```

[DESIGN.md](DESIGN.md) describes the visual system. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers process boundaries and the bridge protocol.

## Contributing

Bug reports and focused pull requests are welcome.

1. Open an issue first for anything beyond a small bug fix (new features, changed defaults, design or architecture changes), so the scope can be agreed before you build it.
2. Fork the repository, branch from `main` and keep each pull request to one change.
3. Run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` before you open the pull request. For engine changes, also run the engine tests.
4. Describe the behaviour change and how you tested it. Add before/after screenshots for UI changes.

Keep provider keys out of code, logs, fixtures and issues, and use placeholders in examples. Please report security problems privately to the maintainer rather than in a public issue.

## Licence

The source is under the [MIT licence](LICENSE). The engine's own licence is in [engine/LICENSE](engine/LICENSE).

Third-party components and their licences are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [engine/THIRD_PARTY_NOTICES.md](engine/THIRD_PARTY_NOTICES.md). Packaged builds also include the renderer and Python licence files.

**Optional local relighting models.** The IC-Light code and architecture are Apache 2.0. The IC-Light weights (`iclight_sd15_fc`) and the Stable Diffusion v1.5 base model are under the **CreativeML OpenRAIL-M** licence. Its use-based restrictions are separate from this project's MIT licence. These weights are **not** in this repository or in packaged builds. They are downloaded into the app's user-data folder only after you choose to install local relighting, and from then on they are used under the model licence.

Use only footage and photos you have the rights to.
