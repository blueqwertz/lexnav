import { Dialog, DialogContent, DialogTitle } from './ui/dialog'

export function BottomSheet({ title, close, children }: {
  title: string
  close: () => void
  children: React.ReactNode
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent className="web-sheet gap-0 overflow-hidden p-0" aria-describedby={undefined}>
        <DialogTitle className="border-b px-4 py-4 pr-14">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}
