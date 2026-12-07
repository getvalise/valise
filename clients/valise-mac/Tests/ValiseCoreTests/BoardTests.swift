import Foundation
import Testing

@testable import ValiseCore

/// The board window's model over real answers from `/mcp/app/` (ADR-0028):
/// the fixtures are `GET /mcp/app/board` and `GET /mcp/app/todos/{id}` from a
/// local Worker, trimmed to two cards a column.
func fixture(_ name: String) throws -> Data {
  let url = try #require(Bundle.module.url(forResource: "Fixtures/\(name)", withExtension: "json"))
  return try Data(contentsOf: url)
}

@Test func decodesTheBoardRoute() throws {
  let board = try JSONDecoder().decode(Board.self, from: fixture("board"))
  #expect(board.columns.map(\.name) == [
    "Backlog", "Today", "This week", "Sometime", "In progress", "Done",
  ])
  #expect(board.columns[0].tag == nil)
  #expect(board.columns[1].today)
  #expect(board.columns[5].done)
  #expect(board.columns[5].moveTarget == "done")
  #expect(board.columns[0].moveTarget == "")
  #expect(board.cards.count == 12)
  for (index, _) in board.columns.enumerated() {
    #expect(board.cards(in: index).count == 2)
  }
  let doneColumnAllDone = board.cards(in: 5).allSatisfy { $0.isDone }
  #expect(doneColumnAllDone)
  #expect(!board.projects.isEmpty)
}

@Test func decodesTheInspectorRoute() throws {
  let todo = try JSONDecoder().decode(TodoDetail.self, from: fixture("todo"))
  #expect(todo.id.hasPrefix("todo:"))
  #expect(todo.tasks == TaskProgress(done: 1, total: 3))
  #expect(todo.openedBy == "Valise for Mac")
  #expect(todo.updates.allSatisfy { $0.byline == "Valise for Mac" })
  let refs = todo.refs ?? []
  #expect(refs.map(\.kind) == ["repo", "file", "doc", "issue", "url", "worktree", "todo"])
  #expect(refs[0].url?.absoluteString == "https://github.com/getvalise/valise")
  #expect(refs[1].url == nil)
  #expect(refs[3].url?.absoluteString == "https://github.com/getvalise/valise/pull/83")
  #expect(todo.mentions?[refs[6].value]?.state == "pending")
  #expect(todo.files?.map(\.name) == ["inspector.png"])
  #expect(todo.files?.first?.size == 482_113)
  #expect(Set(todo.updates.map(\.did)) == ["claimed it", "posted progress", "commented"])
}

func sample() -> Board {
  Board(
    columns: [
      BoardColumn(name: "Backlog", tag: nil),
      BoardColumn(name: "Today", tag: "column:today", today: true),
      BoardColumn(name: "Done", tag: nil, done: true),
    ],
    cards: [
      Card(id: "a", title: "A", column: 0),
      Card(id: "b", title: "B", column: 0),
      Card(id: "c", title: "C", tags: ["column:today"], column: 1),
      Card(id: "d", title: "D", tags: ["column:today"], column: 1),
      Card(id: "e", title: "E", state: "done", column: 2),
    ])
}

@Test func aDropBetweenTwoCardsNamesBothNeighbours() throws {
  let (next, placement) = try #require(sample().moving("a", to: 1, at: 1))
  #expect(next.cards(in: 1).map(\.id) == ["c", "a", "d"])
  #expect(next.cards(in: 0).map(\.id) == ["b"])
  #expect(next.cards(in: 2).map(\.id) == ["e"])
  #expect(placement == Placement(column: 1, position: "between", before: "c", after: "d", order: ["c", "a", "d"]))
}

@Test func aDropAtEitherEndIsTopOrBottom() throws {
  let (_, top) = try #require(sample().moving("b", to: 1, at: 0))
  #expect(top.position == "top")
  #expect(top.before == nil)
  #expect(top.after == "c")
  let (_, bottom) = try #require(sample().moving("b", to: 1, at: 2))
  #expect(bottom.position == "bottom")
  #expect(bottom.before == "d")
  #expect(bottom.after == nil)
}

@Test func reorderingWithinAColumnLeavesTheOthersAlone() throws {
  let (next, placement) = try #require(sample().moving("d", to: 1, at: 0))
  #expect(next.cards(in: 1).map(\.id) == ["d", "c"])
  #expect(next.cards(in: 0).map(\.id) == ["a", "b"])
  #expect(placement.order == ["d", "c"])
}

@Test func doneCompletesAndLeavingDoneReopens() throws {
  let (done, _) = try #require(sample().moving("a", to: 2, at: 0))
  #expect(done.cards(in: 2).map(\.id) == ["a", "e"])
  #expect(done.cards.first { $0.id == "a" }?.state == "done")
  let (reopened, _) = try #require(sample().moving("e", to: 0, at: 2))
  #expect(reopened.cards.first { $0.id == "e" }?.state == "pending")
  #expect(reopened.cards(in: 0).map(\.id) == ["a", "b", "e"])
}

@Test func anUnknownCardOrColumnMovesNothing() {
  #expect(sample().moving("zz", to: 1, at: 0) == nil)
  #expect(sample().moving("a", to: 9, at: 0) == nil)
}

@Test func aCardShowsTagsOtherThanItsColumnAndProject() {
  let card = Card(
    id: "x", title: "X", tags: ["column:today", "project:valise", "mac", "oauth", "ui", "extra"],
    column: 1)
  #expect(card.shownTags(columns: sample().columns) == ["mac", "oauth", "ui"])
}

@Test func readsTheCompanionGrantFromTheEnginesStdout() throws {
  let stdout = Data(
    """
    not json
    {"client_id":"app","code":"c0de","redirect_uri":"http://127.0.0.1:5/callback","resource":"https://app.valise.run/mcp","origin":"https://app.valise.run"}

    """.utf8)
  let grant = try #require(CompanionGrant.parse(stdout))
  #expect(grant.clientId == "app")
  #expect(grant.code == "c0de")
  #expect(grant.origin == "https://app.valise.run")
  #expect(CompanionGrant.parse(Data("Signed in.\n".utf8)) == nil)
}

@Test func eachFailureHasTheLineTheWindowShows() {
  #expect(APIError.signInNeeded.line == "Sign in to see your board.")
  #expect(APIError.unreachable("timed out").line == "Couldn't reach Valise.")
  #expect(
    APIError.refused(status: 409, message: "Couldn't move it: it was deleted.").line
      == "Couldn't move it: it was deleted.")
}

@Test func aPKCEChallengeIsTheS256OfItsVerifier() {
  let pkce = PKCE()
  #expect(pkce.verifier.count == 43)
  #expect(pkce.challenge.count == 43)
  #expect(!pkce.challenge.contains("="))
  #expect(pkce.challenge != pkce.verifier)
}
