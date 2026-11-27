import { useId } from 'react'
import { cn } from '../../lib/utils'

interface PhotoSliderProps {
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step?: number
  defaultValue?: number
  unit?: string
  /** Optional highlighted sweet-spot band in slider units (e.g. [60, 80] for AI Flash). */
  sweetSpot?: [number, number]
  disabled?: boolean
  onChangeStart?: () => void
  onChange: (value: number) => void
  onChangeEnd?: () => void
  className?: string
}

export function PhotoSlider({
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  defaultValue = 0,
  unit = '',
  sweetSpot,
  disabled = false,
  onChangeStart,
  onChange,
  onChangeEnd,
  className
}: PhotoSliderProps): React.JSX.Element {
  const id = useId()
  const span = Math.max(1e-6, max - min)
  const pct = ((value - min) / span) * 100
  const isBipolar = min < 0 && max > 0
  const zeroPct = isBipolar ? ((0 - min) / span) * 100 : 0
  const fillLeft = isBipolar ? Math.min(zeroPct, pct) : 0
  const fillWidth = isBipolar ? Math.abs(pct - zeroPct) : pct
  const formatted = `${value > 0 && isBipolar ? '+' : ''}${Math.round(value)}${unit}`

  const reset = (): void => {
    if (disabled || value === defaultValue) return
    onChangeStart?.()
    onChange(defaultValue)
    onChangeEnd?.()
  }

  return (
    <div className={cn('space-y-1', disabled && 'opacity-45', className)}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <label
          htmlFor={id}
          onDoubleClick={reset}
          title={hint ? `${hint} (Double-click to reset)` : 'Double-click to reset'}
          className="cursor-pointer truncate text-ink-muted hover:text-ink"
        >
          {label}
        </label>
        <button
          type="button"
          onClick={reset}
          disabled={disabled}
          title="Reset to default"
          className={cn(
            'font-mono text-2xs tabular transition-colors',
            value !== defaultValue ? 'text-ink hover:text-accent' : 'text-ink-subtle'
          )}
        >
          {formatted}
        </button>
      </div>
      <div className="relative flex items-center">
        {/* Sweet-spot band indicator (flat translucent accent highlight, zero gradient) */}
        {sweetSpot && (
          <span
            aria-hidden
            className="pointer-events-none absolute h-[5px] rounded-full bg-accent/25"
            style={{
              left: `${((sweetSpot[0] - min) / span) * 100}%`,
              width: `${((sweetSpot[1] - sweetSpot[0]) / span) * 100}%`
            }}
          />
        )}
        {/* Active range bar */}
        <span
          aria-hidden
          className="pointer-events-none absolute h-[3px] rounded-full bg-accent"
          style={{
            left: `${fillLeft}%`,
            width: `${fillWidth}%`
          }}
        />
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onPointerDown={() => onChangeStart?.()}
          onPointerUp={() => onChangeEnd?.()}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
              onChangeStart?.()
            }
          }}
          onChange={(e) => onChange(Number(e.target.value))}
          onDoubleClick={reset}
          className="photo-slider-input relative z-10"
        />
      </div>
    </div>
  )
}
