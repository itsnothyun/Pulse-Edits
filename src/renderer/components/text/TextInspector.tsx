import { useMemo } from 'react'
import { AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowUp, BringToFront, Copy, Italic, Pipette, Plus, SendToBack, Trash2, Type } from 'lucide-react'
import { cn } from '../../lib/utils'
import { crispSizes, getTextFont, hasItalic, nearestWeight, snapCrispSize, textFontFamily } from '../../lib/text/fonts'
import { applyPresetStyle, DEFAULT_HIGHLIGHT, DEFAULT_OUTLINE, DEFAULT_SHADOW, layerFontPx, TEXT_PRESETS, type TextAlign, type TextLayer, type TextPage, type TextPreset } from '../../lib/text/layers'
import { Button } from '../ui/Button'
import { Segmented } from '../ui/Segmented'
import { Select } from '../ui/Select'
import { Switch } from '../ui/Switch'
import { PhotoSlider } from '../photo/PhotoSlider'
import { FontPicker } from './FontPicker'
import './text-tool.css'

export type LayerOrder = 'front' | 'forward' | 'backward' | 'back'

interface TextInspectorProps {
  layers: readonly TextLayer[]
  selectedId: string | null
  page: TextPage
  onSelect: (id: string | null) => void
  /** Add a box: plain, or from a preset. */
  onAdd: (preset: TextPreset | null) => void
  onChange: (id: string, patch: Partial<TextLayer>) => void
  onDelete: (id: string) => void
  onDuplicate: (id: string) => void
  onReorder: (id: string, order: LayerOrder) => void
  /** Where the boxes go, for the empty state ("over the photo" / "on the page"). */
  where?: string
  disabled?: boolean
}

const SWATCHES = ['#ffffff', '#111111', '#f5e7a1', '#ff3d2e', '#ff8a1f', '#d7ff3a', '#3a7bff', '#e8336d']
const WEIGHT_NAMES: Record<number, string> = { 100: 'Thin', 200: 'Extra light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold', 800: 'Extra bold', 900: 'Black' }

type EyeDropperCtor = new () => { open: () => Promise<{ sRGBHex: string }> }
function eyeDropper(): EyeDropperCtor | null {
  return typeof window !== 'undefined' && 'EyeDropper' in window ? (window as unknown as { EyeDropper: EyeDropperCtor }).EyeDropper : null
}

/** A colour row: swatches, a custom colour and (where the platform has one) an eyedropper. */
function ColorRow({ label, value, onChange, swatches = SWATCHES }: { label: string; value: string; onChange: (c: string) => void; swatches?: string[] }): React.JSX.Element {
  const Dropper = eyeDropper()
  const hex = /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff'
  return (
    <div className="flex items-center gap-1.5">
      <div className="flex min-w-0 flex-1 flex-wrap gap-1">
        {swatches.map((c) => (
          <button key={c} type="button" className={cn('text-swatch', value.toLowerCase() === c && 'selected')} style={{ background: c }}
            aria-label={`${label} ${c}`} aria-pressed={value.toLowerCase() === c} onClick={() => onChange(c)} />
        ))}
      </div>
      <input type="color" className="text-color-input" aria-label={`Custom ${label.toLowerCase()}`} value={hex} onChange={(e) => onChange(e.target.value)} />
      {Dropper && (
        <Button size="sm" variant="ghost" iconOnly aria-label={`Pick ${label.toLowerCase()} from the screen`} tooltip="Eyedropper: pick a colour from the photo"
          icon={<Pipette className="h-3.5 w-3.5" />}
          onClick={() => { void new Dropper().open().then((r) => onChange(r.sRGBHex.toLowerCase())).catch(() => undefined) }} />
      )}
    </div>
  )
}

/** A switchable effect (shadow, outline, highlight) with its controls underneath when on. */
function Effect({ title, on, onToggle, children }: { title: string; on: boolean; onToggle: (v: boolean) => void; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-ink-muted">{title}</span>
        <Switch checked={on} onChange={onToggle} label={title} />
      </div>
      {on && <div className="space-y-2 pl-0.5">{children}</div>}
    </div>
  )
}

/**
 * Text tool controls: add (plain or from a style preset), the list of boxes with their
 * stacking order, and every style of the selected box.
 */
