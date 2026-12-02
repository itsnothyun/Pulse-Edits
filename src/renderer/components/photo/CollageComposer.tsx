import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, FlipHorizontal2, FolderOpen, ImagePlus, Loader2, Maximize, Minimize, RotateCcw, RotateCw, Save, Send, Undo2, Wand2, X } from 'lucide-react'
import { getApi } from '../../lib/ipc'
import { cn, errorMessage, localFileUrl } from '../../lib/utils'
import { photoAnalysisSize } from '../../../shared/photo-analysis'
import { COLLAGE_TEMPLATES, getCollageTemplate, type CollageTemplate, type CollageText } from '../../lib/photo/collage/templates'
import { canvasSize, clampCellAdjust, fitZoom, MAX_CELL_ZOOM, MIN_CELL_ZOOM, panCellAdjust, toPixels, type CellAdjust } from '../../lib/photo/collage/layout'
import { cellAdjust, ensureCollageFonts, renderCollage, renderCollageSlides, type CollagePhoto } from '../../lib/photo/collage/render'
import { Button } from '../ui/Button'
import { Callout } from '../ui/Callout'
import { Field, TextInput } from '../ui/Field'
import { PhotoPostDialog } from './PhotoPostDialog'
import { PhotoSlider } from './PhotoSlider'
import './collage-composer.css'

/** A photo in the composer: what the compositor draws, plus a small preview for its slot. */
interface Slot extends CollagePhoto { id: string; name: string; thumb: string }

export interface CollageComposerProps {
  /** The photo open in Stills with its edits, as JPEG bytes; null when none is open. */
  getCurrentStill: () => Promise<{ bytes: Uint8Array; name: string } | null>
  /**
   * The photo open in Edit: `key` changes when another photo is opened, `version`
   * whenever its edits change. Null when Edit has no photo.
   */
  editPhoto?: { key: object; version: number } | null
  /** False while Edit is showing; the composer stays mounted so the collage survives. */
  active?: boolean
}

const MAX_PHOTOS = 12
const GROUPS: { label: string; match: (t: CollageTemplate) => boolean }[] = [
  { label: 'Simple', match: (t) => Boolean(t.simple) },
  { label: 'Single post', match: (t) => !t.simple && t.slides === 1 && t.format !== 'story' },
  { label: 'Carousel', match: (t) => t.slides > 1 },
  { label: 'Story', match: (t) => !t.simple && t.format === 'story' }
]
const TEXT_LABELS: Record<CollageText['key'], string> = {
  title: 'Title', credit: 'Credit line', scene: 'Scene heading', caption: 'Caption',
  subtitle1: 'Line 1', subtitle2: 'Line 2', subtitle3: 'Line 3'
}

