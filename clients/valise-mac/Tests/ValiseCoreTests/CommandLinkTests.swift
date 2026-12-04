import Foundation
import Testing

@testable import ValiseCore

func tempHome() -> URL {
  let url = FileManager.default.temporaryDirectory
    .appendingPathComponent("valise-mac-\(UUID().uuidString)", isDirectory: true)
  try! FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  return url
}

let engine = URL(fileURLWithPath: "/Applications/Valise.app/Contents/Resources/valise")

@Test func linksWhereNothingIsAndReportsItLinked() throws {
  let home = tempHome()
  let bin = home.appendingPathComponent(".local/bin").path
  #expect(
    CommandLink.inspect(home: home, engine: engine, shellPath: "/usr/bin:\(bin)", resolved: nil)
      == .absent(resolved: nil))
  try CommandLink.link(home: home, engine: engine)
  let state = CommandLink.inspect(
    home: home, engine: engine, shellPath: "/usr/bin:\(bin)", resolved: "\(bin)/valise")
  #expect(state == .linked(onPath: true, resolved: "\(bin)/valise"))
  #expect(state.detail == "`valise` command: ~/.local/bin/valise")
}

@Test func saysWhenTheLinkIsShadowedOrOffPath() throws {
  let home = tempHome()
  try CommandLink.link(home: home, engine: engine)
  let shadowed = CommandLink.inspect(
    home: home, engine: engine,
    shellPath: "/opt/homebrew/bin:\(home.path)/.local/bin",
    resolved: "/opt/homebrew/bin/valise")
  #expect(shadowed.detail.contains("your shell finds /opt/homebrew/bin/valise first"))
  let offPath = CommandLink.inspect(
    home: home, engine: engine, shellPath: "/usr/bin", resolved: nil)
  #expect(offPath == .linked(onPath: false, resolved: nil))
  #expect(offPath.detail.contains("not on your shell's PATH"))
}

@Test func leavesAnotherProgramAlone() throws {
  let home = tempHome()
  let dir = CommandLink.directory(home: home)
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  let link = dir.appendingPathComponent("valise")
  try "#!/bin/sh\n".write(to: link, atomically: true, encoding: .utf8)
  #expect(
    CommandLink.inspect(home: home, engine: engine, shellPath: nil, resolved: nil)
      == .other(link.path))
  #expect(throws: EngineFailure.self) { try CommandLink.link(home: home, engine: engine) }
  #expect(try String(contentsOf: link, encoding: .utf8) == "#!/bin/sh\n")
}

@Test func movesItsOwnLinkToAMovedApp() throws {
  let home = tempHome()
  let old = URL(fileURLWithPath: "/Users/a/Downloads/Valise.app/Contents/Resources/valise")
  try CommandLink.link(home: home, engine: old)
  let moved = CommandLink.inspect(home: home, engine: engine, shellPath: nil, resolved: nil)
  #expect(moved == .otherApp(old.path))
  #expect(moved.canLink)
  try CommandLink.link(home: home, engine: engine)
  #expect(
    CommandLink.inspect(home: home, engine: engine, shellPath: nil, resolved: nil)
      == .linked(onPath: false, resolved: nil))
}
