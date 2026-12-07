import AppKit
import SwiftUI
import ValiseCore

/// The board window (ADR-0028). An `NSWindow` the app owns rather than a
/// SwiftUI `Window` scene, so it never opens by itself at launch. While it is
/// open the app is a regular app with a Dock icon and ⌘-Tab; closing it puts
/// the app back in the menu bar only.
@MainActor
final class BoardWindowController: NSObject, NSWindowDelegate {
  private var window: NSWindow?
  private let model: BoardModel
  private let signIn: () -> Void

  init(model: BoardModel, signIn: @escaping () -> Void) {
    self.model = model
    self.signIn = signIn
  }

  func show() {
    if window == nil {
      let view = BoardView(model: model, signIn: signIn)
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1320, height: 760),
        styleMask: [.titled, .closable, .miniaturizable, .resizable],
        backing: .buffered, defer: false)
      window.title = "Valise"
      window.contentView = NSHostingView(rootView: view)
      window.isReleasedWhenClosed = false
      window.setFrameAutosaveName("ValiseBoard")
      // Room for one board column beside the inspector.
      window.minSize = NSSize(width: InspectorView.width + 340, height: 420)
      window.delegate = self
      if !window.setFrameUsingName("ValiseBoard") { window.center() }
      self.window = window
    }
    NSApp.setActivationPolicy(.regular)
    window?.makeKeyAndOrderFront(nil)
    NSApp.activate()
    model.appeared()
  }

  func windowDidBecomeKey(_ notification: Notification) {
    model.reload()
  }

  func windowWillClose(_ notification: Notification) {
    model.disappeared()
    NSApp.setActivationPolicy(.accessory)
  }
}

struct BoardView: View {
  @ObservedObject var model: BoardModel
  let signIn: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      header
      Divider()
      if let banner = model.banner {
        HStack {
          Text(banner)
          Spacer()
          Button("Dismiss") { model.banner = nil }.buttonStyle(.link)
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(Color.orange.opacity(0.15))
      }
      if model.unreachable {
        HStack {
          Text("Couldn't reach Valise")
          Button("Retry") { model.reload() }
          Spacer()
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
      }
      content
    }
    .frame(minWidth: 640, minHeight: 420)
    .background(
      Button("Reload") { model.reload() }.keyboardShortcut("r").hidden()
    )
  }

  private var header: some View {
    HStack(spacing: 12) {
      Picker("Project", selection: $model.project) {
        Text("All projects").tag(String?.none)
        ForEach(model.board?.projects ?? [], id: \.project) { item in
          Text("\(item.project)  \(item.count)").tag(String?.some(item.project))
        }
      }
      .frame(maxWidth: 260)
      TextField("Search", text: $model.query)
        .textFieldStyle(.roundedBorder)
        .frame(maxWidth: 260)
        .onSubmit { model.reload() }
      Spacer()
      Button("Edit Columns…") { model.openInBrowser(columnsPath) }
      Button("Open in Browser") { model.openInBrowser(columnsPath) }
    }
    .padding(10)
  }

  private var columnsPath: String {
    var path = "/todos?view=board"
    if let project = model.project,
      let encoded = project.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)
    {
      path += "&project=\(encoded)"
    }
    return path
  }

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .signedOut:
      VStack(spacing: 12) {
        Text("Sign in to see your board.")
        Button("Sign In…", action: signIn).keyboardShortcut(.defaultAction)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    case .loading where model.board == nil:
      Color.clear.frame(maxWidth: .infinity, maxHeight: .infinity)
    default:
      if let board = model.board {
        HStack(spacing: 0) {
          BoardColumns(model: model, board: board)
            .opacity(model.unreachable ? 0.5 : 1)
          if model.selected != nil {
            Divider()
            InspectorView(model: model)
              .frame(width: InspectorView.width)
          }
        }
      }
    }
  }
}

