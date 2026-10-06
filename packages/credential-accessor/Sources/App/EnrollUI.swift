import AppKit
import Foundation

private final class EnrollmentFormDelegate: NSObject, NSTextFieldDelegate {
    let validate: () -> Void

    init(validate: @escaping () -> Void) {
        self.validate = validate
    }

    func controlTextDidChange(_ notification: Notification) {
        validate()
    }
}

/// Native enrollment: a normal identifier field and an NSSecureTextField in an
/// NSAlert. The values go straight to the Keychain store; nothing is echoed,
/// logged, copied to the clipboard, or passed through arguments or environment.
enum EnrollmentDialog {
    static func prompt(source: String, profile: String) -> Credential? {
        let application = NSApplication.shared
        // Enrollment is an explicit, user-requested action. Run as a regular
        // foreground app while the secure form is open so macOS does not leave
        // an accessory-only modal stranded behind the caller's browser.
        application.setActivationPolicy(.regular)

        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = "Personal Assistant: enroll \(source) sign-in"
        alert.informativeText = "Profile '\(profile)'. Saved only in your login keychain for this accessor. "
            + "The assistant never receives these values."
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")

        let width: CGFloat = 340
        let hyatt = source == "hyatt"
        let identifier = NSTextField(frame: NSRect(x: 0, y: hyatt ? 68 : 34, width: width, height: 24))
        identifier.placeholderString = hyatt ? "World of Hyatt number or username" : "Email or membership number"
        identifier.usesSingleLineMode = true
        let lastName = NSTextField(frame: NSRect(x: 0, y: 34, width: width, height: 24))
        lastName.placeholderString = "Last name"
        lastName.usesSingleLineMode = true
        let password = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: width, height: 24))
        password.placeholderString = "Password"
        password.usesSingleLineMode = true
        let container = NSView(frame: NSRect(x: 0, y: 0, width: width, height: hyatt ? 92 : 58))
        container.addSubview(identifier)
        if hyatt { container.addSubview(lastName) }
        container.addSubview(password)
        identifier.nextKeyView = hyatt ? lastName : password
        if hyatt { lastName.nextKeyView = password }
        password.nextKeyView = identifier
        alert.accessoryView = container
        alert.window.initialFirstResponder = identifier
        alert.window.center()

        let save = alert.buttons[0]
        let updateSave = {
            save.isEnabled = Credential.enrollmentInput(source: source, identifier: identifier.stringValue,
                                                        lastName: lastName.stringValue, password: password.stringValue) != nil
        }
        let delegate = EnrollmentFormDelegate(validate: updateSave)
        identifier.delegate = delegate
        lastName.delegate = delegate
        password.delegate = delegate
        updateSave()

        // `runModal` starts AppKit's event loop for this command-line-launched
        // bundle. Queue activation into that loop; doing it synchronously
        // before `runModal` can leave the alert behind the current browser.
        DispatchQueue.main.async {
            alert.window.makeKeyAndOrderFront(nil)
            alert.window.orderFrontRegardless()
            NSRunningApplication.current.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
        }
        let response = withExtendedLifetime(delegate) { alert.runModal() }
        guard response == .alertFirstButtonReturn else { return nil }
        return Credential.enrollmentInput(source: source, identifier: identifier.stringValue,
                                          lastName: lastName.stringValue, password: password.stringValue)
    }
}
