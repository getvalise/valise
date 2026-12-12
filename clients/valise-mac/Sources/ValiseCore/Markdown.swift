import Foundation

/// The title and state of a to-do another body names, from the `mentions`
/// that `GET /mcp/app/todos/{id}` returns.
public struct TodoMention: Decodable, Sendable, Equatable {
  public var title: String
  public var state: String

  public init(title: String, state: String) {
    self.title = title
    self.state = state
  }
}

/// One block of a Markdown body in reading order, as the inspector draws it.
/// Foundation parses the Markdown; this flattens its nested presentation
/// intents into rows a SwiftUI stack can draw without recursion.
public struct MarkdownBlock: Equatable, Sendable {
  public enum Kind: Equatable, Sendable {
    case paragraph
    case heading(level: Int)
    /// `depth` counts from 1 for a top-level item.
    case listItem(depth: Int, marker: ListMarker)
    case code(language: String?)
    /// Rows of cells; the first row is the header.
    case table(rows: [[AttributedString]])
    case rule
  }

  public enum ListMarker: Equatable, Sendable {
    case bullet
    case number(Int)
    case task(done: Bool)
    /// A later paragraph of an item that already drew its marker.
    case continuation
  }

  public var kind: Kind
  /// The block's inline text, with emphasis, code and links. A code block's
  /// text is plain, newlines kept.
  public var text: AttributedString
  public var quoted: Bool

  public init(kind: Kind, text: AttributedString, quoted: Bool = false) {
    self.kind = kind
    self.text = text
    self.quoted = quoted
  }
}

/// The scheme of a link that opens a mentioned to-do in the inspector.
public let todoLinkScheme = "valise-todo"

/// The to-do id a `valise-todo:` link names, or nil for any other link.
public func mentionedTodoID(_ url: URL) -> String? {
  guard url.scheme == todoLinkScheme else { return nil }
  return String(url.absoluteString.dropFirst(todoLinkScheme.count + 1))
}

