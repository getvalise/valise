import SwiftUI
import ValiseCore

/// The inspector (ADR-0028, "Interaction contract: the inspector" and
/// "Interaction contract: editing in the window"): one to-do read whole, in
/// the console pane's order, with each value edited where it is drawn
/// (principles P1, P6). Every edit is one write that answers with the to-do.
struct InspectorView: View {
  @ObservedObject var model: BoardModel

  static let width: CGFloat = 680

  enum Field: Hashable {
    case title, blocked, tag, project, body, comment
  }

  @FocusState private var field: Field?
  @State private var blockedDraft: String?
  @State private var tagDraft: String?
  @State private var projectDraft: String?
  @State private var commentDraft = ""
  @State private var addingPointer = false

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
      }
    )
    .onChange(of: field) { old, new in
      model.fieldActive = new != nil
      leave(old)
    }
    .onChange(of: model.selected) {
      blockedDraft = nil
      tagDraft = nil
      projectDraft = nil
      commentDraft = ""
    }
    .onDisappear { model.fieldActive = false }
    .sheet(isPresented: $addingPointer) {
      if let todo = model.detail {
        AddPointerSheet { ref in
          model.setRefs(todo.id, (todo.refs ?? []) + [ref])
        }
      }
    }
  }

  /// A field lost the keyboard: the title and the description save what
  /// they hold (P2), an empty add field closes.
  private func leave(_ old: Field?) {
    guard let todo = model.detail else { return }
    switch old {
    case .title:
      model.commitTitle()
    case .body:
      if let draft = model.bodyDrafts[todo.id] { model.saveBody(todo.id, draft) }
    case .tag where tagDraft?.isEmpty == true:
      tagDraft = nil
    case .project where projectDraft?.isEmpty == true:
      projectDraft = nil
    default:
      break
    }
  }

  private var header: some View {
    HStack(spacing: 8) {
      if let todo = model.detail { stateMenu(todo) }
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
      // Escape cancels the field that holds the keyboard before it closes
      // the pane.
      .keyboardShortcut(model.fieldActive ? nil : .cancelAction)
      .accessibilityLabel("Close")
    }
    .padding(.horizontal, 20)
    .padding(.vertical, 10)
  }

  /// The state is an enum, so it is a picker (P7); Blocked… asks for the
  /// reason in place under the title.
  private func stateMenu(_ todo: TodoDetail) -> some View {
    Menu {
      ForEach(TodoStateChoice.allCases, id: \.self) { choice in
        Button {
          if choice == .blocked {
            blockedDraft = todo.state == "blocked" ? (todo.blockedOn ?? "") : ""
          } else {
            model.setState(todo.id, choice)
          }
        } label: {
          if todo.state == choice.rawValue {
            Label(choice.label, systemImage: "checkmark")
          } else {
            Text(choice.label)
          }
        }
      }
    } label: {
      StateBadge(state: todo.state)
    }
    .menuStyle(.borderlessButton)
    .menuIndicator(.visible)
    .fixedSize()
    .accessibilityLabel("State: \(todo.state)")
  }

  @ViewBuilder private func content(_ todo: TodoDetail) -> some View {
    let mentions = todo.mentions ?? [:]
    VStack(alignment: .leading, spacing: 22) {
      VStack(alignment: .leading, spacing: 8) {
        title(todo)
        statusLine(todo)
        if let draft = blockedDraft {
          blockedField(todo, draft: draft)
        } else if let blocked = todo.blockedOn, todo.state == "blocked" {
          Label("Blocked on \(blocked)", systemImage: "exclamationmark.octagon")
            .foregroundStyle(.red)
        }
        tags(todo)
      }

      description(todo, mentions: mentions)

      section("Where the work is") {
        VStack(alignment: .leading, spacing: 8) {
          if let refs = todo.refs, !refs.isEmpty {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 8) {
              ForEach(Array(refs.enumerated()), id: \.offset) { index, ref in
                GridRow {
                  Text(ref.kind).foregroundStyle(.secondary)
                  RefValue(ref: ref, mentions: mentions, open: { model.selected = $0 })
                    .frame(maxWidth: .infinity, alignment: .leading)
                  Button {
                    var rest = refs
                    rest.remove(at: index)
                    model.setRefs(todo.id, rest)
                  } label: {
                    Image(systemName: "xmark.circle")
                  }
                  .buttonStyle(.borderless)
                  .foregroundStyle(.secondary)
                  .help("Remove this pointer")
                  .accessibilityLabel("Remove \(ref.kind) \(ref.value)")
                }
              }
            }
          }
          Button {
            addingPointer = true
          } label: {
            Label("Add Pointer…", systemImage: "plus")
          }
          .buttonStyle(.borderless)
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

      section("Updates") {
        VStack(alignment: .leading, spacing: 14) {
          commentBox(todo)
          let updates = todo.updates.sorted { $0.createdAt > $1.createdAt }
          ForEach(updates) { update in
            Divider()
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
          }
        }
      }
    }
  }

  // MARK: Fields

  /// A click on the title, or Return on the board, edits it in its own box.
  /// Return saves, Escape puts it back; `#tag` and `project:` in it work as
  /// they do in the composer.
  @ViewBuilder private func title(_ todo: TodoDetail) -> some View {
    if model.titleDraft?.id == todo.id {
      TextField(
        "Title",
        text: Binding(
          get: { model.titleDraft?.text ?? "" },
          set: { model.titleDraft?.text = $0 }),
        axis: .vertical
      )
      .font(.title2.weight(.semibold))
      .textFieldStyle(.plain)
      .focused($field, equals: .title)
      .onAppear { focus(.title) }
      .onSubmit {
        model.commitTitle()
        close()
      }
      .onExitCommand {
        model.titleDraft = nil
        close()
      }
    } else {
      Text(todo.title)
        .font(.title2.weight(.semibold))
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        // Selection would take the click; the field selects once it opens.
        .textSelection(.disabled)
        .onTapGesture { model.editTitle() }
        .help("Click to rename")
    }
  }

  private func blockedField(_ todo: TodoDetail, draft: String) -> some View {
    HStack(spacing: 8) {
      Image(systemName: "exclamationmark.octagon").foregroundStyle(.red)
      TextField(
        "Blocked on…",
        text: Binding(get: { blockedDraft ?? "" }, set: { blockedDraft = $0 })
      )
      .textFieldStyle(.roundedBorder)
      .focused($field, equals: .blocked)
      .onAppear { focus(.blocked) }
      .onSubmit { block(todo) }
      .onExitCommand {
        blockedDraft = nil
        close()
      }
      Button("Block") { block(todo) }
      Button("Cancel") {
        blockedDraft = nil
        close()
      }
    }
  }

  private func block(_ todo: TodoDetail) {
    let reason = (blockedDraft ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    model.setState(todo.id, .blocked, note: reason.isEmpty ? nil : reason)
    blockedDraft = nil
    close()
  }

  private func statusLine(_ todo: TodoDetail) -> some View {
    HStack(spacing: 14) {
      projectControl(todo)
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

  /// The project is one of a known set, so it is a menu of the projects the
  /// to-dos already use (P7, P9), with None and a new name typed in place.
  @ViewBuilder private func projectControl(_ todo: TodoDetail) -> some View {
    if let draft = projectDraft {
      TextField(
        "New project", text: Binding(get: { draft }, set: { projectDraft = $0 })
      )
      .textFieldStyle(.roundedBorder)
      .frame(width: 180)
      .focused($field, equals: .project)
      .onAppear { focus(.project) }
      .onSubmit {
        let name = (projectDraft ?? "").trimmingCharacters(in: .whitespaces)
        if !name.isEmpty { model.setProject(todo.id, name) }
        projectDraft = nil
        close()
      }
      .onExitCommand {
        projectDraft = nil
        close()
      }
    } else {
      Menu {
        Button("None") { model.setProject(todo.id, nil) }
        Divider()
        ForEach(projectChoices(todo), id: \.self) { project in
          Button {
            model.setProject(todo.id, project)
          } label: {
            if project == todo.project {
              Label(project, systemImage: "checkmark")
            } else {
              Text(project)
            }
          }
        }
        Divider()
        Button("New Project…") {
          projectDraft = ""
        }
      } label: {
        Label(todo.project ?? "No project", systemImage: "folder")
      }
      .menuStyle(.borderlessButton)
      .fixedSize()
      .accessibilityLabel("Project: \(todo.project ?? "none")")
    }
  }

  private func projectChoices(_ todo: TodoDetail) -> [String] {
    var projects = model.vocabulary.projects
    if let current = todo.project, !projects.contains(current) { projects.insert(current, at: 0) }
    return projects
  }

  /// Tags are a set: each chip removes itself, and Add Tag types one or
  /// more in place with the tags already in use offered under it (P7, P9).
  private func tags(_ todo: TodoDetail) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      FlowLayout(spacing: 6) {
        ForEach(todo.tags, id: \.self) { tag in
          TagChip(tag: tag) { model.removeTag(todo.id, tag) }
        }
        if let draft = tagDraft {
          TextField("Tag", text: Binding(get: { draft }, set: { tagDraft = $0 }))
            .textFieldStyle(.roundedBorder)
            .frame(width: 160)
            .focused($field, equals: .tag)
            .onAppear { focus(.tag) }
            .onSubmit {
              model.addTags(todo.id, tagDraft ?? "")
              tagDraft = ""
            }
            .onExitCommand {
              tagDraft = nil
              close()
            }
        } else {
          Button {
            tagDraft = ""
          } label: {
            Label("Add Tag", systemImage: "plus")
          }
          .buttonStyle(.borderless)
          .font(.callout)
        }
      }
      if let draft = tagDraft {
        let offered = model.vocabulary.tagSuggestions(draft, excluding: todo.tags)
        if !offered.isEmpty {
          FlowLayout(spacing: 6) {
            ForEach(offered, id: \.self) { tag in
              Button(tag) {
                model.addTags(todo.id, tag)
                tagDraft = ""
                field = .tag
              }
              .buttonStyle(.borderless)
              .font(.callout)
            }
          }
          .foregroundStyle(.secondary)
        }
      }
    }
    .padding(.top, 2)
  }

  /// The description reads as Markdown; Edit, or a click on "Add a
  /// description" when there is none (P8), opens the Markdown source in
  /// place. ⌘↩ or leaving the field saves; Cancel drops the draft. A task
  /// box ticks on a click.
  @ViewBuilder private func description(_ todo: TodoDetail, mentions: [String: TodoMention])
    -> some View
  {
    if model.bodyDrafts[todo.id] != nil {
      VStack(alignment: .leading, spacing: 8) {
        TextEditor(
          text: Binding(
            get: { model.bodyDrafts[todo.id] ?? "" },
            set: { model.bodyDrafts[todo.id] = $0 })
        )
        .font(.system(.body, design: .monospaced))
        .scrollContentBackground(.hidden)
        .padding(6)
        .frame(minHeight: 180)
        .background(RoundedRectangle(cornerRadius: 6).fill(Color(nsColor: .textBackgroundColor)))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.secondary.opacity(0.3)))
        .focused($field, equals: .body)
        .onAppear { focus(.body) }
        HStack {
          Button("Save") {
            if let draft = model.bodyDrafts[todo.id] { model.saveBody(todo.id, draft) }
            close()
          }
          .keyboardShortcut(field == .body ? .init(.return, modifiers: .command) : nil)
          Button("Cancel") {
            model.bodyDrafts[todo.id] = nil
            close()
          }
          Spacer()
          Text("Markdown. - [ ] lines are sub-tasks.").font(.caption).foregroundStyle(.secondary)
        }
      }
    } else if todo.body.isEmpty {
      Button("Add a description") { editBody(todo) }
        .buttonStyle(.borderless)
        .foregroundStyle(.secondary)
    } else {
      let blocks = markdownBlocks(todo.body, mentions: mentions)
      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Spacer()
          Button {
            editBody(todo)
          } label: {
            Label("Edit", systemImage: "pencil")
          }
          .buttonStyle(.borderless)
          .font(.callout)
        }
        MarkdownView(
          blocks: blocks, tasks: taskLines(blocks, todo.taskItems ?? []),
          toggle: { model.toggleTask(todo.id, $0) })
      }
    }
  }

  private func editBody(_ todo: TodoDetail) {
    model.bodyDrafts[todo.id] = todo.body
  }

  /// A field is done: it lets go of the keyboard and the board takes it.
  private func close() {
    field = nil
    model.fieldClosed()
  }

  /// Focus a field that has just been drawn: set in the same update that
  /// inserts it, SwiftUI can drop it.
  private func focus(_ target: Field) {
    Task { @MainActor in field = target }
  }

  /// A comment box at the top of the thread, newest first below it. The
  /// Comment button posts, and so does ⌘↩ while the box has the keyboard.
  private func commentBox(_ todo: TodoDetail) -> some View {
    VStack(alignment: .trailing, spacing: 6) {
      TextEditor(text: $commentDraft)
        .scrollContentBackground(.hidden)
        .padding(6)
        .frame(minHeight: 60, maxHeight: 160)
        .fixedSize(horizontal: false, vertical: true)
        .background(RoundedRectangle(cornerRadius: 6).fill(Color(nsColor: .textBackgroundColor)))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.secondary.opacity(0.3)))
        .overlay(alignment: .topLeading) {
          if commentDraft.isEmpty {
            Text("A question, an answer, or context")
              .foregroundStyle(.tertiary)
              .padding(.horizontal, 11)
              .padding(.vertical, 6)
              .allowsHitTesting(false)
          }
        }
        .focused($field, equals: .comment)
        .accessibilityLabel("Comment on \(todo.title)")
      if field == .comment || !commentDraft.isEmpty {
        Button("Comment") {
          model.comment(todo.id, commentDraft)
          commentDraft = ""
        }
        .keyboardShortcut(field == .comment ? .init(.return, modifiers: .command) : nil)
        .disabled(commentDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }
  }

  // MARK: Read-only parts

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

