import Foundation

/// One `- [ ]` line of a to-do's body as the server counts it: its 1-based
/// source line, which `POST /mcp/app/todos/{id}/task` names to flip it.
public struct TaskItem: Decodable, Sendable, Equatable, Hashable {
  public var line: Int
  public var checked: Bool

  public init(line: Int, checked: Bool) {
    self.line = line
    self.checked = checked
  }
}

/// The to-dos' own projects and tags, most used first, as
/// `GET /mcp/app/vocabulary` answers them (principle P9).
public struct Vocabulary: Decodable, Sendable, Equatable {
  public var projects: [String]
  public var tags: [String]

  public init(projects: [String] = [], tags: [String] = []) {
    self.projects = projects
    self.tags = tags
  }

  /// Tags to offer while typing `prefix`: ones that start with it, then ones
  /// that contain it, most used first within each, never one the to-do
  /// already has nor a `project:` facet (the project has its own picker).
  public func tagSuggestions(_ prefix: String, excluding: [String], limit: Int = 6) -> [String] {
    let typed = prefix.trimmingCharacters(in: .whitespaces).lowercased()
      .trimmingCharacters(in: CharacterSet(charactersIn: "#"))
    let have = Set(excluding.map { $0.lowercased() })
    let open = tags.filter { !have.contains($0.lowercased()) && !$0.hasPrefix("project:") }
    guard !typed.isEmpty else { return Array(open.prefix(limit)) }
    let starts = open.filter { $0.lowercased().hasPrefix(typed) }
    let contains = open.filter {
      !$0.lowercased().hasPrefix(typed) && $0.lowercased().contains(typed)
    }
    return Array((starts + contains).prefix(limit))
  }
}

/// What the tag field holds, as tags: split on spaces and commas, a leading
/// `#` dropped, each once.
public func parseTagInput(_ text: String) -> [String] {
  var seen = Set<String>()
  return text.split(whereSeparator: { $0 == "," || $0.isWhitespace })
    .map { String($0.drop(while: { $0 == "#" })) }
    .filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
}

/// The states a person sets from the inspector's state menu, as
/// `POST /mcp/app/todos/{id}/state` takes them.
public enum TodoStateChoice: String, CaseIterable, Sendable {
  case pending, blocked, done, canceled

  public var label: String {
    switch self {
    case .pending: "Pending"
    case .blocked: "Blocked…"
    case .done: "Done"
    case .canceled: "Canceled"
    }
  }
}

/// The body's task boxes, by block index, mapped to the server's task lines:
/// the nth task box drawn is the nth `- [ ]` the server counted. When the
/// counts differ (Markdown the two parsers read differently), nothing maps,
/// and the boxes draw without a click rather than flip the wrong line.
public func taskLines(_ blocks: [MarkdownBlock], _ items: [TaskItem]) -> [Int: TaskItem] {
  let boxes = blocks.indices.filter {
    if case .listItem(_, .task) = blocks[$0].kind { return true }
    return false
  }
  guard boxes.count == items.count else { return [:] }
  return Dictionary(uniqueKeysWithValues: zip(boxes, items))
}

/// An arrow key on the board.
public enum BoardDirection: Sendable {
  case up, down, left, right
}

extension Board {
  /// The card an arrow key selects from `id`: up and down within its column,
  /// stopping at either end; left and right to the nearest column with cards,
  /// at the same row or that column's last. With nothing selected, or a
  /// selection the board no longer shows, any arrow selects the first card.
  public func card(from id: String?, going direction: BoardDirection) -> String? {
    guard let id, let current = cards.first(where: { $0.id == id }) else {
      return cards.first?.id
    }
    let column = cards(in: current.column)
    let row = column.firstIndex { $0.id == id } ?? 0
    switch direction {
    case .up: return column[max(row - 1, 0)].id
    case .down: return column[min(row + 1, column.count - 1)].id
    case .left, .right:
      let step = direction == .left ? -1 : 1
      var next = current.column + step
      while columns.indices.contains(next) {
        let target = cards(in: next)
        if !target.isEmpty { return target[min(row, target.count - 1)].id }
        next += step
      }
      return id
    }
  }
}

extension AppAPI {
  /// Set the state; `note` is the blocked reason, or the server's default.
  public func setState(_ id: String, _ state: TodoStateChoice, note: String? = nil) async throws
    -> TodoDetail
  {
    var body: [String: Any] = ["state": state.rawValue]
    if let note, !note.isEmpty { body["note"] = note }
    return try await write(id, "state", body)
  }

  /// Title (with the composer's `#tag` and `project:` grammar), body, or
  /// project; nil or empty clears a project.
  public func edit(_ id: String, field: String, value: String?) async throws -> TodoDetail {
    try await write(id, "edit", ["field": field, "value": value ?? ""])
  }

  /// The whole pointer list, as it should be after the edit.
  public func setRefs(_ id: String, _ refs: [TodoRef]) async throws -> TodoDetail {
    try await write(
      id, "edit",
      ["field": "refs", "refs": refs.map { ["kind": $0.kind, "value": $0.value] }])
  }

  /// Adds and removals, never the whole set, so an agent's concurrent tag
  /// edit survives.
  public func editTags(_ id: String, add: [String] = [], remove: [String] = []) async throws
    -> TodoDetail
  {
    try await write(id, "tags", ["add": add, "remove": remove])
  }

  public func comment(_ id: String, _ body: String) async throws -> TodoDetail {
    try await write(id, "comment", ["body": body])
  }

  /// Flip the task box at `item.line`; refused with 409 when the body moved.
  public func toggleTask(_ id: String, _ item: TaskItem) async throws -> TodoDetail {
    try await write(id, "task", ["line": item.line, "was": item.checked])
  }

  public func vocabulary() async throws -> Vocabulary {
    try await call("GET", "/mcp/app/vocabulary")
  }

  private func write(_ id: String, _ action: String, _ body: [String: Any]) async throws
    -> TodoDetail
  {
    try await call("POST", "/mcp/app/todos/\(Self.pathID(id))/\(action)", body: body)
  }
}
