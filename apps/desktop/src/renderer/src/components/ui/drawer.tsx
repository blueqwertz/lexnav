import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Drawer } from 'vaul'
import { Button } from './button'

export const DrawerTitle = Drawer.Title

export function DrawerPanel({ open, onClose, onAfterClose, children }: {
  open: boolean
  onClose: () => void
  onAfterClose?: () => void
  children: ReactNode
}) {
  const content = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const viewport = window.visualViewport
    if (!open || !viewport) return
    const fitViewport = () => {
      const panel = content.current
      if (!panel || viewport.scale !== 1) return
      panel.style.setProperty('--drawer-height', `${viewport.height}px`)
      panel.style.setProperty('--drawer-bottom', `${Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)}px`)
    }
    fitViewport()
    viewport.addEventListener('resize', fitViewport)
    viewport.addEventListener('scroll', fitViewport)
    return () => {
      viewport.removeEventListener('resize', fitViewport)
      viewport.removeEventListener('scroll', fitViewport)
    }
  }, [open])

  return (
    <Drawer.Root open={open} onOpenChange={(next) => { if (!next) onClose() }}
      direction="bottom" handleOnly noBodyStyles repositionInputs={false}>
      <Drawer.Portal>
        <Drawer.Overlay className="mobile-drawer-overlay fixed inset-0 z-50 bg-black/80" />
        <Drawer.Content
          ref={content}
          className="mobile-drawer fixed z-50 flex flex-col rounded-t-2xl border bg-background shadow-lg outline-none"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            const active = document.activeElement
            opener.current = active instanceof HTMLElement && active !== document.body ? active : null
            content.current?.focus({ preventScroll: true })
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const active = document.activeElement
            if (opener.current?.isConnected && (active === document.body || content.current?.contains(active))) {
              opener.current.focus({ preventScroll: true })
            }
            onAfterClose?.()
          }}
        >
          <div className="relative flex h-11 shrink-0 items-center border-b">
            <Drawer.Handle className="mobile-drawer-handle" preventCycle />
            <Drawer.Close asChild>
              <Button variant="ghost" size="icon" className="absolute right-0 top-0 w-11" aria-label="Schließen">
                <X aria-hidden="true" />
              </Button>
            </Drawer.Close>
          </div>
          <div className="flex min-h-0 flex-col overflow-y-auto overscroll-contain [&>*]:min-w-0">{children}</div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  )
}
