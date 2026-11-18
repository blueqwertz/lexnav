import { badgeColor } from '@/lib/theme'
import { cn } from '@/lib/utils'

/** Type badge (Gesetz, Entsch., RS, BGBl, RV, Findok, EU-*, …) in the TUI's colours. */
export function Badge({ label, className }: { label: string; className?: string }) {
  return (
    <span
      className={cn('inline-flex h-[18px] shrink-0 items-center rounded px-1.5 text-[10.5px] font-semibold leading-none text-white', className)}
      style={{ background: badgeColor(label) }}
    >
      {label}
    </span>
  )
}
