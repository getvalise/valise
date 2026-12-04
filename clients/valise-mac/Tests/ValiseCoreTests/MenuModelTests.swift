import Foundation
import Testing

@testable import ValiseCore

/// The shape `valise status --json` prints, as the CLI's own test pins it
/// (test/clients/valise-cli.test.ts, "status for the Mac app").
func statusJSON(
  signedIn: Bool = true, agentInstalled: Bool = false, running: Bool = true,
  lastSentAt: String? = "2026-12-04T09:20:00.000Z", lastError: String? = nil,
  signInError: String? = nil, sent: Int = 317
) -> Data {
  let object: [String: Any] = [
    "origin": "https://app.valise.run",
    "device": "dumbook.home",
    "config": "/Users/a/.config/valise/cli.json",
    "signed_in": signedIn,
    "scope": signedIn ? "search:read transcripts:write" : NSNull(),
    "sessions_sent": sent,
    "agent": [
      "label": "run.valise.watch", "installed": agentInstalled,
      "plist": "/Users/a/Library/LaunchAgents/run.valise.watch.plist",
    ],
    "watcher": [
      "running": running,
      "pid": running ? 22232 : NSNull(),
      "started_at": "2026-11-08T22:11:31.827Z",
      "last_pass_at": "2026-12-04T09:10:00Z",
      "last_sent_at": lastSentAt ?? NSNull(),
      "last_error": lastError ?? NSNull(),
      "sign_in_error": signInError ?? NSNull(),
    ] as [String: Any],
    "log": "/Users/a/Library/Logs/valise/watch.log",
  ]
  return try! JSONSerialization.data(withJSONObject: object)
}

func status(_ data: Data) -> Result<EngineStatus, EngineFailure> {
  .success(try! EngineStatus.decode(data))
}

let now = ISO8601DateFormatter().date(from: "2026-12-04T09:24:00Z")!

@Test func decodesTheCLIStatus() throws {
  let s = try EngineStatus.decode(statusJSON())
  #expect(s.signedIn)
  #expect(s.sessionsSent == 317)
  #expect(s.agent.label == "run.valise.watch")
  #expect(s.watcher.pid == 22232)
  #expect(s.watcher.lastPassAt == ISO8601DateFormatter().date(from: "2026-12-04T09:10:00Z"))
  #expect(s.watcher.lastSentAt != nil)
  #expect(s.watcher.signInError == nil)
}

@Test func beforeTheFirstReadItSaysSo() {
  let menu = MenuModel.from(status: nil, loginItem: .notRegistered, now: now)
  #expect(menu.headline == "Reading this Mac's setup…")
  #expect(menu.primary == nil)
  #expect(!menu.attention)
}

@Test func anEngineThatDoesNotRunAsksForAReinstall() {
  let menu = MenuModel.from(
    status: .failure(EngineFailure("…/valise did not start.")), loginItem: .enabled, now: now)
  #expect(menu.headline == "Valise's engine did not run")
  #expect(menu.problem?.contains("Reinstall") == true)
  #expect(menu.attention)
}

@Test func notSignedInOffersSignInAndHidesTheCount() {
  let menu = MenuModel.from(
    status: status(statusJSON(signedIn: false, running: false)), loginItem: .notRegistered,
    now: now)
  #expect(menu.headline == "Not signed in")
  #expect(menu.primary == .signIn)
  #expect(menu.primaryTitle == "Sign in…")
  #expect(menu.details == ["app.valise.run as “dumbook.home”"])
  #expect(!menu.attention)
  #expect(!menu.canStop)
}

@Test func aWatcherWithoutASignInIsFlagged() {
  let menu = MenuModel.from(
    status: status(statusJSON(signedIn: false)), loginItem: .enabled, now: now)
  #expect(menu.primary == .signIn)
  #expect(menu.attention)
  #expect(menu.canStop)
}

@Test func aRefusedSignInAsksToSignInAgain() {
  let menu = MenuModel.from(
    status: status(
      statusJSON(signInError: "Valise no longer accepts this machine's sign-in (invalid_grant)")),
    loginItem: .enabled, now: now)
  #expect(menu.headline == "Valise refused this Mac's sign-in")
  #expect(menu.problem?.contains("invalid_grant") == true)
  #expect(menu.primary == .signInAgain)
  #expect(menu.attention)
}

