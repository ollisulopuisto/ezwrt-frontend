import XCTest

/// Logs in to a router over plain http, the way a user does. Needs the mock
/// server (npm run mock-server) and its address in TEST_RUNNER_ROUTER, which
/// xcodebuild hands over as ROUTER. Start from a freshly installed app: it
/// remembers the last router, and would show that one's devices.
final class ConnectTests: XCTestCase {
    func testConnectsToAnHttpRouter() throws {
        let router = try XCTUnwrap(ProcessInfo.processInfo.environment["ROUTER"], "Set TEST_RUNNER_ROUTER")
        let app = XCUIApplication()
        app.launch()
        let page = app.webViews.firstMatch

        // While the page starts, a busy simulator can take over 30 seconds to say
        // what is on it. XCTest calls that a failure. Here it means "not yet".
        let slow = XCTExpectedFailure.Options()
        slow.isStrict = false
        slow.issueMatcher = { $0.compactDescription.contains("Timed out while evaluating UI query") }
        continueAfterFailure = true
        let started = (1...3).contains { _ in
            XCTExpectFailure("The page is still starting", options: slow) {
                page.secureTextFields.firstMatch.waitForExistence(timeout: 30)
            }
        }
        continueAfterFailure = false
        XCTAssertTrue(started, app.debugDescription)
        type(router, into: page.textFields.element(boundBy: 0))
        type("root", into: page.textFields.element(boundBy: 1))
        type("admin", into: page.secureTextFields.firstMatch)
        page.buttons["Update & Connect"].tap()

        // The name is part of a button, which VoiceOver reads as one element.
        let device = page.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS 'Dads-iPhone'")).firstMatch
        XCTAssertTrue(device.waitForExistence(timeout: 30), "No devices from \(router): \(app.debugDescription)")
    }

    private func type(_ text: String, into field: XCUIElement) {
        // Tap past the prefilled text, so that deleting removes all of it.
        // Check and try again: a busy simulator sometimes drops a tap, and
        // typing without focus fails the test, or a letter.
        let focused = NSPredicate(format: "hasKeyboardFocus == true")
        let shown = field.elementType == .secureTextField ? String(repeating: "•", count: text.count) : text
        let typed = NSPredicate(format: "value == %@", shown)
        for _ in 1...3 {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
            let focus = XCTNSPredicateExpectation(predicate: focused, object: field)
            guard XCTWaiter().wait(for: [focus], timeout: 5) == .completed else { continue }
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 20) + text)
            let result = XCTNSPredicateExpectation(predicate: typed, object: field)
            if XCTWaiter().wait(for: [result], timeout: 5) == .completed { return }
        }
        XCTFail("Could not type \(shown), the field shows \(String(describing: field.value))")
    }
}
