import AppKit
import SwiftUI

struct DocumentView: NSViewRepresentable {
    let documents: [Reading]
    let revision: UUID
    let size: Double
    let reveal: ReaderTarget?
    let revealID: UUID
    let onViewport: (ReaderViewport, UUID) -> Void
    let mark: (Reading, [MarkSpan], Int) -> Void
    let erase: (Reading, [Int]) -> Void

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        let text = ReaderTextView(frame: .zero, textContainer: nil)
        text.isEditable = false
        text.isSelectable = true
        text.isRichText = true
        text.drawsBackground = false
        text.isVerticallyResizable = true
        text.autoresizingMask = [.width]
        text.textContainerInset = NSSize(width: 24, height: 18)
        text.textContainer?.widthTracksTextView = true
        text.textContainer?.lineFragmentPadding = 0
        text.layoutManager?.allowsNonContiguousLayout = true
        text.setAccessibilityLabel("Dokumenttext")
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.documentView = text
        text.observe(scroll)
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let text = scroll.documentView as? ReaderTextView else { return }
        text.onViewport = onViewport
        text.mark = mark
        text.erase = erase
        text.update(documents, revision: revision, size: size)
        if text.revealID != revealID {
            text.revealID = revealID
            text.show(reveal)
        }
    }
}

final class ReaderTextView: NSTextView {
    private struct Section {
        var doc: Reading
        var start: Int
        let length: Int
        let blocks: [NSRange]

        func range(block: Int, start: Int, end: Int) -> NSRange? {
            guard blocks.indices.contains(block), start >= 0, end >= start, end <= blocks[block].length
            else { return nil }
            return NSRange(location: self.start + blocks[block].location + start, length: end - start)
        }
    }

    private struct Anchor {
        let character: Int
        let inset: CGFloat
    }

    private static let colors: [NSColor] = [.systemYellow, .systemGreen, .systemCyan, .systemPink]
    private var sections: [Section] = []
    private var fontSize = 16.0
    private var styles: [String: [Int: [NSAttributedString.Key: Any]]] = [:]
    private var revision: UUID?
    private var searchRange: NSRange?
    private var reportPending = false
    private var lastViewport: ReaderViewport?
    private var forcedDocId: String?
    private var adjustingScroll = false

    var revealID: UUID?
    var onViewport: ((ReaderViewport, UUID) -> Void)?
    var mark: ((Reading, [MarkSpan], Int) -> Void)?
    var erase: ((Reading, [Int]) -> Void)?

