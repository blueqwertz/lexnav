// The reader: one continuous, virtualized stream of blocks. A law session shows every § of the
// law in order – loaded §§ with their blocks, the others as placeholders that load as soon as
// they come into view – so one can scroll through the whole law (TUI: reading stream with
// extend ±4). A single document is its blocks; a side-by-side comparison rows of block pairs.
//
// The cursor is a paragraph (block): it follows scrolling (stays visible), j/k move it, a click
// sets it. The § of the cursor is the current part: TOC row, header, reading position.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Loader2 } from 'lucide-react'
import { BottomSheet } from './BottomSheet'
import { HL_NAMES } from '@/lib/theme'
import { BlockText } from './BlockText'
import { ReaderMenu, type MenuTarget } from './ReaderMenu'
import { Button } from './ui/button'
import { StartPage } from './StartPage'
import { cn } from '@/lib/utils'
import { columnStyle, tableColumns } from '@/lib/layout'
import { afterMove, ensureLoaded } from '@/features/open'
import { run } from '@/features/commands'
import { relayoutCompare } from '@/features/versions'
import { focusPane } from '@/features/split'
import { readers, type ReaderHandle, type SelSpan } from '@/state/readers'
import { get, pane as getPane, updatePane, useApp, type Pane } from '@/state/store'
import type { Doc } from '@shared/types'

/** below this reader width a side-by-side comparison falls back to markup (TUI: 100 columns) */
const NARROW_PX = 760

type Row =
  | { kind: 'block'; key: string; doc: Doc; block: number; part: number; first: boolean }
  | { kind: 'ph'; key: string; part: number; label: string }
  | { kind: 'side'; key: string; doc: Doc; block: number }

function buildRows(p: Pane): Row[] {
  const rows: Row[] = []
  if (p.session) {
    p.session.entries.forEach((e, i) => {
      const d = p.docs[e.doc_id]
      if (!d) {
        rows.push({ kind: 'ph', key: `ph:${e.doc_id}`, part: i, label: e.label || e.section })
        return
      }
      d.blocks.forEach((_, b) => rows.push({ kind: 'block', key: `${d.doc_id}#${b}`, doc: d, block: b, part: i, first: b === 0 && i > 0 }))
    })
  } else if (p.single) {
    const d = p.single
    if (p.side) d.blocks.forEach((_, b) => rows.push({ kind: 'side', key: `${d.doc_id}#${b}`, doc: d, block: b }))
    else d.blocks.forEach((_, b) => rows.push({ kind: 'block', key: `${d.doc_id}#${b}`, doc: d, block: b, part: -1, first: false }))
  }
  return rows
}

function estimate(row: Row, charsPerLine: number, side: Pane['side']): number {
  if (row.kind === 'ph') return 140
  const b = row.doc.blocks[row.block]
  const len = Math.max(b?.text.length ?? 0, row.kind === 'side' ? (side?.left[row.block]?.text.length ?? 0) : 0)
  const lines = Math.max(1, Math.ceil(len / charsPerLine))
  const head = b && ['h1', 'h2', 'h3', 'ptitle'].includes(b.style) ? 14 : 1
  return lines * 21 + head + (row.kind === 'block' && row.first ? 16 : 0)
}

/** Offset of (node, off) inside a block element = length of the text before it. */
function offsetIn(el: Element, node: Node, off: number): number {
  const r = document.createRange()
  r.setStart(el, 0)
  try {
    r.setEnd(node, off)
  } catch {
    return 0
  }
  return r.toString().length
}

