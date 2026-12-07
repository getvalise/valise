import Foundation
import Testing

@testable import ValiseCore

/// The inspector's edits and the board's arrow keys (ADR-0028, "Interaction
/// contract: editing in the window").

@Test func decodesTaskItemsFromTheTodoRoute() throws {
  let todo = try JSONDecoder().decode(TodoDetail.self, from: fixture("todo-tasks"))
  #expect(todo.taskItems == [TaskItem(line: 3, checked: false), TaskItem(line: 4, checked: true)])
}

@Test func taskBoxesMapToServerLinesInOrder() throws {
  let todo = try JSONDecoder().decode(TodoDetail.self, from: fixture("todo-tasks"))
  let blocks = markdownBlocks(todo.body, mentions: todo.mentions ?? [:])
  let lines = taskLines(blocks, todo.taskItems ?? [])
  #expect(lines.count == 2)
  let boxes = lines.sorted { $0.key < $1.key }.map(\.value)
  #expect(boxes == [TaskItem(line: 3, checked: false), TaskItem(line: 4, checked: true)])
  for (index, item) in lines {
    #expect(blocks[index].kind == .listItem(depth: 1, marker: .task(done: item.checked)))
  }
}

@Test func taskBoxesStayUnclickableWhenTheCountsDiffer() {
  let blocks = markdownBlocks("- [ ] one\n- [x] two", mentions: [:])
  #expect(taskLines(blocks, [TaskItem(line: 1, checked: false)]).isEmpty)
  #expect(taskLines(blocks, []).isEmpty)
}

@Test func tagSuggestionsPreferPrefixesAndSkipWhatIsThere() {
  let vocabulary = Vocabulary(
    projects: ["valise"],
    tags: ["area:mac", "column:today", "bug", "markdown", "project:valise", "ui", "area:web"])
  #expect(vocabulary.tagSuggestions("ar", excluding: ["area:mac"]) == ["area:web", "markdown"])
  #expect(vocabulary.tagSuggestions("#MA", excluding: []) == ["markdown", "area:mac"])
  #expect(vocabulary.tagSuggestions("", excluding: ["bug"], limit: 3) == [
    "area:mac", "column:today", "markdown",
  ])
  #expect(vocabulary.tagSuggestions("project", excluding: []).isEmpty)
}

@Test func tagInputSplitsOnSpacesAndCommas() {
  #expect(parseTagInput("#bug, ui  area:mac #bug") == ["bug", "ui", "area:mac"])
  #expect(parseTagInput("  ").isEmpty)
}

@Test func arrowKeysWalkTheBoard() {
  let board = Board(
    columns: [
      BoardColumn(name: "Backlog", tag: nil),
      BoardColumn(name: "Today", tag: "column:today"),
      BoardColumn(name: "This week", tag: "column:week"),
      BoardColumn(name: "Done", tag: nil, done: true),
    ],
    cards: [
      Card(id: "a1", title: "a1", column: 0), Card(id: "a2", title: "a2", column: 0),
      Card(id: "a3", title: "a3", column: 0), Card(id: "c1", title: "c1", column: 2),
      Card(id: "d1", title: "d1", column: 3), Card(id: "d2", title: "d2", column: 3),
    ])
  #expect(board.card(from: nil, going: .down) == "a1")
  #expect(board.card(from: "gone", going: .left) == "a1")
  #expect(board.card(from: "a1", going: .up) == "a1")
  #expect(board.card(from: "a1", going: .down) == "a2")
  #expect(board.card(from: "a3", going: .down) == "a3")
  // Today is empty: right from Backlog skips to This week, at its last row.
  #expect(board.card(from: "a3", going: .right) == "c1")
  #expect(board.card(from: "c1", going: .right) == "d1")
  #expect(board.card(from: "d2", going: .left) == "c1")
  #expect(board.card(from: "c1", going: .left) == "a1")
  #expect(board.card(from: "a2", going: .left) == "a2")
  #expect(board.card(from: "d2", going: .right) == "d2")
}

// MARK: Requests

/// Answers every request with the `todo-tasks` fixture and keeps what was sent.
final class RecordingProtocol: URLProtocol, @unchecked Sendable {
  nonisolated(unsafe) static var sent: [(method: String, path: String, body: [String: Any])] = []
  nonisolated(unsafe) static var answer = Data()

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    var data = request.httpBody
    if data == nil, let stream = request.httpBodyStream {
      stream.open()
      var buffer = Data()
      var chunk = [UInt8](repeating: 0, count: 4096)
      while stream.hasBytesAvailable {
        let read = stream.read(&chunk, maxLength: chunk.count)
        if read <= 0 { break }
        buffer.append(chunk, count: read)
      }
      stream.close()
      data = buffer
    }
    let body = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
    Self.sent.append((request.httpMethod ?? "", request.url?.path ?? "", body))
    let response = HTTPURLResponse(
      url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Self.answer)
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

struct MemoryStore: CredentialStore {
  func load() -> AppCredentials? {
    AppCredentials(
      origin: "http://valise.test", clientId: "c", refreshToken: "r", accessToken: "t",
      expiresAt: Date().addingTimeInterval(3600))
  }
  func save(_ credentials: AppCredentials?) throws {}
}

@Test func editsSendWhatTheRoutesTake() async throws {
  RecordingProtocol.answer = try fixture("todo-tasks")
  RecordingProtocol.sent = []
  let configuration = URLSessionConfiguration.ephemeral
  configuration.protocolClasses = [RecordingProtocol.self]
  let api = AppAPI(store: MemoryStore(), session: URLSession(configuration: configuration))
  let id = "todo:tdo_859f0ab6"

  let answered = try await api.setState(id, .blocked, note: "waiting on review")
  #expect(answered.title == "Short to-do with every pointer kind")
  _ = try await api.edit(id, field: "title", value: "Renamed #mac")
  _ = try await api.edit(id, field: "project", value: nil)
  _ = try await api.setRefs(id, [TodoRef(kind: "repo", value: "getvalise/valise")])
  _ = try await api.editTags(id, add: ["ui"], remove: ["bug"])
  _ = try await api.comment(id, "Looks right.")
  _ = try await api.toggleTask(id, TaskItem(line: 3, checked: false))

  let sent = RecordingProtocol.sent
  #expect(sent.map(\.method) == Array(repeating: "POST", count: 7))
  #expect(sent.map(\.path) == [
    "/mcp/app/todos/todo:tdo_859f0ab6/state", "/mcp/app/todos/todo:tdo_859f0ab6/edit",
    "/mcp/app/todos/todo:tdo_859f0ab6/edit", "/mcp/app/todos/todo:tdo_859f0ab6/edit",
    "/mcp/app/todos/todo:tdo_859f0ab6/tags", "/mcp/app/todos/todo:tdo_859f0ab6/comment",
    "/mcp/app/todos/todo:tdo_859f0ab6/task",
  ])
  #expect(sent[0].body["state"] as? String == "blocked")
  #expect(sent[0].body["note"] as? String == "waiting on review")
  #expect(sent[1].body["field"] as? String == "title")
  #expect(sent[1].body["value"] as? String == "Renamed #mac")
  #expect(sent[2].body["value"] as? String == "")
  #expect((sent[3].body["refs"] as? [[String: String]]) == [["kind": "repo", "value": "getvalise/valise"]])
  #expect(sent[4].body["add"] as? [String] == ["ui"])
  #expect(sent[4].body["remove"] as? [String] == ["bug"])
  #expect(sent[5].body["body"] as? String == "Looks right.")
  #expect(sent[6].body["line"] as? Int == 3)
  #expect(sent[6].body["was"] as? Bool == false)
}
