import Foundation

/// The board as `GET /mcp/app/board` answers it (ADR-0028): the person's
/// columns and the cards in scope, in board order, each naming its column.
public struct Board: Decodable, Sendable, Equatable {
  public var columns: [BoardColumn]
  public var cards: [Card]
  /// Cards the filters match past the board's limit of 500.
  public var left: Int
  public var olderDone: Int
  public var projects: [ProjectCount]

  public init(
    columns: [BoardColumn], cards: [Card], left: Int = 0, olderDone: Int = 0,
    projects: [ProjectCount] = []
  ) {
    self.columns = columns
    self.cards = cards
    self.left = left
    self.olderDone = olderDone
    self.projects = projects
  }

  /// The cards in one column, top to bottom.
  public func cards(in column: Int) -> [Card] {
    cards.filter { $0.column == column }
  }
}

public struct BoardColumn: Decodable, Sendable, Equatable, Hashable {
  public var name: String
  /// The tag a card carries to sit here; nil for the catch-all column.
  public var tag: String?
  public var done: Bool
  public var today: Bool

  public init(name: String, tag: String?, done: Bool = false, today: Bool = false) {
    self.name = name
    self.tag = tag
    self.done = done
    self.today = today
  }

  enum CodingKeys: String, CodingKey { case name, tag, done, today }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    name = try c.decode(String.self, forKey: .name)
    tag = try c.decodeIfPresent(String.self, forKey: .tag)
    done = try c.decodeIfPresent(Bool.self, forKey: .done) ?? false
    today = try c.decodeIfPresent(Bool.self, forKey: .today) ?? false
  }

  /// What `POST /mcp/app/board/move` names this column by.
  public var moveTarget: String { done ? "done" : (tag ?? "") }
}

public struct TaskProgress: Decodable, Sendable, Equatable, Hashable {
  public var done: Int
  public var total: Int
  public init(done: Int, total: Int) {
    self.done = done
    self.total = total
  }
}

public struct ProjectCount: Decodable, Sendable, Equatable, Hashable {
  public var project: String
  public var count: Int
}

public struct Card: Decodable, Sendable, Equatable, Identifiable, Hashable {
  public var id: String
  public var title: String
  public var body: String
  public var project: String?
  public var tags: [String]
  public var state: String
  public var leaseHolder: String?
  public var blockedOn: String?
  public var rank: Double
  public var updates: Int
  public var files: Int
  public var column: Int
  public var tasks: TaskProgress

  public init(
    id: String, title: String, body: String = "", project: String? = nil, tags: [String] = [],
    state: String = "pending", leaseHolder: String? = nil, blockedOn: String? = nil,
    rank: Double = 0, updates: Int = 0, files: Int = 0, column: Int,
    tasks: TaskProgress = TaskProgress(done: 0, total: 0)
  ) {
    self.id = id
    self.title = title
    self.body = body
    self.project = project
    self.tags = tags
    self.state = state
    self.leaseHolder = leaseHolder
    self.blockedOn = blockedOn
    self.rank = rank
    self.updates = updates
    self.files = files
    self.column = column
    self.tasks = tasks
  }

  public var isDone: Bool { state == "done" }

  /// Up to three tags a card shows: not its column's, not its project's.
  public func shownTags(columns: [BoardColumn]) -> [String] {
    let columnTags = Set(columns.compactMap { $0.tag?.lowercased() })
    return
      tags
      .filter { !columnTags.contains($0.lowercased()) && !$0.hasPrefix("project:") }
      .prefix(3)
      .map { $0 }
  }
}

/// One to-do as `GET /mcp/app/todos/{id}` answers it, for the inspector.
public struct TodoDetail: Decodable, Sendable, Equatable {
  public var id: String
  public var title: String
  public var body: String
  public var project: String?
  public var tags: [String]
  public var state: String
  public var leaseHolder: String?
  public var blockedOn: String?
  public var tasks: TaskProgress
  public var updates: [TodoUpdate]
  public var relations: TodoRelations
  public var createdAt: Int
  public var updatedAt: Int?
  public var refs: [TodoRef]?
  public var files: [TodoFile]?
  /// Titles for the `todo:tdo_…` the body and updates name.
  public var mentions: [String: TodoMention]?
  /// Who opened it, as the console names them: `Claude Code`.
  public var openedBy: String?
  /// The claim holder's name, when claimed.
  public var holder: String?
  /// The body's `- [ ]` lines, for clicking a task box.
  public var taskItems: [TaskItem]?
}

