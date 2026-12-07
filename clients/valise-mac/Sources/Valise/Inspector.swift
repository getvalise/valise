import SwiftUI
import ValiseCore

/// The inspector (ADR-0028, "Interaction contract: the inspector"): one
/// to-do read whole, in the console pane's order. Read-only; Open in Browser
/// opens the console's pane for editing.
struct InspectorView: View {
  @ObservedObject var model: BoardModel

  static let width: CGFloat = 680

  var body: some View {
    VStack(spacing: 0) {
      header
      Divider()
      ScrollView {
        if let todo = model.detail {
          content(todo)
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
        }
      }
      // A followed link opens the next to-do at its top, not scrolled down.
      .id(model.detail?.id)
    }
    // A mentioned to-do opens here; every other link goes to the browser.
    .environment(
      \.openURL,
      OpenURLAction { url in
        if let id = mentionedTodoID(url) {
          model.selected = id
          return .handled
        }
        return .systemAction
      })
  }

  private var header: some View {
    HStack(spacing: 8) {
      if let todo = model.detail { StateBadge(state: todo.state) }
      Spacer()
      if let todo = model.detail {
        Button("Open in Browser") {
          let id =
            todo.id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? todo.id
          model.openInBrowser("/todos?open=\(id)")
        }
      }
      Button {
        model.selected = nil
      } label: {
        Image(systemName: "xmark")
      }
      .buttonStyle(.borderless)
      .keyboardShortcut(.cancelAction)
      .accessibilityLabel("Close")
    }
    .padding(.horizontal, 20)
    .padding(.vertical, 10)
  }

  @ViewBuilder private func content(_ todo: TodoDetail) -> some View {
    let mentions = todo.mentions ?? [:]
    VStack(alignment: .leading, spacing: 22) {
      VStack(alignment: .leading, spacing: 8) {
        Text(todo.title).font(.title2.weight(.semibold))
        statusLine(todo)
        if let blocked = todo.blockedOn, todo.state == "blocked" {
          Label("Blocked on \(blocked)", systemImage: "exclamationmark.octagon")
            .foregroundStyle(.red)
        }
        if !todo.tags.isEmpty {
          FlowLayout(spacing: 6) {
            ForEach(todo.tags, id: \.self) { TagChip(tag: $0) }
          }
          .padding(.top, 2)
        }
      }

      if todo.body.isEmpty {
        Text("No description.").foregroundStyle(.secondary)
      } else {
        MarkdownView(blocks: markdownBlocks(todo.body, mentions: mentions))
      }

      if let refs = todo.refs, !refs.isEmpty {
        section("Where the work is") {
          Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 8) {
            ForEach(refs, id: \.self) { ref in
              GridRow {
                Text(ref.kind).foregroundStyle(.secondary)
                RefValue(ref: ref, mentions: mentions, open: { model.selected = $0 })
              }
            }
          }
        }
      }

      if let files = todo.files, !files.isEmpty {
        section("Files") {
          VStack(alignment: .leading, spacing: 6) {
            ForEach(files) { file in
              HStack(spacing: 6) {
                Label(file.name, systemImage: "doc")
                Text(file.size.formatted(.byteCount(style: .file))).foregroundStyle(.secondary)
              }
            }
          }
        }
      }

      relations(todo.relations)

      section("Details") {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 6) {
          fact("Project", todo.project ?? "None")
          fact("Opened by", todo.openedBy ?? "Unknown")
          fact("Claim holder", todo.holder ?? "Unclaimed")
          fact("Created", date(todo.createdAt))
          if let updated = todo.updatedAt { fact("Updated", date(updated)) }
          GridRow {
            Text("ID").foregroundStyle(.secondary)
            Text(todo.id).font(.callout.monospaced())
          }
        }
      }

