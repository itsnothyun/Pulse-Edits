import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Search } from 'lucide-react'
import { cn } from '../../lib/utils'
import { TEXT_FONT_CATEGORIES, TEXT_FONTS, textFontFamily, getTextFont } from '../../lib/text/fonts'
import './text-tool.css'

/** Extra choices listed above the library (the collage templates' own caption fonts). */
export interface ExtraFontChoice {
  value: string
  label: string
  /** CSS font-family (and optional style) to preview the name in. */
  css: { fontFamily: string; fontWeight?: number; fontStyle?: string }
}

interface FontPickerProps {
  /** A library font id, or one of the extra choices' values. */
  value: string
  onChange: (value: string) => void
  extra?: { label: string; choices: ExtraFontChoice[] }
  label?: string
  className?: string
}

const CATEGORY_LABEL = Object.fromEntries(TEXT_FONT_CATEGORIES.map((c) => [c.id, c.label]))

/**
 * Font menu for the text tool: grouped (Pixel, Editorial serif, Display & grotesk,
 * Mono & typewriter, Handwritten), each name set in its own font, with a search.
 * It opens inline in the side pane, which scrolls, rather than floating over the canvas.
 */
export function FontPicker({ value, onChange, extra, label = 'Font', className }: FontPickerProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const extraChoice = extra?.choices.find((c) => c.value === value)
  const current = extraChoice ? null : getTextFont(value)

  useEffect(() => {
    if (!open) return
    searchRef.current?.focus({ preventScroll: true })
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open])

  const q = query.trim().toLowerCase()
  const groups = useMemo(() => {
    const match = (name: string, cat: string): boolean => !q || name.toLowerCase().includes(q) || cat.toLowerCase().includes(q)
    const out: { label: string; items: { value: string; name: string; css: React.CSSProperties; meta?: string }[] }[] = []
    if (extra) {
      const items = extra.choices.filter((c) => match(c.label, extra.label)).map((c) => ({ value: c.value, name: c.label, css: c.css }))
      if (items.length) out.push({ label: extra.label, items })
    }
    for (const cat of TEXT_FONT_CATEGORIES) {
      const items = TEXT_FONTS.filter((f) => f.category === cat.id && match(f.name, cat.label)).map((f) => ({
        value: f.id, name: f.name, css: { fontFamily: textFontFamily(f), fontWeight: f.weights.includes(400) ? 400 : f.weights[0] },
        meta: f.pixelEm ? 'crisp' : undefined
      }))
      if (items.length) out.push({ label: cat.label, items })
    }
    return out
  }, [q, extra])

  const pick = (v: string): void => { onChange(v); setOpen(false); setQuery('') }

  return (
    <div className={cn('font-picker', className)}>
      <button
        type="button"
        className="font-picker-trigger glass-tile glass-tile-hover"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${extraChoice?.label ?? current?.name}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="font-picker-current" style={extraChoice ? extraChoice.css : { fontFamily: current ? textFontFamily(current) : undefined }}>
          {extraChoice?.label ?? current?.name}
        </span>
        <span className="font-picker-cat">{extraChoice ? extra?.label : current ? CATEGORY_LABEL[current.category] : ''}</span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-ink-subtle transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="font-picker-panel glass-well">
          <label className="font-picker-search">
            <Search className="h-3.5 w-3.5 text-ink-subtle" />
            <input
              ref={searchRef}
              type="search"
              placeholder="Search fonts or styles"
              aria-label="Search fonts"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.preventDefault(); setOpen(false) }
                if (e.key === 'Enter') { const first = groups[0]?.items[0]; if (first) { e.preventDefault(); pick(first.value) } }
              }}
            />
          </label>
          <div ref={listRef} className="font-picker-list" role="listbox" aria-label="Fonts">
            {groups.length === 0 && <p className="px-2 py-3 text-2xs text-ink-subtle">No font matches “{query}”.</p>}
            {groups.map((g) => (
              <div key={g.label} role="group" aria-label={g.label}>
                <p className="font-picker-group eyebrow">{g.label}</p>
                {g.items.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    role="option"
                    aria-selected={item.value === value}
                    className={cn('font-picker-option', item.value === value && 'selected')}
                    onClick={() => pick(item.value)}
                  >
                    <span className="font-picker-name" style={item.css}>{item.name}</span>
                    {item.meta && <span className="font-picker-meta">{item.meta}</span>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
