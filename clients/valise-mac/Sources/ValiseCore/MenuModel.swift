import Foundation

/// Where the app's own login item stands, as `SMAppService` reports it.
public enum LoginItem: Equatable, Sendable {
  case enabled
  case requiresApproval
  case notRegistered
  /// The plist is missing from the bundle: a damaged or half-built app.
  case notFound
}

/// The one thing the menu asks the person to do next, if anything.
public enum PrimaryAction: Equatable, Sendable {
  case signIn
  case signInAgain
  case startSending
  case restartSending
  case openLoginItems
  /// The CLI's own agent sends; hand sending to the app's login item.
  case moveToApp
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
  /// Sessions are set to be sent, so the menu offers Stop sending.
  public var canStop: Bool

  public var primaryTitle: String? {
    switch primary {
    case .signIn: "Sign in…"
    case .signInAgain: "Sign in again…"
    case .startSending: "Start sending sessions"
    case .restartSending: "Restart sending"
    case .openLoginItems: "Open Login Items…"
    case .moveToApp: "Send from this app instead"
    case nil: nil
    }
  }

  public static func from(
    status: Result<EngineStatus, EngineFailure>?,
    loginItem: LoginItem,
    cliAgentRunsThisApp: Bool = false,
    refusedByAction: String? = nil,
    now: Date = Date()
  ) -> MenuModel {
    guard let status else {
      return MenuModel(
        headline: "Reading this Mac's setup…", problem: nil, primary: nil, details: [],
        attention: false, canStop: false)
    }
    let s: EngineStatus
    switch status {
    case .failure(let failure):
      return MenuModel(
        headline: "Valise's engine did not run",
        problem: "\(failure.message) Reinstall the app.",
        primary: nil, details: [], attention: true, canStop: false)
    case .success(let value):
      s = value
    }

    let appItem = loginItem == .enabled || loginItem == .requiresApproval
    let sending = appItem || s.agent.installed
    var details = ["\(host(s.origin)) as “\(s.device)”"]
    details.append(s.sessionsSent == 1 ? "1 session sent" : "\(s.sessionsSent) sessions sent")
    if s.watcher.running, let pid = s.watcher.pid { details.append("Watcher pid \(pid)") }
    if s.agent.installed && !appItem {
      details.append("Started by \(s.agent.label), from `valise install`")
    }
    if let error = s.watcher.lastError, s.watcher.running {
      details.append("Last error: \(error)")
    }

    func model(
      _ headline: String, problem: String? = nil, primary: PrimaryAction?, attention: Bool
    ) -> MenuModel {
      MenuModel(
        headline: headline, problem: problem, primary: primary, details: details,
        attention: attention, canStop: sending)
    }

    if !s.signedIn {
      // A watcher left running without a sign-in sends nothing: say so.
      return MenuModel(
        headline: "Not signed in",
        problem: sending ? "Sessions wait until this Mac signs in." : nil,
        primary: .signIn, details: ["\(host(s.origin)) as “\(s.device)”"],
        attention: sending, canStop: sending)
    }
    // A watcher from an older CLI never records a refusal, so an action the
    // app ran that met one counts too.
    if let refused = (s.watcher.running ? s.watcher.signInError : nil) ?? refusedByAction {
      return model(
        "Valise refused this Mac's sign-in",
        problem: "\(refused). Sessions wait until you sign in again.",
        primary: .signInAgain, attention: true)
    }
    if loginItem == .requiresApproval {
      return model(
        "Sending waits for your approval",
        problem: "Allow Valise in System Settings › General › Login Items.",
        primary: .openLoginItems, attention: true)
    }
    if !sending {
      return model("Not sending sessions", primary: .startSending, attention: false)
    }
    if !s.watcher.running {
      return model(
        "Watcher not running",
        problem: "Sessions wait in their clients' files until it runs. The log may say why.",
        primary: .restartSending, attention: true)
    }
    let last = s.watcher.lastSentAt.map { "last sent \(ago($0, now: now))" } ?? "nothing new yet"
    // An agent `valise install` wrote for another `valise`, such as a
    // Homebrew one, sends fine but stays outside the app. When the app's
    // login item was refused, its fallback is the CLI's agent running this
    // app's engine, and offering the move again would loop.
    let handOver = s.agent.installed && !appItem && !cliAgentRunsThisApp
    return model(
      "Sending sessions · \(last)", primary: handOver ? .moveToApp : nil, attention: false)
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