      if !todo.updates.isEmpty {
        section("Updates") {
          VStack(alignment: .leading, spacing: 14) {
            ForEach(todo.updates.sorted { $0.createdAt > $1.createdAt }) { update in
              VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                  Text(update.byline ?? update.author).fontWeight(.medium)
                  Text(update.did).foregroundStyle(.secondary)
                  Spacer()
                  Text(date(update.createdAt)).foregroundStyle(.secondary)
                }
                .font(.callout)
                if !update.body.isEmpty {
                  MarkdownView(blocks: markdownBlocks(update.body, mentions: mentions))
                }
              }
              if update.id != todo.updates.min(by: { $0.createdAt < $1.createdAt })?.id {
                Divider()
              }
            }
          }
        }
      }
    }
  }

  private func statusLine(_ todo: TodoDetail) -> some View {
    HStack(spacing: 14) {
      if let project = todo.project {
        Label(project, systemImage: "folder")
      }
      if let holder = todo.holder {
        Label(holder, systemImage: "person")
      }
      if todo.tasks.total > 0 {
        Label("\(todo.tasks.done)/\(todo.tasks.total)", systemImage: "checklist")
      }
    }
    .font(.callout)
    .foregroundStyle(.secondary)
  }

  @ViewBuilder private func relations(_ relations: TodoRelations) -> some View {
    let rows: [(String, [RelatedTodo])] = [
      ("Parent", relations.parent.map { [$0] } ?? []),
      ("Sub-tasks", relations.children),
      ("Depends on", relations.dependsOn),
      ("Blocks", relations.blocks),
    ].filter { !$0.1.isEmpty }
    ForEach(rows, id: \.0) { name, todos in
      section(name) {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(todos) { todo in
            Button {
              model.selected = todo.id
            } label: {
              HStack(alignment: .firstTextBaseline, spacing: 6) {
                StateIcon(state: todo.state)
                Text(todo.title).strikethrough(todo.state == "done")
                  .multilineTextAlignment(.leading)
              }
            }
            .buttonStyle(.link)
          }
        }
      }
    }
  }

  private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title).font(.headline)
      content()
    }
  }

  private func fact(_ name: String, _ value: String) -> some View {
    GridRow {
      Text(name).foregroundStyle(.secondary)
      Text(value)
    }
  }

  private func date(_ seconds: Int) -> String {
    Date(timeIntervalSince1970: TimeInterval(seconds)).formatted(
      date: .abbreviated, time: .shortened)
  }
}

/// A pointer's value: a mentioned to-do opens here, a URL or GitHub repo
/// opens in the browser, anything else is selectable text.
private struct RefValue: View {
  let ref: TodoRef
  let mentions: [String: TodoMention]
  let open: (String) -> Void

  var body: some View {
    if let mention = mentions[ref.value] {
      Button {
        open(ref.value)
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          StateIcon(state: mention.state)
          Text(mention.title).multilineTextAlignment(.leading)
        }
      }
      .buttonStyle(.link)
    } else if let url = ref.url {
      Link(ref.value, destination: url)
    } else {
      Text(ref.value).font(.callout.monospaced())
    }
  }
}

/// A to-do's state as a word in a capsule; colour only for states that ask
/// for attention or say it is finished.
struct StateBadge: View {
  let state: String

  var body: some View {
    Text(state.capitalized)
      .font(.caption.weight(.medium))
      .padding(.horizontal, 8)
      .padding(.vertical, 3)
      .foregroundStyle(tint)
      .background(Capsule().fill(tint.opacity(0.14)))
  }

  private var tint: Color {
    switch state {
    case "blocked", "failed": .red
    case "claimed": .accentColor
    case "done": .green
    default: .secondary
    }
  }
}

struct StateIcon: View {
  let state: String

  var body: some View {
    switch state {
    case "done": Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
    case "blocked", "failed":
      Image(systemName: "exclamationmark.circle").foregroundStyle(.red)
    case "canceled": Image(systemName: "xmark.circle").foregroundStyle(.secondary)
    default: Image(systemName: "circle").foregroundStyle(.secondary)
    }
  }
}

struct TagChip: View {
  let tag: String

  var body: some View {
    Text(tag)
      .font(.callout)
      .padding(.horizontal, 8)
      .padding(.vertical, 2)
      .background(Capsule().fill(Color.secondary.opacity(0.12)))
  }
}

