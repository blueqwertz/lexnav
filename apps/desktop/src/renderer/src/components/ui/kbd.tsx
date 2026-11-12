import * as React from 'react'
import { cn } from '@/lib/utils'

// shadcn/ui Kbd (https://ui.shadcn.com/docs/components/kbd), Tailwind-3 port.

function Kbd({ className, ...props }: React.ComponentProps<'kbd'>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'pointer-events-none inline-flex h-5 w-fit min-w-5 select-none items-center justify-center gap-1 rounded-sm bg-muted px-1 font-sans text-xs font-medium text-muted-foreground',
        "[&_svg:not([class*='size-'])]:size-3",
        '[[data-slot=tooltip-content]_&]:bg-background/20 [[data-slot=tooltip-content]_&]:text-background dark:[[data-slot=tooltip-content]_&]:bg-background/10',
        className
      )}
      {...props}
    />
  )
}

function KbdGroup({ className, ...props }: React.ComponentProps<'kbd'>) {
  return <kbd data-slot="kbd-group" className={cn('inline-flex items-center gap-1', className)} {...props} />
}

/** Split a formatted hint into keys: "⌘⇧K" → ⌘ ⇧ K, "Strg+K" → Strg K, "n/p" stays one key. */
export function hintKeys(hint: string): string[] {
  if (!hint) return []
  if (hint.length > 1 && hint.includes('+') && !hint.endsWith('+')) return hint.split('+')
  const m = hint.match(/^([⌃⌥⇧⌘]+)(.+)$/)
  return m ? [...m[1], m[2]] : [hint]
}

/** A shortcut hint as a KbdGroup (one Kbd per key). */
function Shortcut({ hint, className }: { hint: string; className?: string }) {
  const keys = hintKeys(hint)
  if (!keys.length) return null
  return (
    <KbdGroup className={className}>
      {keys.map((k, i) => (
        <Kbd key={i}>{k}</Kbd>
      ))}
    </KbdGroup>
  )
}

export { Kbd, KbdGroup, Shortcut }