export function TextInspector({ layers, selectedId, page, onSelect, onAdd, onChange, onDelete, onDuplicate, onReorder, where = 'on the page', disabled }: TextInspectorProps): React.JSX.Element {
  const layer = layers.find((l) => l.id === selectedId) ?? null
  const set = (patch: Partial<TextLayer>): void => { if (layer) onChange(layer.id, patch) }
  const font = layer ? getTextFont(layer.fontId) : null
  const weight = layer && font ? nearestWeight(font, layer.weight) : 400
  const px = layer ? layerFontPx(layer, page) : 0
  const crisp = Boolean(layer?.crisp && font?.pixelEm)
  const sizes = useMemo(() => (font && crisp ? crispSizes(font, 6, Math.max(64, page.h * 0.5)) : []), [font, crisp, page.h])
  // Biggest size worth offering: half the page height.
  const maxPx = Math.max(64, Math.round(page.h * 0.5))
  const listed = [...layers].reverse() // top of the stack first

  return (
    <div className="text-inspector space-y-3">
      <section className="glass-tile space-y-2.5 rounded-xl p-3" aria-label="Add text">
        <div className="flex items-center justify-between gap-2">
          <span className="eyebrow">Text</span>
          <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} disabled={disabled} onClick={() => onAdd(null)}>Add text</Button>
        </div>
        <p className="text-2xs text-ink-subtle">Or start from a style:</p>
        <div className="text-presets" role="group" aria-label="Text styles">
          {TEXT_PRESETS.map((p) => {
            const f = getTextFont(p.style.fontId)
            return (
              <button
                key={p.id}
                type="button"
                disabled={disabled}
                className="text-preset glass-tile glass-tile-hover"
                title={`Add a ${p.name} box`}
                aria-label={`Add ${p.name}`}
                onClick={() => onAdd(p)}
              >
                <span className="text-preset-sample" style={{
                  fontFamily: textFontFamily(f), fontWeight: nearestWeight(f, p.style.weight ?? 400),
                  fontStyle: p.style.italic && hasItalic(f, p.style.weight ?? 400) ? 'italic' : 'normal',
                  textTransform: p.style.uppercase ? 'uppercase' : 'none', letterSpacing: `${p.style.letterSpacing ?? 0}em`,
                  color: p.style.highlight ? p.style.color : undefined,
                  background: p.style.highlight?.color,
                  borderRadius: p.style.highlight ? `${Math.min(1, p.style.highlight.radius) * 0.6}em` : undefined,
                  padding: p.style.highlight ? '0.1em 0.4em' : undefined,
                  WebkitTextStroke: p.style.outline ? `0.5px ${p.style.outline.color}` : undefined
                }}>{p.name}</span>
              </button>
            )
          })}
        </div>
      </section>

      {layers.length > 0 && (
        <section className="glass-tile space-y-1.5 rounded-xl p-3" aria-label="Text boxes">
          <p className="eyebrow">Boxes · top first</p>
          <ul className="text-layer-list">
            {listed.map((l, i) => {
              const f = getTextFont(l.fontId)
              return (
                <li key={l.id}>
                  <button type="button" className={cn('text-layer-row', l.id === selectedId && 'selected')} aria-pressed={l.id === selectedId} onClick={() => onSelect(l.id === selectedId ? null : l.id)}>
                    <Type className="h-3 w-3 shrink-0 text-ink-subtle" />
                    <span className="min-w-0 flex-1 truncate" style={{ fontFamily: textFontFamily(f) }}>{l.text.split('\n')[0] || 'Empty'}</span>
                    <span className="text-2xs text-ink-faint">{i === 0 ? 'top' : ''}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {!layer && layers.length === 0 && (
        <p className="px-1 text-2xs leading-relaxed text-ink-subtle">Add a text box {where}. Drag it to move, pull a corner to scale, the sides to rewrap and the top knob to rotate. Double-click to type.</p>
      )}

      {layer && font && (
        <section className="glass-tile space-y-3 rounded-xl p-3" aria-label="Selected text style">
          <div className="flex items-center justify-between gap-1">
            <p className="eyebrow">Style</p>
            <div className="flex items-center gap-0.5">
              <Button size="sm" variant="ghost" iconOnly aria-label="Bring to front" tooltip="Bring to front" icon={<BringToFront className="h-3.5 w-3.5" />} onClick={() => onReorder(layer.id, 'front')} />
              <Button size="sm" variant="ghost" iconOnly aria-label="Bring forward" tooltip="Bring forward" icon={<ArrowUp className="h-3.5 w-3.5" />} onClick={() => onReorder(layer.id, 'forward')} />
              <Button size="sm" variant="ghost" iconOnly aria-label="Send backward" tooltip="Send backward" icon={<ArrowDown className="h-3.5 w-3.5" />} onClick={() => onReorder(layer.id, 'backward')} />
              <Button size="sm" variant="ghost" iconOnly aria-label="Send to back" tooltip="Send to back" icon={<SendToBack className="h-3.5 w-3.5" />} onClick={() => onReorder(layer.id, 'back')} />
              <Button size="sm" variant="ghost" iconOnly aria-label="Duplicate text" tooltip="Duplicate (⌘D)" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => onDuplicate(layer.id)} />
              <Button size="sm" variant="ghost" iconOnly aria-label="Delete text" tooltip="Delete (⌫)" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => onDelete(layer.id)} />
            </div>
          </div>

          <textarea className="text-inspector-input" aria-label="Text" rows={Math.min(4, Math.max(1, layer.text.split('\n').length))} value={layer.text}
            onChange={(e) => set({ text: e.target.value })} />

          <Select size="sm" title="Restyle this box with a preset" value="" placeholder="Restyle as…"
            options={TEXT_PRESETS.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(id) => { const p = TEXT_PRESETS.find((x) => x.id === id); if (p) onChange(layer.id, applyPresetStyle(layer, p)) }} />

          <FontPicker value={layer.fontId} onChange={(id) => {
            const next = getTextFont(id)
            set({ fontId: id, weight: nearestWeight(next, layer.weight), italic: layer.italic && hasItalic(next, layer.weight) })
          }} />

          {(font.weights.length > 1 || font.italic) && (
            <div className="flex items-center gap-1.5">
              {font.weights.length > 1 && (
                <Select size="sm" className="min-w-0 flex-1" title="Weight" value={String(weight)}
                  options={font.weights.map((w) => ({ value: String(w), label: WEIGHT_NAMES[w] ?? String(w) }))}
                  onChange={(v) => set({ weight: Number(v), italic: layer.italic && hasItalic(font, Number(v)) })} />
              )}
              {font.italic && (
                <Button size="sm" variant={layer.italic ? 'secondary' : 'ghost'} aria-pressed={layer.italic} disabled={!hasItalic(font, weight)}
                  icon={<Italic className="h-3.5 w-3.5" />} onClick={() => set({ italic: !layer.italic })}>Italic</Button>
              )}
            </div>
          )}

          <PhotoSlider
            label={crisp ? 'Size · crisp steps' : 'Size'}
            value={Math.round(px)}
            min={crisp ? Math.round(sizes[0] ?? 8) : 8}
            max={crisp ? Math.round(sizes[sizes.length - 1] ?? maxPx) : maxPx}
            defaultValue={Math.round(px)}
            unit=" px"
            onChange={(v) => set({ size: (crisp ? snapCrispSize(font, v) : v) / page.h })}
          />
          {font.pixelEm && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-ink-muted" title={`Sizes in steps of ${+font.pixelEm.toFixed(2)} px, drawn without smoothing`}>Crisp pixels</span>
              <Switch checked={layer.crisp} onChange={(v) => set({ crisp: v, ...(v && { size: snapCrispSize(font, layer.size * page.h) / page.h }) })} label="Crisp pixels" />
            </div>
          )}

          <ColorRow label="Text colour" value={layer.color} onChange={(color) => set({ color })} />

          <div className="flex items-center gap-1.5">
            <Segmented<TextAlign> label="Alignment" size="sm" value={layer.align} onChange={(align) => set({ align })}
              options={[
                { value: 'left', label: <AlignLeft className="h-3.5 w-3.5" aria-label="Left" /> },
                { value: 'center', label: <AlignCenter className="h-3.5 w-3.5" aria-label="Centre" /> },
                { value: 'right', label: <AlignRight className="h-3.5 w-3.5" aria-label="Right" /> }
              ]} />
            <div className="flex-1" />
            <Button size="sm" variant={layer.uppercase ? 'secondary' : 'ghost'} aria-pressed={layer.uppercase} onClick={() => set({ uppercase: !layer.uppercase })}>AA</Button>
          </div>

          <PhotoSlider label="Letter spacing" value={Math.round(layer.letterSpacing * 100)} min={-10} max={60} defaultValue={0} unit="%"
            onChange={(v) => set({ letterSpacing: v / 100 })} />
          <PhotoSlider label="Line height" value={Math.round(layer.lineHeight * 100)} min={70} max={250} defaultValue={115} unit="%"
            onChange={(v) => set({ lineHeight: v / 100 })} />
          <PhotoSlider label="Opacity" value={Math.round(layer.opacity * 100)} min={0} max={100} defaultValue={100} unit="%"
            onChange={(v) => set({ opacity: v / 100 })} />
          <PhotoSlider label="Rotation" value={Math.round(layer.rotation)} min={-180} max={180} defaultValue={0} unit="°"
            onChange={(v) => set({ rotation: v })} />

          <div className="text-effects space-y-3 border-t border-white/[0.07] pt-3">
            <Effect title="Shadow" on={Boolean(layer.shadow)} onToggle={(v) => set({ shadow: v ? { ...DEFAULT_SHADOW } : null })}>
              {layer.shadow && (<>
                <ColorRow label="Shadow colour" value={layer.shadow.color} swatches={['#000000', '#ffffff', '#ff5a00', '#3a7bff']} onChange={(color) => set({ shadow: { ...layer.shadow!, color } })} />
                <PhotoSlider label="Blur" value={Math.round(layer.shadow.blur * 100)} min={0} max={100} defaultValue={18} unit="%" onChange={(v) => set({ shadow: { ...layer.shadow!, blur: v / 100 } })} />
                <PhotoSlider label="Distance" value={Math.round(layer.shadow.y * 100)} min={-30} max={30} defaultValue={6} unit="%" onChange={(v) => set({ shadow: { ...layer.shadow!, y: v / 100, x: layer.shadow!.x === 0 ? 0 : (v / 100) * Math.sign(layer.shadow!.x) } })} />
              </>)}
            </Effect>
            <Effect title="Outline" on={Boolean(layer.outline)} onToggle={(v) => set({ outline: v ? { ...DEFAULT_OUTLINE } : null })}>
              {layer.outline && (<>
                <ColorRow label="Outline colour" value={layer.outline.color} swatches={['#000000', '#ffffff', '#e8336d', '#3a7bff']} onChange={(color) => set({ outline: { ...layer.outline!, color } })} />
                <PhotoSlider label="Width" value={Math.round(layer.outline.width * 100)} min={1} max={25} defaultValue={6} unit="%" onChange={(v) => set({ outline: { ...layer.outline!, width: v / 100 } })} />
              </>)}
            </Effect>
            <Effect title="Highlight" on={Boolean(layer.highlight)} onToggle={(v) => set({ highlight: v ? { ...DEFAULT_HIGHLIGHT, color: layer.color.toLowerCase() === '#ffffff' ? '#111111' : '#ffffff' } : null })}>
              {layer.highlight && (<>
                <ColorRow label="Highlight colour" value={layer.highlight.color} swatches={['#ffffff', '#111111', '#d7ff3a', '#ff3d2e']} onChange={(color) => set({ highlight: { ...layer.highlight!, color } })} />
                <PhotoSlider label="Padding" value={Math.round(layer.highlight.padX * 100)} min={0} max={120} defaultValue={35} unit="%" onChange={(v) => set({ highlight: { ...layer.highlight!, padX: v / 100, padY: (v / 100) * 0.35 } })} />
                <PhotoSlider label="Roundness" value={Math.round(layer.highlight.radius * 100)} min={0} max={100} defaultValue={60} unit="%" onChange={(v) => set({ highlight: { ...layer.highlight!, radius: v / 100 } })} />
              </>)}
            </Effect>
          </div>
        </section>
      )}
    </div>
  )
}
