import { RecentMediaBrowser } from '../components/media/RecentMediaBrowser'
import type { RecentMediaItem } from '../../shared/recent-media'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronLeft,
  ClipboardPaste,
  Columns2,
  Copy,
  Download,
  Eye,
  ImagePlus,
  LayoutGrid,
  Loader2,
  Maximize2,
  Paintbrush,
  Redo2,
  RotateCcw,
  Sun,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { PhotoFace } from '../../shared/photo-analysis'
import { cn, errorMessage, localFileUrl } from '../lib/utils'
import { getApi } from '../lib/ipc'
import { analyzeImageSubject, measureFaceSkinLuminance } from '../lib/photo/color-science'
import { runFaceAnalysis, withoutSkin } from '../lib/photo/face-analysis'
import { usePhotoAnalysisStore } from '../store/use-photo-analysis-store'
import { parseCubeLut } from '../lib/photo/lut'
import { PHOTO_PRESETS } from '../lib/photo/presets'
import { parsePhotoEditRecipe, serializePhotoEditRecipe } from '../lib/photo/recipe'
import { runRelightPass } from '../lib/photo/relight-provider'
import { transferLight } from '../lib/photo/light-transfer'
import {
  AI_RELIGHT_PRESETS,
  AI_RELIGHT_UPLOAD_LONG_SIDE,
  isLocalAiRelightModel,
  type AiRelightPresetId
} from '../../shared/photo-ai-relight'
import { clamp, DEFAULT_FLASH_SETTINGS, type ExportOptions, type SubjectAnalysisResult } from '../lib/photo/types'
import { StillsEngine } from '../lib/photo/webgl-engine'
import { usePhotoEditorStore } from '../store/use-photo-editor-store'
import { Button } from '../components/ui/Button'
import { Badge } from '../components/ui/Badge'
import { Callout } from '../components/ui/Callout'
import { PhotoInspector, type PhotoInspectorTab } from '../components/photo/PhotoInspector'
import { PhotoExportDialog } from '../components/photo/PhotoExportDialog'
import { PhotoPostDialog } from '../components/photo/PhotoPostDialog'
import { CollageComposer } from '../components/photo/CollageComposer'
import { Segmented } from '../components/ui/Segmented'
import '../components/photo/photo-editor.css'
import { TextOverlay } from '../components/text/TextOverlay'
import { TextInspector } from '../components/text/TextInspector'
import { loadTextFonts } from '../lib/text/fonts'
import { createTextLayer, drawTextLayers, duplicateTextLayer, layerFromPreset, reorderLayer, sanitizeTextLayer, type TextLayer, type TextPreset } from '../lib/text/layers'
import { useStillsTextLayers, useStillsTextStore } from '../store/use-stills-text-store'
import { createSessionSaver, dataUrlBytes, loadStillsSession, pathFromLocalFileUrl, storeSessionFile } from '../lib/photo/stills-session'

interface LoadedPhotoMeta {
  /** Identifies the photo for its text boxes (its file URL, or name and size for pasted images). */
  key: string
  name: string
  width: number
  height: number
  /** Where it was loaded from (a local-file URL or a data URL), to keep a copy for the next launch. */
  src: string
}

/** What a saved Edit session puts back on top of a freshly loaded photo. */
interface EditRestore {
  key: string
  editState: unknown
  /** The mask brush strokes, as a readable PNG path. */
  maskPath: string | null
}

const PREVIEW_MAX_DIM = 1920

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    // local-file: media is another origin; without CORS, WebGL refuses the pixels.
    if (src.startsWith('local-file:')) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not decode this image file.'))
    img.src = src
  })
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Could not read file contents.'))
    }
    reader.onerror = () => reject(new Error('Could not read selected file.'))
    reader.readAsDataURL(file)
  })
}

