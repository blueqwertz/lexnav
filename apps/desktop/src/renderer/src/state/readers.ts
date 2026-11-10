// Imperative handles of the mounted readers (scrolling and the DOM selection live there).

export interface SelSpan {
  doc: string
  block: number
  start: number
  end: number
}

export interface ReaderHandle {
  pageDown(): void
  pageUp(): void
  lineDown(): void
  lineUp(): void
  /** spans of the DOM selection inside this reader (null: no selection) */
  selection(): SelSpan[] | null
  selectedText(): string
  clearSelection(): boolean
  /** v: start/stop a keyboard selection from the cursor paragraph */
  toggleSelect(): void
  focus(): void
}

export const readers = new Map<number, ReaderHandle>()
