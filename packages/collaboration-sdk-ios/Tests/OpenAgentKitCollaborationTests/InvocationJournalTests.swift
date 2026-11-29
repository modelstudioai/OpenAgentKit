import Foundation
import XCTest
@testable import OpenAgentKitCollaboration

final class InvocationJournalTests: XCTestCase {
    func testUnknownWritesAreNeverReexecutedAndCompletedReceiptsSurviveRestart() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let device = UUID()
        let invocation = UUID()
        let journal = FileInvocationJournal(root: root)
        let fresh = try await journal.claim(device: device, invocation: invocation, replay: false)
        XCTAssertEqual(fresh, .execute)

        let restarted = FileInvocationJournal(root: root)
        let unknown = try await restarted.claim(device: device, invocation: invocation, replay: true)
        XCTAssertEqual(unknown, .unknown)
        let duplicate = try await restarted.claim(device: device, invocation: invocation, replay: false)
        XCTAssertEqual(duplicate, .unknown)
        let missingReplay = try await restarted.claim(device: device, invocation: UUID(), replay: true)
        XCTAssertEqual(missingReplay, .unknown)

        let result: JSONObject = ["success": .bool(true), "output": .string("written")]
        try await journal.complete(device: device, invocation: invocation, result: result)
        let completed = try await restarted.claim(device: device, invocation: invocation, replay: true)
        XCTAssertEqual(completed, .completed(result))
    }
}
