import * as React from 'react'
import { Loader2Icon } from 'lucide-react'
import { cn } from '@/lib/utils'

// shadcn/ui Spinner (https://ui.shadcn.com/docs/components/spinner).

function Spinner({ className, ...props }: React.ComponentProps<'svg'>) {
  return <Loader2Icon role="status" aria-label="Lädt" className={cn('size-4 animate-spin', className)} {...props} />
}

export { Spinner }