/// Where the work is: a kind such as `repo`, `file`, `url`, `issue` or
/// `doc`, and a value. Kinds are open-ended; the window draws any it does not
/// know as text.
public struct TodoRef: Decodable, Sendable, Equatable, Hashable {
  public var kind: String
  public var value: String

  public init(kind: String, value: String) {
    self.kind = kind
    self.value = value
  }

  /// The page this pointer opens in the browser: a URL value, or an
  /// `owner/name` repo on GitHub. Nil for a path or anything else.
  public var url: URL? {
    if let url = URL(string: value), url.scheme == "https" || url.scheme == "http",
      url.host != nil
    {
      return url
    }
    if kind == "repo", value.wholeMatch(of: /[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/) != nil {
      return URL(string: "https://github.com/\(value)")
    }
    return nil
  }
}

/// A file attached to the to-do.
public struct TodoFile: Decodable, Sendable, Equatable, Identifiable {
  public var objectId: String
  public var name: String
  public var size: Int
  public var id: String { objectId }
}

public struct TodoUpdate: Decodable, Sendable, Equatable, Identifiable {
  public var id: String
  public var kind: String
  public var author: String
  public var body: String
  public var summary: String?
  public var createdAt: Int
  /// The author as the console names them: `work-todos-60 · Claude Code`.
  public var byline: String?

  /// What the entry says its author did, in the console thread's words
  /// (`app/features/todos/progress-thread.tsx`); an unknown kind as written.
  public var did: String {
    switch kind {
    case "claim": "claimed it"
    case "progress": "posted progress"
    case "comment": "commented"
    case "blocked": "blocked it"
    case "release": "released it"
    case "complete": "completed it"
    case "failed": "marked it failed"
    case "canceled": "canceled it"
    default: kind
    }
  }
}

public struct RelatedTodo: Decodable, Sendable, Equatable, Identifiable {
  public var id: String
  public var title: String
  public var state: String
}

public struct TodoRelations: Decodable, Sendable, Equatable {
  public var parent: RelatedTodo?
  public var children: [RelatedTodo]
  public var dependsOn: [RelatedTodo]
  public var blocks: [RelatedTodo]

  enum CodingKeys: String, CodingKey {
    case parent, children, blocks
    case dependsOn = "depends_on"
  }
}

/// Where a dropped card lands, in the terms `POST /mcp/app/board/move` takes:
/// the card above and below it as shown, and the column's order after it.
public struct Placement: Sendable, Equatable {
  public var column: Int
  public var position: String
  public var before: String?
  public var after: String?
  public var order: [String]
}

extension Board {
  /// Drop `id` into `column` at `index` among that column's other cards.
  /// Returns the board as it should draw at once, and the placement to send.
  /// Nothing else on the board moves (principle P4).
  public func moving(_ id: String, to column: Int, at index: Int) -> (Board, Placement)? {
    guard let moved = cards.first(where: { $0.id == id }), columns.indices.contains(column)
    else { return nil }
    var others = cards(in: column).filter { $0.id != id }
    let at = max(0, min(index, others.count))
    var placed = moved
    placed.column = column
    if columns[column].done { placed.state = "done" } else if moved.isDone { placed.state = "pending" }
    others.insert(placed, at: at)
    let order = others.map(\.id)
    let before = at > 0 ? others[at - 1].id : nil
    let after = at < others.count - 1 ? others[at + 1].id : nil
    let position = before == nil ? "top" : after == nil ? "bottom" : "between"

    // Rebuild the card list: every other column keeps its order; this one
    // takes `others`, at the place its first card held.
    var rest = cards.filter { $0.id != id && $0.column != column }
    let firstIndex = cards.firstIndex { $0.column == column && $0.id != id } ?? rest.endIndex
    let insertAt = min(
      rest.endIndex,
      cards[..<min(firstIndex, cards.endIndex)].filter { $0.id != id && $0.column != column }.count)
    rest.insert(contentsOf: others, at: insertAt)
    var next = self
    next.cards = rest
    return (
      next,
      Placement(column: column, position: position, before: before, after: after, order: order)
    )
  }
}
