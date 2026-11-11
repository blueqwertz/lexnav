import { Badge as UiBadge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

/** Type badge (Gesetz, Entsch., RS, BGBl, RV, Findok, EU-*, …). */
export function Badge({ label, className }: { label: string; className?: string }) {
  return (
    <UiBadge variant="outline" className={cn('shrink-0', className)}>
      {label}
    </UiBadge>
  )
}
