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
  /// Set when the person turns Send sessions off; until then a signed-in
  /// app sends.
  static let sendingOffKey = "sendingOff"

  @Published private(set) var status: Result<EngineStatus, EngineFailure>?
  @Published private(set) var loginItem: LoginItem = .notRegistered
  @Published private(set) var command: CommandLink?
  /// What the engine is doing now, shown instead of the primary action.
  @Published private(set) var busy: String?
  /// The outcome of the last action, until the next one.
  @Published private(set) var outcome: String?
  /// The app itself opens at login, as `SMAppService.mainApp` reports it.
  @Published private(set) var opensAtLogin = false
  @Published private(set) var sendingOff = UserDefaults.standard.bool(forKey: sendingOffKey)
  /// Option held as the menu opened: show the details and Open log, like
  /// the system's own menu-bar items.
  @Published private(set) var showsDetails = false
  /// The engine's refusal line from the last action, until a sign-in works.
  @Published private(set) var refusedSignIn: String?
  /// A newer GitHub Release found by an on-demand Check for Updates.
  @Published private(set) var availableUpdate: (version: String, url: URL)?
  @Published private(set) var checkingUpdates = false

  let engine: Engine?
  /// The window's own grant and API (ADR-0028), and the board it draws.
  let api = AppAPI(store: defaultCredentialStore())
  lazy var board = BoardModel(api: api)
  private lazy var boardWindow = BoardWindowController(model: board) { [weak self] in
    self?.signIn()
  }
  private let agent = SMAppService.agent(plistName: AppModel.agentPlist)
  /// The watcher is registered by itself at most once per launch, so a
  /// refusal from macOS shows instead of repeating every refresh.
  private var startedByItself = false
  private var timer: Timer?
  private var menuObserver: NSObjectProtocol?

  init(engine: Engine? = Engine.bundled()) {
    self.engine = engine
    AppDelegate.model = self
    Self.openAtLoginOnFirstLaunch()
    // `VALISE_OPEN_WINDOW=1` opens the board at launch, for `swift run`.
    // `VALISE_OPEN_TODO=todo:tdo_…` also opens that to-do in the inspector.
    let environment = ProcessInfo.processInfo.environment
    if environment["VALISE_OPEN_WINDOW"] == "1" {
      Task { @MainActor in
        self.openWindow()
        if let id = environment["VALISE_OPEN_TODO"] { self.board.selected = id }
      }
    }
    Task { await refresh() }
    timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
      Task { await self?.refresh() }
    }
    // Opening the menu reads the setup again; the menu first shows the last
    // snapshot, so it never waits on the engine.
    menuObserver = NotificationCenter.default.addObserver(
      forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main
    ) { [weak self] _ in
      let option = NSEvent.modifierFlags.contains(.option)
      Task { @MainActor in
        self?.showsDetails = option
        await self?.refresh()
      }
    }
  }

  var menu: MenuModel {
    MenuModel.from(
      status: status, loginItem: loginItem, sendingOff: sendingOff,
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
    startSendingIfDue()
    let shell = await Self.shellLookup()
    let home = FileManager.default.homeDirectoryForCurrentUser
    command = CommandLink.inspect(
      home: home, engine: engine.executable, shellPath: shell.path, resolved: shell.valise)
    if let command, Self.linksByItself(command) {
      try? CommandLink.link(home: home, engine: engine.executable)
      self.command = CommandLink.inspect(
        home: home, engine: engine.executable, shellPath: shell.path, resolved: shell.valise)
    }
  }

  /// The app links `valise` without being asked: once, on the first launch
  /// that finds nothing there, so a link the person deletes stays deleted;
  /// and whenever the link points at a copy of the app that moved or was
  /// replaced, because that link is the app's own.
  private static func linksByItself(_ command: CommandLink) -> Bool {
    if case .otherApp = command { return true }
    let key = "checkedCommandLink"
    let first = !UserDefaults.standard.bool(forKey: key)
    UserDefaults.standard.set(true, forKey: key)
    if case .absent = command { return first }
    return false
  }

  static func loginItem(_ status: SMAppService.Status) -> LoginItem {
    switch status {
    case .enabled: .enabled
    case .requiresApproval: .requiresApproval
    default: .notRegistered
    }
  }

  /// Signed in and not turned off: register the watcher. Its first pass
  /// sends every session on disk that has not been sent. A watcher a
  /// previous build registered is registered again: launchd keeps the code
  /// requirement of the build that registered it, an ad-hoc signature
  /// changes with every build, and launchd then refuses to start the new
  /// engine (`OS_REASON_CODESIGNING`), so sending would stop at each update.
  private func startSendingIfDue() {
    guard !startedByItself, !sendingOff, (try? status?.get())?.signedIn == true
    else { return }
    switch loginItem {
    case .notRegistered:
      startedByItself = true
      register()
    case .enabled
    where UserDefaults.standard.string(forKey: Self.registeredEngineKey) != engineBuild:
      startedByItself = true
      Task {
        try? await unregisterAgent()
        register()
      }
    default:
      break
    }
  }

  private func register() {
    do {
      try agent.register()
      UserDefaults.standard.set(engineBuild, forKey: Self.registeredEngineKey)
    } catch {
      outcome = "macOS refused the watcher: \(error.localizedDescription)"
    }
    loginItem = Self.loginItem(agent.status)
  }

  /// The engine build that last registered the watcher.
  static let registeredEngineKey = "registeredEngine"

  /// This bundle's engine build, as its size and modification time.
  private var engineBuild: String? {
    guard let engine,
      let file = try? FileManager.default.attributesOfItem(atPath: engine.executable.path),
      let modified = file[.modificationDate] as? Date, let size = file[.size] as? NSNumber
    else { return nil }
    return "\(size.intValue)-\(Int(modified.timeIntervalSince1970))"
  }

  // MARK: Actions

  func perform(_ action: PrimaryAction) {
    switch action {
    case .signIn, .signInAgain: signIn()
    case .restartSending: restartSending()
    case .openLoginItems: SMAppService.openSystemSettingsLoginItems()
    }
  }

  /// One consent for both programs (ADR-0028): the engine signs itself in
  /// and carries the app as its companion, then prints the app's code, which
  /// only this verifier exchanges. `--write` gives the engine the write
  /// scopes too, so `valise todo|memory|bookmark|upload` work in Terminal.
  func signIn() {
    act("Waiting for you to allow Valise in the browser…") { [self] engine in
      let pkce = PKCE()
      let run = try await engine.run([
        "login", "--write", "--companion-name", appClientName,
        "--companion-scope", appScopes, "--companion-challenge", pkce.challenge,
      ])
      guard run.exitCode == 0 else { return run.lastLine }
      refusedSignIn = nil
      if let grant = CompanionGrant.parse(run.stdout) {
        try await api.finishSignIn(grant, verifier: pkce.verifier)
        board.signedIn()
      }
      // A running watcher checks its sign-in every 15 min and keeps showing
      // the old refusal until then; a restart checks at once and sends what
      // waited.
      if agent.status == .enabled {
        try await unregisterAgent()
        register()
      }
      return "Signed in."
    }
  }

  func signOut() {
    act("Signing out…") { [self] engine in
      await api.signOut()
      board.signedIn()
      let run = try await engine.run(["logout"])
      return run.exitCode == 0 ? "Signed out." : run.lastLine
    }
  }

  /// The menu's Send sessions toggle. Off stays off across launches.
  func setSending(_ on: Bool) {
    sendingOff = !on
    UserDefaults.standard.set(!on, forKey: Self.sendingOffKey)
    act(on ? "Starting…" : "Stopping…") { [self] _ in
      if on {
        register()
        return nil
      }
      if agent.status == .enabled || agent.status == .requiresApproval {
        try await unregisterAgent()
      }
      return "Stopped. Sessions already sent stay in Valise."
    }
  }

  private func restartSending() {
    act("Restarting…") { [self] _ in
      if agent.status == .enabled { try await unregisterAgent() }
      register()
      return nil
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

  func openLog() {
    guard let log = try? status?.get().log else { return }
    NSWorkspace.shared.open(URL(fileURLWithPath: log))
  }

  /// The menu's Open Valise: the board window.
  func openWindow() {
    boardWindow.show()
  }

  func openConsole() {
    let origin = (try? status?.get().origin) ?? "https://app.valise.run"
    if let url = URL(string: origin) { NSWorkspace.shared.open(url) }
  }

  var currentVersion: String {
    (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
      ?? (try? status?.get().version)
      ?? "0.0.0"
  }

  func openUpdate() {
    if let url = availableUpdate?.url { NSWorkspace.shared.open(url) }
  }

  /// On-demand check against GitHub Releases; never runs on menu open.
  func checkForUpdates() {
    guard !checkingUpdates else { return }
    checkingUpdates = true
    let current = currentVersion
    Task {
      let result = await UpdateCheck.fetch(currentVersion: current)
      checkingUpdates = false
      switch result {
      case .available(let latest, let url):
        availableUpdate = (latest, url)
        outcome = result.summary
        presentUpdateAlert(
          title: "Update Available",
          message: "Valise v\(latest) is available (you have v\(current)).",
          actionTitle: "View Release",
          url: url)
      case .upToDate, .noReleases:
        availableUpdate = nil
        outcome = result.summary
        presentUpdateAlert(title: "You’re Up to Date", message: result.summary)
      case .failed:
        outcome = result.summary
        presentUpdateAlert(title: "Update Check Failed", message: result.summary)
      }
    }
  }

  private func presentUpdateAlert(
    title: String, message: String, actionTitle: String? = nil, url: URL? = nil
  ) {
    NSApp.activate()
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = message
    if let actionTitle {
      alert.addButton(withTitle: actionTitle)
      alert.addButton(withTitle: "Later")
    } else {
      alert.addButton(withTitle: "OK")
    }
    if alert.runModal() == .alertFirstButtonReturn, let url {
      NSWorkspace.shared.open(url)
    }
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
