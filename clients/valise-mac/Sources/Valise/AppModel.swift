import AppKit
import ServiceManagement
import ValiseCore

/// The menu's state and every action it takes. Each action runs the engine,
/// then reads `valise status --json` again, so the menu shows what happened
/// rather than what was meant to.
@MainActor
final class AppModel: ObservableObject {
  /// The watcher this app starts at login, from the plist in
  /// `Contents/Library/LaunchAgents/`. A label of its own, so it never
  /// collides with the `run.valise.watch` that `valise install` writes.
  static let agentPlist = "run.valise.app.watch.plist"

  @Published private(set) var status: Result<EngineStatus, EngineFailure>?
  @Published private(set) var loginItem: LoginItem = .notRegistered
  @Published private(set) var command: CommandLink?
  /// What the engine is doing now, shown instead of the primary action.
  @Published private(set) var busy: String?
  /// The outcome of the last action, until the next one.
  @Published private(set) var outcome: String?
  /// The app itself opens at login, as `SMAppService.mainApp` reports it.
  @Published private(set) var opensAtLogin = false
  /// The CLI's agent runs this app's engine: the fallback when macOS refused
  /// the app's own login item, so moving sending into the app is not offered.
  @Published private(set) var cliAgentRunsThisApp = false
  /// The engine's refusal line from the last action, until a sign-in works.
  @Published private(set) var refusedSignIn: String?

  let engine: Engine?
  private let agent = SMAppService.agent(plistName: AppModel.agentPlist)
  private var timer: Timer?
  private var menuObserver: NSObjectProtocol?