/// Markdown blocks drawn top to bottom: list items closer together than
/// paragraphs, quotes behind a bar, code in a shaded box that scrolls
/// sideways rather than wrapping.
struct MarkdownView: View {
  let blocks: [MarkdownBlock]

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
        quoted(block) { draw(block) }
          .padding(.top, index == 0 ? 0 : gap(blocks[index - 1], block))
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func gap(_ previous: MarkdownBlock, _ block: MarkdownBlock) -> CGFloat {
    switch (previous.kind, block.kind) {
    case (.listItem, .listItem): 4
    case (_, .heading): 14
    default: 10
    }
  }

  @ViewBuilder private func quoted(_ block: MarkdownBlock, content: () -> some View) -> some View {
    if block.quoted {
      content()
        .foregroundStyle(.secondary)
        .padding(.leading, 12)
        .overlay(alignment: .leading) {
          RoundedRectangle(cornerRadius: 1.5).fill(Color.secondary.opacity(0.35)).frame(width: 3)
        }
    } else {
      content()
    }
  }

  @ViewBuilder private func draw(_ block: MarkdownBlock) -> some View {
    switch block.kind {
    case .paragraph:
      Text(block.text).fixedSize(horizontal: false, vertical: true)
    case .heading(let level):
      Text(block.text)
        .font(level == 1 ? .title3.weight(.semibold) : level == 2 ? .headline : .subheadline.weight(.semibold))
    case .listItem(let depth, let marker):
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        ListMarkerView(marker: marker).frame(width: 18, alignment: .trailing)
        Text(block.text)
          .foregroundStyle(marker == .task(done: true) ? .secondary : .primary)
          .fixedSize(horizontal: false, vertical: true)
      }
      .padding(.leading, CGFloat(depth - 1) * 20)
    case .code:
      ScrollView(.horizontal) {
        Text(block.text)
          .font(.system(.callout, design: .monospaced))
          .padding(10)
      }
      .scrollIndicators(.never)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(RoundedRectangle(cornerRadius: 6).fill(Color.secondary.opacity(0.08)))
    case .table(let rows):
      Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 16, verticalSpacing: 6) {
        ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
          GridRow {
            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
              Text(cell).fontWeight(index == 0 ? .semibold : .regular)
            }
          }
          if index == 0 { Divider().gridCellUnsizedAxes(.horizontal) }
        }
      }
    case .rule:
      Divider()
    }
  }
}

private struct ListMarkerView: View {
  let marker: MarkdownBlock.ListMarker

  var body: some View {
    switch marker {
    case .bullet: Text("•").foregroundStyle(.secondary)
    case .number(let n): Text("\(n).").foregroundStyle(.secondary).monospacedDigit()
    case .task(let done):
      Image(systemName: done ? "checkmark.square.fill" : "square")
        .foregroundStyle(done ? Color.accentColor : .secondary)
        .accessibilityLabel(done ? "Done" : "Not done")
    case .continuation: Color.clear.frame(height: 1)
    }
  }
}

/// Chips left to right, wrapping to a new line when the next one would not
/// fit.
struct FlowLayout: Layout {
  var spacing: CGFloat = 6

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? .infinity
    var x: CGFloat = 0
    var y: CGFloat = 0
    var line: CGFloat = 0
    var widest: CGFloat = 0
    for view in subviews {
      let size = view.sizeThatFits(.unspecified)
      if x > 0, x + size.width > width {
        y += line + spacing
        x = 0
        line = 0
      }
      x += size.width + spacing
      line = max(line, size.height)
      widest = max(widest, x - spacing)
    }
    return CGSize(width: proposal.width ?? widest, height: y + line)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var x = bounds.minX
    var y = bounds.minY
    var line: CGFloat = 0
    for view in subviews {
      let size = view.sizeThatFits(.unspecified)
      if x > bounds.minX, x + size.width > bounds.maxX {
        y += line + spacing
        x = bounds.minX
        line = 0
      }
      view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
      x += size.width + spacing
      line = max(line, size.height)
    }
  }
}
