import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlignCenter, AlignLeft, AlignRight, ArrowLeftRight, Check, Crop, FilePlus2, FlipHorizontal2, ImagePlus, Loader2, Maximize, Minimize, Plus, RotateCcw, RotateCw, Save, Send, Trash2, Undo2, X } from 'lucide-react'
import { getApi } from '../../lib/ipc'
import { cn, errorMessage, localFileUrl } from '../../lib/utils'
import { photoAnalysisSize } from '../../../shared/photo-analysis'
import { COLLAGE_CATEGORIES, COLLAGE_TEMPLATES, getCollageTemplate, isStoryOnly, templateForRatio, templatesForCount, type CollageFont, type CollageRatio, type CollageTemplate, type CollageText, type CollageTextStyle } from '../../lib/photo/collage/templates'
import { captionRects, clampTextLayer, heightUnitScale, mapTextLayer, scaleTextStyles } from '../../lib/photo/collage/ratio'
import { canvasSize, clampCellAdjust, fitZoom, MAX_CELL_ZOOM, MIN_CELL_ZOOM, panCellAdjust, toPixels, type CellAdjust } from '../../lib/photo/collage/layout'
import { cellAdjust, COLLAGE_FONT_CHOICES, collageFontCss, collagePage, ensureCollageFonts, renderCollage, renderCollageSlides, resolveText, type CollagePhoto } from '../../lib/photo/collage/render'
import { createTextLayer, duplicateTextLayer, layerFromPreset, measureTextLayer, pageGuides, reorderLayer, sanitizeTextLayer, type TextLayer, type TextPreset } from '../../lib/text/layers'
import { FontPicker } from '../text/FontPicker'
import { TextInspector } from '../text/TextInspector'
import { TextOverlay } from '../text/TextOverlay'
import { Button } from '../ui/Button'
import { Callout } from '../ui/Callout'
import { Field, TextArea, TextInput } from '../ui/Field'
import { Segmented } from '../ui/Segmented'
import { PhotoPostDialog } from './PhotoPostDialog'
import { FramePhotoPicker, STILLS_PHOTO_DRAG } from './FramePhotoPicker'
import { safeSpans } from '../../lib/photo/collage/safe-area'
import { createSessionSaver, loadStillsSession, storeSessionFile } from '../../lib/photo/stills-session'
import { PhotoSlider } from './PhotoSlider'
import './collage-composer.css'

/**
 * A photo in the composer: what the compositor draws, plus a small preview. `path`
 * (a file the app may read) or `blob` is what the session keeps a copy of.
 */
interface Slot extends CollagePhoto { id: string; name: string; thumb: string; path?: string; blob?: Blob }

/** Drag type for a frame's photo dragged onto another frame (swap). */
const SLOT_DRAG = 'application/x-collage-slot'

/** What the collage session saves (Stills sessions survive quitting). */
interface SavedCollage {
  v: 1
  templateId: string
  photos: ({ id: string; name: string; file: string; focus: { x: number; y: number } | null } | null)[]
  texts: Partial<Record<string, string>>
  textStyles: Record<string, CollageTextStyle>
  papers: Record<string, string>
  exportScale: '1' | '2'
  exportFormat: 'jpg' | 'png'
  layers: TextLayer[]
  adjusts: Record<string, CellAdjust>
  pickedCount: number | null
  link: { id: string; slotId: string } | null
  dismissed: string | null
  /** 4:5 post or 9:16 Story (absent in sessions saved before Stories: post). */
  ratio?: CollageRatio
}
const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

export interface CollageComposerProps {
  /** The photo open in Stills with its edits, as JPEG bytes; null when none is open. */
  getCurrentStill: () => Promise<{ bytes: Uint8Array; name: string } | null>
  /**
   * The photo open in Edit: `key` changes when another photo is opened, `id` names
   * the photo across restarts, `version` changes whenever its edits (or text) change.
   * Null when Edit has no photo.
   */
  editPhoto?: { key: object; id: string; version: number } | null
  /** False while Edit is showing; the composer stays mounted so the collage survives. */
  active?: boolean
  /**
   * Photos picked together in the library ("Make collage"), in selection order.
   * A new `id` replaces the collage's photos and picks a template for that many.
   */
  incoming?: { id: number; paths: { path: string; name: string }[] } | null
}

export const MAX_COLLAGE_PHOTOS = 12
const MAX_PHOTOS = MAX_COLLAGE_PHOTOS
const TEXT_LABELS: Record<string, string> = {
  title: 'Title', credit: 'Credit line', scene: 'Scene heading', caption: 'Caption',
  subtitle1: 'Line 1', subtitle2: 'Line 2', subtitle3: 'Line 3'
}
function textLabel(t: CollageText, index: number): string {
  return t.label ?? TEXT_LABELS[t.key] ?? `Label ${index + 1}`
}
/** Paper colours offered for templates on plain paper. */
const PAPERS: { color: string; name: string }[] = [
  { color: '#ffffff', name: 'White' }, { color: '#f4f2ee', name: 'Warm white' }, { color: '#efebe4', name: 'Oat' },
  { color: '#d8d0c2', name: 'Sand' }, { color: '#a8322d', name: 'Red' }, { color: '#1b1b1d', name: 'Ink' }
]
const INK_COLORS = ['#1c1c1c', '#ffffff', '#6b6b6b', '#a8322d', '#e39a3b']

/** What photo 0 is in a template: the background, the hero, or just the first frame. */
function firstSlotRole(t: CollageTemplate): 'Background' | 'Hero' | null {
  const cells = t.cells.filter((c) => c.photo === 0)
  if (cells.some((c) => c.layer === 'background')) return 'Background'
  if (t.category === 'hero') return 'Hero'
  const area = (p: number): number => t.cells.filter((c) => c.photo === p).reduce((s, c) => s + c.w * c.h, 0)
  const others = Array.from({ length: t.photos - 1 }, (_, i) => area(i + 1))
  return t.photos > 2 && others.every((a) => area(0) >= a * 1.8) ? 'Hero' : null
}

/** Load a photo file into a slot. */
async function slotFromPath(path: string, name: string): Promise<Slot> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
      c.getContext('2d')?.drawImage(img, 0, 0)
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read that photo.'))), 'image/png')
    }
    img.onerror = () => reject(new Error('Could not read that photo.'))
    img.src = localFileUrl(path)
  })
  const slot = await slotFromBlob(blob, name)
  // The session copies the file itself; the decoded copy is not kept.
  slot.blob = undefined
  slot.path = path
  return slot
}

/** Decode image bytes into something the compositor can draw, plus a slot thumbnail. */
async function slotFromBlob(blob: Blob, name: string): Promise<Slot> {
  const bitmap = await createImageBitmap(blob)
  const thumbCanvas = document.createElement('canvas')
  const s = 160 / Math.max(bitmap.width, bitmap.height)
  thumbCanvas.width = Math.max(1, Math.round(bitmap.width * s))
  thumbCanvas.height = Math.max(1, Math.round(bitmap.height * s))
  thumbCanvas.getContext('2d')?.drawImage(bitmap, 0, 0, thumbCanvas.width, thumbCanvas.height)
  return { id: crypto.randomUUID(), name, source: bitmap, width: bitmap.width, height: bitmap.height, thumb: thumbCanvas.toDataURL('image/jpeg', 0.8), blob }
}

