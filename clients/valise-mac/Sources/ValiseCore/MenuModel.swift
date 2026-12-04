import Foundation

/// Where the app's own login item stands, as `SMAppService` reports it.
public enum LoginItem: Equatable, Sendable {
  case enabled
  case requiresApproval
  /// Never registered. `SMAppService` reports an agent it has not seen as
  /// `.notFound` even when its plist is in the bundle, so that maps here too.
  case notRegistered
}

/// The one thing the menu asks the person to do next, if anything.
public enum PrimaryAction: Equatable, Sendable {
  case signIn
  case signInAgain
  case restartSending
  case openLoginItems
}

/// The engine could not answer `status --json`.
public struct EngineFailure: Error, Equatable, Sendable {
  public var message: String
  public init(_ message: String) { self.message = message }
}

/// What the menu shows for one snapshot of the setup. ADR-0027, "Interaction
/// contract, slice 1": a headline of state, a problem line when something is
/// wrong, at most one primary action, then the details.
public struct MenuModel: Equatable, Sendable {
  public var headline: String
  public var problem: String?
  public var primary: PrimaryAction?
  public var details: [String]
  /// The menu-bar symbol shows a warning instead of the suitcase.
  public var attention: Bool
  /// Signed in, so the menu shows the Send sessions toggle and Sign out.
  public var signedIn: Bool

  public var primaryTitle: String? {
    switch primary {
    case .signIn: "Sign in…"
    case .signInAgain: "Sign in again…"
    case .restartSending: "Restart sending"
    case .openLoginItems: "Open Login Items…"
    case nil: nil
    }
  }

  /// - Parameters:
  ///   - sendingOff: the person turned Send sessions off. Otherwise a
  ///     signed-in app sends: it registers its watcher by itself.
  ///   - refusedByAction: the engine's refusal line from an action the app
  ///     ran, until a sign-in works.
  public static func from(
    status: Result<EngineStatus, EngineFailure>?,
    loginItem: LoginItem,
    sendingOff: Bool = false,
    refusedByAction: String? = nil,
    now: Date = Date()
  ) -> MenuModel {
    guard let status else {
      return MenuModel(
        headline: "Reading this Mac's setup…", problem: nil, primary: nil, details: [],
        attention: false, signedIn: false)
    }
    let s: EngineStatus
    switch status {
    case .failure(let failure):
      return MenuModel(
        headline: "Valise's engine did not run",
        problem: "\(failure.message) Reinstall the app.",
        primary: nil, details: [], attention: true, signedIn: false)
    case .success(let value):
      s = value
    }

    let account = "\(host(s.origin)) as “\(s.device)”"
    if !s.signedIn {
      return MenuModel(
        headline: "Not signed in", problem: nil, primary: .signIn, details: [account],
        attention: false, signedIn: false)
    }

    var details = [account]
    details.append(s.sessionsSent == 1 ? "1 session sent" : "\(s.sessionsSent) sessions sent")
    if s.watcher.running, let pid = s.watcher.pid { details.append("Watcher pid \(pid)") }
    if let error = s.watcher.lastError, s.watcher.running {
      details.append("Last error: \(error)")
    }

    func model(
      _ headline: String, problem: String? = nil, primary: PrimaryAction? = nil,
      attention: Bool = false
    ) -> MenuModel {
      MenuModel(
        headline: headline, problem: problem, primary: primary, details: details,
        attention: attention, signedIn: true)
    }

    if let refused = (s.watcher.running ? s.watcher.signInError : nil) ?? refusedByAction {
      return model(
        "Valise refused this Mac's sign-in",
        problem: "\(refused). Sessions wait until you sign in again.",
        primary: .signInAgain, attention: true)
    }
    if sendingOff { return model("Not sending sessions") }
    switch loginItem {
    case .requiresApproval:
      return model(
        "Sending waits for your approval",
        problem: "Allow Valise in System Settings › General › Login Items.",
        primary: .openLoginItems, attention: true)
    case .notRegistered:
      // The app registers its watcher as soon as it sees this; a refusal
      // shows as the outcome line under the headline.
      return model("Starting to send sessions…")
    case .enabled:
      break
    }
    if !s.watcher.running {
      return model(
        "Watcher not running",
        problem: "Sessions wait in their clients' files until it runs. The log may say why.",
        primary: .restartSending, attention: true)
    }
    let last = s.watcher.lastSentAt.map { "last sent \(ago($0, now: now))" } ?? "nothing new yet"
    return model("Sending sessions · \(last)")
  }
}

func host(_ origin: String) -> String {
  URL(string: origin)?.host ?? origin
}

/// "just now", "4 min ago", "3 h ago", "2 days ago".
public func ago(_ date: Date, now: Date) -> String {
  let minutes = Int((now.timeIntervalSince(date) / 60).rounded())
  if minutes < 1 { return "just now" }
  if minutes < 120 { return "\(minutes) min ago" }
  let hours = Int((Double(minutes) / 60).rounded())
  if hours < 48 { return "\(hours) h ago" }
  return "\(Int((Double(hours) / 24).rounded())) days ago"
}