struct BoardColumns: View {
  @ObservedObject var model: BoardModel
  let board: Board
  /// The board holds the keyboard while no field does: arrows move the
  /// selection, Return edits the title, Escape closes the inspector. A text
  /// field that has focus keeps its own arrows.
  @FocusState private var focused: Bool

  var body: some View {
    columns
      .focusable()
      .focusEffectDisabled()
      .focused($focused)
      .onMoveCommand { direction in
        guard !textHasKeyboard() else { return }
        switch direction {
        case .up: model.moveSelection(.up)
        case .down: model.moveSelection(.down)
        case .left: model.moveSelection(.left)
        case .right: model.moveSelection(.right)
        @unknown default: break
        }
      }
      .onKeyPress(.return) {
        guard model.selected != nil, !textHasKeyboard() else { return .ignored }
        model.editTitle()
        return .handled
      }
      .onExitCommand { if !textHasKeyboard() { model.selected = nil } }
      .onAppear { focused = true }
      // A click on a card or on the board takes the keyboard back from a
      // field in the inspector, which saves what that field held.
      .onChange(of: model.selected) { focused = true }
      .onChange(of: model.boardFocus) { focused = true }
  }

  private var columns: some View {
    VStack(alignment: .leading, spacing: 0) {
      if board.left > 0 {
        HStack {
          Text("Showing the first 500 cards; \(board.left) more match.")
          Button("Open the list") { model.openInBrowser("/todos") }.buttonStyle(.link)
        }
        .font(.callout).foregroundStyle(.secondary)
        .padding(.horizontal, 12).padding(.top, 8)
      }
      GeometryReader { geometry in
        let width = columnWidth(available: geometry.size.width)
        ScrollView(.horizontal) {
          HStack(alignment: .top, spacing: Self.gap) {
            ForEach(Array(board.columns.enumerated()), id: \.offset) { index, column in
              ColumnView(model: model, board: board, column: column, index: index)
                .frame(width: width)
            }
          }
          .padding(Self.gap)
          .frame(height: geometry.size.height, alignment: .top)
          // A click between columns or below the cards closes the inspector.
          .background(
            Color.clear.contentShape(Rectangle()).onTapGesture {
              model.selected = nil
              focused = true
            })
        }
      }
    }
  }

  private static let gap: CGFloat = 12

  /// Columns share the window between 300 and 440 points each; below 300 the
  /// board scrolls sideways instead of squeezing the cards.
  private func columnWidth(available: CGFloat) -> CGFloat {
    let count = CGFloat(max(board.columns.count, 1))
    let share = (available - Self.gap * (count + 1)) / count
    return min(max(share, 300), 440)
  }
}

struct ColumnView: View {
  @ObservedObject var model: BoardModel
  let board: Board
  let column: BoardColumn
  let index: Int
  @State private var adding = false
  @State private var draft = ""
  @State private var targeted = false

