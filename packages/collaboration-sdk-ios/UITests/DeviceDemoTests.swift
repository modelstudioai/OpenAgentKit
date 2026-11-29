import XCTest

final class DeviceDemoTests: XCTestCase {
    @MainActor
    func testFileToolsReconnectAfterForegrounding() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let center = environment["OAK_IOS_TEST_CENTER"],
              let code = environment["OAK_IOS_TEST_PAIR_CODE"],
              let filename = environment["OAK_IOS_TEST_FILE"]
        else { throw XCTSkip("Set the iOS Demo fixture variables") }

        continueAfterFailure = false
        XCTAssertTrue(code.utf8.count == 48 && code.allSatisfy { $0.isHexDigit })
        let app = XCUIApplication()
        app.launch()
        let clear = app.buttons["清除配对"]
        if clear.waitForExistence(timeout: 2) { clear.tap() }

        let invitation = app.secureTextFields["pairing-code"]
        XCTAssertTrue(invitation.waitForExistence(timeout: 5))
        let endpoint = app.textFields["center-url"]
        if endpoint.value as? String != center {
            let clearEndpoint = app.buttons["清空中心地址"]
            if clearEndpoint.exists { clearEndpoint.tap() }
            endpoint.tap()
            endpoint.typeText(center)
            XCTAssertEqual(endpoint.value as? String, center)
        }
        invitation.tap()
        invitation.typeText(code)
        app.buttons["配对"].tap()
        XCTAssertTrue(clear.waitForExistence(timeout: 12))
        let enable = app.buttons["开启文件工具"]
        XCTAssertTrue(enable.isEnabled)
        app.buttons["使用示例目录"].tap()
        enable.tap()

        let online = app.staticTexts["文件工具在线"]
        XCTAssertTrue(online.waitForExistence(timeout: 15))
        let write = app.staticTexts["已写入 " + filename]
        XCTAssertTrue(write.waitForExistence(timeout: 100))
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "iOS Demo 已收到写入回执"
        screenshot.lifetime = .keepAlways
        add(screenshot)

        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
        // Give the PC fixture time to observe the closed connection before activating again.
        Thread.sleep(forTimeInterval: 20)
        app.activate()
        XCTAssertTrue(online.waitForExistence(timeout: 15))
        if environment["OAK_IOS_TEST_VERIFY_READBACK"] == "1" {
            XCTAssertTrue(app.staticTexts["已读取 " + filename].waitForExistence(timeout: 75))
        }
    }
}