/// The to-do half of the console's `MENTION` (`app/concepts/mentions.ts`). A
/// `Regex` is not `Sendable`, so each use builds its own.
private var mentionPattern: Regex<AnyRegexOutput> {
  try! Regex(#"\btodo:tdo_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b"#)
}

/// `text` as blocks. A `todo:tdo_…` the server titled becomes a link reading
/// as that to-do's title, struck through when done; an untitled one stays
/// the plain id, and none inside code or an existing link changes.
public func markdownBlocks(
  _ text: String, mentions: [String: TodoMention] = [:]
) -> [MarkdownBlock] {
  guard
    let parsed = try? AttributedString(
      markdown: text,
      options: .init(
        interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible))
  else { return [MarkdownBlock(kind: .paragraph, text: AttributedString(text))] }

  // Runs of one block are contiguous; a table's cells group under the table.
  var groups: [(key: Int, intent: PresentationIntent?, runs: [AttributedString])] = []
  for run in parsed.runs {
    let intent = run.presentationIntent
    let components = intent?.components ?? []
    let table = components.first { if case .table = $0.kind { true } else { false } }
    let key = (table ?? components.first)?.identity ?? -1
    let piece = AttributedString(parsed[run.range])
    if let last = groups.last, last.key == key {
      groups[groups.count - 1].runs.append(piece)
    } else {
      groups.append((key, intent, [piece]))
    }
  }

  var blocks: [MarkdownBlock] = []
  var markedItems = Set<Int>()
  for group in groups {
    let components = group.intent?.components ?? []
    let quoted = components.contains { $0.kind == .blockQuote }
    let joined = group.runs.reduce(into: AttributedString()) { $0 += $1 }
    guard let innermost = components.first else {
      blocks.append(MarkdownBlock(kind: .paragraph, text: linkingMentions(joined, mentions)))
      continue
    }
    if components.contains(where: { if case .table = $0.kind { true } else { false } }) {
      blocks.append(
        MarkdownBlock(
          kind: .table(rows: tableRows(group.runs, mentions: mentions)), text: AttributedString(),
          quoted: quoted))
      continue
    }
    switch innermost.kind {
    case .header(let level):
      blocks.append(
        MarkdownBlock(
          kind: .heading(level: level), text: linkingMentions(joined, mentions), quoted: quoted))
    case .codeBlock(let language):
      var code = String(joined.characters)
      if code.hasSuffix("\n") { code.removeLast() }
      blocks.append(
        MarkdownBlock(
          kind: .code(language: language?.isEmpty == false ? language : nil),
          text: AttributedString(code), quoted: quoted))
    case .thematicBreak:
      blocks.append(MarkdownBlock(kind: .rule, text: AttributedString(), quoted: quoted))
    default:
      var text = linkingMentions(joined, mentions)
      guard let itemIndex = components.firstIndex(where: { $0.kind.isListItem }) else {
        blocks.append(MarkdownBlock(kind: .paragraph, text: text, quoted: quoted))
        continue
      }
      let item = components[itemIndex]
      let depth = components.filter { $0.kind == .orderedList || $0.kind == .unorderedList }.count
      let ordered = components.dropFirst(itemIndex + 1).first?.kind == .orderedList
      let marker: MarkdownBlock.ListMarker
      if markedItems.contains(item.identity) {
        marker = .continuation
      } else if let done = taskBox(&text) {
        marker = .task(done: done)
      } else if ordered, case .listItem(let ordinal) = item.kind {
        marker = .number(ordinal)
      } else {
        marker = .bullet
      }
      markedItems.insert(item.identity)
      blocks.append(
        MarkdownBlock(kind: .listItem(depth: max(depth, 1), marker: marker), text: text, quoted: quoted))
    }
  }
  return blocks
}

extension PresentationIntent.Kind {
  fileprivate var isListItem: Bool {
    if case .listItem = self { true } else { false }
  }
}

/// A GFM task box at the start of an item's text: removes `[ ] ` or `[x] `
/// and says whether it was ticked.
private func taskBox(_ text: inout AttributedString) -> Bool? {
  let plain = String(text.characters.prefix(4))
  let done: Bool
  switch plain {
  case "[ ] ": done = false
  case "[x] ", "[X] ": done = true
  default: return nil
  }
  text.removeSubrange(text.startIndex..<text.index(text.startIndex, offsetByCharacters: 4))
  return done
}

private func tableRows(
  _ runs: [AttributedString], mentions: [String: TodoMention]
) -> [[AttributedString]] {
  var rows: [[AttributedString]] = []
  var rowKey: Int?
  var cellKey: Int?
  for piece in runs {
    for run in piece.runs {
      let components = run.presentationIntent?.components ?? []
      let cell = components.first { if case .tableCell = $0.kind { true } else { false } }
      let row = components.first {
        switch $0.kind {
        case .tableRow, .tableHeaderRow: true
        default: false
        }
      }
      let text = AttributedString(piece[run.range])
      if row?.identity != rowKey {
        rows.append([])
        rowKey = row?.identity
        cellKey = nil
      }
      if cell?.identity != cellKey {
        rows[rows.count - 1].append(AttributedString())
        cellKey = cell?.identity
      }
      rows[rows.count - 1][rows[rows.count - 1].count - 1] += text
    }
  }
  return rows.map { $0.map { linkingMentions($0, mentions) } }
}

/// `text` with each titled `todo:tdo_…` outside code and links replaced by
/// a link reading as the to-do's title.
func linkingMentions(_ text: AttributedString, _ mentions: [String: TodoMention])
  -> AttributedString
{
  guard !mentions.isEmpty else { return text }
  var out = AttributedString()
  for run in text.runs {
    let piece = AttributedString(text[run.range])
    let plain = String(piece.characters)
    if run.link != nil || run.inlinePresentationIntent?.contains(.code) == true
      || !plain.contains("todo:tdo_")
    {
      out += piece
      continue
    }
    var cursor = plain.startIndex
    for match in plain.matches(of: mentionPattern) {
      let id = String(plain[match.range])
      guard let mention = mentions[id], let url = URL(string: "\(todoLinkScheme):\(id)") else {
        continue
      }
      out += AttributedString(String(plain[cursor..<match.range.lowerBound]), attributes: run.attributes)
      var link = AttributedString(mention.title, attributes: run.attributes)
      link.link = url
      if mention.state == "done" || mention.state == "canceled" {
        link.inlinePresentationIntent = (run.inlinePresentationIntent ?? []).union(.strikethrough)
      }
      out += link
      cursor = match.range.upperBound
    }
    out += AttributedString(String(plain[cursor...]), attributes: run.attributes)
  }
  return out
}
