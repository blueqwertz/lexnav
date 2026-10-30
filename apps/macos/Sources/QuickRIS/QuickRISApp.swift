import SwiftUI

@main
@MainActor
struct QuickRISApp: App {
    @StateObject private var workspace = Workspace()
    @AppStorage("readerSize") private var readerSize = 16.0
    @AppStorage("useAI") private var useAI = true
    @State private var searchFocus = UUID()
    @State private var findFocus = UUID()

    var body: some Scene {
        Window("Quick RIS", id: "main") {
            WorkspaceView(model: workspace, readerSize: readerSize, useAI: $useAI,
                          searchFocus: searchFocus, findFocus: findFocus)
                .frame(minWidth: 700, minHeight: 480)
                .task { workspace.loadLibrary() }
        }
        .defaultSize(width: 1120, height: 730)
        .commands {
            CommandGroup(replacing: .textEditing) {
                Button("Schnellsuche") { searchFocus = UUID() }.keyboardShortcut("k")
                Button("In Gesetz oder Dokument suchen") {
                    workspace.beginFind()
                    findFocus = UUID()
                }
                .keyboardShortcut("f")
                .disabled(workspace.screen.reading == nil && workspace.screen.index == nil)
                Button("Nächster Suchtreffer") { workspace.nextMatch(1) }
                    .keyboardShortcut("g").disabled(!workspace.findVisible)
                Button("Voriger Suchtreffer") { workspace.nextMatch(-1) }
                    .keyboardShortcut("g", modifiers: [.command, .shift]).disabled(!workspace.findVisible)
            }
            CommandMenu("Navigation") {
                Button("Zurück") { workspace.goBack() }.keyboardShortcut("[")
                    .disabled(!workspace.canGoBack)
                Button("Vorwärts") { workspace.goForward() }.keyboardShortcut("]")
                    .disabled(!workspace.canGoForward)
                Divider()
                Button("Vorige Bestimmung") { workspace.step(-1) }
                    .keyboardShortcut(.upArrow, modifiers: [.option, .command])
                    .disabled(workspace.adjacent(-1) == nil)
                Button("Nächste Bestimmung") { workspace.step(1) }
                    .keyboardShortcut(.downArrow, modifiers: [.option, .command])
                    .disabled(workspace.adjacent(1) == nil)
                Divider()
                Button("Im Griffband speichern") { workspace.save() }
                    .keyboardShortcut("d").disabled(workspace.screen.reading == nil || workspace.isSaved)
                Button("Fundstelle kopieren") {
                    if let reference = workspace.screen.reading?.reference {
                        workspace.copy(reference, feedback: "Fundstelle kopiert")
                    }
                }
                .keyboardShortcut("c", modifiers: [.command, .shift])
                .disabled(workspace.screen.reading == nil)
            }
            CommandGroup(after: .toolbar) {
                Button("Text größer") { readerSize = min(readerSize + 1, 28) }.keyboardShortcut("+")
                Button("Text kleiner") { readerSize = max(readerSize - 1, 12) }.keyboardShortcut("-")
                Button("Standardtextgröße") { readerSize = 16 }.keyboardShortcut("0")
            }
        }
    }
}
