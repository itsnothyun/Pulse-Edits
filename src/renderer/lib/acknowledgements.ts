import upstreamLicense from '../../../LICENSE?raw'
import geistLicense from '../assets/fonts/Geist-OFL.txt?raw'
import { TEXT_FONTS } from './text/fonts'

/**
 * Everything the Acknowledgements screen lists. Licence texts that live in the
 * repository are bundled (small ones eagerly, the per-font ones loaded on
 * demand); runtime components staged at build time (FFmpeg, Python, yt-dlp…)
 * point at their upstream and at the notices shipped in the app's resources.
 */

export interface Acknowledgement {
  id: string
  name: string
  /** One line: who made it and what it does here. */
  detail: string
  licence: string
  url: string
  /** Full licence text, now or on demand. */
  text?: string | (() => Promise<string>)
}

export interface AcknowledgementGroup {
  id: string
  title: string
  note?: string
  items: Acknowledgement[]
}

const textFontLicences = import.meta.glob<string>('../assets/fonts/text/licenses/*-LICENSE.txt', { query: '?raw', import: 'default' })
const engineLicences = import.meta.glob<string>(['../../../engine/assets/fonts/*-OFL.txt', '../../../engine/assets/models/*-LICENSE'], { query: '?raw', import: 'default' })

function lazy(map: Record<string, () => Promise<string>>, suffix: string): (() => Promise<string>) | undefined {
  const key = Object.keys(map).find((path) => path.endsWith(`/${suffix}`))
  return key ? map[key] : undefined
}

const https = (source: string): string => /^https?:\/\//.test(source) ? source : `https://${source}`
const licenceLabel = (id: string): string => id === 'OFL-1.1' ? 'SIL Open Font License 1.1' : id === 'Apache-2.0' ? 'Apache License 2.0' : id

const ENGINE_FONTS: { file: string; name: string; url: string }[] = [
  { file: 'Montserrat-OFL.txt', name: 'Montserrat', url: 'https://github.com/google/fonts/tree/main/ofl/montserrat' },
  { file: 'Anton-OFL.txt', name: 'Anton', url: 'https://github.com/google/fonts/tree/main/ofl/anton' },
  { file: 'ArchivoBlack-OFL.txt', name: 'Archivo Black', url: 'https://github.com/google/fonts/tree/main/ofl/archivoblack' },
  { file: 'InstrumentSerif-OFL.txt', name: 'Instrument Serif', url: 'https://github.com/google/fonts/tree/main/ofl/instrumentserif' },
  { file: 'Poppins-OFL.txt', name: 'Poppins', url: 'https://github.com/google/fonts/tree/main/ofl/poppins' },
  { file: 'PlusJakartaSans-OFL.txt', name: 'Plus Jakarta Sans', url: 'https://github.com/tokotype/PlusJakartaSans' }
]

export const ACKNOWLEDGEMENTS: AcknowledgementGroup[] = [
  {
    id: 'upstream',
    title: 'Built on',
    note: 'Pulse Edit started from this project. Its licence asks that the notice below ship with every copy.',
    items: [{
      id: 'bridgeclip',
      name: 'BridgeClip',
      detail: 'Open-source AI video clipping app and clipping engine, by BridgeMind',
      licence: 'MIT License',
      url: 'https://github.com/bridge-mind/bridgeclip',
      text: upstreamLicense.trim()
    }]
  },
  {
    id: 'runtimes',
    title: 'Media tools and runtimes',
    note: 'Bundled with the app (yt-dlp’s standalone build is downloaded on first use). Their licence files ship in the app’s resources.',
    items: [
      { id: 'ffmpeg', name: 'FFmpeg and ffprobe', detail: 'Decoding, encoding and analysing video and audio. LGPL build without GPL or non-free parts; corresponding source ships with the app', licence: 'GNU LGPL 2.1 or later', url: 'https://ffmpeg.org' },
      { id: 'libass', name: 'libass and its text libraries', detail: 'Caption rendering, with FreeType, HarfBuzz, FriBidi, GLib and others; each keeps its own licence', licence: 'ISC, with each library’s own terms', url: 'https://github.com/libass/libass' },
      { id: 'python', name: 'Python', detail: 'Runs the on-device clipping engine; packaged by python-build-standalone', licence: 'Python Software Foundation License', url: 'https://www.python.org' },
      { id: 'yt-dlp', name: 'yt-dlp', detail: 'Fetches video and audio from links you paste', licence: 'The Unlicense', url: 'https://github.com/yt-dlp/yt-dlp' },
      { id: 'yunet', name: 'YuNet face detector', detail: 'Finds faces for smart crops; from OpenCV Zoo', licence: 'MIT License', url: 'https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet', text: lazy(engineLicences, 'YuNet-LICENSE') },
      { id: 'electron', name: 'Electron, React and other packages', detail: 'The app framework and libraries; every package keeps its own licence', licence: 'Mostly MIT; see the bundled inventory', url: 'https://www.electronjs.org' }
    ]
  },
  {
    id: 'interface-fonts',
    title: 'Interface and caption fonts',
    items: [
      { id: 'geist', name: 'Geist', detail: 'Interface typeface, by Vercel', licence: 'SIL Open Font License 1.1', url: 'https://github.com/vercel/geist-font', text: geistLicense.trim() },
      ...ENGINE_FONTS.map((font) => ({
        id: `engine-${font.file}`, name: font.name, detail: 'Caption font used by the clipping engine', licence: 'SIL Open Font License 1.1', url: font.url, text: lazy(engineLicences, font.file)
      }))
    ]
  },
  {
    id: 'text-fonts',
    title: 'Stills text fonts',
    note: 'Latin subsets as Google Fonts distributes them, unchanged otherwise.',
    items: TEXT_FONTS.map((font) => ({
      id: `text-${font.id}`, name: font.name, detail: 'Text tool font in Stills', licence: licenceLabel(font.licence), url: https(font.source),
      text: lazy(textFontLicences, `${font.id}-LICENSE.txt`)
    }))
  }
]