/** Decode image bytes into something the compositor can draw, plus a slot thumbnail. */
async function slotFromBlob(blob: Blob, name: string): Promise<Slot> {
  const bitmap = await createImageBitmap(blob)
  const thumbCanvas = document.createElement('canvas')
  const s = 160 / Math.max(bitmap.width, bitmap.height)
  thumbCanvas.width = Math.max(1, Math.round(bitmap.width * s))
  thumbCanvas.height = Math.max(1, Math.round(bitmap.height * s))
  thumbCanvas.getContext('2d')?.drawImage(bitmap, 0, 0, thumbCanvas.width, thumbCanvas.height)
  return { id: crypto.randomUUID(), name, source: bitmap, width: bitmap.width, height: bitmap.height, thumb: thumbCanvas.toDataURL('image/jpeg', 0.8) }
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
export function CollageComposer({ getCurrentStill, editPhoto = null, active = true }: CollageComposerProps): React.JSX.Element {
  const [templateId, setTemplateId] = useState(COLLAGE_TEMPLATES[0].id)
  const template = getCollageTemplate(templateId) ?? COLLAGE_TEMPLATES[0]
  const [photos, setPhotos] = useState<(Slot | null)[]>([])
  const [texts, setTexts] = useState<Partial<Record<CollageText['key'], string>>>({})
  const [busy, setBusy] = useState<null | 'adding' | 'saving' | 'posting'>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [postSet, setPostSet] = useState<{ paths: string[]; title: string } | null>(null)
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

  useEffect(() => { void ensureCollageFonts().then(() => setFontsReady(true)) }, [])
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
  useEffect(() => { setSelectedCell(null) }, [templateId])

  // Live preview, fitted to the stage, drawn at device resolution.
  const size = canvasSize(template)
  const fit = stage ? Math.min((stage.w - 32) / size.width, (stage.h - 32) / size.height) : 0
  useEffect(() => {
    const canvas = previewRef.current
    if (!canvas || fit <= 0) return
    const raf = requestAnimationFrame(() => {
      renderCollage({ template, photos: drawPhotos, texts, adjust: cellAdjusts, scale: fit * (window.devicePixelRatio || 1) }, canvas)
    })
    return () => cancelAnimationFrame(raf)
  }, [template, drawPhotos, texts, cellAdjusts, fit, fontsReady])

  // Gallery thumbnails with the user's own photos (placeholders until there are some).
  useEffect(() => {
    const timer = setTimeout(() => {
      const next: Record<string, string> = {}
      for (const t of COLLAGE_TEMPLATES) {
        const ph = Array.from({ length: t.photos }, (_, i) => photos[i] ?? null)
        next[t.id] = renderCollage({ template: t, photos: ph, texts, scale: 220 / canvasSize(t).width }).toDataURL('image/jpeg', 0.8)
      }
      setThumbs(next)
    }, 120)
    return () => clearTimeout(timer)
  }, [photos, texts, fontsReady])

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
      await placeSlots([await slotFromBlob(blob, path.split(/[\\/]/).pop() ?? 'Photo')], at)
    } catch (e) { setError(errorMessage(e, 'Could not open that photo.')) }
    finally { setBusy(null) }
  }

  // The slot that mirrors the photo open in Edit. Removing that slot's photo
  // (or replacing it) ends the link; the same Edit photo is then not re-added
  // automatically, only with "Use photo from Edit".
  const linkRef = useRef<{ key: object; slotId: string; version: number } | null>(null)
  const dismissedRef = useRef<object | null>(null)
  const syncingRef = useRef(false)
  useEffect(() => {
    const link = linkRef.current
    if (link && !photos.some((p) => p?.id === link.slotId)) {
      dismissedRef.current = link.key
      linkRef.current = null
    }
  }, [photos])

  /** Put the Edit photo, with its current edits, in the collage, or refresh the slot already showing it. */
  const syncFromEdit = useCallback(async (manual: boolean): Promise<void> => {
    if (syncingRef.current) return
    if (!editPhoto) {
      if (manual) setError('Open a photo in Edit first, or open one here.')
      return
    }
    const { key, version } = editPhoto
    const link = linkRef.current
    const linked = link && link.key === key && photos.some((p) => p?.id === link.slotId) ? link : null
    if (linked && linked.version === version) return
    const empty = drawPhotos.findIndex((p) => !p)
    if (!linked && !manual && (dismissedRef.current === key || empty < 0)) return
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
        linkRef.current = { key, slotId: slot.id, version }
      } else {
        dismissedRef.current = null
        await placeSlots([slot], manual ? null : empty)
        linkRef.current = { key, slotId: slot.id, version }
      }
    } catch (e) { setError(errorMessage(e, 'Could not use the photo from Edit.')) }
    finally { syncingRef.current = false; setBusy(null) }
  }, [editPhoto, photos, drawPhotos, getCurrentStill, placeSlots])

  // Opening Collage while a photo is being edited brings it in (or brings its new edits).
  const syncRef = useRef(syncFromEdit)
  syncRef.current = syncFromEdit
  useEffect(() => {
    if (active && editPhoto) void syncRef.current(false)
  }, [active, editPhoto?.key, editPhoto?.version])

  const addCurrent = (): Promise<void> => syncFromEdit(true)

  const filled = drawPhotos.filter(Boolean).length
  const ready = filled === template.photos

  const saveSlides = async (): Promise<string[]> => {
    const blobs = await renderCollageSlides({ template, photos: drawPhotos, texts, adjust: cellAdjusts }, { type: 'image/jpeg', quality: 0.92 })
    const images = await Promise.all(blobs.map(async (b) => new Uint8Array(await b.arrayBuffer())))
    const saved = await getApi().photoAnalysis.saveStills({ name: template.name, images })
    return saved.paths
  }
  const save = async (): Promise<void> => {
    setBusy('saving'); setError(null); setNotice(null)
    try {
      const paths = await saveSlides()
      setNotice(paths.length > 1 ? `Saved ${paths.length} slides to Stills` : 'Saved to Stills')
    } catch (e) { setError(errorMessage(e, 'Could not save the collage.')) }
    finally { setBusy(null) }
  }
  const post = async (): Promise<void> => {
    setBusy('posting'); setError(null); setNotice(null)
    try { setPostSet({ paths: await saveSlides(), title: template.name }) }
    catch (e) { setError(errorMessage(e, 'Could not prepare the collage for posting.')) }
    finally { setBusy(null) }
  }

  const first = drawPhotos[0]
  const panoramaTooTall = template.id === 'panorama' && first && first.width / first.height < 1.5

  return (
    <div
      className="collage-composer"
      style={active ? undefined : { display: 'none' }}
      aria-hidden={active ? undefined : true}
      onDragOver={(e) => { e.preventDefault(); setDropping(true) }}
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
            {template.cells.map((c, i) => drawPhotos[c.photo] && (
              <button
                key={i}
                type="button"
                className={cn('collage-cell-handle', selectedCell === i && 'selected')}
                style={{ left: `${(c.x / template.slides) * 100}%`, top: `${c.y * 100}%`, width: `${(c.w / template.slides) * 100}%`, height: `${c.h * 100}%` }}
                aria-label={`Frame ${i + 1}: drag to move, scroll to zoom`}
                aria-pressed={selectedCell === i}
                onFocus={() => setSelectedCell(i)}
                onPointerDown={(e) => {
                  setSelectedCell(i)
                  e.currentTarget.setPointerCapture(e.pointerId)
                  dragRef.current = { cell: i, x: e.clientX, y: e.clientY, pointer: e.pointerId }
                }}
                onPointerMove={(e) => {
                  const d = dragRef.current
                  if (!d || d.pointer !== e.pointerId || fit <= 0) return
                  const dx = (e.clientX - d.x) / fit, dy = (e.clientY - d.y) / fit
                  d.x = e.clientX; d.y = e.clientY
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
            ))}
            {Array.from({ length: template.slides - 1 }, (_, k) => (
              <span key={k} aria-hidden className="collage-slide-edge" style={{ left: `${((k + 1) / template.slides) * 100}%` }} />
            ))}
          </div>
        </div>

        <div className="collage-slots" role="list" aria-label="Photos">
          {Array.from({ length: template.photos }, (_, i) => {
            const slot = drawPhotos[i]
            return (
              <div key={i} role="listitem" className={cn('collage-slot glass-tile', slot && 'filled')}>
                {slot ? (
                  <>
                    <img src={slot.thumb} alt={slot.name} />
                    <button type="button" className="collage-slot-clear glass-chip" aria-label={`Remove photo ${i + 1}`}
                      onClick={() => setPhotos((cur) => cur.map((p, k) => (k === i ? null : p)))}>
                      <X className="h-3 w-3" />
                    </button>
                  </>
                ) : (
                  <button type="button" className="collage-slot-empty" aria-label={`Add photo ${i + 1}`} disabled={busy !== null} onClick={() => void openPhoto(i)}>
                    <ImagePlus className="h-4 w-4" />
                    <span>{i + 1}</span>
                  </button>
                )}
              </div>
            )
          })}
          <div className="collage-slot-actions">
            <Button size="sm" icon={<FolderOpen className="h-3.5 w-3.5" />} disabled={busy !== null} onClick={() => void openPhoto(null)}>Open photo</Button>
            <Button size="sm" variant="ghost" icon={<Wand2 className="h-3.5 w-3.5" />} disabled={busy !== null} onClick={() => void addCurrent()}>Use photo from Edit</Button>
            {busy === 'adding' && <Loader2 className="h-3.5 w-3.5 animate-spin text-ink-subtle" aria-label="Adding photo" />}
          </div>
        </div>
      </div>

      <aside className="collage-pane glass" aria-label="Collage templates and text">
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

          {GROUPS.map((group) => (
            <section key={group.label} className="space-y-2">
              <p className="eyebrow">{group.label}</p>
              <div className="collage-template-grid">
                {COLLAGE_TEMPLATES.filter(group.match).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={t.id === templateId}
                    onClick={() => setTemplateId(t.id)}
                    className={cn('collage-template glass-tile glass-tile-hover', t.id === templateId && 'glass-selected', t.slides > 1 && 'wide')}
                    title={t.description}
                  >
                    {thumbs[t.id] ? <img src={thumbs[t.id]} alt="" /> : <span className="collage-template-blank" />}
                    <span className="collage-template-name">{t.name}</span>
                    <span className="collage-template-meta">{t.slides > 1 ? `${t.slides} slides` : `${t.photos} photo${t.photos === 1 ? '' : 's'}`}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}

          {template.texts.length > 0 && (
            <section className="space-y-2.5">
              <p className="eyebrow">Text</p>
              {template.texts.map((t) => (
                <Field key={t.key} label={TEXT_LABELS[t.key]} htmlFor={`collage-text-${t.key}`}>
                  <TextInput
                    id={`collage-text-${t.key}`}
                    value={texts[t.key] ?? t.default}
                    maxLength={120}
                    onChange={(e) => setTexts((cur) => ({ ...cur, [t.key]: e.target.value }))}
                  />
                </Field>
              ))}
            </section>
          )}

          {panoramaTooTall && (
            <Callout tone="info" action={<Button size="sm" onClick={() => setTemplateId('seamless-story')}>Try Seamless Story</Button>}>
              Panorama works best with a wide photo. This one is tall, so it fills the slides with a close-up.
            </Callout>
          )}
        </div>

        <div className="collage-pane-footer">
          {error && <Callout tone="danger" onDismiss={() => setError(null)}>{error}</Callout>}
          {notice && <p className="flex items-center gap-1.5 text-xs text-success" role="status"><Check className="h-3.5 w-3.5" />{notice}</p>}
          {!ready && <p className="text-2xs text-ink-subtle">Add {template.photos - filled} more photo{template.photos - filled === 1 ? '' : 's'} to finish this collage.</p>}
          <div className="flex gap-2">
            <Button className="flex-1" icon={<Save className="h-3.5 w-3.5" />} loading={busy === 'saving'} disabled={!ready || busy !== null} onClick={() => void save()}>Save</Button>
            <Button className="flex-1" variant="primary" icon={<Send className="h-3.5 w-3.5" />} loading={busy === 'posting'} disabled={!ready || busy !== null} onClick={() => void post()}>Post to Instagram</Button>
          </div>
        </div>
      </aside>

      {postSet && <PhotoPostDialog imagePaths={postSet.paths} title={postSet.title} onClose={() => setPostSet(null)} />}
    </div>
  )
}
