import AppKit
import SwiftUI

enum SidebarPage: String, CaseIterable, Identifiable {
    case results = "Treffer", contents = "Inhalt"
    var id: String { rawValue }
}

struct Screen {
    var query = ""
    var outcome: SearchOutcome?
    var index: LawIndex?
    var reading: Reading?
    var selectedResult: String?
    var sidebar: SidebarPage = .results

    var currentEntry: Int? {
        guard let id = reading?.id else { return nil }
        return index?.entries.firstIndex { $0.id == id }
    }
}

@MainActor
final class Workspace: ObservableObject {
    @Published var input = ""
    @Published var screen = Screen()
    @Published var library: Library?
    @Published var busy: String?
    @Published var status: String?
    @Published var indexStatus: String?
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var summary: JudgmentSummary?
    @Published var summaryVisible = false
    @Published var summaryLoading = false
    @Published var readerDocuments: [Reading] = []
    @Published var readerRevision = UUID()
    @Published var edgeError: String?
    @Published var reveal: ReaderTarget?
    @Published var revealID = UUID()

    @Published var findVisible = false
    @Published var findText = ""
    @Published var scopedSearch = false
    @Published var lawMatches: [LawMatch] = []
    @Published var textMatches: [Position] = []
    @Published var findStatus: String?
    @Published var finding = false

    private let backend = Backend()
    private var back: [Screen] = []
    private var forward: [Screen] = []
    private var navigation: Task<Void, Never>?
    private var enrichment: Task<Void, Never>?
    private var summaryTask: Task<Void, Never>?
    private var findTask: Task<Void, Never>?
    private var workspaceLoad: Task<Void, Never>?
    private var edgeLoad: Task<Void, Never>?
    private var readingPosition: Task<Void, Never>?
    private var viewport: ReaderViewport?
    private var failedEdges: [ReaderEdge] = []
    private var preferredEdge: ReaderEdge = .later
    private var lastSearch: (query: String, ai: Bool)?
    private var lastRequestedFind = ""
    private var activeFindMatch: Int?

    var resultsAvailable: Bool {
        guard let outcome = screen.outcome else { return false }
        return !outcome.hits.isEmpty || !outcome.laws.isEmpty
    }

    var outlineAvailable: Bool {
        screen.reading?.blocks.contains(where: { ["h1", "h2", "h3"].contains($0.style) }) == true
    }

    var summaryAvailable: Bool {
        guard let hit = screen.reading?.hit else { return false }
        return hit.kind == "decision" && hit.docType != "Rechtssatz"
    }

    var isSaved: Bool {
        guard let key = screen.index?.law.id ?? screen.reading?.id else { return false }
        return library?.items.contains { $0.ref == key } == true
    }

    func loadLibrary() {
        workspaceLoad?.cancel()
        workspaceLoad = Task {
            do { library = try await backend.call("library") }
            catch is CancellationError {}
            catch { status = error.localizedDescription }
        }
    }

    func search(_ query: String, ai: Bool = true) {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        if input != text { input = text }
        lastSearch = (text, ai)
        perform("Suche nach „\(text)“ …") {
            let outcome: SearchOutcome = try await self.backend.call(
                "search", arguments(("text", text), ("ai", ai))
            )
            var next = Screen(query: text, outcome: outcome, sidebar: .results)
            if let hit = outcome.openHit {
                try await self.open(hit, law: outcome.law, into: &next)
            } else if let law = outcome.law {
                try await self.open(law, into: &next)
            }
            self.show(next)
            self.status = outcome.message.isEmpty ? nil : outcome.message
            self.loadLibrary()
        }
    }

    func retrySearch() {
        if let lastSearch { search(lastSearch.query, ai: lastSearch.ai) }
    }

    func choose(_ law: Law) {
        perform("Öffne \(law.label) …") {
            var next = self.screen
            if let outcome = next.outcome, outcome.query["kind"] == .string("norm") {
                let resolved: SearchOutcome = try await self.backend.call(
                    "choose_norm", arguments(("query", outcome.query), ("law", law))
                )
                if let hit = resolved.openHit { try await self.open(hit, law: law, into: &next) }
                else { try await self.open(law, into: &next) }
                self.status = resolved.message.isEmpty ? nil : resolved.message
            } else {
                try await self.open(law, into: &next)
            }
            next.selectedResult = "law:" + law.id
            next.sidebar = .results
            self.show(next)
        }
    }

    func choose(_ hit: Hit) {
        perform("Öffne Dokument …") {
            var next = self.screen
            try await self.open(hit, into: &next)
            next.selectedResult = "hit:" + hit.id
            next.sidebar = .results
            self.show(next)
        }
    }

    func choose(_ item: SavedItem) {
        perform("Öffne \(item.label) …") {
            let opening: Opening = try await self.backend.call("open_item", arguments(("item", item)))
            var next = Screen()
            self.apply(opening, to: &next)
            self.show(next)
        }
    }

