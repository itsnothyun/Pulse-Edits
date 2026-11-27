import iconUrl from '../../assets/brand/pulse-icon.png'
import { cn } from '../../lib/utils'

interface BridgeClipLogoProps {
  /**
   * lockup: Pulse icon + "Pulse Edit" wordmark.
   * icon / mark: the icon tile alone.
   */
  variant?: 'lockup' | 'icon' | 'mark'
  /** Size by height (e.g. "h-6"); width follows the artwork. */
  className?: string
  alt?: string
}

/** Pulse Edit brand artwork: the Pulse Explorer icon and a Schibsted Grotesk wordmark. */
export function BridgeClipLogo({ variant = 'lockup', className, alt = 'Pulse Edit' }: BridgeClipLogoProps): React.JSX.Element {
  if (variant !== 'lockup') {
    return <img src={iconUrl} alt={alt} draggable={false} className={cn('w-auto shrink-0 select-none', className)} />
  }
  return (
    <span className={cn('inline-flex shrink-0 select-none items-center gap-2 font-brand text-[16px] font-semibold leading-none tracking-[-0.03em] text-ink', className)}>
      <img src={iconUrl} alt="" draggable={false} className="h-[26px] w-[26px] shrink-0" />
      <span className="flex flex-col gap-[3px] whitespace-nowrap">
        <span>Pulse <span className="text-ink-muted">Edit</span></span>
        <span className="font-sans text-[10px] font-normal tracking-normal text-ink-subtle">by Hyun</span>
      </span>
    </span>
  )
}
