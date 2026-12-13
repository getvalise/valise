import Foundation
import Testing
@testable import ValiseCore

@Test func parsesAndComparesSemVer() {
  let a = SemVer("0.15.2")!
  let b = SemVer("v0.15.10")!
  let c = SemVer("0.16.0-rc.1")!
  let d = SemVer("v0.16.0")!

  #expect(a < b)
  #expect(b < c)
  #expect(c < d)
  #expect(SemVer("v0.16.0") == SemVer("0.16.0"))
  #expect(d.normalized == "0.16.0")
  #expect(SemVer("not-a-version") == nil)
  #expect(SemVer("1.2") == nil)
}

@Test func evaluatesNewerUpToDateMissingAndFailedReleases() {
  let releaseURL = URL(string: "https://github.com/getvalise/valise/releases/tag/v0.16.0")!
  let newerJSON = Data(
    """
    {"tag_name":"v0.16.0","html_url":"\(releaseURL.absoluteString)"}
    """.utf8)

  #expect(
    UpdateCheck.evaluate(currentVersion: "0.15.2", data: newerJSON, statusCode: 200)
      == .available(latest: "0.16.0", url: releaseURL))
  #expect(
    UpdateCheck.evaluate(currentVersion: "0.16.0", data: newerJSON, statusCode: 200)
      == .upToDate(current: "0.16.0"))
  #expect(
    UpdateCheck.evaluate(currentVersion: "0.17.0", data: newerJSON, statusCode: 200)
      == .upToDate(current: "0.17.0"))
  #expect(
    UpdateCheck.evaluate(currentVersion: "0.15.2", data: Data(), statusCode: 404)
      == .noReleases(current: "0.15.2"))

  let serverError = UpdateCheck.evaluate(currentVersion: "0.15.2", data: Data(), statusCode: 503)
  #expect(serverError == .failed("GitHub answered HTTP 503."))

  let badJSON = UpdateCheck.evaluate(
    currentVersion: "0.15.2", data: Data("{}".utf8), statusCode: 200)
  if case .failed = badJSON {} else {
    Issue.record("expected .failed for malformed JSON, got \(badJSON)")
  }
}