    private func open(_ law: Law, into next: inout Screen) async throws {
        let opening: Opening = try await backend.call("open_law", arguments(("law", law)))
        apply(opening, to: &next)
    }

    private func open(_ hit: Hit, law: Law? = nil, into next: inout Screen) async throws {
        let opening: Opening
        if let law {
            opening = try await backend.call("open_law", arguments(("law", law), ("focus", hit)))
        } else {
            opening = try await backend.call("open_hit", arguments(("hit", hit)))
        }
        apply(opening, to: &next)
    }

    private func apply(_ opening: Opening, to next: inout Screen) {
        next.index = opening.index
        next.reading = opening.document
        next.sidebar = opening.index != nil || opening.document?.blocks.contains {
            ["h1", "h2", "h3"].contains($0.style)
        } == true ? .contents : .results
    }

    func openEntry(_ entry: Entry, position: Position? = nil) {
        if entry.id == screen.reading?.id {
            cancelNavigation()
            scroll(to: position ?? Position(block: 0))
            return
        }
        guard let law = screen.index?.law else { return }
        if let document = readerDocuments.first(where: { $0.id == entry.id }) {
            cancelNavigation()
            pushHistory()
            setReading(document)
            scroll(to: position ?? Position(block: 0))
            return
        }
        edgeLoad?.cancel()
        edgeLoad = nil
        perform("Lade \(entry.title) …") {
            let reading: Reading = try await self.backend.call(
                "open_entry", arguments(("law", law), ("entry", entry))
            )
            var next = self.screen
            next.reading = reading
            self.show(next, preserveFind: true)
            if let position { self.scroll(to: position) }
        }
    }

    func adjacent(_ step: Int) -> Entry? {
        guard let entries = screen.index?.entries, let current = screen.currentEntry,
              entries.indices.contains(current + step) else { return nil }
        return entries[current + step]
    }

    func step(_ offset: Int) {
        if let entry = adjacent(offset) { openEntry(entry) }
    }

    func scroll(to position: Position) {
        guard let docId = screen.reading?.id else { return }
        reveal = ReaderTarget(docId: docId, position: position)
        revealID = UUID()
    }

    func goBack() {
        guard let previous = back.popLast() else { return }
        forward.append(screen)
        restore(previous)
    }

    func goForward() {
        guard let next = forward.popLast() else { return }
        back.append(screen)
        restore(next)
    }

    func cancelNavigation() {
        navigation?.cancel()
        navigation = nil
        busy = nil
    }

    private func perform(_ label: String, _ work: @escaping () async throws -> Void) {
        cancelNavigation()
        busy = label
        status = nil
        navigation = Task {
            do {
                try await work()
                busy = nil
                requestNextEdge()
            } catch is CancellationError {
            } catch {
                busy = nil
                status = error.localizedDescription
                requestNextEdge()
            }
        }
    }

    private func show(_ newScreen: Screen, preserveFind: Bool = false) {
        pushHistory()
        install(newScreen, preserveFind: preserveFind)
    }

    private func pushHistory() {
        if screen.reading != nil || screen.outcome != nil { back.append(screen) }
        if back.count > 40 { back.removeFirst() }
        forward.removeAll()
        canGoBack = !back.isEmpty
        canGoForward = false
    }

    private func restore(_ newScreen: Screen) {
        cancelNavigation()
        status = nil
        input = newScreen.query
        install(newScreen, preserveFind: false)
    }

    private func install(_ newScreen: Screen, preserveFind: Bool) {
        if !preserveFind { closeFind() }
        if !scopedSearch { textMatches = []; activeFindMatch = nil }
        reveal = nil
        revealID = UUID()
        edgeLoad?.cancel()
        edgeLoad = nil
        readingPosition?.cancel()
        viewport = nil
        failedEdges = []
        edgeError = nil
        preferredEdge = .later
        readerRevision = UUID()
        readerDocuments = newScreen.reading.map { [$0] } ?? []
        screen = newScreen
        canGoBack = !back.isEmpty
        canGoForward = !forward.isEmpty
        loadIndex()
        summaryTask?.cancel()
        summary = nil
        summaryLoading = false
        if summaryAvailable, summaryVisible { loadSummary() }
    }

