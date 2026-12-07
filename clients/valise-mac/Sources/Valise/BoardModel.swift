import AppKit
import ValiseCore

/// The board window's state (ADR-0028, "Interaction contract: the board
/// window"). It keeps the last board it drew for the session, loads the
/// current one when the window opens or becomes key and every 60 s while it
/// is visible, and paints a move at once while the write goes out behind it.
@MainActor
final class BoardModel: ObservableObject {
  enum Phase: Equatable {
    case loading
    case signedOut
    case ready
  }

  @Published private(set) var board: Board?
  @Published private(set) var phase: Phase = .loading
  /// Valise did not answer the last load; the last board stays, dimmed.
  @Published private(set) var unreachable = false
  /// One line above the board: a refused move, a failed save.
  @Published var banner: String?
  /// Cards whose write has not landed yet; drawn dimmed.
  @Published private(set) var pending: Set<String> = []
  @Published var project: String? {
    didSet { if project != oldValue { reload() } }
  }
  @Published var query = ""
  @Published var selected: String? {
    didSet {
      guard selected != oldValue else { return }
      // Leaving a to-do saves what its fields held (P2).
      commitTitle()
      if let oldValue, let draft = bodyDrafts[oldValue] { saveBody(oldValue, draft) }
      loadDetail()
    }
  }
  @Published private(set) var detail: TodoDetail?
  /// The title being edited, with the to-do it belongs to, so a draft
  /// never lands on the next to-do.
  @Published var titleDraft: Draft?
  /// Bodies being edited, by to-do id. A reload never touches them; leaving
  /// the to-do saves its draft (P2: one field, one commit).
  @Published var bodyDrafts: [String: String] = [:]
  /// A field in the inspector holds the keyboard, so Escape cancels it
  /// rather than closing the pane.
  @Published var fieldActive = false
  /// Bumped when a field in the inspector closes, so the board takes the
  /// keyboard back and the arrows, Return and Escape work again.
  @Published private(set) var boardFocus = 0

  /// A field closed: the keyboard goes back to the board.
  func fieldClosed() {
    fieldActive = false
    boardFocus += 1
  }
  @Published private(set) var vocabulary = Vocabulary()

  let api: AppAPI
  private var timer: Timer?
  private var loading: Task<Void, Never>?

  init(api: AppAPI) {
    self.api = api
  }

