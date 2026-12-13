import Foundation

/// What `valise status --json` prints: this Mac's setup, read from local
/// files only. The CLI keeps each key's name and meaning once shipped.
public struct EngineStatus: Decodable, Equatable, Sendable {
  public struct Agent: Decodable, Equatable, Sendable {
    public var label: String
    /// A hand-written `~/Library/LaunchAgents` plist from `valise install`.
    public var installed: Bool
    public var plist: String
  }

  public struct Watcher: Decodable, Equatable, Sendable {
    public var running: Bool
    public var pid: Int?
    public var startedAt: Date?
    public var lastPassAt: Date?
    public var lastSentAt: Date?
    public var lastError: String?
    /// Why Valise refused this Mac's sign-in, until a refresh succeeds.
    public var signInError: String?
  }

  public var version: String?
  public var origin: String
  public var device: String
  public var config: String
  public var signedIn: Bool
  public var scope: String?
  public var sessionsSent: Int
  public var agent: Agent
  public var watcher: Watcher
  public var log: String

  public static func decode(_ data: Data) throws -> EngineStatus {
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    decoder.dateDecodingStrategy = .custom { decoder in
      let text = try decoder.singleValueContainer().decode(String.self)
      let format = ISO8601DateFormatter()
      format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      if let date = format.date(from: text) { return date }
      format.formatOptions = [.withInternetDateTime]
      if let date = format.date(from: text) { return date }
      throw DecodingError.dataCorrupted(
        .init(codingPath: decoder.codingPath, debugDescription: "not an ISO 8601 time: \(text)"))
    }
    return try decoder.decode(EngineStatus.self, from: data)
  }
}