    func loadIndex() {
        enrichment?.cancel()
        indexStatus = nil
        guard let index = screen.index else { return }
        if index.complete {
            requestNextEdge()
            return
        }
        enrichment = Task {
            indexStatus = "Inhaltsverzeichnis wird geladen …"
            do {
                var updated: LawIndex = try await backend.call("toc", arguments(("law", index.law)))
                if updated.complete, !updated.entries.isEmpty {
                    let loadedIDs = Set(readerDocuments.map(\.id))
                    let updatedIDs = Set(updated.entries.map(\.id))
                    for entry in index.entries where loadedIDs.contains(entry.id) && !updatedIDs.contains(entry.id) {
                        if let sameSection = updated.entries.firstIndex(where: { $0.section == entry.section }) {
                            updated.entries[sameSection] = entry
                        } else if let following = updated.entries.firstIndex(where: {
                            $0.title.localizedStandardCompare(entry.title) == .orderedDescending
                        }) {
                            updated.entries.insert(entry, at: following)
                        } else {
                            updated.entries.append(entry)
                        }
                    }
                    screen.index = updated
                }
                indexStatus = updated.complete ? nil : "Inhaltsverzeichnis unvollständig"
            } catch is CancellationError { return }
            catch { indexStatus = "Inhaltsverzeichnis konnte nicht geladen werden" }
            requestNextEdge()
        }
    }

    func updateViewport(_ view: ReaderViewport, revision: UUID) {
        guard revision == readerRevision else { return }
        viewport = view
        if view.docId != screen.reading?.id,
           let document = readerDocuments.first(where: { $0.id == view.docId }) {
            setReading(document)
        }
        requestNextEdge()
    }

    private func setReading(_ document: Reading) {
        screen.reading = document
        if findVisible && !scopedSearch {
            textMatches = []
            activeFindMatch = nil
            lastRequestedFind = ""
            findStatus = nil
        }
        guard let law = screen.index?.law else { return }
        readingPosition?.cancel()
        readingPosition = Task {
            do {
                try await Task.sleep(for: .milliseconds(300))
                let _: Bool = try await backend.call("remember", arguments(("law", law.id), ("doc_id", document.id)))
            } catch {}
        }
    }

    private func requestNextEdge() {
        guard edgeLoad == nil, busy == nil, let viewport, let index = screen.index,
              let first = readerDocuments.first, let last = readerDocuments.last else { return }
        let order: [ReaderEdge] = preferredEdge == .later ? [.later, .earlier] : [.earlier, .later]
        for edge in order where !failedEdges.contains(edge) {
            let anchor = edge == .earlier ? first.id : last.id
            let near = edge == .earlier ? viewport.nearEarlier : viewport.nearLater
            guard near, let i = index.entries.firstIndex(where: { $0.id == anchor }) else { continue }
            let target = i + (edge == .earlier ? -1 : 1)
            guard index.entries.indices.contains(target) else { continue }
            let entry = index.entries[target]
            loadEdge(edge, entry: entry, law: index.law)
            return
        }
    }

    private func loadEdge(_ edge: ReaderEdge, entry: Entry, law: Law) {
        let revision = readerRevision
        edgeLoad = Task {
            do {
                let document: Reading = try await backend.call(
                    "open_entry", arguments(("law", law), ("entry", entry), ("remember", false))
                )
                guard revision == readerRevision else { return }
                edgeLoad = nil
                preferredEdge = edge == .earlier ? .later : .earlier
                if let heading = document.heading,
                   let index = screen.index?.entries.firstIndex(where: { $0.id == document.id }),
                   screen.index?.entries[index].heading != heading {
                    screen.index?.entries[index].heading = heading
                }
                if edge == .earlier { readerDocuments.insert(document, at: 0) }
                else { readerDocuments.append(document) }
            } catch is CancellationError {
            } catch {
                edgeLoad = nil
                failedEdges.append(edge)
                edgeError = "\(entry.title) konnte nicht geladen werden."
                requestNextEdge()
            }
        }
    }

    func retryEdge() {
        failedEdges = []
        edgeError = nil
        requestNextEdge()
    }

    func toggleSummary() {
        summaryVisible.toggle()
        if summaryVisible, summary == nil { loadSummary() }
    }

    private func loadSummary() {
        guard let hit = screen.reading?.hit else { return }
        summaryTask?.cancel()
        summaryLoading = true
        summaryTask = Task {
            do { summary = try await backend.call("summary", arguments(("hit", hit))) }
            catch is CancellationError { return }
            catch { summary = JudgmentSummary(sections: [], message: error.localizedDescription) }
            summaryLoading = false
        }
    }

    func beginFind() {
        if !findVisible { scopedSearch = screen.index != nil }
        findVisible = true
    }

    func closeFind() {
        findVisible = false
        findTask?.cancel()
        finding = false
        findText = ""
        lastRequestedFind = ""
        activeFindMatch = nil
        textMatches = []
        lawMatches = []
        findStatus = nil
        if let target = reveal, target.position.end > target.position.start {
            self.reveal = nil
            revealID = UUID()
        }
    }

