import { DrawerPanel, DrawerTitle } from './ui/drawer'

export function BottomSheet({ title, open, close, onAfterClose, children }: {
  title: string
  open: boolean
  close: () => void
  onAfterClose?: () => void
  children: React.ReactNode
}) {
  return (
    <DrawerPanel open={open} onClose={close} onAfterClose={onAfterClose}>
      <DrawerTitle className="border-b px-4 py-3 text-base font-semibold">{title}</DrawerTitle>
      {children}
    </DrawerPanel>
  )
}
