import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from '../../lib/utils'
import { getTextFont, textFontFamily, nearestWeight, hasItalic } from '../../lib/text/fonts'
import { layerFontPx, measureTextLayer, normAngle, snapAngle, snapBox, type TextLayer, type TextPage } from '../../lib/text/layers'
import './text-tool.css'

export interface TextOverlayProps {
  layers: readonly TextLayer[]
  page: TextPage
  selectedId: string | null
  editingId: string | null
  onSelect: (id: string | null) => void
  onEdit: (id: string | null) => void
  /** `commit` is false while a drag is in progress and true when it ends. */
  onChange: (id: string, patch: Partial<TextLayer>, commit: boolean) => void
  onDelete: (id: string) => void
  onDuplicate: (id: string) => void
  /** Guide lines (page fractions) that boxes snap to while dragging; none in Edit unless given. */
  guides?: { x: number[]; y: number[] }
  /**
   * Horizontal spans (page fractions) a dragged box must stay inside, e.g. each slide's
   * area clear of Instagram's profile-grid crop. None: anywhere.
   */
  safeSpans?: readonly [number, number][]
  /** Vertical band (page fractions) a dragged box must stay inside: a Story's area clear of Instagram's bars. */
  safeBand?: readonly [number, number]
  /** Bumped when fonts finish loading, so boxes re-measure. */
  fontsVersion?: number
  className?: string
}

type Drag =
  | { kind: 'move'; id: string; pointer: number; startX: number; startY: number; x0: number; y0: number; moved: boolean }
  | { kind: 'scale'; id: string; pointer: number; d0: number; size0: number; w0: number }
  | { kind: 'width'; id: string; pointer: number; side: 1 | -1 }
  | { kind: 'rotate'; id: string; pointer: number }

const SNAP_PX = 6

/**
 * On-canvas handles for text layers: drag to move (snapping to guides), corners to scale,
 * sides to change the wrap width, the top knob to rotate, double-click to type in place.
 * The text itself is drawn by the canvas underneath; this layer only frames it, except
 * while typing, when an editable copy styled like the canvas text takes its place.
 */