export function Reader({ pid, compact = false }: { pid: number; compact?: boolean }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))
  const serif = useApp((s) => s.serif)
  const readerWidth = useApp((s) => s.readerWidth)
  const focused = useApp((s) => s.focus === pid)
  const scrollRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ key: string; delta: number } | null>(null)
  const pending = useRef<{ doc: string; block: number; seq: number } | null>(null)
  // After a jump the cursor stays put until the reader scrolls by hand: text that loads above the
  // target shifts the view, and that shift must not move the cursor (e.g. `Art. 94 Abs. 2 B-VG`).
  const hold = useRef(false)
  const selAnchor = useRef<{ doc: string; block: number } | null>(null)
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [markSheet, setMarkSheet] = useState(false)
  const press = useRef<{ timer: number; x: number; y: number; pointer: number } | null>(null)
  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = null
  }
  useEffect(() => cancelPress, [])
  useLayoutEffect(() => {
    if (getPane(pid)?.vview?.cmp) relayoutCompare(pid)
  }, [compact, pid])
  const side = p?.side ?? null

  const rows = useMemo(() => (p ? buildRows(p) : []), [p?.session, p?.docs, p?.single, p?.side]) // eslint-disable-line react-hooks/exhaustive-deps
  const index = useMemo(() => {
    const m = new Map<string, number>()
    rows.forEach((r, i) => m.set(r.key, i))
    return m
  }, [rows])

  const charsPerLine = Math.max(30, Math.min(readerWidth, 110) * (side ? 0.5 : 1))
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => estimate(rows[i], charsPerLine, side),
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 12,
    paddingStart: 28,
    scrollPaddingStart: 28
  })

  const rowOf = useCallback(
    (doc: string, block: number): number => {
      const i = index.get(`${doc}#${Math.max(0, block)}`)
      if (i !== undefined) return i
      return index.get(`ph:${doc}`) ?? -1
    },
    [index]
  )

  // ------------------------------------------------------------------ keep the view when rows change
  useLayoutEffect(() => {
    const a = anchor.current
    const el = scrollRef.current
    if (!a || !el || pending.current) return
    const i = index.get(a.key)
    if (i === undefined) return
    const [off] = v.getOffsetForIndex(i, 'start') ?? [undefined]
    if (off === undefined) return
    // getOffsetForIndex('start') already subtracts scrollPaddingStart; delta is relative to item.start
    const want = off + v.options.scrollPaddingStart - a.delta
    if (Math.abs(el.scrollTop - want) > 1) el.scrollTop = want
  }, [rows]) // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------------ scroll requests (jumps)
  const doScroll = useCallback(() => {
    const req = pending.current
    if (!req) return
    const i = rowOf(req.doc, req.block)
    if (i < 0) return
    const exact = rows[i].kind !== 'ph'
    v.scrollToIndex(i, { align: req.block > 0 ? 'center' : 'start' })
    if (exact) {
      // dynamic sizes: correct once the rows around are measured
      requestAnimationFrame(() => {
        if (pending.current?.seq !== req.seq) return
        v.scrollToIndex(i, { align: req.block > 0 ? 'center' : 'start' })
        requestAnimationFrame(() => {
          if (pending.current?.seq === req.seq) pending.current = null
        })
      })
    }
  }, [rowOf, rows, v])

  useEffect(() => {
    if (!p?.scroll) return
    const req = { ...p.scroll }
    pending.current = req
    hold.current = true
    doScroll()
    // a target that never loads (error) must not block cursor-follow / anchoring for good
    const t = setTimeout(() => {
      if (pending.current?.seq === req.seq) pending.current = null
    }, 5000)
    return () => clearTimeout(t)
  }, [p?.scroll?.seq]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const release = () => { hold.current = false }
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    for (const event of events) window.addEventListener(event, release, { capture: true, passive: true })
    return () => { for (const event of events) window.removeEventListener(event, release, { capture: true }) }
  }, [])

  useEffect(() => {
    if (pending.current) doScroll()
  }, [rows, doScroll])

  // ------------------------------------------------------------------ loading what is visible
  const items = v.getVirtualItems()
  const firstVis = items[0]?.index ?? 0
  const lastVis = items[items.length - 1]?.index ?? 0
  useEffect(() => {
    if (!p?.session) return
    const want: number[] = []
    for (let i = firstVis; i <= lastVis; i++) {
      const r = rows[i]
      if (r?.kind === 'ph') want.push(r.part - 1, r.part, r.part + 1)
    }
    if (!want.length) return
    const t = setTimeout(() => ensureLoaded(pid, want), 60)
    return () => clearTimeout(t)
  }, [firstVis, lastVis, rows, pid, p?.session])

  // ------------------------------------------------------------------ cursor follows scrolling
  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const top = el.scrollTop
    const bottom = top + el.clientHeight
    const vis = v.getVirtualItems()
    const firstRow = vis.find((it) => it.end > top + 4)
    // Keep the view on the cursor while text above it loads; the first visible row may be a
    // placeholder that is replaced (and loses its key), e.g. after a jump to `Art. 94 Abs. 2`.
    const shown = getPane(pid)?.cursor
    const cursorRow = shown ? index.get(`${shown.doc}#${Math.max(0, shown.block)}`) : undefined
    const cursorItem = vis.find((it) => it.index === cursorRow && it.end > top + 4 && it.start < bottom - 4)
    const held = cursorItem ?? firstRow
    if (held) anchor.current = { key: String(held.key), delta: held.start - top }
    if (pending.current) return
    const q = getPane(pid)
    if (!q || q.selecting) return
    const cur = q.cursor ? rowOf(q.cursor.doc, q.cursor.block) : -1
    const curItem = vis.find((it) => it.index === cur)
    const visible = curItem && curItem.end > top + 8 && curItem.start < bottom - 8
    if (visible) return
    if (hold.current && q.cursor && cur >= 0 && rows[cur]?.kind !== 'ph') {
      // Content moved, the reader did not: bring the cursor back instead of moving it.
      pending.current = { doc: q.cursor.doc, block: q.cursor.block, seq: -1 }
      doScroll()
      return
    }
    // only blocks on screen: overscan rows are off it, and a view that shows nothing but a
    // loading part keeps the cursor until the text arrives
    const blockRows = vis.filter((it) => rows[it.index] && rows[it.index].kind !== 'ph' && it.end > top + 8 && it.start < bottom - 8)
    if (!blockRows.length) return
    // the first block that starts inside the view (scrolling down) / the last (up)
    const down = !curItem ? cur < (blockRows[0]?.index ?? 0) : curItem.start < top
    const cand = down
      ? (blockRows.find((it) => it.start >= top - 2) ?? blockRows[0])
      : ([...blockRows].reverse().find((it) => it.end <= bottom + 2) ?? blockRows[blockRows.length - 1])
    const r = rows[cand.index]
    if (r.kind === 'ph') return
    updatePane(pid, { cursor: { doc: r.doc.doc_id, block: r.block } })
    afterMove(pid)
  }, [pid, index, rowOf, rows, v])

  // Loaded text and measured row heights move rows without a scroll event, so a cursor chosen
  // from estimated positions can end up off screen. Re-check once the view has settled; the
  // virtualizer re-renders on every scroll and measurement, so this runs after the last one.
  useEffect(() => {
    const t = setTimeout(() => { if (getPane(pid)?.cursor) onScroll() }, 150)
    return () => clearTimeout(t)
  })

  // ------------------------------------------------------------------ narrow → markup
  // (the scroll element can be replaced – empty state, TOC panel added/removed – so the
  // observer follows the element, not the component)
  const observed = useRef<{ el: HTMLDivElement; ro: ResizeObserver } | null>(null)
  useEffect(() => {
    const el = scrollRef.current
    if (!el || observed.current?.el === el) return
    observed.current?.ro.disconnect()
    const ro = new ResizeObserver(() => {
      const narrow = el.clientWidth < NARROW_PX
      const q = getPane(pid)
      if (q && q.narrow !== narrow) {
        updatePane(pid, { narrow })
        relayoutCompare(pid)
      }
    })
    ro.observe(el)
    observed.current = { el, ro }
  })
  useEffect(() => () => observed.current?.ro.disconnect(), [])

  // ------------------------------------------------------------------ selection
  const selection = useCallback((): SelSpan[] | null => {
    const root = scrollRef.current
    const sel = window.getSelection()
    if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null
    const range = sel.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return null
    const out: SelSpan[] = []
    root.querySelectorAll<HTMLElement>('[data-block][data-doc]').forEach((el) => {
      if (el.dataset.side === 'old' || !range.intersectsNode(el)) return
      const len = el.textContent?.length ?? 0
      const start = el.contains(range.startContainer) ? offsetIn(el, range.startContainer, range.startOffset) : 0
      const end = el.contains(range.endContainer) ? offsetIn(el, range.endContainer, range.endOffset) : len
      if (end > start) out.push({ doc: el.dataset.doc!, block: Number(el.dataset.block), start, end })
    })
    return out.length ? out : null
  }, [])

  /** v-selection: whole paragraphs from the anchor to the cursor as DOM selection. */
  const paintSelection = useCallback(() => {
    const a = selAnchor.current
    const q = getPane(pid)
    const root = scrollRef.current
    if (!a || !q?.cursor || !root) return
    const find = (c: { doc: string; block: number }) =>
      root.querySelector<HTMLElement>(`[data-doc="${CSS.escape(c.doc)}"][data-block="${c.block}"]:not([data-side="old"])`)
    const ea = find(a)
    const eb = find(q.cursor)
    if (!ea || !eb) return
    const ia = rowOf(a.doc, a.block)
    const ib = rowOf(q.cursor.doc, q.cursor.block)
    const [s, e] = ia <= ib ? [ea, eb] : [eb, ea]
    const r = document.createRange()
    r.setStart(s, 0)
    r.setEnd(e, e.childNodes.length)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(r)
  }, [pid, rowOf])

  // ------------------------------------------------------------------ cursor movement
  const moveCursor = useCallback(
    (d: 1 | -1) => {
      const q = getPane(pid)
      const el = scrollRef.current
      if (!q || !el) return
      const cur = q.cursor ? rowOf(q.cursor.doc, q.cursor.block) : -1
      // a long paragraph: scroll inside it first
      const it = v.getVirtualItems().find((x) => x.index === cur)
      if (it && d > 0 && it.end > el.scrollTop + el.clientHeight + 4) {
        el.scrollBy({ top: el.clientHeight * 0.5 })
        return
      }
      if (it && d < 0 && it.start < el.scrollTop - 4) {
        el.scrollBy({ top: -el.clientHeight * 0.5 })
        return
      }
      const i = cur + d
      const next = rows[i]
      if (next?.kind === 'ph') {
        ensureLoaded(pid, [next.part, next.part + d])
        return
      }
      if (i < 0 || i >= rows.length) return
      const r = rows[i]
      if (r.kind === 'ph') return
      updatePane(pid, { cursor: { doc: r.doc.doc_id, block: r.block } })
      v.scrollToIndex(i, { align: 'auto' })
      afterMove(pid)
      if (getPane(pid)?.selecting) requestAnimationFrame(paintSelection)
    },
    [pid, rowOf, rows, v, paintSelection]
  )

  const handle: ReaderHandle = useMemo(
    () => ({
      pageDown: () => scrollRef.current?.scrollBy({ top: (scrollRef.current?.clientHeight ?? 400) - 56 }),
      pageUp: () => scrollRef.current?.scrollBy({ top: -((scrollRef.current?.clientHeight ?? 400) - 56) }),
      lineDown: () => moveCursor(1),
      lineUp: () => moveCursor(-1),
      selection,
      selectedText: () => {
        const sel = window.getSelection()
        const root = scrollRef.current
        if (!sel || sel.isCollapsed || !root || !sel.rangeCount || !root.contains(sel.getRangeAt(0).commonAncestorContainer)) return ''
        return sel.toString()
      },
      clearSelection: () => {
        const had = !!selection()
        if (had) window.getSelection()?.removeAllRanges()
        selAnchor.current = null
        if (getPane(pid)?.selecting) updatePane(pid, { selecting: false })
        return had
      },
      toggleSelect: () => {
        const q = getPane(pid)
        if (!q?.cursor) return
        if (q.selecting) {
          selAnchor.current = null
          window.getSelection()?.removeAllRanges()
          updatePane(pid, { selecting: false })
          return
        }
        selAnchor.current = { ...q.cursor }
        updatePane(pid, { selecting: true })
        requestAnimationFrame(paintSelection)
      },
      focus: () => scrollRef.current?.focus({ preventScroll: true })
    }),
    [moveCursor, selection, paintSelection, pid]
  )
  useEffect(() => {
    readers.set(pid, handle)
    return () => {
      if (readers.get(pid) === handle) readers.delete(pid)
    }
  }, [pid, handle])

  // Keep keyboard-driven view changes in the reader when no other control owns focus.
  useEffect(() => {
    const active = document.activeElement
    if (focused && get().dialogs.length === 0 && (active === document.body || active?.matches('.reader-scroll'))) {
      scrollRef.current?.focus({ preventScroll: true })
    }
  }, [focused])

  if (!p) return null

  const onMouseDown = (e: React.MouseEvent) => {
    if (!focused) focusPane(pid)
    if (e.button !== 0) return
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-block][data-doc]')
    if (el && el.dataset.side !== 'old') {
      updatePane(pid, { cursor: { doc: el.dataset.doc!, block: Number(el.dataset.block) }, selecting: false })
      selAnchor.current = null
      afterMove(pid)
    }
  }

  const onContextMenu = (e: React.MouseEvent) => {
    if (!focused) focusPane(pid)
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-block][data-doc]')
    let hl: number[] = []
    const span = (e.target as HTMLElement).closest<HTMLElement>('[data-hl]')
    if (span?.dataset.hl) hl = span.dataset.hl.split(',').map(Number)
    if (el && el.dataset.side !== 'old') {
      const doc = el.dataset.doc!
      const block = Number(el.dataset.block)
      if (!selection()) updatePane(pid, { cursor: { doc, block } })
      setMenu({ doc, block, hl })
      afterMove(pid)
    } else setMenu(null)
  }

  const cur = p.cursor
  const temp = p.temp
  const total = v.getTotalSize()
  const widthCh = side ? Math.min(readerWidth * 2 + 6, 200) : readerWidth

  if (!rows.length) {
    const loading = p.loading > 0
    return (
      <div
        ref={scrollRef}
        tabIndex={-1}
        className={cn('reader-scroll h-full overflow-y-auto outline-none', loading && 'flex items-center justify-center')}
      >
        {loading ? <Loading status={p.status} /> : <StartPage pid={pid} compact={compact} />}
      </div>
    )
  }

  const reader = (
    <div
      ref={scrollRef}
      onPointerDown={(e) => {
        if (!compact || e.pointerType !== 'touch' || !e.isPrimary || p.vview?.cmp) return
        const el = (e.target as HTMLElement).closest<HTMLElement>('[data-doc][data-block]')
        if (!el || (e.target as HTMLElement).closest('a, button')) return
        cancelPress()
        press.current = {
          x: e.clientX, y: e.clientY, pointer: e.pointerId,
          timer: window.setTimeout(() => {
            press.current = null
            updatePane(pid, { cursor: { doc: el.dataset.doc!, block: Number(el.dataset.block) } })
            afterMove(pid)
            scrollRef.current?.focus({ preventScroll: true })
            setMarkSheet(true)
          }, 500)
        }
      }}
      onPointerMove={(e) => {
        if (press.current?.pointer === e.pointerId && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 10) cancelPress()
      }}
      onPointerUp={cancelPress}
      onPointerCancel={cancelPress}
      tabIndex={0}
      className={cn('reader-scroll h-full overflow-y-auto outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring', serif ? 'reader-serif' : 'reader-sans')}
      onScroll={() => requestAnimationFrame(onScroll)}
      onMouseDown={onMouseDown}
      onContextMenu={compact ? (e) => e.preventDefault() : onContextMenu}
    >
      {side && !compact && (
        <div className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur">
          <div className="grid grid-cols-2 gap-8 px-10 py-1.5 text-xs font-medium text-muted-foreground" style={columnStyle(widthCh)}>
            <div className="truncate">{side.lTitle}</div>
            <div className="truncate">{side.rTitle}</div>
          </div>
        </div>
      )}
      <div className="relative w-full" style={{ height: total + 120 }}>
        {items.map((it) => {
          const r = rows[it.index]
          return (
            <div
              key={it.key}
              data-index={it.index}
              ref={v.measureElement}
              className="absolute left-0 top-0 w-full"
              style={{ transform: `translateY(${it.start}px)` }}
            >
              <div className={compact ? "px-4" : "px-10"} style={columnStyle(widthCh)}>
                {r.kind === 'ph' ? (
                  <Placeholder label={r.label} first={r.part > 0} />
                ) : r.kind === 'side' ? (
                  <div className={compact ? "grid gap-2" : "grid grid-cols-2 gap-8"}>
                    {compact && <div className="text-xs font-medium text-muted-foreground">{side?.lTitle}</div>}
                    {side?.left[r.block] ? (
                      <BlockText
                        block={side.left[r.block]}
                        table={tableColumns(side.left)[r.block]}
                        doc={r.doc.doc_id}
                        index={r.block}
                        side="old"
                        dm={side.marks}
                        hitStart={temp?.side === 'old' && temp.block === r.block ? temp.start : -1}
                        hitEnd={temp?.side === 'old' && temp.block === r.block ? temp.end : -1}
                      />
                    ) : (
                      <div />
                    )}
                    {compact && <div className="text-xs font-medium text-muted-foreground">{side?.rTitle}</div>}
                    <BlockText
                      block={r.doc.blocks[r.block]}
                      table={tableColumns(r.doc.blocks)[r.block]}
                      doc={r.doc.doc_id}
                      index={r.block}
                      dm={r.doc.diff?.marks}
                      hl={r.doc.highlights}
                      cursor={cur?.doc === r.doc.doc_id && cur.block === r.block}
                      hitStart={temp && !temp.side && temp.doc === r.doc.doc_id && temp.block === r.block ? temp.start : -1}
                      hitEnd={temp && !temp.side && temp.doc === r.doc.doc_id && temp.block === r.block ? temp.end : -1}
                    />
                  </div>
                ) : (
                  <BlockText
                    block={r.doc.blocks[r.block]}
                    table={tableColumns(r.doc.blocks)[r.block]}
                    doc={r.doc.doc_id}
                    index={r.block}
                    hl={r.doc.highlights}
                    dm={r.doc.diff?.marks}
                    first={r.first}
                    cursor={cur?.doc === r.doc.doc_id && cur.block === r.block}
                    hitStart={temp && temp.side !== 'old' && temp.doc === r.doc.doc_id && temp.block === r.block ? temp.start : -1}
                    hitEnd={temp && temp.side !== 'old' && temp.doc === r.doc.doc_id && temp.block === r.block ? temp.end : -1}
                  />
                )}
              </div>
            </div>
          )
        })}
      </div>
      {p.loading > 0 && (
        <div className="pointer-events-none sticky bottom-3 flex justify-center">
          <span className="flex items-center gap-1.5 rounded-full border bg-popover px-3 py-1 text-xs text-muted-foreground shadow-sm">
            <Loader2 className="h-3 w-3 animate-spin" /> lädt …
          </span>
        </div>
      )}
    </div>
  )
  return (
    <>
      {compact ? reader : <ReaderMenu pid={pid} target={menu}>{reader}</ReaderMenu>}
      {compact && (
        <BottomSheet title="Absatz markieren" open={markSheet} close={() => setMarkSheet(false)}>
          <div className="grid grid-cols-2 gap-2 p-3">
            {[1, 2, 3, 4].map((color) => (
              <Button key={color} variant="outline" onClick={() => { run(`mark${color}`); setMarkSheet(false) }}>
                {HL_NAMES[color]}
              </Button>
            ))}
            <Button variant="ghost" onClick={() => { run('unmark'); setMarkSheet(false) }}>Markierung entfernen</Button>
          </div>
        </BottomSheet>
      )}
    </>
  )
}

function Placeholder({ label, first }: { label: string; first: boolean }) {
  return (
    <div className={cn('select-none', first && 'pt-10')}>
      <div className="blk blk-ptitle text-muted-foreground">{label}</div>
      <div className="mt-3 space-y-2">
        <div className="h-3 w-full animate-pulse rounded bg-muted" />
        <div className="h-3 w-11/12 animate-pulse rounded bg-muted" />
        <div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
      </div>
    </div>
  )
}

function Loading({ status }: { status: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" /> {status || 'lädt …'}
    </div>
  )
}

