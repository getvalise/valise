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
    didSet { if selected != oldValue { loadDetail() } }
  }
  @Published private(set) var detail: TodoDetail?

  let api: AppAPI
  private var timer: Timer?
  private var loading: Task<Void, Never>?

  init(api: AppAPI) {
    self.api = api
  }

  /// The window opened or became key.
  func appeared() {
    reload()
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

  private func loadDetail() {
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

  func openInBrowser(_ path: String) {
    Task {
      let origin = await api.origin ?? "https://app.valise.run"
      if let url = URL(string: origin + path) { NSWorkspace.shared.open(url) }
    }
  }
}