/// Add a pointer: a kind and a value, two fields, so it is a sheet (P15).
/// Automatic leaves the kind to the server, which infers it from the value.
private struct AddPointerSheet: View {
  let add: (TodoRef) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var kind = ""
  @State private var value = ""

  static let kinds = ["repo", "file", "url", "issue", "doc"]

  var body: some View {
    Form {
      Picker("Kind", selection: $kind) {
        Text("Automatic").tag("")
        ForEach(Self.kinds, id: \.self) { Text($0).tag($0) }
      }
      TextField("Value", text: $value, prompt: Text("owner/name, a path, or a URL"))
    }
    .formStyle(.grouped)
    .frame(width: 420)
    .toolbar {
      ToolbarItem(placement: .cancellationAction) {
        Button("Cancel") { dismiss() }
      }
      ToolbarItem(placement: .confirmationAction) {
        Button("Add Pointer") {
          add(TodoRef(kind: kind, value: value.trimmingCharacters(in: .whitespaces)))
          dismiss()
        }
        .disabled(value.trimmingCharacters(in: .whitespaces).isEmpty)
      }
    }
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

/// A tag in a capsule; with `remove`, an × after it takes the tag off.
struct TagChip: View {
  let tag: String
  var remove: (() -> Void)?

  var body: some View {
    HStack(spacing: 4) {
      Text(tag)
      if let remove {
        Button(action: remove) {
          Image(systemName: "xmark").font(.caption2.weight(.semibold))
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .help("Remove \(tag)")
        .accessibilityLabel("Remove \(tag)")
      }
    }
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
  /// Task boxes that tick on a click, by block index; empty draws them still.
  var tasks: [Int: TaskItem] = [:]
  var toggle: (TaskItem) -> Void = { _ in }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
        quoted(block) { draw(block, at: index) }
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

  @ViewBuilder private func draw(_ block: MarkdownBlock, at index: Int) -> some View {
    switch block.kind {
    case .paragraph:
      Text(block.text).fixedSize(horizontal: false, vertical: true)
    case .heading(let level):
      Text(block.text)
        .font(level == 1 ? .title3.weight(.semibold) : level == 2 ? .headline : .subheadline.weight(.semibold))
    case .listItem(let depth, let marker):
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Group {
          if let item = tasks[index] {
            Button { toggle(item) } label: { ListMarkerView(marker: marker) }
              .buttonStyle(.plain)
              .help(item.checked ? "Mark not done" : "Mark done")
          } else {
            ListMarkerView(marker: marker)
          }
        }
        .frame(width: 18, alignment: .trailing)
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