    func observe(_ scroll: NSScrollView) {
        scroll.contentView.postsBoundsChangedNotifications = true
        scroll.contentView.postsFrameChangedNotifications = true
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(boundsChanged(_:)),
                           name: NSView.boundsDidChangeNotification, object: scroll.contentView)
        center.addObserver(self, selector: #selector(scheduleViewport),
                           name: NSView.frameDidChangeNotification, object: scroll.contentView)
    }

    @objc private func boundsChanged(_ notification: Notification) {
        if !adjustingScroll { forcedDocId = nil }
        scheduleViewport()
    }

    override func layout() {
        super.layout()
        scheduleViewport()
    }

    func update(_ documents: [Reading], revision: UUID, size: Double) {
        guard let storage = textStorage else { return }
        let reset = self.revision != revision
        if reset || fontSize != size {
            let anchor = reset ? nil : captureAnchor()
            let selection = reset ? NSRange(location: 0, length: 0) : selectedRange()
            adjustingScroll = true
            defer { adjustingScroll = false }
            self.revision = revision
            fontSize = size
            styles.removeAll(keepingCapacity: true)
            if reset { forcedDocId = documents.first?.id }
            lastViewport = nil
            searchRange = nil
            sections = []
            let content = NSMutableAttributedString()
            for doc in documents {
                let (section, text) = render(doc, at: content.length)
                sections.append(section)
                content.append(text)
            }
            storage.setAttributedString(content)
            if NSMaxRange(selection) <= content.length { setSelectedRange(selection) }
            if let anchor { restore(anchor) } else { scroll(toY: 0) }
            scheduleViewport()
            return
        }
        guard let first = sections.first,
              let start = documents.firstIndex(where: { $0.id == first.doc.id }) else { return }
        let after = start + sections.count
        if start > 0 || after < documents.count {
            extend(before: documents.prefix(start), after: documents.dropFirst(after), in: storage)
        }
        for i in sections.indices where sections[i].doc.highlights != documents[i].highlights {
            var section = sections[i]
            section.doc = documents[i]
            sections[i] = section
            storage.beginEditing()
            storage.removeAttribute(.backgroundColor, range: NSRange(location: section.start, length: section.length))
            applyHighlights(section, in: storage)
            storage.endEditing()
        }
    }

    private func extend(before: ArraySlice<Reading>, after: ArraySlice<Reading>, in storage: NSTextStorage) {
        let anchor = before.isEmpty ? nil : captureAnchor()
        let selection = selectedRange()
        adjustingScroll = true
        defer { adjustingScroll = false }
        let prefix = NSMutableAttributedString()
        var added: [Section] = []
        for doc in before {
            let (section, text) = render(doc, at: prefix.length)
            added.append(section)
            prefix.append(text)
        }
        if prefix.length > 0 {
            for i in sections.indices { sections[i].start += prefix.length }
            sections.insert(contentsOf: added, at: 0)
            if let range = searchRange {
                searchRange = NSRange(location: range.location + prefix.length, length: range.length)
            }
            storage.insert(prefix, at: 0)
            setSelectedRange(NSRange(location: selection.location + prefix.length, length: selection.length))
        }
        if !after.isEmpty {
            let suffix = NSMutableAttributedString()
            for doc in after {
                let (section, text) = render(doc, at: storage.length + suffix.length)
                sections.append(section)
                suffix.append(text)
            }
            storage.append(suffix)
        }
        if let anchor {
            restore(Anchor(character: anchor.character + prefix.length, inset: anchor.inset))
        }
        lastViewport = nil
        scheduleViewport()
    }

    private func render(_ document: Reading, at offset: Int) -> (Section, NSAttributedString) {
        let content = NSMutableAttributedString()
        if offset > 0 {
            let separator = Block(style: "gap", text: "\n", indent: 0)
            content.append(NSAttributedString(string: separator.text, attributes: style(separator)))
        }
        if let section = document.hit?.section, !section.isEmpty,
           document.blocks.first?.text.hasPrefix(section) != true {
            let label = Block(style: "ptitle", text: "\(section)\n", indent: 0)
            content.append(NSAttributedString(string: label.text, attributes: style(label)))
        }
        var blocks: [NSRange] = []
        for block in document.blocks {
            let attributes = style(block)
            blocks.append(NSRange(location: content.length, length: block.text.utf16.count))
            content.append(NSAttributedString(string: block.text + "\n", attributes: attributes))
        }
        if content.length == 0 {
            content.append(NSAttributedString(string: "\(document.title)\n"))
        }
        let local = Section(doc: document, start: 0, length: content.length, blocks: blocks)
        applyHighlights(local, in: content)
        return (Section(doc: document, start: offset, length: content.length, blocks: blocks), content)
    }

    private func applyHighlights(_ section: Section, in content: NSMutableAttributedString) {
        for mark in section.doc.highlights {
            guard let span = section.range(block: mark.block, start: mark.start, end: mark.end),
                  Self.colors.indices.contains(mark.color - 1) else { continue }
            content.addAttribute(.backgroundColor, value: Self.colors[mark.color - 1].withAlphaComponent(0.32),
                                 range: span)
        }
    }

    private func style(_ block: Block) -> [NSAttributedString.Key: Any] {
        if let attributes = styles[block.style]?[block.indent] { return attributes }
        let paragraph = NSMutableParagraphStyle()
        let indent = CGFloat(min(max(block.indent, 0), 5)) * 17
        paragraph.firstLineHeadIndent = indent
        paragraph.headIndent = indent
        paragraph.paragraphSpacing = 10
        paragraph.lineSpacing = 3
        var color = NSColor.labelColor
        var font = NSFont.systemFont(ofSize: fontSize)
        switch block.style {
        case "h1", "h2", "h3", "ptitle", "rz":
            let increment: CGFloat = block.style == "h1" ? 5 : block.style == "h2" ? 2 : 0
            font = .systemFont(ofSize: fontSize + increment, weight: .semibold)
            paragraph.paragraphSpacingBefore = block.style == "rz" ? 5 : 12
        case "meta", "small", "note":
            color = .secondaryLabelColor
            font = .systemFont(ofSize: fontSize - 2)
        case "table":
            font = .monospacedSystemFont(ofSize: fontSize - 1, weight: .regular)
        case "quote":
            font = NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask)
        default: break
        }
        let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color, .paragraphStyle: paragraph]
        styles[block.style, default: [:]][block.indent] = attributes
        return attributes
    }

    func show(_ target: ReaderTarget?) {
        if let searchRange {
            layoutManager?.removeTemporaryAttribute(.backgroundColor, forCharacterRange: searchRange)
        }
        searchRange = nil
        guard let target, let section = sections.first(where: { $0.doc.id == target.docId }) else { return }
        let position = target.position
        let range = section.range(block: position.block, start: position.start, end: position.end)
        if let range, range.length > 0 {
            searchRange = range
            layoutManager?.addTemporaryAttribute(.backgroundColor,
                value: NSColor.controlAccentColor.withAlphaComponent(0.45), forCharacterRange: range)
        }
        adjustingScroll = true
        forcedDocId = target.docId
        defer { adjustingScroll = false }
        if let y = lineY(at: range?.location ?? section.start) { scroll(toY: y - 14) }
        scheduleViewport()
    }

    private func restore(_ anchor: Anchor) {
        guard let y = lineY(at: anchor.character) else { return }
        scroll(toY: y - anchor.inset)
    }

    private func scroll(toY y: CGFloat) {
        guard let scroll = enclosingScrollView else { return }
        let clip = scroll.contentView
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: max(0, y)))
        scroll.reflectScrolledClipView(clip)
    }

    private func captureAnchor() -> Anchor? {
        let top = visibleRect.minY
        guard let character = character(atY: top + 1), let y = lineY(at: character) else { return nil }
        return Anchor(character: character, inset: y - top)
    }

    private func character(atY y: CGFloat) -> Int? {
        guard let layout = layoutManager, let container = textContainer, layout.numberOfGlyphs > 0 else { return nil }
        let point = NSPoint(x: 0, y: max(0, y - textContainerOrigin.y))
        let glyph = layout.glyphIndex(for: point, in: container)
        guard glyph < layout.numberOfGlyphs else { return nil }
        return layout.characterIndexForGlyph(at: glyph)
    }

    private func lineY(at character: Int) -> CGFloat? {
        guard let layout = layoutManager, let length = textStorage?.length, character < length
        else { return nil }
        layout.ensureLayout(forCharacterRange: NSRange(location: character, length: 1))
        let glyph = layout.glyphIndexForCharacter(at: character)
        return layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil).minY + textContainerOrigin.y
    }

    @objc private func scheduleViewport() {
        guard !reportPending else { return }
        reportPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.reportPending = false
            self.reportViewport()
        }
    }

    private func reportViewport() {
        let viewport = visibleRect
        guard let revision, let first = sections.first, viewport.height > 1 else { return }
        let character = character(atY: viewport.minY + 26) ?? 0
        let active = forcedDocId ?? sections.last(where: { $0.start <= character })?.doc.id ?? first.doc.id
        let view = ReaderViewport(docId: active, nearEarlier: viewport.minY < viewport.height * 0.65,
                                  nearLater: bounds.maxY - viewport.maxY < viewport.height * 0.85)
        guard view != lastViewport else { return }
        lastViewport = view
        onViewport?(view, revision)
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = super.menu(for: event) ?? NSMenu()
        let selection = selectedRange()
        if selection.length > 0 {
            let submenu = NSMenu()
            for (index, label) in ["Gelb", "Grün", "Blau", "Rosa"].enumerated() {
                let item = NSMenuItem(title: label, action: #selector(addHighlight(_:)), keyEquivalent: "")
                item.target = self
                item.tag = index + 1
                submenu.addItem(item)
            }
            let item = NSMenuItem(title: "Markieren", action: nil, keyEquivalent: "")
            item.submenu = submenu
            menu.insertItem(item, at: 0)
        }
        if !selectedMarks(selection).isEmpty {
            let remove = NSMenuItem(title: "Markierung entfernen", action: #selector(removeHighlight),
                                    keyEquivalent: "")
            remove.target = self
            menu.insertItem(remove, at: min(1, menu.items.count))
        }
        return menu
    }

    @objc private func addHighlight(_ sender: NSMenuItem) {
        let selection = selectedRange()
        for section in sections where NSIntersectionRange(
            selection, NSRange(location: section.start, length: section.length)
        ).length > 0 {
            let spans = section.blocks.enumerated().compactMap { index, local -> MarkSpan? in
                let block = NSRange(location: section.start + local.location, length: local.length)
                let overlap = NSIntersectionRange(selection, block)
                guard overlap.length > 0 else { return nil }
                let text = section.doc.blocks[index].text
                let safeRange = (text as NSString).rangeOfComposedCharacterSequences(
                    for: NSRange(location: overlap.location - block.location, length: overlap.length)
                )
                return MarkSpan(block: index, start: safeRange.location, end: NSMaxRange(safeRange), text: text)
            }
            if !spans.isEmpty { mark?(section.doc, spans, sender.tag) }
        }
    }

    private func selectedMarks(_ selection: NSRange) -> [(Reading, [Int])] {
        sections.compactMap { section in
            let ids = section.doc.highlights.compactMap { item -> Int? in
                guard let span = section.range(block: item.block, start: item.start, end: item.end) else { return nil }
                let overlaps = selection.length > 0 ? NSIntersectionRange(selection, span).length > 0 :
                    NSLocationInRange(selection.location, span)
                return overlaps ? item.id : nil
            }
            return ids.isEmpty ? nil : (section.doc, ids)
        }
    }

    @objc private func removeHighlight() {
        for (doc, ids) in selectedMarks(selectedRange()) { erase?(doc, ids) }
    }
}