  init(engine: Engine? = Engine.bundled()) {
    self.engine = engine
    Self.openAtLoginOnFirstLaunch()
    Task { await refresh() }
    timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
      Task { await self?.refresh() }
    }
    // Opening the menu reads the setup again; the menu first shows the last
    // snapshot, so it never waits on the engine.
    menuObserver = NotificationCenter.default.addObserver(
      forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main
    ) { [weak self] _ in
      Task { await self?.refresh() }
    }
  }

  var menu: MenuModel {
    MenuModel.from(
      status: status, loginItem: loginItem, cliAgentRunsThisApp: cliAgentRunsThisApp,
      refusedByAction: refusedSignIn)
  }

  func refresh() async {
    loginItem = Self.loginItem(agent.status)
    opensAtLogin = SMAppService.mainApp.status == .enabled
    guard let engine else {
      status = .failure(EngineFailure("The app holds no engine at Contents/Resources/valise."))
      return
    }
    status = await engine.status()
    cliAgentRunsThisApp =
      (try? status?.get()).map { Self.agent(at: $0.agent.plist, runs: engine.executable) } ?? false
    let shell = await Self.shellLookup()
    command = CommandLink.inspect(
      home: FileManager.default.homeDirectoryForCurrentUser, engine: engine.executable,
      shellPath: shell.path, resolved: shell.valise)
  }

  static func loginItem(_ status: SMAppService.Status) -> LoginItem {
    switch status {
    case .enabled: .enabled
    case .requiresApproval: .requiresApproval
    case .notFound: .notFound
    default: .notRegistered
    }
  }

  // MARK: Actions

  func perform(_ action: PrimaryAction) {
    switch action {
    case .signIn, .signInAgain: signIn()
    case .startSending, .restartSending, .moveToApp: startSending()
    case .openLoginItems: SMAppService.openSystemSettingsLoginItems()
    }
  }

  func signIn() {
    act("Waiting for you to allow Valise in the browser…") { engine in
      let run = try await engine.run(["login"])
      if run.exitCode == 0 { self.refusedSignIn = nil }
      return run.exitCode == 0 ? "Signed in." : run.lastLine
    }
  }

  /// Send what is on disk, retire a hand-written agent, then start the
  /// app's own. If macOS refuses the login item, `valise install` writes the
  /// CLI's agent instead, which runs this same engine.
  func startSending() {
    let handWritten = (try? status?.get())?.agent.installed ?? false
    act("Sending existing sessions…") { [self] engine in
      let sent = try await engine.run(["import"])
      guard sent.exitCode == 0 else { return sent.lastLine }
      if handWritten { _ = try await engine.run(["uninstall"]) }
      do {
        if agent.status == .enabled { try await unregisterAgent() }
        try agent.register()
        return sent.lastLine
      } catch {
        let installed = try await engine.run(["install"])
        return installed.exitCode == 0
          ? "macOS refused the login item (\(error.localizedDescription)); the CLI's agent runs instead."
          : installed.lastLine
      }
    }
  }

  func stopSending() {
    let handWritten = (try? status?.get())?.agent.installed ?? false
    act("Stopping…") { [self] engine in
      if agent.status == .enabled || agent.status == .requiresApproval {
        try await unregisterAgent()
      }
      if handWritten { _ = try await engine.run(["uninstall"]) }
      return "Stopped. Sessions already sent stay in Valise."
    }
  }

  func importExport() {
    let panel = NSOpenPanel()
    panel.message =
      "Choose a folder of copies or exports: a copy of ~/.claude/projects, a claude.ai or ChatGPT export."
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.allowsMultipleSelection = false
    NSApp.activate()
    guard panel.runModal() == .OK, let folder = panel.url else { return }
    act("Sending sessions from \(folder.lastPathComponent)…") { engine in
      let run = try await engine.run(["import", "--from", folder.path])
      return run.lastLine
    }
  }

  func linkCommand() {
    guard let engine else { return }
    do {
      try CommandLink.link(
        home: FileManager.default.homeDirectoryForCurrentUser, engine: engine.executable)
      outcome = "Linked ~/.local/bin/valise to this app's engine."
    } catch {
      outcome = (error as? EngineFailure)?.message ?? error.localizedDescription
    }
    Task { await refresh() }
  }

  /// The menu's Open at Login toggle.
  func setOpensAtLogin(_ on: Bool) {
    do {
      if on {
        try SMAppService.mainApp.register()
      } else {
        try SMAppService.mainApp.unregister()
      }
    } catch {
      outcome = "macOS refused: \(error.localizedDescription)"
    }
    opensAtLogin = SMAppService.mainApp.status == .enabled
  }

  /// A menu-bar app that does not come back after a restart looks like it
  /// stopped, so the first launch registers the app as a login item. Once:
  /// turning it off in the menu or in System Settings sticks.
  private static func openAtLoginOnFirstLaunch() {
    let key = "registeredOpenAtLogin"
    guard !UserDefaults.standard.bool(forKey: key) else { return }
    UserDefaults.standard.set(true, forKey: key)
    try? SMAppService.mainApp.register()
  }

  /// Whether the launchd plist at `path` starts `engine`, comparing resolved
  /// paths. A missing or unreadable plist does not.
  static func agent(at path: String, runs engine: URL) -> Bool {
    guard
      let plist = NSDictionary(contentsOfFile: path),
      let program = (plist["ProgramArguments"] as? [String])?.first ?? plist["Program"] as? String
    else { return false }
    return URL(fileURLWithPath: program).resolvingSymlinksInPath().path
      == engine.resolvingSymlinksInPath().path
  }

  func openLog() {
    guard let log = try? status?.get().log else { return }
    NSWorkspace.shared.open(URL(fileURLWithPath: log))
  }

  func openConsole() {
    let origin = (try? status?.get().origin) ?? "https://app.valise.run"
    if let url = URL(string: origin) { NSWorkspace.shared.open(url) }
  }

  /// `SMAppService.unregister()` is a nonisolated async method on a type that
  /// is not `Sendable`, which Swift 6.0 refuses to call from the main actor;
  /// the completion-handler form keeps the service here.
  private func unregisterAgent() async throws {
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
      agent.unregister { error in
        if let error { done.resume(throwing: error) } else { done.resume() }
      }
    }
  }

  /// Runs on the main actor, like the model: `SMAppService` is not
  /// `Sendable`, and the engine's runs are what take time, off this actor.
  private func act(
    _ doing: String, _ work: @escaping @MainActor (Engine) async throws -> String?
  ) {
    guard busy == nil, let engine else { return }
    busy = doing
    outcome = nil
    Task {
      do {
        let line = try await work(engine)
        // The engine's SignInNeeded line (clients/valise-cli/auth.mjs): the
        // menu turns it into its Sign in again state rather than a bare line.
        if let line, line.hasPrefix("Valise no longer accepts this machine's sign-in") {
          refusedSignIn = line
        } else {
          outcome = line
        }
      } catch {
        outcome = error.localizedDescription
      }
      busy = nil
      await refresh()
    }
  }

  /// The PATH a login shell sets, and which `valise` it finds. An app started
  /// by launchd has neither in its own environment.
  static func shellLookup() async -> (path: String?, valise: String?) {
    let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
    let engine = Engine(executable: URL(fileURLWithPath: shell))
    let script = "printf '%s\\n' \"$PATH\"; command -v valise || true"
    guard
      let run = try? await withTimeout(seconds: 5, { try await engine.run(["-l", "-c", script]) }),
      run.exitCode == 0
    else { return (nil, nil) }
    let lines = String(decoding: run.stdout, as: UTF8.self).split(separator: "\n").map(String.init)
    return (lines.first, lines.count > 1 ? lines[1] : nil)
  }
}

func withTimeout<T: Sendable>(
  seconds: Double, _ work: @escaping @Sendable () async throws -> T
) async throws -> T {
  try await withThrowingTaskGroup(of: T.self) { group in
    group.addTask { try await work() }
    group.addTask {
      try await Task.sleep(for: .seconds(seconds))
      throw CancellationError()
    }
    let first = try await group.next()!
    group.cancelAll()
    return first
  }
}
