import SwiftUI

struct WorkspaceView: View {
    @ObservedObject var model: Workspace
    let readerSize: Double
    @Binding var useAI: Bool
    let searchFocus: UUID
    let findFocus: UUID

    @FocusState private var searchFocused: Bool
    @FocusState private var findFocused: Bool
    @State private var searchSelection: String?
    @State private var sectionFilter = ""
    @State private var projectName = ""
    @State private var creatingProject = false
    @State private var deletingProject: Project?
    @State private var columns: NavigationSplitViewVisibility = .all

    var body: some View {
        VStack(spacing: 0) {
            searchBar
            Divider()
            HSplitView {
                griffband.frame(minWidth: 145, idealWidth: 180, maxWidth: 300)
                NavigationSplitView(columnVisibility: $columns) {
                    sidebar.navigationSplitViewColumnWidth(min: 160, ideal: 215, max: 380)
                } detail: {
                    detail
                }
            }
            if let message = model.busy ?? model.status {
                Divider()
                HStack(spacing: 8) {
                    if model.busy != nil { ProgressView().controlSize(.small) }
                    Text(message).font(.callout).textSelection(.enabled).lineLimit(2)
                    Spacer()
                    if model.busy != nil {
                        Button("Abbrechen") { model.cancelNavigation() }
                    } else {
                        Button {
                            model.status = nil
                        } label: {
                            Image(systemName: "xmark").accessibilityLabel("Meldung schließen")
                        }
                        .buttonStyle(.borderless)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .background(.bar)
            }
        }
        .onAppear { searchFocused = true }
        .onChange(of: searchFocus) { _, _ in searchFocused = true }
        .onChange(of: model.screen.index?.law.id) { _, _ in sectionFilter = "" }
        .onChange(of: model.screen.query) { _, _ in searchSelection = model.screen.selectedResult }
        .onChange(of: model.screen.selectedResult) { _, selected in searchSelection = selected }
        .onChange(of: findFocus) { _, _ in findFocused = true }
        .alert("Neues Projekt", isPresented: $creatingProject) {
            TextField("Projektname", text: $projectName)
            Button("Erstellen") {
                let name = projectName.trimmingCharacters(in: .whitespacesAndNewlines)
                if !name.isEmpty { model.libraryAction("create_project", arguments(("name", name))) }
            }
            Button("Abbrechen", role: .cancel) {}
        }
        .alert("Projekt löschen?", isPresented: Binding(
            get: { deletingProject != nil }, set: { if !$0 { deletingProject = nil } }
        ), presenting: deletingProject) { project in
            Button("Löschen", role: .destructive) {
                model.libraryAction("delete_project", arguments(("id", project.id)))
            }
            Button("Abbrechen", role: .cancel) {}
        } message: { project in
            Text("„\(project.name)“ und seine Einträge werden gelöscht.")
        }
    }

    private var searchBar: some View {
        HStack(spacing: 12) {
            HStack(spacing: 2) {
                icon("chevron.left", "Zurück (⌘[)") { model.goBack() }
                    .disabled(!model.canGoBack)
                icon("chevron.right", "Vorwärts (⌘])") { model.goForward() }
                    .disabled(!model.canGoForward)
            }
            Spacer(minLength: 0)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Gesetz, §, Geschäftszahl oder Suchbegriff", text: $model.input)
                    .textFieldStyle(.plain)
                    .focused($searchFocused)
                    .accessibilityLabel("RIS-Schnellsuche")
                    .onSubmit { submitSearch(model.input) }
                if !model.input.isEmpty {
                    icon("xmark.circle.fill", "Suchfeld leeren") {
                        model.input = ""
                        searchFocused = true
                    }
                    .foregroundStyle(.secondary)
                }
                Menu {
                    if let history = model.library?.history, !history.isEmpty {
                        Section("Letzte Suchen") {
                            ForEach(history) { item in
                                Button(item.query) { submitSearch(item.query) }
                            }
                        }
                    }
                    Toggle("KI für Freitext verwenden", isOn: $useAI)
                } label: {
                    Label("Suchoptionen und Verlauf", systemImage: "clock.arrow.circlepath")
                        .labelStyle(.iconOnly)
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
                .help("Suchoptionen und Verlauf")
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 6))
            .frame(maxWidth: 620)
            Button("Suchen") { submitSearch(model.input) }
                .disabled(model.input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func submitSearch(_ query: String) {
        model.search(query, ai: useAI)
        if columns == .detailOnly { columns = .all }
    }

    private var sidebar: some View {
        VStack(spacing: 0) {
            Picker("Seitenleiste", selection: $model.screen.sidebar) {
                ForEach(SidebarPage.allCases) { page in
                    Text(page.rawValue).tag(page)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(10)

            switch model.screen.sidebar {
            case .results: searchResults
            case .contents: tableOfContents
            }
        }
    }

    @ViewBuilder private var searchResults: some View {
        if let outcome = model.screen.outcome, model.resultsAvailable {
            HStack {
                Text("\(outcome.laws.count + outcome.hits.count) Treffer").font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 6)
            List(selection: $searchSelection) {
                ForEach(outcome.laws) { law in
                    Row(title: law.name, subtitle: law.abbr == law.name ? nil : law.abbr)
                        .tag("law:" + law.id)
                }
                ForEach(outcome.hits) { hit in
                    Row(title: hit.title, subtitle: hit.subtitle).tag("hit:" + hit.id)
                }
            }
            .listStyle(.sidebar)
            .onChange(of: searchSelection) { _, id in activateResult(id, outcome: outcome) }
            .onKeyPress(.return) {
                activateResult(searchSelection, outcome: outcome)
                return .handled
            }
        } else {
            Text(model.screen.outcome == nil ? "Hier erscheinen deine Suchtreffer." : "Keine Treffer")
                .foregroundStyle(.secondary).font(.callout).padding(12)
            Spacer()
        }
    }

    private func activateResult(_ id: String?, outcome: SearchOutcome) {
        guard let id, model.screen.selectedResult != id else { return }
        if let law = outcome.laws.first(where: { "law:" + $0.id == id }) {
            model.choose(law)
        } else if let hit = outcome.hits.first(where: { "hit:" + $0.id == id }) {
            model.choose(hit)
        }
    }

    @ViewBuilder private var tableOfContents: some View {
        if let index = model.screen.index {
            TextField("Bestimmung filtern", text: $sectionFilter)
                .accessibilityLabel("Inhaltsverzeichnis filtern")
                .padding(.horizontal, 10)
                .padding(.bottom, 6)
                .onSubmit { if let first = visibleEntries(index).first { model.openEntry(first) } }
            if let status = model.indexStatus {
                HStack {
                    Text(status).font(.caption).foregroundStyle(.secondary)
                    if !status.hasSuffix("…") {
                        icon("arrow.clockwise", "Inhaltsverzeichnis neu laden") { model.loadIndex() }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 6)
            }
            ScrollViewReader { proxy in
                List(visibleEntries(index)) { entry in
                    Button { model.openEntry(entry) } label: {
                        Row(title: entry.title, subtitle: entry.heading == entry.title ? nil : entry.heading,
                            active: entry.id == model.screen.reading?.id)
                        .padding(.leading, CGFloat(min(max(0, entry.depth), 4) * 8))
                    }
                    .buttonStyle(.plain)
                    .id(entry.id)
                }
                .listStyle(.sidebar)
                .onAppear {
                    if let id = model.screen.reading?.id { proxy.scrollTo(id, anchor: .center) }
                }
                .onChange(of: model.screen.reading?.id) { _, id in
                    if let id { proxy.scrollTo(id, anchor: .center) }
                }
                .onChange(of: index.complete) { _, complete in
                    if complete, sectionFilter.isEmpty, let id = model.screen.reading?.id {
                        proxy.scrollTo(id, anchor: .center)
                    }
                }
            }
        } else if let current = model.screen.reading, model.outlineAvailable {
            List {
                ForEach(current.blocks.indices.filter { ["h1", "h2", "h3"].contains(current.blocks[$0].style) },
                        id: \.self) { block in
                    Button { model.scroll(to: Position(block: block)) } label: {
                        Row(title: current.blocks[block].text)
                    }.buttonStyle(.plain)
                }
            }.listStyle(.sidebar)
        } else {
            Text("Kein Inhaltsverzeichnis").font(.callout).foregroundStyle(.secondary).padding(12)
            Spacer()
        }
    }

    private func visibleEntries(_ index: LawIndex) -> [Entry] {
        let filter = sectionFilter.trimmingCharacters(in: .whitespacesAndNewlines)
        if filter.isEmpty { return index.entries }
        let number = filter.range(of: #"^(?:§\s*|art\.?\s*)?([0-9]+\p{L}*)$"#,
                                  options: [.regularExpression, .caseInsensitive]) != nil
        if number, let value = filter.range(of: #"[0-9]+\p{L}*"#, options: .regularExpression) {
            let key = filter[value].lowercased()
            let matches = index.entries.filter { entry in
                (entry.sectionNum ?? entry.title).localizedCaseInsensitiveContains(key)
            }
            return matches.filter { $0.sectionNum?.lowercased() == key }
                 + matches.filter { $0.sectionNum?.lowercased() != key }
        }
        return index.entries.filter {
            $0.title.localizedStandardContains(filter) || $0.heading?.localizedStandardContains(filter) == true
        }
    }

    private var griffband: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Griffband")
                .font(.headline)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
            projects
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(.bar)
    }

    @ViewBuilder private var projects: some View {
        if let library = model.library {
            HStack {
                Picker("Projekt", selection: Binding(get: { library.active }, set: {
                    model.libraryAction("select_project", arguments(("id", $0)))
                })) {
                    ForEach(library.projects) { project in Text(project.name).tag(project.id) }
                }
                .labelsHidden()
                Menu {
                    Button("Neues Projekt …") {
                        projectName = ""
                        creatingProject = true
                    }
                    Button("Projekt löschen …", role: .destructive) {
                        deletingProject = library.projects.first { $0.id == library.active }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").accessibilityLabel("Projekt verwalten")
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
            }
            .padding(.horizontal, 10)
            .padding(.bottom, 6)
            if library.items.isEmpty {
                Text("Gesetze und Entscheidungen mit dem Stern im Griffband speichern.")
                    .foregroundStyle(.secondary).font(.callout).padding(12)
                Spacer()
            } else {
                List(library.items) { item in
                    Button { model.choose(item) } label: {
                        Row(title: item.label, subtitle: item.label == item.name ? nil : item.name,
                            active: item.ref == (model.screen.index?.law.id ?? model.screen.reading?.id))
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        Button("Aus Griffband entfernen", role: .destructive) {
                            model.libraryAction("remove_item", arguments(("id", item.id)))
                        }
                    }
                }
                .listStyle(.sidebar)
            }
        } else {
            Spacer()
        }
    }

    @ViewBuilder private var detail: some View {
        if let doc = model.screen.reading {
            VStack(spacing: 0) {
                documentHeader(doc)
                if model.findVisible { findBar }
                if let error = model.edgeError {
                    HStack {
                        Text(error).foregroundStyle(.secondary).font(.callout)
                        Spacer()
                        Button("Erneut laden") { model.retryEdge() }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                }
                Divider()
                HSplitView {
                    GeometryReader { bounds in
                        DocumentView(documents: model.readerDocuments, revision: model.readerRevision,
                                     size: readerSize, reveal: model.reveal, revealID: model.revealID,
                                     onViewport: model.updateViewport) { document, marks, color in
                            model.addMarks(marks, color: color, document: document)
                        } erase: { document, ids in
                            model.removeMarks(ids, document: document)
                        }
                        .frame(maxWidth: 810)
                        .frame(width: bounds.size.width, height: bounds.size.height)
                    }
                    .frame(minWidth: 250)
                    if model.summaryVisible && model.summaryAvailable { summaryPane.frame(minWidth: 200, idealWidth: 270) }
                }
            }
            .background(Color(nsColor: .textBackgroundColor))
        } else {
            emptyDetail
        }
    }

    private func documentHeader(_ doc: Reading) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(doc.title).font(.headline).lineLimit(2).textSelection(.enabled)
                if let subtitle = documentSubtitle(doc),
                   !subtitle.isEmpty, subtitle != doc.title {
                    Text(subtitle).font(.callout).foregroundStyle(.secondary).lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            if model.screen.index != nil {
                HStack(spacing: 0) {
                    icon("chevron.up", "Vorige Bestimmung") { model.step(-1) }
                        .disabled(model.adjacent(-1) == nil)
                    icon("chevron.down", "Nächste Bestimmung") { model.step(1) }
                        .disabled(model.adjacent(1) == nil)
                }
            }
            icon("magnifyingglass", "Im Gesetz oder Dokument suchen (⌘F)") {
                model.beginFind()
                findFocused = true
            }
            if model.summaryAvailable {
                icon(model.summaryVisible ? "sidebar.right.fill" : "sidebar.right", "KI-Zusammenfassung") {
                    model.toggleSummary()
                }
            }
            icon(model.isSaved ? "star.fill" : "star", "Im Griffband speichern (⌘D)") { model.save() }
                .disabled(model.isSaved || model.library == nil)
            Menu {
                Link("Original im Browser öffnen", destination: doc.source)
                Button("Fundstelle kopieren") { model.copy(doc.reference, feedback: "Fundstelle kopiert") }
                Button("Link kopieren") { model.copy(doc.source.absoluteString, feedback: "Link kopiert") }
            } label: {
                Image(systemName: "square.and.arrow.up").accessibilityLabel("Quelle und Fundstelle")
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .help("Quelle und Fundstelle")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
    }

    private func documentSubtitle(_ doc: Reading) -> String? {
        let section = doc.hit?.section?.trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        if let heading = doc.heading,
           heading.trimmingCharacters(in: CharacterSet(charactersIn: ". ")) != section {
            return heading
        }
        return model.screen.index?.law.title ?? doc.hit?.subtitle
    }

    private var findBar: some View {
        VStack(spacing: 0) {
            Divider()
            HStack(spacing: 8) {
                TextField("Suchbegriff", text: $model.findText)
                    .focused($findFocused)
                    .onAppear { findFocused = true }
                    .onSubmit { model.find() }
                    .onExitCommand { model.closeFind() }
                if model.screen.index != nil {
                    Picker("Suchbereich", selection: $model.scopedSearch) {
                        Text("Ganzes Gesetz").tag(true)
                        Text("Aktueller Text").tag(false)
                    }
                    .labelsHidden()
                    .fixedSize()
                    .onChange(of: model.scopedSearch) { _, _ in model.find() }
                }
                Button("Suchen") { model.find() }
                    .disabled(model.findText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                icon("chevron.up", "Voriger Treffer (⇧⌘G)") { model.nextMatch(-1) }
                icon("chevron.down", "Nächster Treffer (⌘G)") { model.nextMatch(1) }
                icon("xmark", "Suche schließen") { model.closeFind() }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            if let status = model.findStatus {
                HStack {
                    Text(status).font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    if model.finding {
                        ProgressView().controlSize(.small)
                        Button("Abbrechen") { model.stopFind() }
                    }
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 6)
            }
            if !model.lawMatches.isEmpty && model.scopedSearch {
                Divider()
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(model.lawMatches) { match in
                            Button { model.openEntry(match.entry, position: match.position) } label: {
                                HStack(alignment: .top, spacing: 8) {
                                    Text(match.entry.title).font(.callout.weight(.semibold))
                                    Text(match.excerpt).font(.callout).lineLimit(2)
                                    Spacer(minLength: 0)
                                }.padding(.horizontal, 12).padding(.vertical, 5).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                            Divider()
                        }
                    }
                }.frame(maxHeight: 132)
            }
        }
        .background(.bar)
    }

    private var summaryPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("KI-Zusammenfassung").font(.headline)
                Text("shrinkwrap.legal").font(.caption).foregroundStyle(.secondary)
                if model.summaryLoading { ProgressView().controlSize(.small) }
                if let summary = model.summary {
                    if !summary.message.isEmpty {
                        Text(summary.message).foregroundStyle(.secondary)
                    }
                    ForEach(summary.sections) { section in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(section.title).font(.callout.weight(.semibold))
                            Text(section.text).textSelection(.enabled)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
        }
    }

    @ViewBuilder private var emptyDetail: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let index = model.screen.index {
                Text(index.law.name).font(.title2.weight(.semibold))
                if let first = index.entries.first {
                    Button("Erste Bestimmung öffnen") { model.openEntry(first) }
                } else if model.indexStatus == nil {
                    Text("Keine Bestimmungen verfügbar.").foregroundStyle(.secondary)
                }
            } else if let outcome = model.screen.outcome {
                Text(outcome.label).font(.title2.weight(.semibold))
                if model.resultsAvailable {
                    Text("Wähle einen Treffer zum Lesen.").foregroundStyle(.secondary)
                    if model.screen.sidebar != .results || columns == .detailOnly {
                        Button("Treffer anzeigen") {
                            columns = .all
                            model.screen.sidebar = .results
                        }
                    }
                } else {
                    Text(outcome.message.isEmpty ? "Keine Treffer." : outcome.message)
                        .foregroundStyle(.secondary)
                    Button("Erneut suchen") { model.retrySearch() }
                }
            } else {
                Text("RIS-Schnellsuche").font(.title2.weight(.semibold))
                Text("Gib eine Fundstelle oder einen Suchbegriff ein.")
                    .foregroundStyle(.secondary)
                HStack {
                    ForEach(["§ 1295 ABGB", "Art. 7 B-VG", "4 Ob 8/25t"], id: \.self) { example in
                        Button(example) { submitSearch(example) }
                    }
                }
            }
        }
        .padding(30)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(nsColor: .textBackgroundColor))
    }

    private func icon(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).frame(width: 19, height: 19)
                .accessibilityLabel(label)
        }
        .buttonStyle(.borderless)
        .help(label)
    }
}

private struct Row: View {
    let title: String
    var subtitle: String?
    var active = false

    var body: some View {
        HStack(spacing: 5) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).fontWeight(active ? .semibold : .regular).lineLimit(2)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            if active {
                Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 3)
        .contentShape(Rectangle())
    }
}
