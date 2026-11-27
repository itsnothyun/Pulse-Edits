import { cn } from '../../lib/utils'

interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  label?: string
  className?: string
}

export function Switch({ checked, onChange, disabled, label, className }: SwitchProps): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'group relative inline-flex h-6 w-[46px] shrink-0 items-center rounded-full transition-[background,box-shadow] duration-200 ease-out',
        checked
          ? 'bg-accent shadow-[inset_0_1px_0_rgb(255_255_255/0.3),0_0_0_1px_rgb(var(--accent)/0.6)]'
          : 'bg-black/30 shadow-[inset_0_1px_2px_rgb(0_0_0/0.4),inset_0_0_0_1px_rgb(255_255_255/0.12)]',
        disabled && 'opacity-40',
        className
      )}
    >
      <span
        className={cn(
          'block h-[22px] w-7 rounded-full shadow-[inset_0_1px_0_rgb(255_255_255/0.9),0_2px_6px_rgb(0_0_0/0.4),0_0_0_0.5px_rgb(0_0_0/0.1)] transition-[transform,background-color] duration-300 ease-spring group-active:scale-x-110 group-active:scale-y-105',
          checked ? 'translate-x-[17px] bg-accent-ink' : 'translate-x-[1px] bg-white group-active:bg-white/85'
        )}
      />
    </button>
  )
}
