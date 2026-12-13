import Foundation

/// A parsed semantic version (`major.minor.patch`, optional `-prerelease`).
public struct SemVer: Comparable, Equatable, Sendable {
  public let major: Int
  public let minor: Int
  public let patch: Int
  public let prerelease: String?

  public var normalized: String {
    let base = "\(major).\(minor).\(patch)"
    return prerelease.map { "\(base)-\($0)" } ?? base
  }

  public init?(_ raw: String) {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let stripped = trimmed.hasPrefix("v") || trimmed.hasPrefix("V")
      ? String(trimmed.dropFirst())
      : trimmed
    let parts = stripped.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
    let core = parts[0].split(separator: ".", omittingEmptySubsequences: false)
    guard core.count == 3,
      let major = Int(core[0]), major >= 0,
      let minor = Int(core[1]), minor >= 0,
      let patch = Int(core[2]), patch >= 0
    else { return nil }
    self.major = major
    self.minor = minor
    self.patch = patch
    self.prerelease = parts.count == 2 && !parts[1].isEmpty ? String(parts[1]) : nil
  }

  public static func < (lhs: SemVer, rhs: SemVer) -> Bool {
    if lhs.major != rhs.major { return lhs.major < rhs.major }
    if lhs.minor != rhs.minor { return lhs.minor < rhs.minor }
    if lhs.patch != rhs.patch { return lhs.patch < rhs.patch }
    switch (lhs.prerelease, rhs.prerelease) {
    case (nil, nil): return false
    case (.some, nil): return true
    case (nil, .some): return false
    case (.some(let a), .some(let b)): return a.localizedStandardCompare(b) == .orderedAscending
    }
  }
}

/// The subset of GitHub's `/releases/latest` JSON that an update check reads.
public struct GitHubRelease: Decodable, Equatable, Sendable {
  public let tagName: String
  public let htmlUrl: URL
}

/// The result of checking GitHub Releases against this app's version.
public enum UpdateState: Equatable, Sendable {
  case upToDate(current: String)
  case available(latest: String, url: URL)
  case noReleases(current: String)
  case failed(String)

  public var summary: String {
    switch self {
    case .upToDate(let current):
      return "Valise v\(current) is up to date."
    case .available(let latest, _):
      return "Valise v\(latest) is available."
    case .noReleases(let current):
      return "Valise v\(current) is installed; no releases are published yet."
    case .failed(let message):
      return message
    }
  }
}

/// On-demand check against GitHub Releases (no background polling, keeping
/// menu open local-only per ADR-0027). Replaced by Sparkle once Developer ID
/// signing lands (`todo:tdo_6c8fedc2-1311-48f4-9010-afb17bc2b9d7`).
public enum UpdateCheck {
  public static let latestReleaseURL = URL(
    string: "https://api.github.com/repos/getvalise/valise/releases/latest")!

  public static func evaluate(currentVersion: String, data: Data, statusCode: Int) -> UpdateState {
    if statusCode == 404 {
      return .noReleases(current: currentVersion)
    }
    guard (200..<300).contains(statusCode) else {
      return .failed("GitHub answered HTTP \(statusCode).")
    }
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    guard let release = try? decoder.decode(GitHubRelease.self, from: data) else {
      return .failed("Could not read the release response from GitHub.")
    }
    guard let current = SemVer(currentVersion), let latest = SemVer(release.tagName) else {
      return .failed(
        "Could not compare version \(currentVersion) with release \(release.tagName).")
    }
    if latest > current {
      return .available(latest: latest.normalized, url: release.htmlUrl)
    }
    return .upToDate(current: current.normalized)
  }

  public static func fetch(
    currentVersion: String,
    url: URL = latestReleaseURL,
    session: URLSession = .shared
  ) async -> UpdateState {
    var request = URLRequest(url: url, timeoutInterval: 10)
    request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
    request.setValue("Valise/\(currentVersion)", forHTTPHeaderField: "User-Agent")
    do {
      let (data, response) = try await session.data(for: request)
      let code = (response as? HTTPURLResponse)?.statusCode ?? 0
      return evaluate(currentVersion: currentVersion, data: data, statusCode: code)
    } catch {
      return .failed("Could not reach GitHub: \(error.localizedDescription)")
    }
  }
}