    func find() {
        let text = findText.trimmingCharacters(in: .whitespacesAndNewlines)
        findTask?.cancel()
        lawMatches = []
        textMatches = []
        activeFindMatch = nil
        finding = false
        findStatus = nil
        lastRequestedFind = text
        guard !text.isEmpty else { return }
        if scopedSearch, let law = screen.index?.law {
            finding = true
            findStatus = "Durchsuche Inhaltsverzeichnis …"
            findTask = Task { [self] in
                do {
                    let report: LawSearchReport = try await backend.call(
                        "search_law",
                        arguments(("law", law), ("start", screen.reading?.id), ("text", text))
                    ) { [weak self] data in
                        guard let self, let batch = self.backend.decode([LawMatch].self, from: data) else {
                            return
                        }
                        self.lawMatches += batch
                        self.findStatus = "\(self.lawMatches.count) Treffer · Suche läuft …"
                    }
                    var parts = [lawMatches.isEmpty ? "Keine Treffer" : "\(lawMatches.count) Treffer"]
                    if report.limited { parts.append("Trefferlimit erreicht") }
                    if report.failures > 0 { parts.append("\(report.failures) Bestimmungen nicht geladen") }
                    if !report.complete { parts.append("Inhaltsverzeichnis unvollständig") }
                    findStatus = parts.joined(separator: " · ")
                    finding = false
                } catch is CancellationError {}
                catch {
                    findStatus = error.localizedDescription
                    finding = false
                }
            }
        } else {
            let pattern = try? NSRegularExpression(
                pattern: NSRegularExpression.escapedPattern(for: text), options: .caseInsensitive
            )
            textMatches = screen.reading?.blocks.enumerated().flatMap { index, block in
                pattern?.matches(in: block.text, range: NSRange(location: 0, length: block.text.utf16.count))
                    .map { Position(block: index, start: $0.range.location, end: NSMaxRange($0.range)) } ?? []
            } ?? []
            findStatus = textMatches.isEmpty ? "Keine Treffer" : "\(textMatches.count) Treffer"
            if !textMatches.isEmpty { nextMatch(1) }
        }
    }

    func stopFind() {
        findTask?.cancel()
        finding = false
        findStatus = lawMatches.isEmpty ? "Suche abgebrochen" : "\(lawMatches.count) Treffer · Suche abgebrochen"
    }

    func nextMatch(_ step: Int) {
        if lastRequestedFind != findText.trimmingCharacters(in: .whitespacesAndNewlines) {
            find()
            return
        }
        let count = scopedSearch ? lawMatches.count : textMatches.count
        guard count > 0 else { return }
        let index = ((activeFindMatch ?? (step > 0 ? -1 : 0)) + step + count) % count
        activeFindMatch = index
        if scopedSearch {
            let match = lawMatches[index]
            openEntry(match.entry, position: match.position)
        } else {
            scroll(to: textMatches[index])
        }
    }

    func libraryAction(_ operation: String, _ data: [String: Argument]) {
        workspaceLoad?.cancel()
        workspaceLoad = Task {
            do { library = try await backend.call(operation, data) }
            catch is CancellationError {}
            catch { status = error.localizedDescription }
        }
    }

    func save() {
        guard let project = library?.active, let doc = screen.reading else { return }
        libraryAction("save_item", arguments(("project", project), ("law", screen.index?.law), ("hit", doc.hit)))
    }

    func copy(_ text: String, feedback: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        status = feedback
    }

    func addMarks(_ spans: [MarkSpan], color: Int, document: Reading) {
        Task {
            do {
                let ids: [Int] = try await backend.call("add_marks", arguments(
                    ("doc_id", document.id), ("law", document.hit?.gesetzesnummer),
                    ("section", document.hit?.section), ("marks", spans), ("color", color)
                ))
                let marks = zip(ids, spans).map { id, span in
                    Highlight(id: id, block: span.block, start: span.start, end: span.end, color: color)
                }
                updateMarks(for: document.id) { $0 += marks }
            } catch { status = error.localizedDescription }
        }
    }

    func removeMarks(_ ids: [Int], document: Reading) {
        Task {
            do {
                let _: Bool = try await backend.call("remove_marks", arguments(("ids", ids)))
                updateMarks(for: document.id) { $0.removeAll { ids.contains($0.id) } }
            } catch { status = error.localizedDescription }
        }
    }

    private func updateMarks(for id: String, edit: (inout [Highlight]) -> Void) {
        if let index = readerDocuments.firstIndex(where: { $0.id == id }) {
            edit(&readerDocuments[index].highlights)
        }
        if screen.reading?.id == id, var doc = screen.reading {
            edit(&doc.highlights)
            screen.reading = doc
        }
        for i in back.indices where back[i].reading?.id == id {
            if var doc = back[i].reading { edit(&doc.highlights); back[i].reading = doc }
        }
        for i in forward.indices where forward[i].reading?.id == id {
            if var doc = forward[i].reading { edit(&doc.highlights); forward[i].reading = doc }
        }
    }
}
