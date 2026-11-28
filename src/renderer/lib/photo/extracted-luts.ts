import extractedLutData from './luts/extracted-luts.json'
import type { Lut3DData } from './types'

interface ExtractedLutEntry {
  title: string
  size: number
  cols: number
  rows: number
  width: number
  height: number
  data: string
}

const LUT_TABLE = extractedLutData as Record<string, ExtractedLutEntry>

export const EXTRACTED_LUT_IDS = new Set(Object.keys(LUT_TABLE))

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_LOOKUP = new Int16Array(256).fill(-1)
for (let i = 0; i < BASE64_ALPHABET.length; i++) BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i

function decodeBase64(encoded: string): Uint8Array {
  let padding = 0
  for (let i = encoded.length - 1; i >= 0 && encoded[i] === '='; i--) padding++
  const out = new Uint8Array(Math.floor(encoded.length / 4) * 3 - padding)
  let outIndex = 0
  let acc = 0
  let bits = 0
  for (let i = 0; i < encoded.length; i++) {
    const value = BASE64_LOOKUP[encoded.charCodeAt(i)]
    if (value < 0) continue
    acc = (acc << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[outIndex++] = (acc >> bits) & 0xff
    }
  }
  return out
}

const cache = new Map<string, Lut3DData>()

/** Fetch a bundled LUT extracted from the Meitu install, already packed as a 2D-tiled GPU texture. */
export function getExtractedLut(id: string): Lut3DData | null {
  const cached = cache.get(id)
  if (cached) return cached
  const entry = LUT_TABLE[id]
  if (!entry) return null
  const lut: Lut3DData = {
    title: entry.title,
    size: entry.size,
    cols: entry.cols,
    rows: entry.rows,
    width: entry.width,
    height: entry.height,
    data: decodeBase64(entry.data)
  }
  cache.set(id, lut)
  return lut
}