export function TextOverlay({ layers, page, selectedId, editingId, onSelect, onEdit, onChange, onDelete, onDuplicate, guides, safeSpans, safeBand, fontsVersion = 0, className }: TextOverlayProps): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<Drag | null>(null)
  const [activeGuides, setActiveGuides] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] })
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  const sizes = useMemo(() => {
    const out: Record<string, { w: number; h: number }> = {}
    for (const l of layers) out[l.id] = measureTextLayer(l, page)
    return out
  }, [layers, page.w, page.h, fontsVersion])

  // CSS pixels per page pixel, from the overlay's laid-out size (outer CSS transforms excluded).
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const update = (): void => setBox({ w: el.offsetWidth, h: el.offsetHeight })
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const cssScale = box ? box.w / page.w : 0

  /** Pointer position in page fractions (works under any CSS transform, e.g. Edit's zoom). */
  const toPage = (clientX: number, clientY: number): { x: number; y: number } => {
    const r = rootRef.current?.getBoundingClientRect()
    if (!r || r.width === 0 || r.height === 0) return { x: 0, y: 0 }
    return { x: (clientX - r.left) / r.width, y: (clientY - r.top) / r.height }
  }
  /** Screen pixels per page fraction on each axis. */
  const screenPerUnit = (): { x: number; y: number } => {
    const r = rootRef.current?.getBoundingClientRect()
    return { x: r?.width || 1, y: r?.height || 1 }
  }

  const onMove = (e: React.PointerEvent): void => {
    const d = dragRef.current
    if (!d || d.pointer !== e.pointerId) return
    const layer = layers.find((l) => l.id === d.id)
    if (!layer) return
    const p = toPage(e.clientX, e.clientY)
    const aspect = page.w / page.h
    if (d.kind === 'move') {
      let x = d.x0 + (p.x - d.startX), y = d.y0 + (p.y - d.startY)
      if (!d.moved && Math.hypot((p.x - d.startX) * screenPerUnit().x, (p.y - d.startY) * screenPerUnit().y) < 2) return
      d.moved = true
      const size = sizes[layer.id]
      if (guides && size && !e.altKey) {
        const unit = screenPerUnit()
        const straight = Math.abs(normAngle(layer.rotation)) < 0.01
        // Rotated boxes snap by their centre only.
        const w = straight ? size.w / page.w : 0, h = straight ? size.h / page.h : 0
        const s = snapBox(x, y, w, h, guides, { x: SNAP_PX / unit.x, y: SNAP_PX / unit.y })
        x = s.x; y = s.y
        setActiveGuides({ x: s.guidesX, y: s.guidesY })
      }
      if (safeSpans && safeSpans.length > 0 && size) {
        // Keep the whole (turned) box inside the span it is in, or the nearest one.
        const t = (layer.rotation * Math.PI) / 180
        const half = (size.w * Math.abs(Math.cos(t)) + size.h * Math.abs(Math.sin(t))) / 2 / page.w
        const span = safeSpans.find(([lo, hi]) => x >= lo && x <= hi)
          ?? safeSpans.reduce((a, b) => (Math.min(Math.abs(x - b[0]), Math.abs(x - b[1])) < Math.min(Math.abs(x - a[0]), Math.abs(x - a[1])) ? b : a))
        const [lo, hi] = span
        x = hi - lo >= half * 2 ? Math.min(Math.max(x, lo + half), hi - half) : (lo + hi) / 2
      }
      if (safeBand && size) {
        const t = (layer.rotation * Math.PI) / 180
        const half = (size.w * Math.abs(Math.sin(t)) + size.h * Math.abs(Math.cos(t))) / 2 / page.h
        const [lo, hi] = safeBand
        y = hi - lo >= half * 2 ? Math.min(Math.max(y, lo + half), hi - half) : (lo + hi) / 2
      }
      onChange(d.id, { x, y }, false)
    } else if (d.kind === 'scale') {
      const dx = (p.x - layer.x) * aspect, dy = p.y - layer.y
      const ratio = Math.max(0.05, Math.hypot(dx, dy) / Math.max(1e-6, d.d0))
      onChange(d.id, { size: Math.max(0.002, d.size0 * ratio), w: Math.max(0.02, d.w0 * ratio) }, false)
    } else if (d.kind === 'width') {
      // Distance from the centre along the box's own x axis; the box grows about its centre.
      const t = (layer.rotation * Math.PI) / 180
      const dx = (p.x - layer.x) * page.w, dy = (p.y - layer.y) * page.h
      const along = dx * Math.cos(t) + dy * Math.sin(t)
      const half = Math.max(layerFontPx(layer, page) * 0.6, along * d.side)
      onChange(d.id, { w: (half * 2) / page.w }, false)
    } else {
      const dx = (p.x - layer.x) * page.w, dy = (p.y - layer.y) * page.h
      const deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90
      onChange(d.id, { rotation: normAngle(snapAngle(deg, 4, e.shiftKey ? 15 : undefined)) }, false)
    }
  }
  const onUp = (e: React.PointerEvent): void => {
    const d = dragRef.current
    if (!d || d.pointer !== e.pointerId) return
    dragRef.current = null
    setActiveGuides({ x: [], y: [] })
    const layer = layers.find((l) => l.id === d.id)
    if (layer) onChange(d.id, {}, true)
  }

  const start = (e: React.PointerEvent, drag: Drag): void => {
    e.stopPropagation()
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    dragRef.current = drag
  }

  return (
    <div ref={rootRef} className={cn('text-overlay', className)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      {activeGuides.x.map((g) => <span key={`gx${g}`} aria-hidden className="text-guide text-guide-x" style={{ left: `${g * 100}%` }} />)}
      {activeGuides.y.map((g) => <span key={`gy${g}`} aria-hidden className="text-guide text-guide-y" style={{ top: `${g * 100}%` }} />)}
      {cssScale > 0 && layers.map((layer) => {
        const size = sizes[layer.id] ?? { w: 0, h: 0 }
        const selected = layer.id === selectedId
        const editing = layer.id === editingId
        const w = size.w * cssScale, h = size.h * cssScale
        return (
          <div
            key={layer.id}
            role="button"
            tabIndex={0}
            aria-label={`Text: ${layer.text.slice(0, 40) || 'empty'}`}
            aria-pressed={selected}
            data-text-id={layer.id}
            className={cn('text-box', selected && 'selected', editing && 'editing')}
            style={{
              left: layer.x * page.w * cssScale - w / 2,
              top: layer.y * page.h * cssScale - h / 2,
              width: w,
              height: h,
              transform: layer.rotation ? `rotate(${layer.rotation}deg)` : undefined
            }}
            onPointerDown={(e) => {
              if (editing) { e.stopPropagation(); return }
              onSelect(layer.id)
              const p = toPage(e.clientX, e.clientY)
              start(e, { kind: 'move', id: layer.id, pointer: e.pointerId, startX: p.x, startY: p.y, x0: layer.x, y0: layer.y, moved: false })
              ;(e.currentTarget as HTMLElement).focus({ preventScroll: true })
            }}
            onDoubleClick={(e) => { e.stopPropagation(); onSelect(layer.id); onEdit(layer.id) }}
            onKeyDown={(e) => {
              if (editing) return
              const nudge = (e.shiftKey ? 10 : 1)
              const keys: Record<string, () => void> = {
                Delete: () => onDelete(layer.id),
                Backspace: () => onDelete(layer.id),
                Enter: () => onEdit(layer.id),
                Escape: () => onSelect(null),
                ArrowLeft: () => onChange(layer.id, { x: layer.x - nudge / page.w }, true),
                ArrowRight: () => onChange(layer.id, { x: layer.x + nudge / page.w }, true),
                ArrowUp: () => onChange(layer.id, { y: layer.y - nudge / page.h }, true),
                ArrowDown: () => onChange(layer.id, { y: layer.y + nudge / page.h }, true)
              }
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); e.stopPropagation(); onDuplicate(layer.id); return }
              const run = keys[e.key]
              if (run) { e.preventDefault(); e.stopPropagation(); run() }
            }}
          >
            {editing && <InlineEditor layer={layer} page={page} cssScale={cssScale} onChange={(text) => onChange(layer.id, { text }, false)} onDone={() => onEdit(null)} />}
            {selected && !editing && (
              <>
                {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                  <span
                    key={corner}
                    className={cn('text-handle text-handle-corner', `text-handle-${corner}`)}
                    aria-hidden
                    onPointerDown={(e) => {
                      const aspect = page.w / page.h
                      const p = toPage(e.clientX, e.clientY)
                      start(e, { kind: 'scale', id: layer.id, pointer: e.pointerId, d0: Math.hypot((p.x - layer.x) * aspect, p.y - layer.y), size0: layer.size, w0: layer.w })
                    }}
                  />
                ))}
                {([['w', -1], ['e', 1]] as const).map(([side, sign]) => (
                  <span key={side} className={cn('text-handle text-handle-side', `text-handle-${side}`)} aria-hidden
                    onPointerDown={(e) => start(e, { kind: 'width', id: layer.id, pointer: e.pointerId, side: sign })} />
                ))}
                <span className="text-handle-stem" aria-hidden />
                <span className="text-handle text-handle-rotate" aria-hidden title="Drag to rotate (Shift: 15° steps)"
                  onPointerDown={(e) => start(e, { kind: 'rotate', id: layer.id, pointer: e.pointerId })}
                  onDoubleClick={(e) => { e.stopPropagation(); onChange(layer.id, { rotation: 0 }, true) }} />
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** The editable copy shown while typing: same font, size, spacing and colour as the canvas text. */
function InlineEditor({ layer, page, cssScale, onChange, onDone }: { layer: TextLayer; page: TextPage; cssScale: number; onChange: (text: string) => void; onDone: () => void }): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus({ preventScroll: true })
    el.select()
  }, [])
  const font = getTextFont(layer.fontId)
  const px = layerFontPx(layer, page) * cssScale
  const weight = nearestWeight(font, layer.weight)
  return (
    <textarea
      ref={ref}
      className="text-inline-editor"
      aria-label="Edit text"
      value={layer.text}
      spellCheck={false}
      style={{
        fontFamily: textFontFamily(font),
        fontWeight: weight,
        fontStyle: layer.italic && hasItalic(font, weight) ? 'italic' : 'normal',
        fontSize: px,
        lineHeight: `${layer.lineHeight * px}px`,
        letterSpacing: `${layer.letterSpacing}em`,
        textAlign: layer.align,
        textTransform: layer.uppercase ? 'uppercase' : 'none',
        color: layer.color,
        caretColor: layer.color
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onDone}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); onDone() }
      }}
    />
  )
}
