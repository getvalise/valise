import Foundation

/// What one run of the engine printed and how it ended.
public struct EngineRun: Sendable {
  public var exitCode: Int32
  public var stdout: Data
  public var stderr: String

  /// The last line a person would read: the CLI prints its result last on
  /// stderr, with ANSI colours and progress redraws that a menu cannot show.
  public var lastLine: String? {
    let lines = stderr
      .replacingOccurrences(of: "\r", with: "\n")
      .split(separator: "\n")
      .map { stripANSI(String($0)).trimmingCharacters(in: .whitespaces) }
      .filter { !$0.isEmpty }
    return lines.last
  }
}

public func stripANSI(_ text: String) -> String {
  text.replacingOccurrences(of: "\u{1B}\\[[0-9;]*[A-Za-z]", with: "", options: .regularExpression)
}

/// The packaged `valise` CLI inside the app (ADR-0027). The app drives it only
/// through its commands, never by reading its files.
public struct Engine: Sendable {
  public var executable: URL
  public var environment: [String: String]

  public init(executable: URL, environment: [String: String] = ProcessInfo.processInfo.environment) {
    self.executable = executable
    self.environment = environment
  }

  /// `Contents/Resources/valise` in the running app, or `VALISE_ENGINE` when
  /// set, for running the app from `swift run` against a checkout's engine.
  public static func bundled(_ bundle: Bundle = .main) -> Engine? {
    let env = ProcessInfo.processInfo.environment
    if let path = env["VALISE_ENGINE"], !path.isEmpty {
      return Engine(executable: URL(fileURLWithPath: path))
    }
    guard let url = bundle.url(forResource: "valise", withExtension: nil) else { return nil }
    return Engine(executable: url)
  }

  public func run(_ arguments: [String]) async throws -> EngineRun {
    let process = Process()
    process.executableURL = executable
    process.arguments = arguments
    process.environment = environment
    process.standardInput = FileHandle.nullDevice
    let out = Pipe()
    let err = Pipe()
    process.standardOutput = out
    process.standardError = err
    // Read both pipes while it runs: a full pipe would stall a long import.
    async let stdout = Task.detached { out.fileHandleForReading.readDataToEndOfFile() }.value
    async let stderr = Task.detached { err.fileHandleForReading.readDataToEndOfFile() }.value
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
      process.terminationHandler = { _ in done.resume() }
      do { try process.run() } catch {
        process.terminationHandler = nil
        done.resume(throwing: error)
      }
    }
    return EngineRun(
      exitCode: process.terminationStatus,
      stdout: await stdout,
      stderr: String(decoding: await stderr, as: UTF8.self))
  }

  public func status() async -> Result<EngineStatus, EngineFailure> {
    do {
      let run = try await run(["status", "--json"])
      guard run.exitCode == 0 else {
        return .failure(EngineFailure(run.lastLine ?? "valise status exited \(run.exitCode)."))
      }
      return .success(try EngineStatus.decode(run.stdout))
    } catch let error as DecodingError {
      return .failure(EngineFailure("valise status printed something the app cannot read (\(error))."))
    } catch {
      return .failure(EngineFailure("\(executable.path) did not start: \(error.localizedDescription)."))
    }
  }
}