export function PhotoEditorPage(): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cubeInputRef = useRef<HTMLInputElement>(null)

  const engineRef = useRef<StillsEngine | null>(null)
  const sourceImgRef = useRef<HTMLImageElement | null>(null)
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const autoAnalysisRef = useRef<SubjectAnalysisResult | null>(null)
  const facesRef = useRef<PhotoFace[]>([])
  const subjectMaskRef = useRef<Uint8Array | null>(null)

  const [tab, setTab] = useState<PhotoInspectorTab>('presets')
  const [photo, setPhoto] = useState<LoadedPhotoMeta | null>(null)
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({})
  const [engineError, setEngineError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [draggingFile, setDraggingFile] = useState(false)

  // Interactive viewport state
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [splitPos, setSplitPos] = useState<number | null>(null)
  const [holdingOriginal, setHoldingOriginal] = useState(false)
  const [pickingFocus, setPickingFocus] = useState(false)
  const [brushCursor, setBrushCursor] = useState<{ x: number; y: number; radiusPx: number } | null>(null)

  // Async flash analysis & export state
  const [analyzingFlash, setAnalyzingFlash] = useState(false)
  const [relightStatus, setRelightStatus] = useState<string | null>(null)
  // AI relight (OpenRouter): busy, whether its light is on the photo, and its status line.
  const [aiRelight, setAiRelight] = useState<{ busy: boolean; active: boolean; status: string | null }>({ busy: false, active: false, status: null })
  // Local face analysis: replaces the colour-only subject estimate with a real matte.
  const [faceStatus, setFaceStatus] = useState<{ state: 'running' | 'faces' | 'none' | 'unavailable'; text: string } | null>(null)
  const loadTokenRef = useRef(0)
  // Bumped when masks change outside editState (face analysis): the preview must redraw,
  // and thumbnail rendering reuses the canvas.
  const [analysisVersion, setAnalysisVersion] = useState(0)
  // The canvas is sized to fit the stage it sits in (not the window), so the
  // photo is never cut off and the page never scrolls.
  const [stageSize, setStageSize] = useState<{ w: number; h: number } | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  // Edit one photo, or compose a cinematic collage from several.
  const [mode, setMode] = useState<'edit' | 'collage'>('edit')
  // Library first, like Lightroom: the grid of all recent photos until one is picked.
  const [browsing, setBrowsing] = useState(true)
  // Library paths of a still just saved for posting; opens Post to Instagram.
  const [postSet, setPostSet] = useState<{ paths: string[]; title: string } | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  // Text tool: boxes over the photo (per photo, this session), the selected one, the one being typed into.
  const textLayers = useStillsTextLayers(photo?.key ?? null)
  const setTextLayersFor = useStillsTextStore((s) => s.setLayers)
  const [selectedText, setSelectedText] = useState<string | null>(null)
  const [editingText, setEditingText] = useState<string | null>(null)
  const [textFontsReady, setTextFontsReady] = useState(0)
  const textCanvasRef = useRef<HTMLCanvasElement>(null)

  const panStateRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0
  })
  const paintingRef = useRef(false)
  // Mask brush strokes live outside editState; Collage's copy of the photo follows them too.
  const [maskRevision, setMaskRevision] = useState(0)
  const splitDragRef = useRef(false)
  const flashHandleDragRef = useRef(false)
  const [draggingFlashHandle, setDraggingFlashHandle] = useState(false)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const editState = usePhotoEditorStore((s) => s.editState)
  const past = usePhotoEditorStore((s) => s.past)
  const future = usePhotoEditorStore((s) => s.future)
  const maskBrush = usePhotoEditorStore((s) => s.maskBrush)
  const relightConfig = usePhotoEditorStore((s) => s.relightConfig)
  const copiedRecipe = usePhotoEditorStore((s) => s.copiedRecipe)
  const pendingImport = usePhotoEditorStore((s) => s.pendingImport)

  const updateFlash = usePhotoEditorStore((s) => s.updateFlash)
  const updateLut = usePhotoEditorStore((s) => s.updateLut)
  const updateMaskBrush = usePhotoEditorStore((s) => s.updateMaskBrush)
  const pushHistorySnapshot = usePhotoEditorStore((s) => s.pushHistorySnapshot)
  const undo = usePhotoEditorStore((s) => s.undo)
  const redo = usePhotoEditorStore((s) => s.redo)
  const resetAll = usePhotoEditorStore((s) => s.resetAll)
  const copyRecipe = usePhotoEditorStore((s) => s.copyRecipe)
  const pasteRecipe = usePhotoEditorStore((s) => s.pasteRecipe)
  const consumePendingImport = usePhotoEditorStore((s) => s.consumePendingImport)

  const showToast = useCallback((msg: string): void => {
    setNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => setNotice(null), 3500)
  }, [])

  // Initialize WebGL2 FBO engine once when canvas mounts
  const ensureEngine = useCallback((): StillsEngine | null => {
    if (engineRef.current) return engineRef.current
    const canvas = canvasRef.current
    if (!canvas) return null
    try {
      const engine = new StillsEngine(canvas)
      engineRef.current = engine
      setEngineError(null)
      return engine
    } catch (error) {
      setEngineError(errorMessage(error, 'WebGL2 is unavailable on this system.'))
      return null
    }
  }, [])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
      engineRef.current?.dispose()
      engineRef.current = null
    }
  }, [])

  const initNeutralMaskCanvas = useCallback((width: number, height: number): HTMLCanvasElement => {
    const maskCanvas = maskCanvasRef.current ?? document.createElement('canvas')
    // Mask painted at crisp 512px max dimension for buttery 60fps brush strokes & soft feathering
    const scale = Math.min(1, 512 / Math.max(1, width, height))
    maskCanvas.width = Math.max(64, Math.round(width * scale))
    maskCanvas.height = Math.max(64, Math.round(height * scale))
    const ctx = maskCanvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = 'rgb(128, 128, 128)'
      ctx.fillRect(0, 0, maskCanvas.width, maskCanvas.height)
    }
    maskCanvasRef.current = maskCanvas
    return maskCanvas
  }, [])

  useEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setStageSize((prev) => (prev && Math.abs(prev.w - width) < 1 && Math.abs(prev.h - height) < 1 ? prev : { w: width, h: height }))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const canvasFit = useMemo(() => {
    if (!photo || !stageSize) return null
    const margin = 32
    const scale = Math.min(1, (stageSize.w - margin) / photo.width, (stageSize.h - margin) / photo.height)
    if (!(scale > 0)) return null
    return { width: Math.max(1, Math.floor(photo.width * scale)), height: Math.max(1, Math.floor(photo.height * scale)) }
  }, [photo, stageSize])

  useEffect(() => { void loadTextFonts().then(() => setTextFontsReady(1)) }, [])
  useEffect(() => { setSelectedText(null); setEditingText(null) }, [photo?.key])
  const textPage = useMemo(() => (photo ? { w: photo.width, h: photo.height } : { w: 1, h: 1 }), [photo])
  const setTextLayers = useCallback((change: (layers: TextLayer[]) => TextLayer[]) => {
    if (photo) setTextLayersFor(photo.key, change)
  }, [photo, setTextLayersFor])
  const changeText = useCallback((id: string, patch: Partial<TextLayer>, commit = true) => {
    setTextLayers((cur) => cur.map((l) => (l.id === id ? (commit ? sanitizeTextLayer({ ...l, ...patch }) : { ...l, ...patch }) : l)))
  }, [setTextLayers])
  const addText = (preset: TextPreset | null): void => {
    if (!photo) return
    const layer = preset ? layerFromPreset(preset, textPage) : createTextLayer(textPage, { shadow: { color: '#000000', blur: 0.18, x: 0, y: 0.05 } })
    setTextLayers((cur) => [...cur, layer])
    setSelectedText(layer.id)
    setTab('text')
    if (!preset) setEditingText(layer.id)
  }
  const deleteText = (id: string): void => {
    setTextLayers((cur) => cur.filter((l) => l.id !== id))
    setSelectedText((cur) => (cur === id ? null : cur))
    setEditingText((cur) => (cur === id ? null : cur))
  }
  const duplicateText = (id: string): void => {
    const layer = textLayers.find((l) => l.id === id)
    if (!layer) return
    const copy = duplicateTextLayer(layer)
    setTextLayers((cur) => { const i = cur.findIndex((l) => l.id === id); const next = [...cur]; next.splice(i + 1, 0, copy); return next })
    setSelectedText(copy.id)
  }
  const endTextEditing = (id: string | null): void => {
    setEditingText(id)
    if (id === null) setTextLayers((cur) => cur.filter((l) => l.text.trim() !== ''))
  }
  /** Draws the text boxes over the exported pixels (the crop's offset applied). */
  const textOverlayForExport = useCallback((ctx: CanvasRenderingContext2D, rect: { x: number; y: number }) => {
    if (textLayers.length === 0) return
    drawTextLayers(ctx, textLayers, { page: textPage, scale: 1, offsetX: -rect.x, offsetY: -rect.y })
  }, [textLayers, textPage])

  // Live text over the GPU preview, drawn at the on-screen resolution (sharper when zoomed in).
  useEffect(() => {
    const canvas = textCanvasRef.current
    if (!canvas || !photo || !canvasFit) return
    const raf = requestAnimationFrame(() => {
      const dpr = window.devicePixelRatio || 1
      const scale = Math.min(1, (canvasFit.width / photo.width) * dpr * Math.min(zoom, 4))
      const w = Math.max(1, Math.round(photo.width * scale)), h = Math.max(1, Math.round(photo.height * scale))
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, w, h)
      if (!holdingOriginal) drawTextLayers(ctx, textLayers, { page: textPage, scale: w / photo.width, hiddenId: editingText })
    })
    return () => cancelAnimationFrame(raf)
  }, [textLayers, photo, canvasFit, zoom, editingText, holdingOriginal, textPage, textFontsReady])

  const renderFrame = useCallback(() => {
    const engine = engineRef.current
    if (!engine || !photo) return
    const scale = Math.min(1, PREVIEW_MAX_DIM / Math.max(1, photo.width, photo.height))
    const targetW = Math.max(1, Math.round(photo.width * scale))
    const targetH = Math.max(1, Math.round(photo.height * scale))
    engine.render(
      editState,
      {
        splitPosition: splitPos,
        showOriginal: holdingOriginal,
        showMaskOverlay: maskBrush.showOverlay
      },
      targetW,
      targetH
    )
  }, [editState, holdingOriginal, maskBrush.showOverlay, photo, splitPos, analysisVersion])

  useEffect(() => {
    const raf = requestAnimationFrame(renderFrame)
    return () => cancelAnimationFrame(raf)
  }, [renderFrame])

  const loadPhotoFromSrc = useCallback(
    async (src: string, name: string, restore?: EditRestore): Promise<void> => {
      setEngineError(null)
      setRelightStatus(null)
      setAiRelight({ busy: false, active: false, status: null })
      setFaceStatus({ state: 'running', text: 'Finding faces…' })
      try {
        const img = await loadHtmlImage(src)
        const engine = ensureEngine()
        if (!engine) return

        sourceImgRef.current = img
        facesRef.current = []
        subjectMaskRef.current = null
        const token = ++loadTokenRef.current
        usePhotoAnalysisStore.getState().setAnalysis(null)
        const dims = engine.setSourceImage(img, img.naturalWidth, img.naturalHeight)
        engine.setFaces([])

        // Downsample into 128px analysis buffer for fast subject & skin centroid estimation
        const analyzeCanvas = document.createElement('canvas')
        const aScale = Math.min(1, 128 / Math.max(1, img.naturalWidth, img.naturalHeight))
        analyzeCanvas.width = Math.max(32, Math.round(img.naturalWidth * aScale))
        analyzeCanvas.height = Math.max(32, Math.round(img.naturalHeight * aScale))
        const aCtx = analyzeCanvas.getContext('2d', { willReadFrequently: true })
        if (aCtx) {
          aCtx.drawImage(img, 0, 0, analyzeCanvas.width, analyzeCanvas.height)
          const imgData = aCtx.getImageData(0, 0, analyzeCanvas.width, analyzeCanvas.height)
          const analysis = analyzeImageSubject(imgData.data, analyzeCanvas.width, analyzeCanvas.height)
          autoAnalysisRef.current = analysis
          engine.setSubjectAnalysis(analysis)
          const initialLumas = measureFaceSkinLuminance(
            imgData.data,
            analyzeCanvas.width,
            analyzeCanvas.height,
            analysis.maskRgba,
            analysis.maskWidth,
            analysis.maskHeight,
            []
          )
          engine.setFaceLumas(initialLumas.faceOkLumas, initialLumas.globalSkinOkLuma)
          updateFlash({
            focusX: analysis.focusX,
            focusY: analysis.focusY,
            focusRadius: analysis.focusRadius
          })
        }

        const maskCanvas = initNeutralMaskCanvas(dims.width, dims.height)
        if (restore?.maskPath) {
          const strokes = await loadHtmlImage(localFileUrl(restore.maskPath)).catch(() => null)
          if (strokes) maskCanvas.getContext('2d')?.drawImage(strokes, 0, 0, maskCanvas.width, maskCanvas.height)
        }
        engine.setUserMaskCanvas(maskCanvas)
        // A saved session: its edits replace the automatic starting point.
        if (restore) usePhotoEditorStore.getState().restoreEditState(restore.editState)

        const focus = autoAnalysisRef.current
          ? {
              focusX: autoAnalysisRef.current.focusX,
              focusY: autoAnalysisRef.current.focusY,
              focusRadius: autoAnalysisRef.current.focusRadius
            }
          : { focusX: 0.5, focusY: 0.42, focusRadius: 0.48 }

        // Render live preset thumbnail previews from this exact photo
        const thumbs = engine.renderPresetThumbnails(PHOTO_PRESETS, focus, 136)
        setThumbnails(thumbs)
        setPhoto({ key: restore?.key ?? (src.startsWith('data:') ? `${name}:${dims.width}x${dims.height}` : src), name, width: dims.width, height: dims.height, src })
        setBrowsing(false)
        setZoom(1)
        setPan({ x: 0, y: 0 })
        setSplitPos(null)
        setPickingFocus(false)

        // The colour estimate above is instant; refine it with the local face analysis (~1 s).
        const autoFocus = usePhotoEditorStore.getState().editState.flash
        setFaceStatus({ state: 'running', text: 'Finding faces…' })
        void runFaceAnalysis(img, img.naturalWidth, img.naturalHeight, getApi()?.photoAnalysis?.analyze)
          .then((outcome) => {
            if (token !== loadTokenRef.current || outcome.kind === 'superseded') return
            if (outcome.kind === 'faces' || outcome.kind === 'no-faces') {
              const rawAnalysis = outcome.kind === 'faces' ? outcome.result.analysis : outcome.analysis
              subjectMaskRef.current = rawAnalysis.subjectMask
              usePhotoAnalysisStore.getState().setAnalysis(rawAnalysis)
            }
            if (outcome.kind === 'faces') {
              const { subject, analysis } = outcome.result
              autoAnalysisRef.current = subject
              facesRef.current = analysis.faces
              engine.setSubjectAnalysis(subject, true)
              engine.setFaces(analysis.faces)
              // Measure per-face median OkLab skin lightness so Pass 2 flash adapts strictly to each face's headroom
              const lumCanvas = document.createElement('canvas')
              const lumScale = Math.min(1, 256 / Math.max(1, img.naturalWidth, img.naturalHeight))
              lumCanvas.width = Math.max(32, Math.round(img.naturalWidth * lumScale))
              lumCanvas.height = Math.max(32, Math.round(img.naturalHeight * lumScale))
              const lumCtx = lumCanvas.getContext('2d', { willReadFrequently: true })
              if (lumCtx) {
                lumCtx.drawImage(img, 0, 0, lumCanvas.width, lumCanvas.height)
                const lumData = lumCtx.getImageData(0, 0, lumCanvas.width, lumCanvas.height)
                const faceLumas = measureFaceSkinLuminance(
                  lumData.data,
                  lumCanvas.width,
                  lumCanvas.height,
                  subject.maskRgba,
                  subject.maskWidth,
                  subject.maskHeight,
                  analysis.faces
                )
                engine.setFaceLumas(faceLumas.faceOkLumas, faceLumas.globalSkinOkLuma)
              }
              const focus = { focusX: subject.focusX, focusY: subject.focusY, focusRadius: subject.focusRadius }
              // Move the flash anchor only if the user has not placed it by hand meanwhile.
              const current = usePhotoEditorStore.getState().editState.flash
              if (!restore && current.focusX === autoFocus.focusX && current.focusY === autoFocus.focusY) updateFlash(focus)
              setThumbnails(engine.renderPresetThumbnails(PHOTO_PRESETS, focus, 136))
              const count = analysis.faces.length
              setAnalysisVersion((v) => v + 1)
              setFaceStatus({ state: 'faces', text: `${count} face${count === 1 ? '' : 's'} · subject mask` })
            } else if (outcome.kind === 'no-faces') {
              facesRef.current = []
              engine.setFaces([])
              if (autoAnalysisRef.current) {
                engine.setSubjectAnalysis(withoutSkin(autoAnalysisRef.current), false, true)
                setThumbnails(engine.renderPresetThumbnails(PHOTO_PRESETS, usePhotoEditorStore.getState().editState.flash, 136))
                setAnalysisVersion((v) => v + 1)
              }
              setFaceStatus({ state: 'none', text: 'No people · full-strength filters' })
            } else {
              facesRef.current = []
              engine.setFaces([])
              setFaceStatus({ state: 'unavailable', text: 'Colour mask' })
              console.warn('[photo] face analysis unavailable:', outcome.message)
            }
          })
          .catch(() => {
            if (token === loadTokenRef.current) {
              facesRef.current = []
              engine.setFaces([])
              setFaceStatus({ state: 'unavailable', text: 'Colour mask' })
            }
          })
      } catch (error) {
        setFaceStatus(null)
        setEngineError(errorMessage(error, 'Could not load photo into the editor.'))
      }
    },
    [ensureEngine, initNeutralMaskCanvas, updateFlash]
  )

  // Pick up any still frame sent from BridgeClip's Library or Clip Editor
  useEffect(() => {
    if (!pendingImport) return
    const item = consumePendingImport()
    if (item) {
      void loadPhotoFromSrc(item.dataUrl, item.name)
    }
  }, [pendingImport, consumePendingImport, loadPhotoFromSrc])

  const handleCopyRecipe = useCallback(async (): Promise<void> => {
    if (!photo) return
    const recipe = copyRecipe()
    const serialized = serializePhotoEditRecipe(recipe)
    const api = getApi()
    try {
      if (api?.photo?.copyRecipeText) {
        await api.photo.copyRecipeText(serialized)
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(serialized)
      }
    } catch {
      // In-app recipe clipboard remains available even if system clipboard is unavailable
    }
    showToast('Recipe copied')
  }, [copyRecipe, photo, showToast])

  const handlePasteRecipe = useCallback(async (): Promise<void> => {
    if (!photo) return
    let clipboardText: string | null = null
    const api = getApi()
    try {
      if (api?.photo?.readRecipeText) {
        clipboardText = await api.photo.readRecipeText()
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        clipboardText = await navigator.clipboard.readText()
      }
    } catch {
      clipboardText = null
    }

    if (clipboardText && clipboardText.trim().length > 0) {
      const parsed = parsePhotoEditRecipe(clipboardText)
      if (parsed.ok) {
        pasteRecipe(parsed.recipe)
        showToast('Recipe pasted')
        return
      }
      if (clipboardText.trim().startsWith('{') || !copiedRecipe) {
        showToast(parsed.error)
        return
      }
    }

    if (copiedRecipe && pasteRecipe(copiedRecipe)) {
      showToast('Recipe pasted')
      return
    }
    showToast('Clipboard does not contain a valid photo recipe.')
  }, [copiedRecipe, pasteRecipe, photo, showToast])

  // Keyboard shortcuts: Undo/Redo, Copy/Paste Recipe (⇧⌘C / ⇧⌘V), Hold-to-Compare (\), Fit (0)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      ) {
        return
      }
      const key = e.key.toLowerCase()
      if ((e.metaKey || e.ctrlKey) && key === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && key === 'c' && photo) {
        e.preventDefault()
        void handleCopyRecipe()
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && key === 'v' && photo) {
        e.preventDefault()
        void handlePasteRecipe()
      } else if (e.key === '\\' && !e.metaKey && !e.ctrlKey && photo) {
        setHoldingOriginal(true)
      } else if (e.key === '0' && (e.metaKey || e.ctrlKey) && photo) {
        e.preventDefault()
        setZoom(1)
        setPan({ x: 0, y: 0 })
      }
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key === '\\') setHoldingOriginal(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [handleCopyRecipe, handlePasteRecipe, photo, redo, undo])

  const openPhotoPicker = async (): Promise<void> => {
    const api = getApi()
    if (api?.photo?.selectImage) {
      const prevFaceStatus = faceStatus
      setFaceStatus({ state: 'running', text: 'Finding faces…' })
      let filePath: string | null = null
      try {
        filePath = await api.photo.selectImage()
      } catch (error) {
        setFaceStatus(prevFaceStatus)
        throw error
      }
      if (!filePath) {
        setFaceStatus(prevFaceStatus)
        return
      }
      const name = filePath.split(/[\\/]/).pop() ?? 'Photo'
      await loadPhotoFromSrc(localFileUrl(filePath), name)
      return
    }
    fileInputRef.current?.click()
  }

  // Changes whenever what Edit would export changes, so Collage can refresh its copy.
  const editVersionRef = useRef(0)
  const editVersion = useMemo(() => ++editVersionRef.current, [editState, analysisVersion, aiRelight.active, maskRevision, photo, textLayers, textFontsReady])
  const getCurrentStill = useCallback(async (): Promise<{ bytes: Uint8Array; name: string } | null> => {
    const engine = engineRef.current
    if (!engine || !photo) return null
    // With Edit's text boxes drawn in, like an Edit export: the frame shows the photo as edited.
    const { bytes } = await engine.exportFullResolutionBytes(usePhotoEditorStore.getState().editState, { format: 'image/jpeg', quality: 0.94, fileName: photo.name }, textOverlayForExport)
    renderFrame()
    return { bytes, name: photo.name }
  }, [photo, renderFrame, textOverlayForExport])

  // ─── Session: Edit survives quitting (photo copy, edits, mask strokes, text, mode) ───
  const [sessionRestored, setSessionRestored] = useState(false)
  const editFileRef = useRef<{ photoKey: string; src: string; id: string } | null>(null)
  const maskFileRef = useRef<{ photoKey: string | null; revision: number; id: string | null }>({ photoKey: null, revision: 0, id: null })
  const saveEditSession = useMemo(() => createSessionSaver('edit'), [])
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const saved = await loadStillsSession()
      const edit = saved?.edit as { v?: number; photo?: { file: string; key: string; name: string } | null; editState?: unknown; textByPhoto?: Record<string, TextLayer[]>; mode?: string; browsing?: boolean; mask?: string | null } | null
      try {
        if (cancelled || !saved || !edit || edit.v !== 1) return
        if (edit.textByPhoto && typeof edit.textByPhoto === 'object') {
          for (const [key, layers] of Object.entries(edit.textByPhoto)) {
            if (Array.isArray(layers)) setTextLayersFor(key, () => layers.map((l) => sanitizeTextLayer(l)))
          }
        }
        const path = edit.photo ? saved.files[edit.photo.file] : undefined
        if (edit.photo && path) {
          editFileRef.current = { photoKey: edit.photo.key, src: localFileUrl(path), id: edit.photo.file }
          const maskPath = edit.mask ? saved.files[edit.mask] ?? null : null
          if (maskPath && edit.mask) maskFileRef.current = { photoKey: edit.photo.key, revision: maskRevision, id: edit.mask }
          await loadPhotoFromSrc(localFileUrl(path), edit.photo.name, { key: edit.photo.key, editState: edit.editState, maskPath })
          if (!cancelled) setBrowsing(edit.browsing === true)
        }
        if (!cancelled && edit.mode === 'collage') setMode('collage')
      } finally {
        if (!cancelled) setSessionRestored(true)
      }
    })()
    return () => { cancelled = true }
    // Once, on launch.
  }, [])
  const textByPhoto = useStillsTextStore((s) => s.byPhoto)
  useEffect(() => {
    if (!sessionRestored) return
    saveEditSession(async () => {
      let file: string | null = null
      if (photo) {
        const kept = editFileRef.current
        if (kept && kept.photoKey === photo.key && kept.src === photo.src) file = kept.id
        else {
          const path = pathFromLocalFileUrl(photo.src)
          const bytes = path ? null : dataUrlBytes(photo.src)
          const stored = path ? await storeSessionFile({ path }) : bytes ? await storeSessionFile({ bytes }) : null
          if (stored) { file = stored.id; editFileRef.current = { photoKey: photo.key, src: photo.src, id: stored.id } }
        }
      }
      // Mask strokes: kept as a small PNG whenever they change; a newly opened photo starts without.
      if (photo && maskFileRef.current.photoKey !== photo.key) maskFileRef.current = { photoKey: photo.key, revision: maskRevision, id: null }
      if (photo && maskRevision !== maskFileRef.current.revision && maskCanvasRef.current) {
        const blob = await new Promise<Blob | null>((r) => maskCanvasRef.current!.toBlob(r, 'image/png'))
        const stored = blob ? await storeSessionFile({ bytes: new Uint8Array(await blob.arrayBuffer()) }) : null
        maskFileRef.current = { photoKey: photo.key, revision: maskRevision, id: stored?.id ?? null }
      }
      const mask = photo && file ? maskFileRef.current.id : null
      const textKeep = Object.fromEntries(Object.entries(textByPhoto).filter(([, layers]) => layers.length > 0))
      return {
        state: { v: 1, photo: photo && file ? { file, key: photo.key, name: photo.name } : null, editState: usePhotoEditorStore.getState().editState, textByPhoto: textKeep, mode, browsing, mask },
        files: [file, mask].filter((f): f is string => Boolean(f))
      }
    })
  }, [sessionRestored, photo, editState, textByPhoto, mode, browsing, maskRevision, saveEditSession])

  // Photos picked together in the library, handed to Collage in pick order.
  const [collageIncoming, setCollageIncoming] = useState<{ id: number; paths: { path: string; name: string }[] } | null>(null)
  const [makingCollage, setMakingCollage] = useState(false)
  const makeCollage = async (items: RecentMediaItem[], clear: () => void): Promise<void> => {
    if (makingCollage || items.length === 0) return
    setMakingCollage(true)
    try {
      // HEIC and TIFF come back as full-size JPEG copies; originals are never changed.
      const paths = await Promise.all(items.map(async (item) => ({ path: await getApi().media.openPhoto(item.path), name: item.name })))
      setCollageIncoming({ id: Date.now(), paths })
      setMode('collage')
      clear()
    } catch (error) {
      setEngineError(errorMessage(error, 'Could not open those photos.'))
    } finally {
      setMakingCollage(false)
    }
  }

  const [openingRecent, setOpeningRecent] = useState<string | null>(null)
  const openRecentPhoto = async (item: RecentMediaItem): Promise<void> => {
    if (openingRecent) return
    setOpeningRecent(item.path)
    try {
      // HEIC and TIFF come back as a full-size JPEG copy; the original is never changed.
      const path = await getApi().media.openPhoto(item.path)
      await loadPhotoFromSrc(localFileUrl(path), item.name)
    } catch (error) {
      setEngineError(errorMessage(error, 'Could not open this photo.'))
    } finally {
      setOpeningRecent(null)
    }
  }

  const handleFileSelected = async (file: File): Promise<void> => {
    if (file.name.toLowerCase().endsWith('.cube')) {
      try {
        const text = await file.text()
        const lut = parseCubeLut(text, file.name.replace(/\.cube$/i, ''))
        engineRef.current?.setCustomLut(lut)
        updateLut({ presetId: 'custom', customCubeName: lut.title, intensity: 85 }, true)
        showToast(`Loaded 3D LUT “${lut.title}” (${lut.size}³)`)
      } catch (error) {
        setEngineError(errorMessage(error, 'Could not parse .cube LUT file.'))
      }
      return
    }
    if (!file.type.startsWith('image/')) {
      setEngineError('Unsupported file type. Drop an image (PNG, JPEG, WebP) or a .cube 3D LUT.')
      return
    }
    const dataUrl = await readFileAsDataUrl(file)
    await loadPhotoFromSrc(dataUrl, file.name)
  }


  const handleRunFlashAnalysis = async (): Promise<void> => {
    const img = sourceImgRef.current
    const engine = engineRef.current
    if (!img || !engine) return

    setAnalyzingFlash(true)
    setRelightStatus('Analyzing foreground subject & 3D contour relief…')

    try {
      // Prepare compact base64 payload for optional external CFT / IC-Light worker
      let payloadUrl = ''
      if (relightConfig.mode === 'external-api' && relightConfig.endpointUrl.trim()) {
        const tmp = document.createElement('canvas')
        const scale = Math.min(1, 1024 / Math.max(1, img.naturalWidth, img.naturalHeight))
        tmp.width = Math.max(64, Math.round(img.naturalWidth * scale))
        tmp.height = Math.max(64, Math.round(img.naturalHeight * scale))
        const ctx = tmp.getContext('2d')
        if (ctx) {
          ctx.drawImage(img, 0, 0, tmp.width, tmp.height)
          payloadUrl = tmp.toDataURL('image/png')
        }
      }

      const result = await runRelightPass({
        imageDataUrl: payloadUrl,
        strength: editState.flash.intensity / 100,
        ambientRetention: editState.flash.ambientRetention / 100,
        warmth: editState.flash.warmth / 50,
        config: relightConfig
      })

      if (result.relitImageDataUrl) {
        const relitImg = await loadHtmlImage(result.relitImageDataUrl)
        engine.setNeuralRelitImage(relitImg)
      } else {
        engine.setNeuralRelitImage(null)
        setAiRelight((current) => ({ ...current, active: false, status: null }))
      }

      updateFlash(
        {
          enabled: true,
          intensity: editState.flash.enabled ? editState.flash.intensity : 70
        },
        true
      )
      setRelightStatus(result.message)
      renderFrame()
    } catch (error) {
      setRelightStatus(errorMessage(error, 'Flash analysis failed; local GPU flash remains active.'))
    } finally {
      setAnalyzingFlash(false)
    }
  }

  /** Relight with local IC-Light or an OpenRouter image model, then keep our detail and take only its light. */
  const handleAiRelight = async (preset: AiRelightPresetId, model: string, note: string): Promise<void> => {
    const img = sourceImgRef.current
    const engine = engineRef.current
    if (!img || !engine || !photo) return
    const token = loadTokenRef.current
    const label = AI_RELIGHT_PRESETS.find((p) => p.id === preset)?.label ?? 'AI'
    const isLocal = isLocalAiRelightModel(model)
    setAiRelight((current) => ({
      ...current,
      busy: true,
      status: isLocal ? 'Relighting on this device with IC-Light…' : `Sending the photo to ${model}…`
    }))
    try {
      const scale = Math.min(1, AI_RELIGHT_UPLOAD_LONG_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
      const upload = document.createElement('canvas')
      upload.width = Math.max(16, Math.round(img.naturalWidth * scale))
      upload.height = Math.max(16, Math.round(img.naturalHeight * scale))
      const uctx = upload.getContext('2d')
      if (!uctx) throw new Error('Canvas 2D unavailable')
      uctx.imageSmoothingQuality = 'high'
      uctx.drawImage(img, 0, 0, upload.width, upload.height)
      const blob = await new Promise<Blob | null>((resolve) => upload.toBlob(resolve, 'image/jpeg', 0.92))
      if (!blob) throw new Error('Could not encode the photo')
      const subjectMask = isLocal ? subjectMaskRef.current ?? undefined : undefined
      const result = await getApi().photoAnalysis.aiRelight({
        image: new Uint8Array(await blob.arrayBuffer()),
        width: upload.width,
        height: upload.height,
        model,
        preset,
        note,
        ...(subjectMask ? { subjectMask } : {})
      })
      if (token !== loadTokenRef.current) return
      if (!result.ok) {
        setAiRelight((current) => ({ ...current, busy: false, status: result.error }))
        return
      }
      setAiRelight((current) => ({ ...current, status: 'Applying the new light to your full-resolution photo…' }))
      const relit = await createImageBitmap(new Blob([result.image as Uint8Array<ArrayBuffer>], { type: result.mediaType }))
      try {
        const lit = await transferLight(img, img.naturalWidth, img.naturalHeight, relit, relit.width, relit.height, photo.width, photo.height)
        if (token !== loadTokenRef.current) return
        engine.setNeuralRelitImage(lit)
      } finally {
        relit.close()
      }
      updateFlash({ enabled: true, intensity: editState.flash.enabled ? editState.flash.intensity : 85 }, true)
      const cost = result.cost !== null ? ` · $${result.cost.toFixed(3)}` : ''
      setAiRelight({ busy: false, active: true, status: `${label} light applied${cost}. Blend it with Flash intensity.` })
      renderFrame()
    } catch (error) {
      if (token !== loadTokenRef.current) return
      setAiRelight((current) => ({ ...current, busy: false, status: errorMessage(error, 'AI relight failed.') }))
    }
  }

  const handleRemoveAiRelight = (): void => {
    engineRef.current?.setNeuralRelitImage(null)
    setAiRelight({ busy: false, active: false, status: null })
    renderFrame()
  }

  const handleClearMask = (): void => {
    if (!photo || !engineRef.current) return
    const maskCanvas = initNeutralMaskCanvas(photo.width, photo.height)
    engineRef.current.setUserMaskCanvas(maskCanvas)
    renderFrame()
    setMaskRevision((v) => v + 1)
    showToast('Cleared custom mask brush strokes')
  }

  const paintMaskAtClientPoint = (clientX: number, clientY: number): void => {
    const canvas = canvasRef.current
    const maskCanvas = maskCanvasRef.current
    const engine = engineRef.current
    if (!canvas || !maskCanvas || !engine) return

    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    const nx = clamp((clientX - rect.left) / rect.width, 0, 1)
    const ny = clamp((clientY - rect.top) / rect.height, 0, 1)

    const ctx = maskCanvas.getContext('2d')
    if (!ctx) return

    const px = nx * maskCanvas.width
    const py = ny * maskCanvas.height
    const radius = Math.max(4, (maskBrush.size / 100) * Math.min(maskCanvas.width, maskCanvas.height))
    const innerStop = clamp(1 - maskBrush.softness / 100, 0.05, 0.95)
    const targetVal = maskBrush.mode === 'erase' ? 0 : 255

    const grad = ctx.createRadialGradient(px, py, radius * innerStop * 0.4, px, py, radius)
    grad.addColorStop(0, `rgba(${targetVal}, ${targetVal}, ${targetVal}, 0.65)`)
    grad.addColorStop(1, `rgba(${targetVal}, ${targetVal}, ${targetVal}, 0)`)

    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(px, py, radius, 0, Math.PI * 2)
    ctx.fill()

    engine.setUserMaskCanvas(maskCanvas)
    renderFrame()
  }

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!photo) return
    setSelectedText(null)
    const canvas = canvasRef.current
    if (!canvas) return

    if (pickingFocus) {
      const rect = canvas.getBoundingClientRect()
      const focusX = clamp((e.clientX - rect.left) / rect.width, 0.05, 0.95)
      const focusY = clamp((e.clientY - rect.top) / rect.height, 0.05, 0.95)
      updateFlash({ focusX, focusY, enabled: true }, true)
      setPickingFocus(false)
      showToast(`Flash focus pinned at ${Math.round(focusX * 100)}%, ${Math.round(focusY * 100)}%`)
      return
    }

    if (maskBrush.active && e.button === 0) {
      e.currentTarget.setPointerCapture(e.pointerId)
      paintingRef.current = true
      paintMaskAtClientPoint(e.clientX, e.clientY)
      return
    }

    if (e.button === 0) {
      e.currentTarget.setPointerCapture(e.pointerId)
      panStateRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        origX: pan.x,
        origY: pan.y
      }
    }
  }

  const updateFlashDirectionFromClientPoint = (clientX: number, clientY: number): void => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const nx = clamp((clientX - rect.left) / rect.width, 0.04, 0.96)
    const ny = clamp((clientY - rect.top) / rect.height, 0.04, 0.96)
    const { focusX, focusY } = usePhotoEditorStore.getState().editState.flash
    const lightX = clamp(Number(((nx - focusX) / 0.34).toFixed(2)), -1, 1)
    const lightY = clamp(Number(((focusY - ny) / 0.34).toFixed(2)), -1, 1)
    updateFlash({ lightX, lightY })
  }

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const canvas = canvasRef.current
    if (maskBrush.active && canvas) {
      const rect = canvas.getBoundingClientRect()
      const radiusPx = Math.max(6, (maskBrush.size / 100) * Math.min(rect.width, rect.height))
      setBrushCursor({ x: e.clientX, y: e.clientY, radiusPx })
    } else if (brushCursor) {
      setBrushCursor(null)
    }

    if (flashHandleDragRef.current) {
      updateFlashDirectionFromClientPoint(e.clientX, e.clientY)
      return
    }

    if (paintingRef.current) {
      paintMaskAtClientPoint(e.clientX, e.clientY)
      return
    }

    if (splitDragRef.current && canvas) {
      const rect = canvas.getBoundingClientRect()
      setSplitPos(clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0.02, 0.98))
      return
    }

    if (panStateRef.current.active) {
      setPan({
        x: panStateRef.current.origX + (e.clientX - panStateRef.current.startX),
        y: panStateRef.current.origY + (e.clientY - panStateRef.current.startY)
      })
    }
  }

  const handleCanvasPointerUp = (): void => {
    if (paintingRef.current) setMaskRevision((v) => v + 1)
    paintingRef.current = false
    splitDragRef.current = false
    flashHandleDragRef.current = false
    setDraggingFlashHandle(false)
    panStateRef.current.active = false
  }

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>): void => {
    if (!photo) return
    e.preventDefault()
    const factor = e.deltaY < 0 ? 1.12 : 0.89
    setZoom((z) => clamp(Number((z * factor).toFixed(3)), 0.25, 6))
  }

  /** Render this frame as JPEG, save it to <library>/Stills, then open Post to Instagram. */
  const handlePost = async (options: ExportOptions): Promise<void> => {
    const engine = engineRef.current
    if (!engine || !photo) return
    setExporting(true)
    setExportError(null)
    try {
      // Instagram takes up to 8 MB per photo: step the JPEG quality down until it fits.
      let quality = options.quality
      let bytes = (await engine.exportFullResolutionBytes(editState, { ...options, format: 'image/jpeg', quality }, textOverlayForExport)).bytes
      while (bytes.byteLength > 7.8 * 1024 * 1024 && quality > 0.6) {
        quality -= 0.08
        bytes = (await engine.exportFullResolutionBytes(editState, { ...options, format: 'image/jpeg', quality }, textOverlayForExport)).bytes
      }
      renderFrame()
      const saved = await getApi().photoAnalysis.saveStills({ name: options.fileName, images: [bytes] })
      setExportOpen(false)
      setPostSet({ paths: saved.paths, title: options.fileName })
    } catch (error) {
      setExportError(errorMessage(error, 'Could not prepare the photo for posting.'))
    } finally {
      setExporting(false)
    }
  }

  const handleExport = async (options: ExportOptions): Promise<void> => {
    const engine = engineRef.current
    if (!engine || !photo) return
    setExporting(true)
    setExportError(null)
    try {
      const api = getApi()
      if (api?.photo?.saveExport) {
        const { bytes, width, height } = await engine.exportFullResolutionBytes(editState, options, textOverlayForExport)
        renderFrame()
        const result = await api.photo.saveExport({
          bytes,
          defaultFileName: options.fileName,
          format: options.format
        })
        if (result.canceled) return
        if (!result.saved) {
          setExportError(result.error ?? 'Could not save the exported photo.')
          return
        }
        setExportOpen(false)
        showToast(`Exported ${width} × ${height} photo`)
        return
      }

      // Browser preview fallback download
      const { dataUrl, width, height } = engine.exportFullResolution(editState, options)
      renderFrame()
      const ext = options.format === 'image/png' ? 'png' : options.format === 'image/webp' ? 'webp' : 'jpg'
      const link = document.createElement('a')
      link.href = dataUrl
      link.download = `${options.fileName}.${ext}`
      link.click()
      setExportOpen(false)
      showToast(`Downloaded ${width} × ${height} photo`)
    } catch (error) {
      setExportError(errorMessage(error, 'Failed to export photo.'))
    } finally {
      setExporting(false)
    }
  }

  const showGrid = mode === 'edit' && (browsing || !photo)
  const onDropFile = (e: React.DragEvent): void => {
    e.preventDefault()
    setDraggingFile(false)
    const dropped = e.dataTransfer.files?.[0]
    if (dropped) void handleFileSelected(dropped)
  }

  const defaultExportName = photo ? `${photo.name.replace(/\.[^.]+$/, '')}-flash` : 'bridgeclip-photo'

  return (
    <div className="photo-editor">
      {/* Hidden native inputs for drag/file fallback and .cube LUT import */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/avif,.png,.jpg,.jpeg,.webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void handleFileSelected(f)
        }}
      />
      <input
        ref={cubeInputRef}
        type="file"
        accept=".cube,text/plain"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void handleFileSelected(f)
        }}
      />

      {/* ─── TOP STUDIO TOOLBAR ─────────────────────────────────────────── */}
      <header className="photo-editor-header">
        <Segmented<'edit' | 'collage'>
          label="Stills mode"
          size="sm"
          value={mode}
          onChange={setMode}
          options={[{ value: 'edit', label: 'Edit' }, { value: 'collage', label: 'Collage' }]}
        />
        {showGrid && (<>
          <div className="flex-1" />
          {photo && (
            <Button size="sm" variant="ghost" onClick={() => setBrowsing(false)} title={`Back to ${photo.name}`}>
              <span className="max-w-[220px] truncate">Back to {photo.name}</span>
            </Button>
          )}
        </>)}
        {mode === 'edit' && !showGrid && (<>
        <div className="flex min-w-0 items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            icon={<ChevronLeft className="h-3.5 w-3.5" />}
            onClick={() => setBrowsing(true)}
            tooltip="Back to all photos"
            aria-label="All photos"
          >
            {/* Always labelled, even when the toolbar drops its other labels: it is the way back. */}
            All photos
          </Button>
          <Button
            aria-label="Open Photo"
            size="sm"
            variant="ghost"
            iconOnly
            tooltip="Open another photo"
            icon={<ImagePlus className="h-3.5 w-3.5" />}
            onClick={() => void openPhotoPicker()}
          />
          
          {photo && (
            <div className="glass-chip photo-tb-meta">
              <span className="max-w-[180px] truncate font-medium text-ink">{photo.name}</span>
              <span className="photo-tb-dims font-mono text-2xs tabular text-ink-subtle">
                {photo.width}×{photo.height}
              </span>
              {faceStatus && (
                <span
                  className="photo-tb-status truncate text-2xs text-ink-subtle"
                  data-testid="photo-face-status"
                  data-state={faceStatus.state}
                  title={faceStatus.state === 'faces'
                    ? 'Flash and skin effects follow the detected people. Analysed on this computer.'
                    : 'Effects use a colour-based estimate of the subject.'}
                >
                  {faceStatus.text}
                </span>
              )}
            </div>
          )}
          {notice && (
            <Badge tone="success" icon={<Check className="h-3 w-3" />}>
              {notice}
            </Badge>
          )}
        </div>

        <div className="flex-1" />
        {photo && (<>
        <div className="photo-tb-group glass-tile">
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Zoom out"
            tooltip="Zoom out"
            disabled={!photo}
            onClick={() => setZoom((z) => clamp(Number((z / 1.25).toFixed(2)), 0.25, 6))}
            icon={<ZoomOut className="h-3.5 w-3.5" />}
          />
          <button
            type="button"
            disabled={!photo}
            onClick={() => {
              setZoom(1)
              setPan({ x: 0, y: 0 })
            }}
            title="Fit to screen"
            aria-label={`Zoom ${Math.round((canvasFit ? (canvasFit.width / photo!.width) * zoom : zoom) * 100)}%, fit to screen`}
            className="min-w-[48px] rounded-full px-2 py-1 font-mono text-2xs tabular text-ink-muted hover:bg-white/[0.06] hover:text-ink disabled:opacity-40"
          >
            {/* The real on-screen scale of the photo, not the zoom factor over the fit. */}
            {Math.round((canvasFit ? (canvasFit.width / photo!.width) * zoom : zoom) * 100)}%
          </button>
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Zoom in"
            tooltip="Zoom in"
            disabled={!photo}
            onClick={() => setZoom((z) => clamp(Number((z * 1.25).toFixed(2)), 0.25, 6))}
            icon={<ZoomIn className="h-3.5 w-3.5" />}
          />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Fit to screen"
            tooltip="Fit to screen (⌘0)"
            disabled={!photo}
            onClick={() => {
              setZoom(1)
              setPan({ x: 0, y: 0 })
            }}
            icon={<Maximize2 className="h-3.5 w-3.5" />}
          />

          <span aria-hidden className="photo-tb-sep" />

          <Button
            aria-label="Split"
            size="sm"
            variant={splitPos !== null ? 'primary' : 'ghost'}
            aria-pressed={splitPos !== null}
            tooltip="Toggle Before / After split compare"
            disabled={!photo}
            icon={<Columns2 className="h-3.5 w-3.5" />}
            onClick={() => setSplitPos((p) => (p === null ? 0.5 : null))}
          >
            <span className="photo-tb-label">Split</span>
          </Button>
          <Button
            aria-label="Original"
            size="sm"
            variant={holdingOriginal ? 'primary' : 'ghost'}
            tooltip="Hold to compare Original (or hold \\)"
            disabled={!photo}
            icon={<Eye className="h-3.5 w-3.5" />}
            onPointerDown={() => setHoldingOriginal(true)}
            onPointerUp={() => setHoldingOriginal(false)}
            onPointerLeave={() => setHoldingOriginal(false)}
          >
            <span className="photo-tb-label">Original</span>
          </Button>
          <Button
            aria-label="Mask"
            size="sm"
            variant={maskBrush.active ? 'primary' : 'ghost'}
            aria-pressed={maskBrush.active}
            tooltip="Toggle selective Flash mask brush / eraser"
            disabled={!photo}
            icon={<Paintbrush className="h-3.5 w-3.5" />}
            onClick={() => {
              const next = !maskBrush.active
              updateMaskBrush({ active: next, showOverlay: next })
              if (next) setTab('flash')
            }}
          >
            <span className="photo-tb-label">Mask</span>
          </Button>
          <Button
            aria-label="Add text"
            size="sm"
            variant={tab === 'text' ? 'secondary' : 'ghost'}
            tooltip="Add a text box over the photo"
            disabled={!photo}
            icon={<Type className="h-3.5 w-3.5" />}
            onClick={() => addText(null)}
          >
            <span className="photo-tb-label">Text</span>
          </Button>
        </div>

        <div className="photo-tb-group glass-tile">
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Copy Recipe"
            tooltip="Copy edit recipe (⇧⌘C)"
            disabled={!photo}
            onClick={() => void handleCopyRecipe()}
            icon={<Copy className="h-3.5 w-3.5" />}
          />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Paste Recipe"
            tooltip="Paste edit recipe (⇧⌘V)"
            disabled={!photo}
            onClick={() => void handlePasteRecipe()}
            icon={<ClipboardPaste className="h-3.5 w-3.5" />}
          />
          <span aria-hidden className="photo-tb-sep" />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Undo"
            tooltip="Undo (⌘Z)"
            disabled={!photo || past.length === 0}
            onClick={undo}
            icon={<Undo2 className="h-3.5 w-3.5" />}
          />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Redo"
            tooltip="Redo (⇧⌘Z)"
            disabled={!photo || future.length === 0}
            onClick={redo}
            icon={<Redo2 className="h-3.5 w-3.5" />}
          />
          <Button
            aria-label="Reset"
            size="sm"
            variant="ghost"
            tooltip="Reset all photo edits"
            disabled={!photo}
            icon={<RotateCcw className="h-3.5 w-3.5" />}
            onClick={() => {
              resetAll(true)
              handleClearMask()
              engineRef.current?.setNeuralRelitImage(null)
              setRelightStatus(null)
              setAiRelight({ busy: false, active: false, status: null })
            }}
          >
            <span className="photo-tb-label">Reset</span>
          </Button>
        </div>
        </>)}
        <Button
          size="sm"
          variant="primary"
          disabled={!photo}
          icon={<Download className="h-3.5 w-3.5" />}
          onClick={() => {
            setExportError(null)
            setExportOpen(true)
          }}
        >
          Export
        </Button>
        </>)}
      </header>

      {engineError && (
        <Callout tone="danger" onDismiss={() => setEngineError(null)}>
          {engineError}
        </Callout>
      )}

      {/* ─── MAIN WORKSPACE: INTERACTIVE STAGE + RIGHT INSPECTOR ────────── */}
      {/* Kept mounted in Edit so the collage (and its link to the Edit photo) survives switching back and forth. */}
      <CollageComposer
        active={mode === 'collage'}
        editPhoto={photo ? { key: photo, id: photo.key, version: editVersion } : null}
        getCurrentStill={getCurrentStill}
        incoming={collageIncoming}
      />

      {/* Library: every recent photo, newest first. Picking one opens the editor. */}
      {showGrid && (
        <div
          className={cn('photo-library glass', draggingFile && 'dragging')}
          onDragOver={(e) => {
            e.preventDefault()
            setDraggingFile(true)
          }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDraggingFile(false) }}
          onDrop={onDropFile}
        >
          <div className="photo-library-scroll">
          <RecentMediaBrowser
            className="recent-media--library"
            kind="photo"
            title="All photos"
            description="Recent photos on this Mac, newest first. Pick one to edit, ⌘-click several to make a collage, or drop a photo here."
            storageKey="stills"
            pageSize={48}
            autoLoadMore
            busyPath={openingRecent}
            onPick={(item) => void openRecentPhoto(item)}
            selectable
            selectionActions={(selected, clear) => (
              <Button size="sm" variant="primary" loading={makingCollage} icon={<LayoutGrid className="h-3.5 w-3.5" />}
                disabled={selected.length < 2} tooltip={selected.length < 2 ? 'Pick at least two photos' : `Open Collage with these ${selected.length} photos`}
                onClick={() => void makeCollage(selected, clear)}>
                Make collage
              </Button>
            )}
            actions={(
              <Button
                aria-label="Open Photo"
                size="sm"
                iconOnly
                tooltip="Open a photo from disk (or drop one here)"
                icon={<ImagePlus className="h-3.5 w-3.5" />}
                onClick={() => void openPhotoPicker()}
              />
            )}
          />
          </div>
          {draggingFile && (
            <div className="photo-library-drop" aria-hidden>
              <div className="glass-thick rounded-2xl px-5 py-3 text-sm font-medium text-ink">Drop to open this photo</div>
            </div>
          )}
        </div>
      )}

      {/* Kept mounted in collage mode and in the library so the WebGL engine and the open photo survive. */}
      <div className="photo-editor-workspace" style={mode === 'collage' || showGrid ? { display: 'none' } : undefined}>
        <div
          ref={stageRef}
          className={cn(
            'photo-editor-stage glass-well',
            draggingFile && 'dragging',
            pickingFocus ? 'cursor-crosshair' : maskBrush.active ? 'cursor-none' : photo ? 'cursor-grab active:cursor-grabbing' : ''
          )}
          onWheel={handleWheel}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerLeave={() => {
            setBrushCursor(null)
            handleCanvasPointerUp()
          }}
          onDoubleClick={() => {
            if (!maskBrush.active && !pickingFocus && photo) {
              setZoom(1)
              setPan({ x: 0, y: 0 })
            }
          }}
          onDragOver={(e) => {
            e.preventDefault()
            setDraggingFile(true)
          }}
          onDragLeave={() => setDraggingFile(false)}
          onDrop={onDropFile}
        >
          {/* WebGL2 Canvas stays mounted so context is ready immediately upon load */}
          <div
            className={cn('photo-editor-canvas-wrap', !photo && 'pointer-events-none absolute opacity-0')}
            style={{ transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` }}
          >
            <canvas
              ref={canvasRef}
              aria-label="Photo editor GPU preview canvas"
              style={canvasFit ? { width: canvasFit.width, height: canvasFit.height } : { maxWidth: '100%', maxHeight: '100%' }}
            />
            {photo && <canvas ref={textCanvasRef} className="photo-text-canvas" aria-hidden />}
            {photo && canvasFit && (
              <TextOverlay
                className={cn((maskBrush.active || pickingFocus) && 'pointer-events-none [&_*]:!pointer-events-none')}
                layers={textLayers}
                page={textPage}
                selectedId={selectedText}
                editingId={editingText}
                guides={{ x: [0, 0.5, 1], y: [0, 0.5, 1] }}
                fontsVersion={textFontsReady}
                onSelect={(id) => { setSelectedText(id); if (id) setTab('text') }}
                onEdit={endTextEditing}
                onChange={changeText}
                onDelete={deleteText}
                onDuplicate={duplicateText}
              />
            )}

            {/* Draggable Before/After Split Divider */}
            {photo && splitPos !== null && !holdingOriginal && (
              <>
                <div className="photo-split-line" style={{ left: `${splitPos * 100}%` }} />
                <button
                  type="button"
                  aria-label="Drag Before and After split divider"
                  className="photo-split-handle"
                  style={{ left: `${splitPos * 100}%` }}
                  onPointerDown={(e) => {
                    e.stopPropagation()
                    splitDragRef.current = true
                    stageRef.current?.setPointerCapture(e.pointerId)
                  }}
                >
                  <Columns2 className="h-3.5 w-3.5" />
                </button>
              </>
            )}

            {/* Interactive On-Canvas Flash Direction Handle */}
            {photo && editState.flash.enabled && !maskBrush.active && !pickingFocus && !holdingOriginal && (() => {
              const handleX = clamp(editState.flash.focusX + editState.flash.lightX * 0.34, 0.06, 0.94) * 100
              const handleY = clamp(editState.flash.focusY - editState.flash.lightY * 0.34, 0.06, 0.94) * 100
              const anchorX = clamp(editState.flash.focusX, 0.05, 0.95) * 100
              const anchorY = clamp(editState.flash.focusY, 0.05, 0.95) * 100
              return (
                <>
                  <svg
                    aria-hidden
                    className={cn('photo-flash-guide-svg', draggingFlashHandle && 'active')}
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                  >
                    <line
                      x1={anchorX}
                      y1={anchorY}
                      x2={handleX}
                      y2={handleY}
                      stroke="currentColor"
                      strokeWidth="0.35"
                      strokeDasharray="1.4 1.2"
                    />
                    <circle cx={anchorX} cy={anchorY} r="0.6" fill="currentColor" />
                  </svg>
                  <button
                    type="button"
                    data-testid="flash-direction-handle"
                    aria-label="Drag flash light direction"
                    title="Drag to adjust 3D flash direction (double-click to center)"
                    className={cn('photo-flash-handle', draggingFlashHandle && 'dragging')}
                    style={{ left: `${handleX}%`, top: `${handleY}%` }}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      pushHistorySnapshot()
                      flashHandleDragRef.current = true
                      setDraggingFlashHandle(true)
                      stageRef.current?.setPointerCapture(e.pointerId)
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      updateFlash(
                        {
                          lightX: DEFAULT_FLASH_SETTINGS.lightX,
                          lightY: DEFAULT_FLASH_SETTINGS.lightY,
                          lightZ: DEFAULT_FLASH_SETTINGS.lightZ
                        },
                        true
                      )
                      showToast('Flash direction centered')
                    }}
                    onKeyDown={(e) => {
                      const step = 0.1
                      if (e.key === 'ArrowLeft') {
                        e.preventDefault()
                        updateFlash({ lightX: clamp(Number((editState.flash.lightX - step).toFixed(2)), -1, 1) }, true)
                      } else if (e.key === 'ArrowRight') {
                        e.preventDefault()
                        updateFlash({ lightX: clamp(Number((editState.flash.lightX + step).toFixed(2)), -1, 1) }, true)
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault()
                        updateFlash({ lightY: clamp(Number((editState.flash.lightY + step).toFixed(2)), -1, 1) }, true)
                      } else if (e.key === 'ArrowDown') {
                        e.preventDefault()
                        updateFlash({ lightY: clamp(Number((editState.flash.lightY - step).toFixed(2)), -1, 1) }, true)
                      } else if (e.key === '0' || e.key === 'Home') {
                        e.preventDefault()
                        updateFlash(
                          {
                            lightX: DEFAULT_FLASH_SETTINGS.lightX,
                            lightY: DEFAULT_FLASH_SETTINGS.lightY,
                            lightZ: DEFAULT_FLASH_SETTINGS.lightZ
                          },
                          true
                        )
                      }
                    }}
                  >
                    <Sun className="h-3.5 w-3.5" />
                  </button>
                </>
              )
            })()}

            {/* Flash Focus Anchor Indicator when picking focus */}
            {photo && pickingFocus && (
              <div
                aria-hidden
                className="pointer-events-none absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent bg-accent/20"
                style={{
                  left: `${editState.flash.focusX * 100}%`,
                  top: `${editState.flash.focusY * 100}%`
                }}
              />
            )}
          </div>

          {/* Floating status chips over canvas */}
          {photo && (holdingOriginal || splitPos !== null) && (
            <div className="pointer-events-none absolute left-4 top-4 z-20 flex items-center gap-2">
              {holdingOriginal ? (
                <span className="glass-chip rounded-full px-2.5 py-1 text-2xs font-medium text-ink">Original</span>
              ) : (
                <>
                  <span className="glass-chip rounded-full px-2.5 py-1 text-2xs font-medium text-ink">Before</span>
                  <span className="glass-chip rounded-full px-2.5 py-1 text-2xs font-medium text-ink">After</span>
                </>
              )}
            </div>
          )}

          {analyzingFlash && (
            <div className="glass-thick absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full px-4 py-2 text-xs text-ink">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
              <span>Running Spotlight subject &amp; contour pass…</span>
            </div>
          )}

          {/* Drag-over highlight when a photo is already open */}
          {photo && draggingFile && (
            <div className="glass-chip pointer-events-none absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-full px-4 py-2">
              <p className="text-xs font-medium text-ink">Drop to open this photo or .cube LUT</p>
            </div>
          )}
        </div>

        {/* Live Brush Cursor Ring */}
        {brushCursor && maskBrush.active && (
          <div
            aria-hidden
            className="photo-brush-cursor"
            style={{
              left: brushCursor.x,
              top: brushCursor.y,
              width: brushCursor.radiusPx * 2,
              height: brushCursor.radiusPx * 2
            }}
          />
        )}

        {/* Right Inspector: a floating glass pane; PhotoInspector fills it and scrolls inside. */}
        <div className="photo-editor-inspector-pane glass">
        <PhotoInspector
          tab={tab}
          onTabChange={setTab}
          hasImage={Boolean(photo)}
          thumbnails={thumbnails}
          analyzingFlash={analyzingFlash}
          relightStatus={relightStatus}
          aiRelight={{
            hasImage: Boolean(photo),
            busy: aiRelight.busy,
            active: aiRelight.active,
            status: aiRelight.status,
            onRun: (preset, model, note) => void handleAiRelight(preset, model, note),
            onRemove: handleRemoveAiRelight
          }}
          pickingFocus={pickingFocus}
          onTogglePickFocus={() => setPickingFocus((v) => !v)}
          onResetFocus={() => {
            const analysis = autoAnalysisRef.current
            updateFlash(
              {
                focusX: analysis?.focusX ?? 0.5,
                focusY: analysis?.focusY ?? 0.42,
                focusRadius: analysis?.focusRadius ?? 0.48
              },
              true
            )
            setPickingFocus(false)
          }}
          onResetFlashDirection={() => {
            updateFlash(
              {
                lightX: DEFAULT_FLASH_SETTINGS.lightX,
                lightY: DEFAULT_FLASH_SETTINGS.lightY,
                lightZ: DEFAULT_FLASH_SETTINGS.lightZ
              },
              true
            )
            showToast('Flash direction centered')
          }}
          onRunFlashAnalysis={() => void handleRunFlashAnalysis()}
          onClearMask={handleClearMask}
          onImportCube={() => cubeInputRef.current?.click()}
          textPanel={(
            <TextInspector
              layers={textLayers}
              selectedId={selectedText}
              page={textPage}
              where="over the photo"
              disabled={!photo}
              onSelect={(id) => { setSelectedText(id); setEditingText(null) }}
              onAdd={addText}
              onChange={(id, patch) => changeText(id, patch, true)}
              onDelete={deleteText}
              onDuplicate={duplicateText}
              onReorder={(id, order) => setTextLayers((cur) => reorderLayer(cur, id, order))}
            />
          )}
        />
        </div>
      </div>

      {exportOpen && photo && (
        <PhotoExportDialog
          defaultName={defaultExportName}
          width={photo.width}
          height={photo.height}
          exporting={exporting}
          error={exportError}
          onExport={handleExport}
          onPost={handlePost}
          onClose={() => setExportOpen(false)}
        />
      )}

      {postSet && <PhotoPostDialog imagePaths={postSet.paths} title={postSet.title} onClose={() => setPostSet(null)} />}
    </div>
  )
}
