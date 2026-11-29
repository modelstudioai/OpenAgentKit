// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "OpenAgentKitCollaboration",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "OpenAgentKitCollaboration", targets: ["OpenAgentKitCollaboration"])],
    targets: [
        .target(name: "OpenAgentKitCollaboration"),
        .testTarget(name: "OpenAgentKitCollaborationTests", dependencies: ["OpenAgentKitCollaboration"])
    ]
)