/** Faces' centre from the local analysis, so cells crop around people. */
async function faceFocus(slot: Slot): Promise<{ x: number; y: number } | undefined> {
  const analyze = getApi()?.photoAnalysis?.analyze
  if (!analyze) return undefined
  const size = photoAnalysisSize(slot.width, slot.height)
  const canvas = document.createElement('canvas')
  canvas.width = size.width; canvas.height = size.height
  canvas.getContext('2d')?.drawImage(slot.source, 0, 0, size.width, size.height)
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9))
  if (!blob) return undefined
  const result = await analyze(new Uint8Array(await blob.arrayBuffer()))
  if (!result.ok || result.analysis.faces.length === 0) return undefined
  const faces = result.analysis.faces
  const biggest = faces.reduce((a, b) => (b.box[2] * b.box[3] > a.box[2] * a.box[3] ? b : a))
  const x = faces.reduce((sum, f) => sum + f.box[0] + f.box[2] / 2, 0) / faces.length
  return { x, y: biggest.box[1] + biggest.box[3] * 0.45 }
}

/**
 * Cinematic collages: pick a template, fill its photo slots, edit its text,
 * then save the slides to the Stills folder or post them to Instagram.
 */
export function CollageComposer({ getCurrentStill, editPhoto = null, active = true, incoming = null }: CollageComposerProps): React.JSX.Element {
  const [templateId, setTemplateId] = useState(COLLAGE_TEMPLATES[0].id)
  // 4:5 post or 9:16 Story: every template has both (Story versions in lib/photo/collage/story.ts).
  const [ratio, setRatio] = useState<CollageRatio>('post')
  const baseTemplate = getCollageTemplate(templateId) ?? COLLAGE_TEMPLATES[0]
  const template = templateForRatio(baseTemplate, ratio)
  const [photos, setPhotos] = useState<(Slot | null)[]>([])
  const [texts, setTexts] = useState<Partial<Record<string, string>>>({})
  // Caption styles, sizes in the post template's units (one set for both ratios; see shownStyles).
  const [textStyles, setTextStyles] = useState<Record<string, CollageTextStyle>>({})
  // Paper colour per template, for templates on plain paper.
  const [papers, setPapers] = useState<Record<string, string>>({})
  const [exportScale, setExportScale] = useState<'1' | '2'>('1')
  // How many photos came in together from the library: those templates are listed first.
  const [pickedCount, setPickedCount] = useState<number | null>(null)
  const [swapOver, setSwapOver] = useState<number | null>(null)
  const [paneTab, setPaneTab] = useState<'layouts' | 'style' | 'text'>('layouts')
  // Free text boxes (the text tool), on top of everything; kept across template changes.
  const [layers, setLayers] = useState<TextLayer[]>([])
  const [selectedText, setSelectedText] = useState<string | null>(null)
  const [editingText, setEditingText] = useState<string | null>(null)
  const [exportFormat, setExportFormat] = useState<'jpg' | 'png'>('jpg')
  const [busy, setBusy] = useState<null | 'adding' | 'saving' | 'posting'>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [postSet, setPostSet] = useState<{ paths: string[]; title: string; story: boolean } | null>(null)
  const [fontsReady, setFontsReady] = useState(false)
  const [dropping, setDropping] = useState(false)
  const previewRef = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const targetSlotRef = useRef<number | null>(null)
  const [stage, setStage] = useState<{ w: number; h: number } | null>(null)
  // The user's framing per cell, keyed by template, cell and photo so a new photo starts fresh.
  const [adjusts, setAdjusts] = useState<Record<string, CellAdjust>>({})
  const [selectedCell, setSelectedCell] = useState<number | null>(null)
  const dragRef = useRef<{ cell: number; x: number; y: number; pointer: number } | null>(null)
  // The small photo picker a frame opens (anchored where it was clicked, in stage pixels).
  const [picker, setPicker] = useState<{ cell: number; photo: number; anchor: { x: number; y: number } } | null>(null)
  const [pickerBusy, setPickerBusy] = useState<string | null>(null)
  // The filled frame whose actions (Replace / Crop / Swap / Remove) show; hover first, then the selected one.
  const [hoverCell, setHoverCell] = useState<number | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [confirmNew, setConfirmNew] = useState(false)
  // The saved session is put back before anything is saved or picked up from Edit.
  const [restored, setRestored] = useState(false)

  useEffect(() => { void ensureCollageFonts().then(() => setFontsReady(true)) }, [])
  const fontsVersion = fontsReady ? 1 : 0
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setStage({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const drawPhotos = useMemo(() => Array.from({ length: template.photos }, (_, i) => photos[i] ?? null), [photos, template.photos])
  const adjustKey = useCallback((cell: number): string | null => {
    const photo = drawPhotos[template.cells[cell]?.photo ?? -1]
    return photo ? `${template.id}:${cell}:${photo.id}` : null
  }, [drawPhotos, template])
  const cellAdjusts = useMemo(() => template.cells.map((_, i) => { const key = adjustKey(i); return key ? adjusts[key] : undefined }), [template, adjusts, adjustKey])
  /** Current framing of a cell (the user's, or the cover default) and its size in canvas pixels. */
  const framing = useCallback((cell: number) => {
    const c = template.cells[cell]
    const photo = c ? drawPhotos[c.photo] : null
    if (!c || !photo) return null
    const r = toPixels(c, template, 1)
    return { photo, r, adjust: cellAdjust(photo, c, template, cellAdjusts[cell]) }
  }, [template, drawPhotos, cellAdjusts])
  const updateCell = useCallback((cell: number, change: (a: CellAdjust, f: NonNullable<ReturnType<typeof framing>>) => CellAdjust | null) => {
    const f = framing(cell)
    const key = adjustKey(cell)
    if (!f || !key) return
    const next = change(f.adjust, f)
    setAdjusts((cur) => {
      const copy = { ...cur }
      if (next) copy[key] = clampCellAdjust(next, f.photo.width, f.photo.height, f.r.w, f.r.h)
      else delete copy[key]
      return copy
    })
  }, [framing, adjustKey])
  useEffect(() => { setSelectedCell(null); setPicker(null); setHoverCell(null) }, [templateId])

  const paper = template.paper ? papers[template.id] : undefined
  // A caption the user sized at 24 px on the post is 24 px on the Story too.
  const styleScale = heightUnitScale(baseTemplate, template)
  const shownStyles = useMemo(() => scaleTextStyles(textStyles, styleScale), [textStyles, styleScale])
  // Live preview, fitted to the stage, drawn at device resolution.
  const size = canvasSize(template)
  const fit = stage ? Math.min((stage.w - 32) / size.width, (stage.h - 32) / size.height) : 0
  useEffect(() => {
    const canvas = previewRef.current
    if (!canvas || fit <= 0) return
    const raf = requestAnimationFrame(() => {
      renderCollage({ template, photos: drawPhotos, texts, textStyles: shownStyles, background: paper, adjust: cellAdjusts, layers, hiddenLayerId: editingText, placeholderMarks: false, scale: fit * (window.devicePixelRatio || 1) }, canvas)
    })
    return () => cancelAnimationFrame(raf)
  }, [template, drawPhotos, texts, shownStyles, paper, cellAdjusts, fit, fontsReady, layers, editingText])

  // ─── Text tool ───
  const page = useMemo(() => collagePage(template), [template])
  const guides = useMemo(() => pageGuides(template.slides), [template.slides])
  // Clear of the 34 px Instagram's profile grid crops from each side of a 4:5 slide.
  const spans = useMemo(() => safeSpans(template), [template])
  const changeText = useCallback((id: string, patch: Partial<TextLayer>, commit = true) => {
    setLayers((cur) => cur.map((l) => (l.id === id ? (commit ? sanitizeTextLayer({ ...l, ...patch }) : { ...l, ...patch }) : l)))
  }, [])
  const addText = (preset: TextPreset | null): void => {
    const ink = template.paper ? (paper ?? template.background) : '#000000'
    const light = /^#[0-9a-f]{6}$/i.test(ink) && parseInt(ink.slice(1, 3), 16) + parseInt(ink.slice(3, 5), 16) + parseInt(ink.slice(5, 7), 16) > 384
    // On a carousel, new boxes land on the first slide's centre.
    const at = { x: 0.5 / template.slides, y: 0.5 }
    const layer = preset ? layerFromPreset(preset, { w: page.w / template.slides, h: page.h }, at) : createTextLayer({ w: page.w / template.slides, h: page.h }, { ...at, color: light ? '#111111' : '#ffffff', size: 0.05 })
    // Widths are relative to one slide: convert to the whole canvas.
    layer.w /= template.slides
    setLayers((cur) => [...cur, layer])
    setSelectedText(layer.id)
    setSelectedCell(null)
    setPaneTab('text')
    if (!preset) setEditingText(layer.id)
  }
  const deleteText = (id: string): void => {
    setLayers((cur) => cur.filter((l) => l.id !== id))
    setSelectedText((cur) => (cur === id ? null : cur))
    setEditingText((cur) => (cur === id ? null : cur))
  }
  const duplicateText = (id: string): void => {
    const layer = layers.find((l) => l.id === id)
    if (!layer) return
    const copy = duplicateTextLayer(layer)
    setLayers((cur) => { const i = cur.findIndex((l) => l.id === id); const next = [...cur]; next.splice(i + 1, 0, copy); return next })
    setSelectedText(copy.id)
  }
  const endEditing = (id: string | null): void => {
    setEditingText(id)
    // A box left empty after typing goes away.
    if (id === null) setLayers((cur) => cur.filter((l) => l.text.trim() !== ''))
  }

  // Gallery thumbnails with the user's own photos (placeholders until there are some).
  useEffect(() => {
    const timer = setTimeout(() => {
      const next: Record<string, string> = {}
      for (const base of COLLAGE_TEMPLATES) {
        const t = templateForRatio(base, ratio)
        const ph = Array.from({ length: t.photos }, (_, i) => photos[i] ?? null)
        const styles = scaleTextStyles(textStyles, heightUnitScale(base, t))
        next[t.id] = renderCollage({ template: t, photos: ph, texts, textStyles: styles, background: t.paper ? papers[t.id] : undefined, scale: Math.min(220 / canvasSize(t).width, 280 / canvasSize(t).height) }).toDataURL('image/jpeg', 0.8)
      }
      setThumbs(next)
    }, 120)
    return () => clearTimeout(timer)
  }, [photos, texts, textStyles, papers, fontsReady, ratio])

  /**
   * Switch between the 4:5 post and the 9:16 Story. Photos, crops, captions and paper stay
   * in their slots; free text boxes keep their place on the page and their size, pulled
   * inside the new shape's safe area.
   */
  const switchRatio = (next: CollageRatio): void => {
    if (next === ratio) return
    const from = templateForRatio(baseTemplate, ratio), to = templateForRatio(baseTemplate, next)
    const avoid = captionRects(to, texts, scaleTextStyles(textStyles, heightUnitScale(baseTemplate, to)))
    setLayers((cur) => cur.map((l) => mapTextLayer(l, from, to, measureTextLayer, { avoid })))
    setRatio(next)
  }

  /**
   * Choose a template. On a Story, free text boxes are fitted again to the new layout:
   * inside the band and off its titles and captions.
   */
  const chooseTemplate = (id: string): void => {
    if (id === templateId) return
    setTemplateId(id)
    if (ratio !== 'story') return
    const base = getCollageTemplate(id)
    if (!base) return
    const to = templateForRatio(base, 'story')
    const avoid = captionRects(to, texts, scaleTextStyles(textStyles, heightUnitScale(base, to)))
    setLayers((cur) => cur.map((l) => clampTextLayer(l, to, measureTextLayer, { avoid })))
  }

  const placeSlots = useCallback(async (incoming: Slot[], at: number | null) => {
    // Faces first, so the crop is right the first time it's drawn.
    await Promise.all(incoming.map(async (slot) => { slot.focus = await faceFocus(slot).catch(() => undefined) }))
    setPhotos((current) => {
      const next = [...current]
      let index = at ?? next.findIndex((p, i) => !p && i < template.photos)
      for (const slot of incoming) {
        if (index < 0 || index >= MAX_PHOTOS) index = next.length < MAX_PHOTOS ? next.length : -1
        if (index < 0) break
        next[index] = slot
        index = next.findIndex((p, i) => !p && i < Math.max(template.photos, index + 1))
      }
      return next
    })
  }, [template.photos])

  const addFiles = async (files: File[], at: number | null): Promise<void> => {
    const images = files.filter((f) => f.type.startsWith('image/'))
    if (images.length === 0) return
    setBusy('adding'); setError(null)
    try { await placeSlots(await Promise.all(images.slice(0, MAX_PHOTOS).map((f) => slotFromBlob(f, f.name))), at) }
    catch (e) { setError(errorMessage(e, 'Could not open that photo.')) }
    finally { setBusy(null) }
  }

  const openPhoto = async (at: number | null): Promise<void> => {
    const api = getApi()
    const path = api?.photo?.selectImage ? await api.photo.selectImage() : null
    if (!path) { targetSlotRef.current = at; fileInputRef.current?.click(); return }
    setBusy('adding'); setError(null)
    try {
      await placeSlots([await slotFromPath(path, path.split(/[\\/]/).pop() ?? 'Photo')], at)
    } catch (e) { setError(errorMessage(e, 'Could not open that photo.')) }
    finally { setBusy(null) }
  }

  // The slot that mirrors the photo open in Edit. Removing that slot's photo
  // (or replacing it) ends the link; the same Edit photo is then not re-added
  // automatically, only with "Use photo from Edit".
  // After a restart `key` is null until the same photo (by `id`) is open in Edit again.
  const linkRef = useRef<{ key: object | null; id: string; slotId: string; version: number } | null>(null)
  const dismissedRef = useRef<{ key: object | null; id: string } | null>(null)
  const syncingRef = useRef(false)
  const sameEditPhoto = (ref: { key: object | null; id: string } | null, edit: { key: object; id: string }): boolean =>
    Boolean(ref) && (ref!.key === edit.key || (ref!.key === null && ref!.id === edit.id))
  useEffect(() => {
    const link = linkRef.current
    if (link && !photos.some((p) => p?.id === link.slotId)) {
      dismissedRef.current = { key: link.key, id: link.id }
      linkRef.current = null
    }
  }, [photos])

  /**
   * Put the Edit photo, with its current edits and text, in the collage (in photo `at`
   * when given), or refresh the frame already showing it.
   */
  const syncFromEdit = useCallback(async (manual: boolean, at?: number): Promise<void> => {
    if (syncingRef.current) return
    if (!editPhoto) {
      if (manual) setError('Open a photo in Edit first, or open one here.')
      return
    }
    const { key, id, version } = editPhoto
    const link = linkRef.current
    const linked = link && sameEditPhoto(link, editPhoto) && photos.some((p) => p?.id === link.slotId) && at === undefined ? link : null
    if (linked) linked.key = key
    if (linked && linked.version === version) return
    const empty = drawPhotos.findIndex((p) => !p)
    if (!linked && !manual && (sameEditPhoto(dismissedRef.current, editPhoto) || empty < 0)) return
    syncingRef.current = true
    setBusy('adding'); setError(null)
    try {
      const still = await getCurrentStill()
      if (!still) { if (manual) setError('Open a photo in Edit first, or open one here.'); return }
      const slot = await slotFromBlob(new Blob([still.bytes as BlobPart], { type: 'image/jpeg' }), still.name)
      if (linked) {
        // Same slot id: the cell keeps its own crop, zoom and rotation.
        const previous = photos.find((p) => p?.id === linked.slotId)
        slot.id = linked.slotId
        slot.focus = previous?.focus
        setPhotos((cur) => cur.map((p) => (p?.id === linked.slotId ? slot : p)))
        linkRef.current = { key, id, slotId: slot.id, version }
      } else {
        dismissedRef.current = null
        await placeSlots([slot], at ?? (manual ? null : empty))
        linkRef.current = { key, id, slotId: slot.id, version }
      }
    } catch (e) { setError(errorMessage(e, 'Could not use the photo from Edit.')) }
    finally { syncingRef.current = false; setBusy(null) }
  }, [editPhoto, photos, drawPhotos, getCurrentStill, placeSlots])

  // Opening Collage while a photo is being edited brings it in (or brings its new edits).
  const syncRef = useRef(syncFromEdit)
  syncRef.current = syncFromEdit
  useEffect(() => {
    if (active && restored && editPhoto) void syncRef.current(false)
  }, [active, restored, editPhoto?.key, editPhoto?.version])

  // Photos picked together in the library: they replace the collage's photos in
  // selection order (photo 0 is the background or hero), and the best template
  // for that many is chosen.
  const incomingSeen = useRef<number | null>(null)
  useEffect(() => {
    if (!incoming || incoming.id === incomingSeen.current) return
    incomingSeen.current = incoming.id
    // The user chose these photos; don't slip the Edit photo in beside them.
    if (editPhoto) dismissedRef.current = { key: editPhoto.key, id: editPhoto.id }
    linkRef.current = null
    const picked = incoming.paths.slice(0, MAX_PHOTOS)
    setPickedCount(picked.length)
    const best = templatesForCount(picked.length)[0]
    if (best) setTemplateId(best.id)
    setBusy('adding'); setError(null); setNotice(null)
    void (async () => {
      try {
        const slots = await Promise.all(picked.map((p) => slotFromPath(p.path, p.name)))
        await Promise.all(slots.map(async (slot) => { slot.focus = await faceFocus(slot).catch(() => undefined) }))
        setPhotos(slots)
        if (incoming.paths.length > MAX_PHOTOS) setNotice(`Using the first ${MAX_PHOTOS} of ${incoming.paths.length} photos.`)
      } catch (e) { setError(errorMessage(e, 'Could not open those photos.')) }
      finally { setBusy(null) }
    })()
  }, [incoming, editPhoto])

  /** A recent photo (picked or dropped) into photo `at`; HEIC/TIFF come back as JPEG copies. */
  const addRecent = async (path: string, name: string, at: number | null): Promise<void> => {
    setPickerBusy(path); setBusy('adding'); setError(null)
    try {
      const readable = await getApi().media.openPhoto(path)
      await placeSlots([await slotFromPath(readable, name)], at)
      setPicker(null)
    } catch (e) { setError(errorMessage(e, 'Could not open that photo.')) }
    finally { setPickerBusy(null); setBusy(null) }
  }
  const removePhoto = (photo: number): void => {
    setPhotos((cur) => cur.map((p, k) => (k === photo ? null : p)))
    setSelectedCell(null)
    setHoverCell(null)
  }
  const openPicker = (cell: number, e: React.MouseEvent): void => {
    const c = template.cells[cell]
    const stageBox = stageRef.current?.getBoundingClientRect()
    if (!c || !stageBox) return
    const own = (e.currentTarget as HTMLElement).getBoundingClientRect()
    // Keyboard clicks have no pointer position: open at the frame's centre.
    const x = e.detail > 0 ? e.clientX : own.left + own.width / 2
    const y = e.detail > 0 ? e.clientY : own.top + own.height / 2
    setSelectedText(null)
    setPicker({ cell, photo: c.photo, anchor: { x: x - stageBox.left, y: y - stageBox.top } })
  }
  const showActions = (cell: number): void => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    setHoverCell(cell)
  }
  const hideActionsSoon = (cell: number): void => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => setHoverCell((cur) => (cur === cell ? null : cur)), 160)
  }
  useEffect(() => () => { if (hoverTimer.current) clearTimeout(hoverTimer.current) }, [])
  /** Drop onto a frame: another frame's photo swaps, a recent photo or a file fills it. */
  const frameDrop = (cell: number, photo: number): Pick<React.HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'> => ({
    onDragOver: (e) => {
      const types = e.dataTransfer.types
      if (!types.includes(SLOT_DRAG) && !types.includes(STILLS_PHOTO_DRAG) && !types.includes('Files')) return
      e.preventDefault(); e.stopPropagation()
      e.dataTransfer.dropEffect = types.includes(SLOT_DRAG) ? 'move' : 'copy'
      setSwapOver(cell); setDropping(false)
    },
    onDragLeave: () => setSwapOver((cur) => (cur === cell ? null : cur)),
    onDrop: (e) => {
      e.preventDefault(); e.stopPropagation(); setSwapOver(null); setDropping(false)
      const from = e.dataTransfer.getData(SLOT_DRAG)
      if (from !== '') { swapSlots(Number(from), photo); return }
      const recent = e.dataTransfer.getData(STILLS_PHOTO_DRAG)
      if (recent) {
        try { const { path, name } = JSON.parse(recent) as { path: string; name: string }; void addRecent(path, name, photo) } catch { /* Not ours. */ }
        return
      }
      void addFiles([...e.dataTransfer.files], photo)
    }
  })

  /** Start over: no photos, captions, text or framing; the template stays. */
  const newCollage = (): void => {
    setPhotos([]); setTexts({}); setTextStyles({}); setPapers({}); setAdjusts({}); setLayers([])
    setSelectedText(null); setEditingText(null); setSelectedCell(null); setPicker(null); setPickedCount(null)
    setNotice(null); setError(null); setConfirmNew(false)
    linkRef.current = null
    // A blank collage stays blank: the Edit photo comes in again only when asked.
    if (editPhoto) dismissedRef.current = { key: editPhoto.key, id: editPhoto.id }
  }

  // ─── Session: put back the last collage on launch, save every change ───
  const fileIdsRef = useRef(new WeakMap<Slot, string>())
  const saveSession = useMemo(() => createSessionSaver('collage'), [])
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const saved = await loadStillsSession()
        const st = saved?.collage
        if (cancelled || !saved || !isRecord(st) || st.v !== 1) return
        if (typeof st.templateId === 'string' && getCollageTemplate(st.templateId)) setTemplateId(st.templateId)
        if (st.ratio === 'post' || st.ratio === 'story') setRatio(st.ratio)
        if (isRecord(st.texts)) setTexts(st.texts as SavedCollage['texts'])
        if (isRecord(st.textStyles)) setTextStyles(st.textStyles as SavedCollage['textStyles'])
        if (isRecord(st.papers)) setPapers(st.papers as SavedCollage['papers'])
        if (isRecord(st.adjusts)) setAdjusts(st.adjusts as SavedCollage['adjusts'])
        if (st.exportScale === '1' || st.exportScale === '2') setExportScale(st.exportScale)
        if (st.exportFormat === 'jpg' || st.exportFormat === 'png') setExportFormat(st.exportFormat)
        if (typeof st.pickedCount === 'number') setPickedCount(st.pickedCount)
        if (Array.isArray(st.layers)) setLayers((st.layers as TextLayer[]).map((l) => sanitizeTextLayer(l)))
        const list = Array.isArray(st.photos) ? (st.photos as SavedCollage['photos']).slice(0, MAX_PHOTOS) : []
        const slots = await Promise.all(list.map(async (p) => {
          const path = p ? saved.files[p.file] : undefined
          if (!p || !path) return null
          try {
            const slot = await slotFromPath(path, p.name)
            slot.id = p.id
            slot.focus = p.focus ?? undefined
            fileIdsRef.current.set(slot, p.file)
            return slot
          } catch { return null }
        }))
        if (cancelled) return
        setPhotos(slots)
        const link = st.link as SavedCollage['link']
        if (link && typeof link.id === 'string' && slots.some((s) => s?.id === link.slotId)) linkRef.current = { key: null, id: link.id, slotId: link.slotId, version: -1 }
        if (typeof st.dismissed === 'string') dismissedRef.current = { key: null, id: st.dismissed }
      } finally {
        if (!cancelled) setRestored(true)
      }
    })()
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    if (!restored) return
    saveSession(async () => {
      const files: string[] = []
      const saved = await Promise.all(photos.slice(0, MAX_PHOTOS).map(async (slot) => {
        if (!slot) return null
        let file = fileIdsRef.current.get(slot)
        if (!file) {
          const stored = slot.path ? await storeSessionFile({ path: slot.path })
            : slot.blob ? await storeSessionFile({ bytes: new Uint8Array(await slot.blob.arrayBuffer()) }) : null
          if (!stored) return null
          file = stored.id
          fileIdsRef.current.set(slot, file)
        }
        files.push(file)
        return { id: slot.id, name: slot.name, file, focus: slot.focus ?? null }
      }))
      const link = linkRef.current
      const state: SavedCollage = {
        v: 1, templateId, ratio, photos: saved, texts, textStyles, papers, exportScale, exportFormat, layers, adjusts, pickedCount,
        link: link ? { id: link.id, slotId: link.slotId } : null,
        dismissed: dismissedRef.current?.id ?? null
      }
      return { state, files }
    })
  }, [restored, saveSession, templateId, ratio, photos, texts, textStyles, papers, exportScale, exportFormat, layers, adjusts, pickedCount])

  /** Swap the photos in two slots; each frame keeps its own framing for the photo it now shows. */
  const swapSlots = (a: number, b: number): void => {
    if (a === b) return
    setPhotos((cur) => {
      const next = [...cur]
      while (next.length <= Math.max(a, b)) next.push(null)
      ;[next[a], next[b]] = [next[b], next[a]]
      return next
    })
  }

  const filled = drawPhotos.filter(Boolean).length
  const ready = filled === template.photos

  const saveSlides = async (format: 'jpg' | 'png' = 'jpg'): Promise<string[]> => {
    const blobs = await renderCollageSlides({ template, photos: drawPhotos, texts, textStyles: shownStyles, background: paper, adjust: cellAdjusts, layers, scale: Number(exportScale) }, { type: format === 'png' ? 'image/png' : 'image/jpeg', quality: 0.92 })
    const images = await Promise.all(blobs.map(async (b) => new Uint8Array(await b.arrayBuffer())))
    const saved = await getApi().photoAnalysis.saveStills({ name: template.name, images })
    return saved.paths
  }
  const save = async (): Promise<void> => {
    setBusy('saving'); setError(null); setNotice(null)
    try {
      const paths = await saveSlides(exportFormat)
      setNotice(paths.length > 1 ? `Saved ${paths.length} ${template.format === 'story' ? 'stories' : 'slides'} to Stills` : 'Saved to Stills')
    } catch (e) { setError(errorMessage(e, 'Could not save the collage.')) }
    finally { setBusy(null) }
  }
  const post = async (): Promise<void> => {
    setBusy('posting'); setError(null); setNotice(null)
    try { setPostSet({ paths: await saveSlides(), title: template.name, story: template.format === 'story' }) }
    catch (e) { setError(errorMessage(e, 'Could not prepare the collage for posting.')) }
    finally { setBusy(null) }
  }

  // Full-bleed background frames sit under the others, so their handles go first (underneath).
  const handleOrder = useMemo(() => template.cells.map((c, i) => ({ c, i })).sort((a, b) => Number(b.c.layer === 'background') - Number(a.c.layer === 'background')), [template])
  const role = firstSlotRole(template)
  /** A frame's box over the preview, in % of the whole canvas, turned with its print. */
  const cellStyle = (c: CollageTemplate['cells'][number]): React.CSSProperties => ({
    left: `${(c.x / template.slides) * 100}%`, top: `${c.y * 100}%`, width: `${(c.w / template.slides) * 100}%`, height: `${c.h * 100}%`,
    ...(c.angle ? { transform: `rotate(${c.angle}deg)` } : null)
  })
  // The filled frame whose actions show: the hovered one, else the selected one; none while the picker is open.
  const hovered = hoverCell !== null && drawPhotos[template.cells[hoverCell]?.photo ?? -1] ? hoverCell : null
  const barCell = picker ? null : hovered ?? selectedCell
  const gallery = useMemo(() => {
    const groups: { label: string; templates: CollageTemplate[] }[] = []
    if (pickedCount !== null) {
      const fits = templatesForCount(pickedCount).filter((t) => t.photos === pickedCount)
      if (fits.length > 0) groups.push({ label: `Fits your ${pickedCount} photo${pickedCount === 1 ? '' : 's'}`, templates: fits })
    }
    for (const c of COLLAGE_CATEGORIES) {
      const list = COLLAGE_TEMPLATES.filter((t) => t.category === c.id)
      if (list.length > 0) groups.push({ label: c.label, templates: pickedCount === null ? list : templatesForCount(pickedCount, list) })
    }
    return groups
  }, [pickedCount])
  const hasStyle = Boolean(template.paper) || template.texts.length > 0
  const exportSize = canvasSize(template, Number(exportScale))

  const first = drawPhotos[0]
  const panoramaTooTall = template.id === 'panorama' && first && first.width / first.height < 1.5

  return (
    <div
      className="collage-composer"
      style={active ? undefined : { display: 'none' }}
      aria-hidden={active ? undefined : true}
      onDragOver={(e) => { e.preventDefault(); if (!e.dataTransfer.types.includes('application/x-collage-slot')) setDropping(true) }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDropping(false) }}
      onDrop={(e) => { e.preventDefault(); setDropping(false); void addFiles([...e.dataTransfer.files], null) }}
    >
      <input
        ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden"
        onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void addFiles(files, targetSlotRef.current) }}
      />

      <div className="collage-main">
        <div ref={stageRef} className={cn('collage-stage glass-well', dropping && 'dragging')}>
          <div className="collage-preview" style={{ width: size.width * fit, height: size.height * fit }}>
            <canvas ref={previewRef} aria-label={`${template.name} collage preview`} style={{ width: '100%', height: '100%' }} />
            {handleOrder.map(({ c, i }) => {
              if (drawPhotos[c.photo]) return (
                <button
                  key={i}
                  type="button"
                  className={cn('collage-cell-handle', selectedCell === i && 'selected', swapOver === i && 'swap-target', barCell === i && 'active')}
                  style={cellStyle(c)}
                  {...frameDrop(i, c.photo)}
                  onPointerEnter={() => showActions(i)}
                  onPointerLeave={() => hideActionsSoon(i)}
                  aria-label={`Frame ${i + 1}: drag to move, scroll to zoom`}
                  data-photo-index={c.photo}
                  data-photo-name={drawPhotos[c.photo]?.name}
                  aria-pressed={selectedCell === i}
                  onFocus={() => setSelectedCell(i)}
                  onPointerDown={(e) => {
                    setSelectedCell(i)
                    setSelectedText(null)
                    e.currentTarget.setPointerCapture(e.pointerId)
                    dragRef.current = { cell: i, x: e.clientX, y: e.clientY, pointer: e.pointerId }
                  }}
                  onPointerMove={(e) => {
                    const d = dragRef.current
                    if (!d || d.pointer !== e.pointerId || fit <= 0) return
                    let dx = (e.clientX - d.x) / fit, dy = (e.clientY - d.y) / fit
                    d.x = e.clientX; d.y = e.clientY
                    if (c.angle) {
                      // The photo turns with its print: move it along the print's own axes.
                      const t = (-c.angle * Math.PI) / 180
                      ;[dx, dy] = [dx * Math.cos(t) - dy * Math.sin(t), dx * Math.sin(t) + dy * Math.cos(t)]
                    }
                    updateCell(i, (a, f) => panCellAdjust(a, dx, dy, f.photo.width, f.photo.height, f.r.w, f.r.h))
                  }}
                  onPointerUp={() => { dragRef.current = null }}
                  onPointerCancel={() => { dragRef.current = null }}
                  onDoubleClick={() => updateCell(i, () => null)}
                  onWheel={(e) => {
                    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025))
                    updateCell(i, (a) => ({ ...a, zoom: a.zoom * factor }))
                  }}
                  onKeyDown={(e) => {
                    const step = 24 / Math.max(fit, 0.01) * (e.shiftKey ? 4 : 1)
                    const pan = (dx: number, dy: number): void => updateCell(i, (a, f) => panCellAdjust(a, dx, dy, f.photo.width, f.photo.height, f.r.w, f.r.h))
                    const keys: Record<string, () => void> = {
                      ArrowLeft: () => pan(-step, 0), ArrowRight: () => pan(step, 0), ArrowUp: () => pan(0, -step), ArrowDown: () => pan(0, step),
                      '+': () => updateCell(i, (a) => ({ ...a, zoom: a.zoom * 1.1 })), '=': () => updateCell(i, (a) => ({ ...a, zoom: a.zoom * 1.1 })),
                      '-': () => updateCell(i, (a) => ({ ...a, zoom: a.zoom / 1.1 })), '0': () => updateCell(i, () => null)
                    }
                    const run = keys[e.key]
                    if (run) { e.preventDefault(); run() }
                  }}
                />
              )
              const background = c.layer === 'background'
              const tag = background ? 'Background' : c.photo === 0 && role === 'Hero' ? 'Hero' : null
              const first = template.cells.findIndex((x) => x.photo === c.photo) === i
              return (
                <button
                  key={i}
                  type="button"
                  className={cn('collage-cell-empty', background && 'background', swapOver === i && 'swap-target', picker?.cell === i && 'open')}
                  style={cellStyle(c)}
                  aria-label={first ? `Add photo ${c.photo + 1}` : `Add photo ${c.photo + 1} (frame ${i + 1})`}
                  aria-haspopup="dialog"
                  title={background ? 'Add a background photo, or drop one here' : 'Add a photo, or drop one here'}
                  onClick={(e) => openPicker(i, e)}
                  {...frameDrop(i, c.photo)}
                >
                  <span className="collage-cell-plus" aria-hidden><Plus /></span>
                  {tag && <span className="collage-cell-tag" aria-hidden>{tag}</span>}
                </button>
              )
            })}
            <TextOverlay
              layers={layers}
              page={page}
              selectedId={selectedText}
              editingId={editingText}
              guides={guides}
              safeSpans={spans}
              safeBand={template.safeBand}
              fontsVersion={fontsVersion}
              onSelect={(id) => { setSelectedText(id); if (id) { setSelectedCell(null); setPaneTab('text') } }}
              onEdit={endEditing}
              onChange={changeText}
              onDelete={deleteText}
              onDuplicate={duplicateText}
            />
            {barCell !== null && (() => {
              const c = template.cells[barCell]
              if (!c || !drawPhotos[c.photo]) return null
              const n = c.photo + 1
              return (
                <div
                  className="collage-frame-actions glass-thick"
                  role="toolbar"
                  aria-label={`Photo ${n}`}
                  style={{ left: `${((c.x + c.w) / template.slides) * 100}%`, top: `${c.y * 100}%` }}
                  onPointerEnter={() => showActions(barCell)}
                  onPointerLeave={() => hideActionsSoon(barCell)}
                >
                  <button type="button" aria-label={`Replace photo ${n}`} title="Replace" aria-haspopup="dialog" onClick={(e) => openPicker(barCell, e)}><ImagePlus /></button>
                  <button type="button" aria-label={`Crop photo ${n}`} title="Crop and zoom" aria-pressed={selectedCell === barCell} onClick={() => { setSelectedCell(barCell); setSelectedText(null) }}><Crop /></button>
                  <span
                    className="collage-frame-grip"
                    draggable
                    role="img"
                    aria-label={`Drag photo ${n} onto another frame to swap`}
                    title="Drag onto another frame to swap"
                    onDragStart={(e) => { e.dataTransfer.setData(SLOT_DRAG, String(c.photo)); e.dataTransfer.effectAllowed = 'move' }}
                    onDragEnd={() => setSwapOver(null)}
                  ><ArrowLeftRight /></span>
                  <button type="button" aria-label={`Remove photo ${n}`} title="Remove" onClick={() => removePhoto(c.photo)}><Trash2 /></button>
                </div>
              )
            })()}
            {spans.flat().map((g, k) => <span key={`safe${k}`} aria-hidden className="collage-safe-guide" style={{ left: `${g * 100}%` }} />)}
            {template.safeBand && (
              <>
                {/* Where Instagram draws the profile row and progress bar, and the reply bar. */}
                <span aria-hidden className="collage-safe-zone top" data-testid="story-safe-zone" style={{ height: `${template.safeBand[0] * 100}%` }} />
                <span aria-hidden className="collage-safe-zone bottom" style={{ height: `${(1 - template.safeBand[1]) * 100}%` }} />
              </>
            )}
            {Array.from({ length: template.slides - 1 }, (_, k) => (
              <span key={k} aria-hidden className="collage-slide-edge" style={{ left: `${((k + 1) / template.slides) * 100}%` }} />
            ))}
          </div>
          {busy === 'adding' && <span className="collage-stage-busy glass-thick" role="status"><Loader2 className="h-3.5 w-3.5 animate-spin" />Adding photo…</span>}
          {picker && stage && (
            <FramePhotoPicker
              title={template.cells[picker.cell]?.layer === 'background' ? 'Background' : `Photo ${picker.photo + 1}`}
              anchor={picker.anchor}
              bounds={stage}
              canUseEdit={Boolean(editPhoto)}
              busyPath={pickerBusy}
              onPickRecent={(item) => void addRecent(item.path, item.name, picker.photo)}
              onBrowse={() => { const at = picker.photo; setPicker(null); void openPhoto(at) }}
              onUseEdit={() => { const at = picker.photo; setPicker(null); void syncFromEdit(true, at) }}
              onClose={() => setPicker(null)}
            />
          )}
        </div>
      </div>

      <aside
 className="collage-pane glass" aria-label="Collage templates and text">
        <div className="collage-pane-body">
          {selectedCell !== null && framing(selectedCell) && (() => {
            const f = framing(selectedCell)!
            const a = f.adjust
            const fitAt = fitZoom(f.photo.width, f.photo.height, f.r.w, f.r.h, a.rotate)
            const fine = ((a.rotate % 90) + 135) % 90 - 45
            return (
              <section className="glass-tile space-y-3 rounded-xl p-3" aria-label={`Adjust frame ${selectedCell + 1}`}>
                <div className="flex items-center justify-between gap-2">
                  <p className="eyebrow">Frame {selectedCell + 1}</p>
                  <Button size="sm" variant="ghost" iconOnly aria-label="Done adjusting" tooltip="Done" icon={<X className="h-3.5 w-3.5" />} onClick={() => setSelectedCell(null)} />
                </div>
                <p className="text-2xs leading-relaxed text-ink-subtle">Drag the photo to move it, scroll or pinch to zoom. Double-click resets.</p>
                <PhotoSlider label="Zoom" value={Math.round(a.zoom * 100)} min={MIN_CELL_ZOOM * 100} max={MAX_CELL_ZOOM * 100} defaultValue={100} unit="%"
                  onChange={(v) => updateCell(selectedCell, (cur) => ({ ...cur, zoom: v / 100 }))} />
                <PhotoSlider label="Straighten" value={Math.round(fine)} min={-45} max={45} defaultValue={0} unit="°"
                  onChange={(v) => updateCell(selectedCell, (cur) => ({ ...cur, rotate: cur.rotate - fine + v }))} />
                <div className="grid grid-cols-3 gap-1.5">
                  <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => updateCell(selectedCell, (cur) => ({ ...cur, rotate: cur.rotate - 90 }))}>Left</Button>
                  <Button size="sm" variant="secondary" icon={<RotateCw className="h-3.5 w-3.5" />} onClick={() => updateCell(selectedCell, (cur) => ({ ...cur, rotate: cur.rotate + 90 }))}>Right</Button>
                  <Button size="sm" variant="secondary" aria-pressed={a.flip} icon={<FlipHorizontal2 className="h-3.5 w-3.5" />} onClick={() => updateCell(selectedCell, (cur) => ({ ...cur, flip: !cur.flip }))}>Flip</Button>
                  <Button size="sm" variant="secondary" icon={<Minimize className="h-3.5 w-3.5" />} onClick={() => updateCell(selectedCell, (cur) => ({ ...cur, zoom: fitAt, cx: 0.5, cy: 0.5 }))}>Fit</Button>
                  <Button size="sm" variant="secondary" icon={<Maximize className="h-3.5 w-3.5" />} onClick={() => updateCell(selectedCell, (cur) => ({ ...cur, zoom: Math.max(1, cur.zoom) }))}>Fill</Button>
                  <Button size="sm" variant="ghost" icon={<Undo2 className="h-3.5 w-3.5" />} onClick={() => updateCell(selectedCell, () => null)}>Reset</Button>
                </div>
              </section>
            )
          })()}

          <Segmented<CollageRatio> label="Collage shape" size="sm" className="self-start" value={ratio} onChange={switchRatio}
            options={[{ value: 'post', label: '4:5 Post' }, { value: 'story', label: '9:16 Story' }]} />

          <Segmented<'layouts' | 'style' | 'text'> label="Collage panel" size="sm" className="self-start" value={paneTab === 'style' && !hasStyle ? 'layouts' : paneTab} onChange={setPaneTab}
            options={[
              { value: 'layouts', label: 'Layouts' },
              ...(hasStyle ? [{ value: 'style' as const, label: template.texts.length === 0 ? 'Paper' : template.paper ? 'Captions & paper' : 'Captions' }] : []),
              { value: 'text', label: layers.length ? `Text (${layers.length})` : 'Text' }
            ]} />

          {paneTab === 'text' && (
            <TextInspector
              layers={layers}
              selectedId={selectedText}
              page={page}
              where="anywhere on the page"
              onSelect={(id) => { setSelectedText(id); setEditingText(null) }}
              onAdd={addText}
              onChange={(id, patch) => changeText(id, patch, true)}
              onDelete={deleteText}
              onDuplicate={duplicateText}
              onReorder={(id, order) => setLayers((cur) => reorderLayer(cur, id, order))}
            />
          )}

          {paneTab === 'style' && template.paper && (
            <section className="space-y-2" aria-label="Paper">
              <p className="eyebrow">Paper</p>
              <div className="flex flex-wrap items-center gap-1.5">
                {PAPERS.map((p) => (
                  <button key={p.color} type="button" className={cn('collage-swatch', (paper ?? template.background) === p.color && 'selected')} style={{ background: p.color }}
                    aria-label={`${p.name} paper`} aria-pressed={(paper ?? template.background) === p.color} title={p.name}
                    onClick={() => setPapers((cur) => ({ ...cur, [template.id]: p.color }))} />
                ))}
                <input type="color" className="collage-color-input" aria-label="Custom paper colour" value={paper ?? template.background}
                  onChange={(e) => setPapers((cur) => ({ ...cur, [template.id]: e.target.value }))} />
              </div>
            </section>
          )}

          {paneTab === 'style' && template.texts.length > 0 && (
            <section className="space-y-3" aria-label="Text">
              <p className="eyebrow">Text</p>
              {template.texts.map((t, index) => {
                const style = shownStyles[t.key] ?? {}
                const shown = resolveText(t, style)
                const designHeight = canvasSize(template).height
                const setStyle = (change: CollageTextStyle): void => setTextStyles((cur) => ({ ...cur, [t.key]: { ...cur[t.key], ...change } }))
                const value = texts[t.key] ?? t.default
                const label = textLabel(t, index)
                return (
                  <div key={t.key} className="collage-text-row space-y-1.5">
                    <Field label={label} htmlFor={`collage-text-${t.key}`}>
                      {t.wrap || value.includes('\n')
                        ? <TextArea id={`collage-text-${t.key}`} rows={2} value={value} maxLength={240} onChange={(e) => setTexts((cur) => ({ ...cur, [t.key]: e.target.value }))} />
                        : <TextInput id={`collage-text-${t.key}`} value={value} maxLength={120} onChange={(e) => setTexts((cur) => ({ ...cur, [t.key]: e.target.value }))} />}
                    </Field>
                    <FontPicker
                      label={`${label} font`}
                      value={shown.fontId ?? `tpl:${shown.font}`}
                      extra={{ label: 'Template', choices: COLLAGE_FONT_CHOICES.map((f) => ({ value: `tpl:${f.id}`, label: f.label, css: collageFontCss(f.id) })) }}
                      onChange={(v) => setStyle(v.startsWith('tpl:') ? { font: v.slice(4) as CollageFont, fontId: null } : { fontId: v })}
                    />
                    <div className="flex items-center gap-1.5">
                      <input type="number" className="collage-size-input" aria-label={`${label} size in pixels`} title="Size (px)"
                        min={8} max={400} value={Math.round(shown.size * designHeight)}
                        onChange={(e) => { const v = Number(e.target.value); if (v >= 4 && v <= 600) setStyle({ size: v / designHeight / styleScale }) }} />
                      <input type="color" className="collage-color-input" aria-label={`${label} colour`} value={/^#[0-9a-f]{6}$/i.test(shown.color) ? shown.color : '#ffffff'}
                        onChange={(e) => setStyle({ color: e.target.value })} />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Segmented<CollageText['align']> label={`${label} alignment`} size="sm" value={shown.align} onChange={(v) => setStyle({ align: v })}
                        options={[
                          { value: 'left', label: <AlignLeft className="h-3.5 w-3.5" aria-label="Left" /> },
                          { value: 'center', label: <AlignCenter className="h-3.5 w-3.5" aria-label="Centre" /> },
                          { value: 'right', label: <AlignRight className="h-3.5 w-3.5" aria-label="Right" /> }
                        ]} />
                      <div className="flex flex-1 justify-end gap-1">
                        {INK_COLORS.map((c) => (
                          <button key={c} type="button" className={cn('collage-swatch collage-swatch--sm', shown.color.toLowerCase() === c && 'selected')} style={{ background: c }}
                            aria-label={`${label} colour ${c}`} onClick={() => setStyle({ color: c })} />
                        ))}
                      </div>
                    </div>
                  </div>
                )
              })}
            </section>
          )}

          {(paneTab === 'layouts' || (paneTab === 'style' && !hasStyle)) && gallery.map((group) => (
            <section key={group.label} className="space-y-2" aria-label={group.label}>
              <p className="eyebrow">{group.label}</p>
              <div className="collage-template-grid">
                {group.templates.map((base) => {
                  const t = templateForRatio(base, ratio)
                  const { width: tw, height: th } = canvasSize(t)
                  const unit = t.format === 'story' ? 'stories' : 'slides'
                  return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={t.id === templateId}
                    onClick={() => chooseTemplate(t.id)}
                    className={cn('collage-template glass-tile glass-tile-hover', t.id === templateId && 'glass-selected', t.slides > 1 && 'wide')}
                    title={t.description}
                  >
                    <span className="collage-template-thumb">
                      {thumbs[t.id] ? <img src={thumbs[t.id]} alt="" style={{ aspectRatio: `${tw} / ${th}` }} /> : <span className="collage-template-blank" style={{ aspectRatio: `${tw} / ${th}` }} />}
                      <span className={cn('collage-template-badge', pickedCount !== null && t.photos === pickedCount && 'fits')} aria-hidden>{t.photos}</span>
                    </span>
                    <span className="collage-template-name">{t.name}</span>
                    <span className="collage-template-meta">{t.photos} photo{t.photos === 1 ? '' : 's'}{t.slides > 1 ? ` · ${t.slides} ${unit}` : ''}{ratio === 'post' && isStoryOnly(base) ? ' · Story' : ''}</span>
                  </button>
                  )
                })}
              </div>
            </section>
          ))}

          {panoramaTooTall && (
            <Callout tone="info" action={<Button size="sm" onClick={() => chooseTemplate('seamless-story')}>Try Seamless Story</Button>}>
              Panorama works best with a wide photo. This one is tall, so it fills the slides with a close-up.
            </Callout>
          )}
        </div>

        <div className="collage-pane-footer">
          {error && <Callout tone="danger" onDismiss={() => setError(null)}>{error}</Callout>}
          {notice && <p className="flex items-center gap-1.5 text-xs text-success" role="status"><Check className="h-3.5 w-3.5" />{notice}</p>}
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-ink-subtle">Export{template.slides > 1 ? ` ${template.slides} ${template.format === 'story' ? 'stories' : 'slides'}, each` : ''} {exportSize.slideWidth} × {exportSize.height}</span>
            <div className="flex items-center gap-1.5">
              <Segmented<'jpg' | 'png'> label="Save format" size="sm" value={exportFormat} onChange={setExportFormat}
                options={[{ value: 'jpg', label: 'JPG' }, { value: 'png', label: 'PNG' }]} />
              <Segmented<'1' | '2'> label="Export size" size="sm" value={exportScale} onChange={setExportScale}
                options={[{ value: '1', label: '1×' }, { value: '2', label: '2×' }]} />
            </div>
          </div>
          {!ready && <p className="text-2xs text-ink-subtle">Add {template.photos - filled} more photo{template.photos - filled === 1 ? '' : 's'} to finish: click + on a frame, or drop photos on it.</p>}
          {confirmNew ? (
            <div className="collage-new-confirm" role="group" aria-label="Start a new collage">
              <span className="text-2xs text-ink-subtle">Clear photos, captions and text?</span>
              <div className="flex gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => setConfirmNew(false)}>Cancel</Button>
                <Button size="sm" variant="danger" onClick={newCollage}>Clear</Button>
              </div>
            </div>
          ) : (
            <Button size="sm" variant="ghost" className="self-start" icon={<FilePlus2 className="h-3.5 w-3.5" />}
              disabled={busy !== null || (filled === 0 && layers.length === 0 && Object.keys(texts).length === 0)}
              tooltip="Start over with an empty collage (the layout stays)"
              onClick={() => setConfirmNew(true)}>New collage</Button>
          )}
          <div className="flex gap-2">
            <Button className="flex-1" icon={<Save className="h-3.5 w-3.5" />} loading={busy === 'saving'} disabled={!ready || busy !== null} onClick={() => void save()}>Save</Button>
            <Button className="flex-1" variant="primary" icon={<Send className="h-3.5 w-3.5" />} loading={busy === 'posting'} disabled={!ready || busy !== null} onClick={() => void post()}>Post to Instagram</Button>
          </div>
        </div>
      </aside>

      {postSet && <PhotoPostDialog imagePaths={postSet.paths} title={postSet.title} preferStory={postSet.story} onClose={() => setPostSet(null)} />}
    </div>
  )
}
