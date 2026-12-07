import Foundation
import Testing

@testable import ValiseCore

private let named = "todo:tdo_7b61fa1e-8384-4486-ae9a-e0dcfe546085"
private let finished = "todo:tdo_d72893c3-4fcd-4e95-8198-943e30157c6e"
private let unknown = "todo:tdo_00000000-0000-4000-8000-000000000000"
private let mentions = [
  named: TodoMention(title: "Reading pane", state: "pending"),
  finished: TodoMention(title: "Watcher record", state: "done"),
]

private func plain(_ text: AttributedString) -> String { String(text.characters) }

@Test func keepsHeadingsParagraphsAndRules() {
  let blocks = markdownBlocks("# Done looks like\n\nOne *line*\nwrapped.\n\n---\n\n### Notes")
  #expect(blocks.map(\.kind) == [.heading(level: 1), .paragraph, .rule, .heading(level: 3)])
  #expect(plain(blocks[0].text) == "Done looks like")
  #expect(plain(blocks[1].text) == "One line wrapped.")
}

@Test func keepsListDepthNumbersAndTaskBoxes() {
  let blocks = markdownBlocks(
    """
    1. first
    2. second
       - [ ] open step
       - [x] done step
       - plain
    3. third
    """)
  let kinds = blocks.map(\.kind)
  #expect(
    kinds == [
      .listItem(depth: 1, marker: .number(1)),
      .listItem(depth: 1, marker: .number(2)),
      .listItem(depth: 2, marker: .task(done: false)),
      .listItem(depth: 2, marker: .task(done: true)),
      .listItem(depth: 2, marker: .bullet),
      .listItem(depth: 1, marker: .number(3)),
    ])
  #expect(plain(blocks[2].text) == "open step")
  #expect(plain(blocks[3].text) == "done step")
}

@Test func aSecondParagraphOfAnItemDrawsNoMarker() {
  let blocks = markdownBlocks("- first\n\n  more of first\n- second")
  #expect(
    blocks.map(\.kind) == [
      .listItem(depth: 1, marker: .bullet),
      .listItem(depth: 1, marker: .continuation),
      .listItem(depth: 1, marker: .bullet),
    ])
}

@Test func keepsCodeBlocksWholeAndQuotesMarked() {
  let blocks = markdownBlocks(
    "> quoted \(named)\n\n```sh\nnpm run verify\n\nnpm run dev -- \(named)\n```",
    mentions: mentions)
  #expect(blocks.count == 2)
  #expect(blocks[0].quoted)
  #expect(plain(blocks[0].text) == "quoted Reading pane")
  #expect(blocks[1].kind == .code(language: "sh"))
  #expect(plain(blocks[1].text) == "npm run verify\n\nnpm run dev -- \(named)")
}

@Test func titlesAMentionAsALinkThatOpensIt() {
  let blocks = markdownBlocks("Follows \(named) and \(finished).", mentions: mentions)
  let text = blocks[0].text
  #expect(plain(text) == "Follows Reading pane and Watcher record.")
  let links = text.runs.compactMap { run in run.link.map { (plain(AttributedString(text[run.range])), $0) } }
  #expect(links.map(\.0) == ["Reading pane", "Watcher record"])
  #expect(links.map { mentionedTodoID($0.1) } == [named, finished])
  let struck = text.runs.filter { $0.inlinePresentationIntent?.contains(.strikethrough) == true }
  #expect(struck.map { plain(AttributedString(text[$0.range])) } == ["Watcher record"])
}

@Test func leavesUntitledMentionsAndCodeAlone() {
  let blocks = markdownBlocks(
    "Gone: \(unknown). Code: `\(named)`. [Link](https://example.com/\(named))",
    mentions: mentions)
  let text = blocks[0].text
  #expect(plain(text) == "Gone: \(unknown). Code: \(named). Link")
  #expect(text.runs.compactMap(\.link).map(\.absoluteString) == ["https://example.com/\(named)"])
}

@Test func keepsTablesAsRows() {
  let blocks = markdownBlocks("| Kind | Value |\n|---|---|\n| repo | getvalise/valise |\n| todo | \(named) |", mentions: mentions)
  guard case .table(let rows) = blocks.first?.kind else {
    Issue.record("not a table: \(blocks)")
    return
  }
  #expect(rows.map { $0.map(plain) } == [["Kind", "Value"], ["repo", "getvalise/valise"], ["todo", "Reading pane"]])
}

@Test func linksBareURLs() {
  let text = markdownBlocks("See https://app.valise.run/todos for the list.")[0].text
  #expect(text.runs.compactMap(\.link).map(\.absoluteString) == ["https://app.valise.run/todos"])
}

@Test func mentionedTodoIDReadsOnlyItsOwnScheme() {
  #expect(mentionedTodoID(URL(string: "valise-todo:\(named)")!) == named)
  #expect(mentionedTodoID(URL(string: "https://app.valise.run")!) == nil)
}
