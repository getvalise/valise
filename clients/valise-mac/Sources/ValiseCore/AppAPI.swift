import CryptoKit
import Foundation
import Security

/// The app's own grant (ADR-0027, ADR-0028): its client, refresh token and
/// the access token it last got. Kept in the Keychain, never beside the
/// engine's `cli.json`.
public struct AppCredentials: Codable, Sendable, Equatable {
  public var origin: String
  public var clientId: String
  public var refreshToken: String
  public var accessToken: String?
  public var expiresAt: Date?

  public init(
    origin: String, clientId: String, refreshToken: String, accessToken: String? = nil,
    expiresAt: Date? = nil
  ) {
    self.origin = origin
    self.clientId = clientId
    self.refreshToken = refreshToken
    self.accessToken = accessToken
    self.expiresAt = expiresAt
  }
}

public protocol CredentialStore: Sendable {
  func load() -> AppCredentials?
  func save(_ credentials: AppCredentials?) throws
}

/// One generic-password item, `run.valise.mac` / `app-grant`, holding the
/// credentials as JSON.
public struct KeychainStore: CredentialStore {
  let service = "run.valise.mac"
  let account = "app-grant"

  public init() {}

  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
    ]
  }

  public func load() -> AppCredentials? {
    var lookup = query
    lookup[kSecReturnData as String] = true
    lookup[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    guard SecItemCopyMatching(lookup as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data
    else { return nil }
    return try? JSONDecoder().decode(AppCredentials.self, from: data)
  }

  public func save(_ credentials: AppCredentials?) throws {
    SecItemDelete(query as CFDictionary)
    guard let credentials else { return }
    var add = query
    add[kSecValueData as String] = try JSONEncoder().encode(credentials)
    add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(add as CFDictionary, nil)
    guard status == errSecSuccess else {
      throw EngineFailure("The Keychain refused the app's sign-in (\(status)).")
    }
  }
}

/// The grant in a JSON file, for running the app from `swift run` against a
/// local Worker without touching the Keychain item: `VALISE_APP_CREDENTIALS`.
public struct FileStore: CredentialStore {
  let url: URL
  public init(url: URL) { self.url = url }

  public func load() -> AppCredentials? {
    guard let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(AppCredentials.self, from: data)
  }

  public func save(_ credentials: AppCredentials?) throws {
    guard let credentials else {
      try? FileManager.default.removeItem(at: url)
      return
    }
    try JSONEncoder().encode(credentials).write(to: url, options: [.atomic])
  }
}

/// The Keychain, or the file `VALISE_APP_CREDENTIALS` names.
public func defaultCredentialStore() -> CredentialStore {
  if let path = ProcessInfo.processInfo.environment["VALISE_APP_CREDENTIALS"], !path.isEmpty {
    return FileStore(url: URL(fileURLWithPath: path))
  }
  return KeychainStore()
}

/// What can go wrong talking to Valise, each with the line the window shows.
public enum APIError: Error, Equatable, Sendable {
  /// No grant, or Valise refused it: the window shows Sign In….
  case signInNeeded
  /// The network or the server failed; the last board stays, dimmed.
  case unreachable(String)
  /// Valise refused this one request, with a sentence to show.
  case refused(status: Int, message: String)

  public var line: String {
    switch self {
    case .signInNeeded: "Sign in to see your board."
    case .unreachable: "Couldn't reach Valise."
    case .refused(_, let message): message
    }
  }
}

/// The companion's half of a two-program sign-in, as `valise login
/// --companion-…` prints it on stdout (ADR-0028).
public struct CompanionGrant: Decodable, Sendable, Equatable {
  public var clientId: String
  public var code: String
  public var redirectUri: String
  public var resource: String
  public var origin: String

  enum CodingKeys: String, CodingKey {
    case code, resource, origin
    case clientId = "client_id"
    case redirectUri = "redirect_uri"
  }

  /// The last JSON line the engine printed.
  public static func parse(_ stdout: Data) -> CompanionGrant? {
    String(decoding: stdout, as: UTF8.self)
      .split(separator: "\n")
      .reversed()
      .lazy
      .compactMap { try? JSONDecoder().decode(CompanionGrant.self, from: Data($0.utf8)) }
      .first
  }
}

/// A PKCE verifier and its S256 challenge.
public struct PKCE: Sendable {
  public var verifier: String
  public var challenge: String

  public init() {
    var bytes = [UInt8](repeating: 0, count: 32)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    verifier = Data(bytes).base64URL
    challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
  }
}

extension Data {
  var base64URL: String {
    base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}

/// The app's scopes, what it names to the consent page (ADR-0027).
public let appScopes = "search:read todos:read todos:write sources:read sources:write assets:read"
public let appClientName = "Valise for Mac"

/// The JSON API under `/mcp/app/` (ADR-0028), with the app's grant. The one
/// place in the process that refreshes it: concurrent calls share a refresh,
/// because the server rotates the refresh token and a second use of the old
/// one is refused.
public actor AppAPI {
  let store: CredentialStore
  let session: URLSession
  private var credentials: AppCredentials?
  private var refreshing: Task<AppCredentials, Error>?

  public init(store: CredentialStore, session: URLSession = .shared) {
    self.store = store
    self.session = session
    self.credentials = store.load()
  }

  public var signedIn: Bool { credentials != nil }
  public var origin: String? { credentials?.origin }

  public func signOut() {
    credentials = nil
    try? store.save(nil)
  }

  /// Exchange the companion's code with this app's verifier, and keep the grant.
  public func finishSignIn(_ grant: CompanionGrant, verifier: String) async throws {
    let token = try await tokenRequest(
      origin: grant.origin,
      form: [
        "grant_type": "authorization_code",
        "code": grant.code,
        "redirect_uri": grant.redirectUri,
        "client_id": grant.clientId,
        "code_verifier": verifier,
        "resource": grant.resource,
      ])
    let fresh = AppCredentials(
      origin: grant.origin, clientId: grant.clientId, refreshToken: token.refreshToken ?? "",
      accessToken: token.accessToken, expiresAt: Date().addingTimeInterval(token.expiresIn ?? 3600))
    try store.save(fresh)
    credentials = fresh
  }

  // MARK: Routes

  public func board(project: String?, query: String?) async throws -> Board {
    var items: [URLQueryItem] = []
    if let project, !project.isEmpty { items.append(URLQueryItem(name: "project", value: project)) }
    if let query, !query.isEmpty { items.append(URLQueryItem(name: "q", value: query)) }
    return try await call("GET", "/mcp/app/board", query: items)
  }

  public func move(_ id: String, to placement: Placement, columns: [BoardColumn], project: String?)
    async throws
  {
    var body: [String: Any] = [
      "id": id,
      "column": columns[placement.column].moveTarget,
      "position": placement.position,
      "order": placement.order,
    ]
    if let before = placement.before { body["before"] = before }
    if let after = placement.after { body["after"] = after }
    if let project { body["project"] = project }
    let _: Ignored = try await call("POST", "/mcp/app/board/move", body: body)
  }

  public func create(title: String, project: String?, column: BoardColumn) async throws {
    var body: [String: Any] = ["title": title]
    if let project { body["project"] = project }
    if let tag = column.tag, !column.done { body["column"] = tag }
    let _: Ignored = try await call("POST", "/mcp/app/todos", body: body)
  }

  public func todo(_ id: String) async throws -> TodoDetail {
    try await call("GET", "/mcp/app/todos/\(Self.pathID(id))")
  }

  public func setDone(_ id: String, _ done: Bool) async throws {
    let _: Ignored = try await call(
      "POST", "/mcp/app/todos/\(Self.pathID(id))/state",
      body: ["state": done ? "done" : "pending"])
  }

  static func pathID(_ id: String) -> String {
    id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/"])) ?? id
  }

  // MARK: Transport

  struct Ignored: Decodable {}

  private func call<T: Decodable>(
    _ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: Any]? = nil,
    retried: Bool = false
  ) async throws -> T {
    let current = try await live()
    guard var url = URLComponents(string: current.origin + path) else {
      throw APIError.unreachable("bad origin")
    }
    if !query.isEmpty { url.queryItems = query }
    var request = URLRequest(url: url.url!)
    request.httpMethod = method
    request.setValue("Bearer \(current.accessToken ?? "")", forHTTPHeaderField: "authorization")
    request.setValue("Valise for Mac", forHTTPHeaderField: "user-agent")
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "content-type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (data, response) = try await send(request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if status == 401 {
      // The access token was refused before its expiry: refresh once.
      guard !retried else { throw APIError.signInNeeded }
      credentials?.accessToken = nil
      return try await call(method, path, query: query, body: body, retried: true)
    }
    guard (200..<300).contains(status) else {
      let message =
        (try? JSONDecoder().decode(ErrorBody.self, from: data))?.message
        ?? "Valise answered \(status)."
      throw APIError.refused(status: status, message: message)
    }
    do {
      return try JSONDecoder().decode(T.self, from: data)
    } catch {
      throw APIError.unreachable("Valise answered something the app cannot read: \(error)")
    }
  }

  struct ErrorBody: Decodable { var message: String? }

  private func send(_ request: URLRequest) async throws -> (Data, URLResponse) {
    do {
      return try await session.data(for: request)
    } catch {
      throw APIError.unreachable(error.localizedDescription)
    }
  }

  /// Credentials with an access token good for another minute.
  private func live() async throws -> AppCredentials {
    guard let current = credentials else { throw APIError.signInNeeded }
    if current.accessToken != nil, let expires = current.expiresAt,
      expires.timeIntervalSinceNow > 60
    {
      return current
    }
    if let refreshing { return try await refreshing.value }
    let task = Task { try await self.refresh(current) }
    refreshing = task
    defer { refreshing = nil }
    return try await task.value
  }

  private func refresh(_ current: AppCredentials) async throws -> AppCredentials {
    let token: TokenAnswer
    do {
      token = try await tokenRequest(
        origin: current.origin,
        form: [
          "grant_type": "refresh_token",
          "refresh_token": current.refreshToken,
          "client_id": current.clientId,
          "resource": current.origin + "/mcp",
        ])
    } catch APIError.refused(let status, _) where status == 400 || status == 401 {
      signOut()
      throw APIError.signInNeeded
    }
    var next = current
    next.accessToken = token.accessToken
    next.refreshToken = token.refreshToken ?? current.refreshToken
    next.expiresAt = Date().addingTimeInterval(token.expiresIn ?? 3600)
    try? store.save(next)
    credentials = next
    return next
  }

  struct TokenAnswer: Decodable {
    var accessToken: String
    var refreshToken: String?
    var expiresIn: Double?
    enum CodingKeys: String, CodingKey {
      case accessToken = "access_token"
      case refreshToken = "refresh_token"
      case expiresIn = "expires_in"
    }
  }

  private func tokenRequest(origin: String, form: [String: String]) async throws -> TokenAnswer {
    guard let url = URL(string: origin + "/token") else { throw APIError.unreachable("bad origin") }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "content-type")
    var components = URLComponents()
    components.queryItems = form.map { URLQueryItem(name: $0.key, value: $0.value) }
    request.httpBody = Data(
      (components.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B").utf8)
    let (data, response) = try await send(request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard status == 200 else {
      throw APIError.refused(status: status, message: String(decoding: data, as: UTF8.self))
    }
    return try JSONDecoder().decode(TokenAnswer.self, from: data)
  }
}