@Test func aLoginItemAwaitingApprovalOpensSettings() {
  let menu = MenuModel.from(
    status: status(statusJSON(running: false)), loginItem: .requiresApproval, now: now)
  #expect(menu.headline == "Sending waits for your approval")
  #expect(menu.primary == .openLoginItems)
  #expect(menu.attention)
  #expect(menu.canStop)
}

@Test func signedInWithNoWatcherOffersToStart() {
  let menu = MenuModel.from(
    status: status(statusJSON(running: false)), loginItem: .notRegistered, now: now)
  #expect(menu.headline == "Not sending sessions")
  #expect(menu.primary == .startSending)
  #expect(!menu.attention)
  #expect(!menu.canStop)
  #expect(menu.details.contains("317 sessions sent"))
}

@Test func aRegisteredWatcherThatIsNotRunningOffersARestart() {
  let menu = MenuModel.from(
    status: status(statusJSON(running: false)), loginItem: .enabled, now: now)
  #expect(menu.headline == "Watcher not running")
  #expect(menu.primary == .restartSending)
  #expect(menu.attention)
}

@Test func sendingNeedsNothingAndShowsWhenItLastSent() {
  let menu = MenuModel.from(status: status(statusJSON()), loginItem: .enabled, now: now)
  #expect(menu.headline == "Sending sessions · last sent 4 min ago")
  #expect(menu.primary == nil)
  #expect(!menu.attention)
  #expect(menu.canStop)
  #expect(menu.details.contains("Watcher pid 22232"))
}

@Test func theCLIsOwnAgentCountsAsSendingAndIsNamed() {
  let menu = MenuModel.from(
    status: status(statusJSON(agentInstalled: true, lastSentAt: nil)), loginItem: .notRegistered,
    now: now)
  #expect(menu.headline == "Sending sessions · nothing new yet")
  #expect(menu.canStop)
  #expect(menu.details.contains("Started by run.valise.watch, from `valise install`"))
  #expect(menu.primary == .moveToApp)
  #expect(menu.primaryTitle == "Send from this app instead")
  #expect(!menu.attention)
}

@Test func theCLIsAgentRunningThisAppsEngineIsNotOfferedTheMoveAgain() {
  let menu = MenuModel.from(
    status: status(statusJSON(agentInstalled: true)), loginItem: .notRegistered,
    cliAgentRunsThisApp: true, now: now)
  #expect(menu.headline == "Sending sessions · last sent 4 min ago")
  #expect(menu.primary == nil)
}

@Test func aRecordedErrorIsADetailNotAnAlarm() {
  let menu = MenuModel.from(
    status: status(statusJSON(lastError: "a session failed to send")), loginItem: .enabled,
    now: now)
  #expect(menu.details.contains("Last error: a session failed to send"))
  #expect(!menu.attention)
}

@Test func agoReadsLikeTheCLI() {
  #expect(ago(now.addingTimeInterval(-20), now: now) == "just now")
  #expect(ago(now.addingTimeInterval(-4 * 60), now: now) == "4 min ago")
  #expect(ago(now.addingTimeInterval(-3 * 3600), now: now) == "3 h ago")
  #expect(ago(now.addingTimeInterval(-3 * 86400), now: now) == "3 days ago")
}

@Test func theLastLineDropsColoursAndProgressRedraws() {
  let run = EngineRun(
    exitCode: 0, stdout: Data(),
    stderr:
      "Sending 1/3\rSending 3/3\n\u{1B}[32m✓\u{1B}[0m Sent existing sessions  3 found: 3 sent\n\n")
  #expect(run.lastLine == "✓ Sent existing sessions  3 found: 3 sent")
}

@Test func anActionThatMetARefusedSignInAsksToSignInAgain() {
  let menu = MenuModel.from(
    status: status(statusJSON(agentInstalled: true)), loginItem: .notRegistered,
    refusedByAction: "Valise no longer accepts this machine's sign-in (invalid_grant)", now: now)
  #expect(menu.headline == "Valise refused this Mac's sign-in")
  #expect(menu.primary == .signInAgain)
  #expect(menu.attention)
}
