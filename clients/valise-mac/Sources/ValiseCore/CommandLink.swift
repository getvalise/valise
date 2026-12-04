import Foundation

let appEngine = ".app/Contents/Resources/valise"

/// Where `valise` on PATH stands relative to the app's engine. The plugin's
/// hook runner and Claude Code's `otelHeadersHelper` call `valise` by name
/// (ADR-0027, "`valise` on PATH points into the app").
public enum CommandLink: Equatable, Sendable {
  /// `~/.local/bin/valise` links to this app's engine.
  case linked(onPath: Bool, resolved: String?)
  /// Nothing at `~/.local/bin/valise`.
  case absent(resolved: String?)
  /// It links to another copy of the app, one since moved or replaced.
  case otherApp(String)
  /// Something else is there; the app leaves it alone.
  case other(String)

  public static func directory(home: URL) -> URL {
    home.appendingPathComponent(".local/bin", isDirectory: true)
  }

  public static func inspect(
    home: URL, engine: URL, shellPath: String?, resolved: String?,
    fileManager: FileManager = .default
  ) -> CommandLink {
    let link = directory(home: home).appendingPathComponent("valise")
    let onPath = (shellPath ?? "").split(separator: ":").contains {
      URL(fileURLWithPath: String($0)).standardizedFileURL.path
        == directory(home: home).standardizedFileURL.path
    }
    guard let destination = try? fileManager.destinationOfSymbolicLink(atPath: link.path) else {
      return fileManager.fileExists(atPath: link.path)
        ? .other(link.path) : .absent(resolved: resolved)
    }
    let target = URL(fileURLWithPath: destination, relativeTo: link.deletingLastPathComponent())
    if target.standardizedFileURL.path == engine.standardizedFileURL.path {
      return .linked(onPath: onPath, resolved: resolved)
    }
    return destination.hasSuffix(appEngine) ? .otherApp(destination) : .other(link.path)
  }

  /// Link `~/.local/bin/valise` to `engine`. Refuses to replace anything
  /// that is not already a link to an app's engine.
  public static func link(
    home: URL, engine: URL, fileManager: FileManager = .default
  ) throws {
    let dir = directory(home: home)
    let link = dir.appendingPathComponent("valise")
    try fileManager.createDirectory(at: dir, withIntermediateDirectories: true)
    if let existing = try? fileManager.destinationOfSymbolicLink(atPath: link.path) {
      guard existing.hasSuffix(appEngine) else {
        throw EngineFailure("\(link.path) links to \(existing); the app leaves it alone.")
      }
      try fileManager.removeItem(at: link)
    } else if fileManager.fileExists(atPath: link.path) {
      throw EngineFailure("\(link.path) is another program; the app leaves it alone.")
    }
    try fileManager.createSymbolicLink(at: link, withDestinationURL: engine)
  }

  public var detail: String {
    switch self {
    case .linked(true, let resolved):
      if let resolved, !resolved.hasSuffix("/.local/bin/valise") {
        return "`valise` command: linked, but your shell finds \(resolved) first"
      }
      return "`valise` command: ~/.local/bin/valise"
    case .linked(false, _):
      return "`valise` command: ~/.local/bin/valise, which is not on your shell's PATH"
    case .absent(let resolved?):
      return "`valise` command: \(resolved), not this app's"
    case .absent(nil):
      return "`valise` command: not installed"
    case .otherApp(let target):
      return "`valise` command: links to \(target), another copy of the app"
    case .other(let path):
      return "`valise` command: \(path) is another program"
    }
  }

  public var canLink: Bool {
    switch self {
    case .absent, .otherApp: true
    default: false
    }
  }
}
