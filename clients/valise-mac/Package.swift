// swift-tools-version:6.0
import PackageDescription

// The Valise Mac app (ADR-0027). ValiseCore holds what can be tested without a
// menu bar: the engine's status, the menu each state shows, running the
// engine. Valise is the SwiftUI app around it. Build the .app with
// `npm run mac:build`, which also packages the CLI as the engine.
let package = Package(
  name: "ValiseMac",
  platforms: [.macOS(.v14)],
  products: [
    .executable(name: "Valise", targets: ["Valise"])
  ],
  targets: [
    .target(name: "ValiseCore"),
    .executableTarget(name: "Valise", dependencies: ["ValiseCore"]),
    .testTarget(
      name: "ValiseCoreTests", dependencies: ["ValiseCore"],
      resources: [.copy("Fixtures")]),
  ]
)
