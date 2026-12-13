import SwiftUI
import ValiseCore

/// A menu-bar app with no Dock icon (`LSUIElement` in Info.plist). ADR-0027.
@main
struct ValiseApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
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
    if let update = model.availableUpdate {
      Button("Update to v\(update.version)…") { model.openUpdate() }
    }

    // Option-click adds what a person debugging needs; a plain click shows
    // state and actions only.
    if model.showsDetails {
      Divider()
      ForEach(menu.details, id: \.self) { Text($0) }
      if let command = model.command {
        Text(command.detail)
        if command.canLink {
          Button("Link the `valise` command") { model.linkCommand() }
        }
      }
    }

    Divider()
    if menu.signedIn {
      Toggle(
        "Send sessions",
        isOn: Binding(get: { !model.sendingOff }, set: { model.setSending($0) })
      ).disabled(model.busy != nil)
    }
    Button("Import an export…") { model.importExport() }.disabled(model.busy != nil)
    if model.showsDetails {
      Button("Open log") { model.openLog() }
    }
    Button("Open Valise") { model.openWindow() }
    Button("Open in Browser") { model.openConsole() }
    Toggle(
      "Open at Login",
      isOn: Binding(get: { model.opensAtLogin }, set: { model.setOpensAtLogin($0) }))

    Divider()
    // Signed out, Sign in… is the menu's primary action at the top.
    if menu.signedIn {
      Button("Sign out") { model.signOut() }.disabled(model.busy != nil)
    }
    Button(model.checkingUpdates ? "Checking for Updates…" : "Check for Updates…") {
      model.checkForUpdates()
    }.disabled(model.checkingUpdates)
    Button("Quit Valise") { NSApp.terminate(nil) }.keyboardShortcut("q")
  }
}

/// Opening Valise again from Finder, Spotlight or the Dock opens the board
/// window, as a regular app's reopen does.
final class AppDelegate: NSObject, NSApplicationDelegate {
  @MainActor static weak var model: AppModel?

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    Self.model?.openWindow()
    return false
  }
}