  var body: some View {
    let cards = board.cards(in: index)
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Text(column.name).font(.headline)
        Text("\(cards.count)").foregroundStyle(.secondary)
        Spacer()
      }
      GeometryReader { geometry in
      ScrollViewReader { proxy in
      ScrollView(.vertical) {
        LazyVStack(alignment: .leading, spacing: 6) {
          ForEach(Array(cards.enumerated()), id: \.element.id) { position, card in
            CardView(model: model, board: board, card: card)
              .id(card.id)
              .draggable(card.id)
              .dropDestination(for: String.self) { ids, _ in
                guard let id = ids.first, id != card.id else { return false }
                model.move(id, to: index, at: position)
                return true
              }
          }
          footer(count: cards.count)
        }
        // The empty space below the cards is the column's too: a click there
        // closes the inspector. The scroll view would take it otherwise.
        .frame(minHeight: geometry.size.height, alignment: .top)
        .contentShape(Rectangle())
        .onTapGesture { model.selected = nil }
      }
      .scrollIndicators(.never)
      // An arrow key that selects a card out of sight scrolls to it.
      .onChange(of: model.selected) { _, id in
        guard let id, cards.contains(where: { $0.id == id }) else { return }
        withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo(id) }
      }
      }
      }
    }
    .contentShape(Rectangle())
    // A click on the column's header closes the inspector too.
    .onTapGesture { model.selected = nil }
    .padding(8)
    .frame(maxHeight: .infinity, alignment: .top)
    .background(
      RoundedRectangle(cornerRadius: 8)
        .fill(targeted ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.07))
    )
    .dropDestination(for: String.self) { ids, _ in
      guard let id = ids.first else { return false }
      model.move(id, to: index, at: board.cards(in: index).filter { $0.id != id }.count)
      return true
    } isTargeted: { targeted = $0 }
  }

  @ViewBuilder private func footer(count: Int) -> some View {
    if column.done {
      if board.olderDone > 0 {
        Text("Showing 14 days; \(board.olderDone) older").font(.caption).foregroundStyle(.secondary)
      }
    } else if adding {
      TextField("New to-do", text: $draft)
        .textFieldStyle(.roundedBorder)
        .onSubmit {
          model.create(draft, in: index)
          draft = ""
        }
        .onExitCommand {
          adding = false
          draft = ""
        }
    } else {
      Button {
        adding = true
      } label: {
        Label("New To-do", systemImage: "plus")
      }
      .buttonStyle(.borderless)
      .foregroundStyle(.secondary)
    }
  }
}

struct CardView: View {
  @ObservedObject var model: BoardModel
  let board: Board
  let card: Card

  var body: some View {
    HStack(alignment: .top, spacing: 8) {
      Button {
        model.toggleDone(card)
      } label: {
        Image(systemName: card.isDone ? "checkmark.circle.fill" : "circle")
          .foregroundStyle(card.isDone ? Color.accentColor : .secondary)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(card.isDone ? "Reopen" : "Complete")
      VStack(alignment: .leading, spacing: 4) {
        Text(card.title)
          .lineLimit(2)
          .strikethrough(card.isDone, color: .secondary)
          .foregroundStyle(card.isDone ? .secondary : .primary)
        if let blocked = card.blockedOn, card.state == "blocked" {
          Text("Blocked on \(blocked)").font(.caption).foregroundStyle(.red).lineLimit(2)
        }
        meta
      }
      Spacer(minLength: 0)
    }
    .padding(8)
    .background(
      RoundedRectangle(cornerRadius: 6)
        .fill(Color(nsColor: .controlBackgroundColor))
        .overlay(
          RoundedRectangle(cornerRadius: 6)
            .stroke(
              model.selected == card.id
                ? Color.accentColor : card.state == "blocked" ? Color.red.opacity(0.5) : .clear)
        )
    )
    .opacity(model.pending.contains(card.id) ? 0.5 : 1)
    .contentShape(Rectangle())
    .onTapGesture { model.selected = model.selected == card.id ? nil : card.id }
  }

  @ViewBuilder private var meta: some View {
    let tags = card.shownTags(columns: board.columns)
    let showsProject = model.project == nil && card.project != nil
    if showsProject || card.leaseHolder != nil || card.tasks.total > 0 || card.updates > 0
      || card.files > 0 || !tags.isEmpty
    {
      HStack(spacing: 8) {
        if showsProject, let project = card.project { Text(project) }
        if let holder = card.leaseHolder { Label(holder, systemImage: "person") }
        if card.tasks.total > 0 {
          Label("\(card.tasks.done)/\(card.tasks.total)", systemImage: "checklist")
        }
        if card.updates > 0 { Label("\(card.updates)", systemImage: "text.bubble") }
        if card.files > 0 { Label("\(card.files)", systemImage: "paperclip") }
        ForEach(tags, id: \.self) { Text($0) }
      }
      .font(.caption)
      .foregroundStyle(.secondary)
      .lineLimit(1)
    }
  }
}
