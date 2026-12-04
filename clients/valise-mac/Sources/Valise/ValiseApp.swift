import SwiftUI
import ValiseCore

/// A menu-bar app with no Dock icon (`LSUIElement` in Info.plist). ADR-0027.
@main
struct ValiseApp: App {
  @StateObject private var model = AppModel()

  var body: some Scene {
    MenuBarExtra {
      MenuContent(model: model)
    } label: {
      Image(systemName: model.menu.attention ? "exclamationmark.triangle" : "suitcase")
        .accessibilityLabel(model.menu.headline)
    }
    .menuBarExtraStyle(.menu)
  }
}

struct MenuContent: View {
  @ObservedObject var model: AppModel

  var body: some View {
    let menu = model.menu
    Text(menu.headline)
    if let problem = menu.problem { Text(problem) }
    if let busy = model.busy {
      Text(busy)
    } else if let primary = menu.primary, let title = menu.primaryTitle {
      Button(title) { model.perform(primary) }
    }
    if let outcome = model.outcome { Text(outcome) }

    Divider()
    ForEach(menu.details, id: \.self) { Text($0) }
    if let command = model.command {
      Text(command.detail)
      if command.canLink {
        Button("Link the `valise` command") { model.linkCommand() }
      }
    }

    Divider()
    if menu.canStop {
      Button("Stop sending") { model.stopSending() }.disabled(model.busy != nil)
    }
    Button("Import an export…") { model.importExport() }.disabled(model.busy != nil)
    Button("Open log") { model.openLog() }
    Button("Open Valise") { model.openConsole() }
    Toggle(
      "Open at Login",
      isOn: Binding(get: { model.opensAtLogin }, set: { model.setOpensAtLogin($0) }))

    Divider()
    Button("Quit Valise") { NSApp.terminate(nil) }.keyboardShortcut("q")
  }
}
