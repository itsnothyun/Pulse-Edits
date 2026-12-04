import { useEffect, useId, useRef, useState } from 'react'
import { ArrowUpRight, ChevronDown, FolderOpen, Heart, X } from 'lucide-react'
import { ACKNOWLEDGEMENTS, type Acknowledgement } from '../lib/acknowledgements'
import { APP_NAME } from '../config/brand'
import { getApi } from '../lib/ipc'
import { cn } from '../lib/utils'
import { Button } from './ui/Button'
import { Dialog, DialogFooter } from './ui/Dialog'
import { IconTile } from './ui/IconTile'

function LicenceText({ source }: { source: NonNullable<Acknowledgement['text']> }): React.JSX.Element {
  const [text, setText] = useState<string | null>(typeof source === 'string' ? source : null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (typeof source === 'string') return
    let live = true
    source().then((value) => { if (live) setText(value.trim()) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [source])
  if (failed) return <p className="text-xs text-ink-muted">This licence text could not be loaded. It ships in the app’s resources.</p>
  return (
    <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-black/25 px-3 py-2.5 font-mono text-[11px] leading-relaxed text-ink-muted" data-selectable>
      {text ?? 'Loading…'}
    </pre>
  )
}

function Row({ item, defaultOpen }: { item: Acknowledgement; defaultOpen?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(Boolean(defaultOpen))
  const panelId = useId()
  return (
    <li className="py-2.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">{item.name}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{item.detail}</p>
          <p className="mt-1 text-2xs text-ink-subtle">{item.licence}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {item.text && (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={open}
              aria-controls={panelId}
              trailingIcon={<ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />}
              onClick={() => setOpen((value) => !value)}
            >
              Licence
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label={`${item.name} website`}
            title={item.url.replace(/^https:\/\//, '')}
            icon={<ArrowUpRight className="h-3.5 w-3.5" />}
            onClick={() => void getApi().acknowledgements?.openLink(item.url).catch(() => {})}
          />
        </div>
      </div>
      {open && item.text && <div id={panelId} className="mt-2"><LicenceText source={item.text} /></div>}
    </li>
  )
}

/** Open-source credits and licence texts. Settings → About and the app menu open it. */
export function AcknowledgementsDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    bodyRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
      if (event.key !== 'Tab') return
      const controls = panelRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')
      if (!controls?.length) return
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (!panelRef.current?.contains(document.activeElement) ||
          (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown); previousFocus?.focus() }
  }, [onClose])

  return (
    <Dialog ref={panelRef} aria-labelledby={titleId} onBackdropMouseDown={onClose} panelClassName="h-[min(720px,88dvh)] max-w-[680px]">
      <header className="flex shrink-0 items-center gap-3 border-b border-white/[0.07] px-5 py-4">
        <IconTile><Heart /></IconTile>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-base font-semibold text-ink">Acknowledgements</h2>
          <p className="mt-0.5 text-xs text-ink-muted">{APP_NAME} is made with these open-source projects. Thank you.</p>
        </div>
        <Button iconOnly variant="ghost" aria-label="Close acknowledgements" icon={<X className="h-4 w-4" />} onClick={onClose} />
      </header>
      <div
        ref={bodyRef}
        tabIndex={0}
        aria-label="Open-source credits"
        className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5 outline-none"
      >
        {ACKNOWLEDGEMENTS.map((group) => (
          <section key={group.id} aria-labelledby={`ack-${group.id}`}>
            <h3 id={`ack-${group.id}`} className="eyebrow">{group.title}</h3>
            {group.note && <p className="mt-1 text-xs leading-relaxed text-ink-muted">{group.note}</p>}
            <ul className="mt-1 divide-y divide-white/[0.06]">
              {group.items.map((item) => <Row key={item.id} item={item} defaultOpen={group.id === 'upstream'} />)}
            </ul>
          </section>
        ))}
      </div>
      <DialogFooter className="justify-between">
        <Button
          size="sm"
          variant="ghost"
          icon={<FolderOpen className="h-3.5 w-3.5" />}
          onClick={() => void getApi().acknowledgements?.revealNotices().catch(() => {})}
        >
          Show licence files
        </Button>
        <Button onClick={onClose}>Done</Button>
      </DialogFooter>
    </Dialog>
  )
}