  /// The window opened or became key.
  func appeared() {
    reload()
    Task { if let words = try? await api.vocabulary() { vocabulary = words } }
    timer?.invalidate()
    timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
      Task { @MainActor in self?.reload() }
    }
  }

  func disappeared() {
    timer?.invalidate()
    timer = nil
  }

  func reload() {
    loading?.cancel()
    let project = project
    let query = query
    loading = Task {
      do {
        let next = try await api.board(project: project, query: query)
        guard !Task.isCancelled else { return }
        // A move in flight keeps its painted place until it lands.
        if pending.isEmpty { board = next }
        phase = .ready
        unreachable = false
      } catch APIError.signInNeeded {
        phase = .signedOut
      } catch APIError.unreachable {
        unreachable = true
        if board != nil { phase = .ready }
      } catch let error as APIError {
        banner = error.line
      } catch {
        unreachable = true
      }
      if selected != nil { loadDetail() }
    }
  }

  func signedIn() {
    phase = .loading
    reload()
  }

  /// Drop `id` into `column` before the card at `index` (its count for the end).
  func move(_ id: String, to column: Int, at index: Int) {
    guard let current = board, let (next, placement) = current.moving(id, to: column, at: index),
      let card = current.cards.first(where: { $0.id == id })
    else { return }
    board = next
    pending.insert(id)
    let columns = current.columns
    let project = project
    Task {
      do {
        try await api.move(id, to: placement, columns: columns, project: project)
      } catch let error as APIError {
        board = current
        banner = "Couldn't move “\(card.title)”: \(error.line)"
        if error == .signInNeeded { phase = .signedOut }
      } catch {
        board = current
        banner = "Couldn't move “\(card.title)”."
      }
      pending.remove(id)
      if selected == id { loadDetail() }
    }
  }

  /// The circle: an open card goes to the top of Done; a done card reopens
  /// in the first open column its tags name.
  func toggleDone(_ card: Card) {
    guard let board else { return }
    if card.isDone {
      let tags = Set(card.tags.map { $0.lowercased() })
      let target =
        board.columns.firstIndex { !$0.done && $0.tag.map { tags.contains($0.lowercased()) } == true }
        ?? board.columns.firstIndex { !$0.done && $0.tag == nil }
        ?? 0
      move(card.id, to: target, at: board.cards(in: target).count)
    } else if let done = board.columns.firstIndex(where: \.done) {
      move(card.id, to: done, at: 0)
    } else {
      Task {
        do { try await api.setDone(card.id, true) } catch let error as APIError {
          banner = error.line
        } catch {}
        reload()
      }
    }
  }

  func create(_ title: String, in column: Int) {
    guard let board, board.columns.indices.contains(column) else { return }
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    let target = board.columns[column]
    let project = project
    Task {
      do {
        try await api.create(title: trimmed, project: project, column: target)
      } catch let error as APIError {
        banner = "Couldn't file “\(trimmed)”: \(error.line)"
      } catch {}
      reload()
    }
  }

  func loadDetail() {
    guard let id = selected else {
      detail = nil
      return
    }
    Task {
      do {
        let loaded = try await api.todo(id)
        if selected == id { detail = loaded }
      } catch APIError.refused(404, _) {
        if selected == id {
          selected = nil
          banner = "That to-do no longer exists."
        }
      } catch {}
    }
  }

  /// An arrow key on the board moves the selection; the inspector follows.
  func moveSelection(_ direction: BoardDirection) {
    guard let board, let next = board.card(from: selected, going: direction) else { return }
    selected = next
  }

  // MARK: Edits in the inspector

  /// One write on the open to-do. `paint` shows the change at once (P4: it
  /// moves because you moved it); the server's answer replaces it, and a
  /// refusal puts the last answer back and says why above the board.
  func write(
    _ id: String, _ what: String, paint: ((inout TodoDetail) -> Void)? = nil,
    _ send: @escaping (AppAPI) async throws -> TodoDetail
  ) {
    let before = detail
    if let paint, var painted = detail, painted.id == id {
      paint(&painted)
      detail = painted
    }
    Task {
      do {
        let answer = try await send(api)
        if selected == id { detail = answer }
      } catch let error as APIError {
        if selected == id, let before { detail = before }
        banner = "Couldn't \(what): \(error.line)"
        if error == .signInNeeded { phase = .signedOut }
        if case .refused(409, _) = error, selected == id { loadDetail() }
      } catch {
        if selected == id, let before { detail = before }
        banner = "Couldn't \(what)."
      }
      reload()
    }
  }

  /// Edit the open to-do's title: a click on it, or Return on the board once
  /// the to-do it shows is the selected one.
  func editTitle() {
    guard let detail, detail.id == selected else { return }
    titleDraft = Draft(id: detail.id, text: detail.title)
  }

  func commitTitle() {
    guard let draft = titleDraft else { return }
    titleDraft = nil
    setTitle(draft.id, draft.text)
  }

  func setTitle(_ id: String, _ title: String) {
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, detail?.id != id || trimmed != detail?.title else { return }
    write(id, "rename it", paint: { $0.title = trimmed }) {
      try await $0.edit(id, field: "title", value: trimmed)
    }
  }

  func saveBody(_ id: String, _ text: String) {
    bodyDrafts[id] = nil
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if detail?.id == id, trimmed == detail?.body { return }
    write(id, "save the description", paint: { $0.body = trimmed }) {
      try await $0.edit(id, field: "body", value: trimmed)
    }
  }

  func setProject(_ id: String, _ project: String?) {
    write(id, "change the project", paint: { $0.project = project }) {
      try await $0.edit(id, field: "project", value: project)
    }
  }

  func setState(_ id: String, _ state: TodoStateChoice, note: String? = nil) {
    write(
      id, "set it to \(state.rawValue)",
      paint: {
        $0.state = state.rawValue
        $0.blockedOn = state == .blocked ? note : nil
      }
    ) { try await $0.setState(id, state, note: note) }
  }

  func addTags(_ id: String, _ text: String) {
    let tags = parseTagInput(text)
    guard !tags.isEmpty else { return }
    write(
      id, "add \(tags.joined(separator: ", "))",
      paint: { detail in
        let have = Set(detail.tags.map { $0.lowercased() })
        detail.tags += tags.filter { !have.contains($0.lowercased()) }
      }
    ) { try await $0.editTags(id, add: tags) }
  }

  func removeTag(_ id: String, _ tag: String) {
    write(id, "remove \(tag)", paint: { $0.tags.removeAll { $0 == tag } }) {
      try await $0.editTags(id, remove: [tag])
    }
  }

  func setRefs(_ id: String, _ refs: [TodoRef]) {
    write(id, "change the pointers", paint: { $0.refs = refs }) {
      try await $0.setRefs(id, refs)
    }
  }

  func comment(_ id: String, _ body: String) {
    let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    write(id, "post the comment") { try await $0.comment(id, trimmed) }
  }

  func toggleTask(_ id: String, _ item: TaskItem) {
    write(id, "tick the box") { try await $0.toggleTask(id, item) }
  }

  func openInBrowser(_ path: String) {
    Task {
      let origin = await api.origin ?? "https://app.valise.run"
      if let url = URL(string: origin + path) { NSWorkspace.shared.open(url) }
    }
  }
}

/// A field's text while it is edited, and the to-do it belongs to.
struct Draft: Equatable {
  var id: String
  var text: String
}

/// A text field or text view has the keyboard, so the board's keys are its.
@MainActor func textHasKeyboard() -> Bool {
  NSApp.keyWindow?.firstResponder is NSText
}
