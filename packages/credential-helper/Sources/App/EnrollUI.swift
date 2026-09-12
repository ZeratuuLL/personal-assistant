import AppKit
import Foundation

/// Native enrollment: a normal identifier field and an NSSecureTextField in an
/// NSAlert. The values go straight to the Keychain store; nothing is echoed,
/// logged, copied to the clipboard, or passed through arguments or environment.
enum EnrollmentDialog {
    static func prompt(source: String, profile: String) -> Credential? {
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        if #available(macOS 14.0, *) { application.activate() } else { application.activate(ignoringOtherApps: true) }

        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = "Personal Assistant: enroll \(source) sign-in"
        alert.informativeText = "Profile '\(profile)'. Saved only in your login keychain for this helper. "
            + "The assistant never receives these values."
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")

        let width: CGFloat = 340
        let identifier = NSTextField(frame: NSRect(x: 0, y: 34, width: width, height: 24))
        identifier.placeholderString = "Email or Mileage Plan number"
        identifier.usesSingleLineMode = true
        let password = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: width, height: 24))
        password.placeholderString = "Password"
        password.usesSingleLineMode = true
        let container = NSView(frame: NSRect(x: 0, y: 0, width: width, height: 58))
        container.addSubview(identifier)
        container.addSubview(password)
        identifier.nextKeyView = password
        password.nextKeyView = identifier
        alert.accessoryView = container
        alert.window.initialFirstResponder = identifier

        while true {
            let response = alert.runModal()
            guard response == .alertFirstButtonReturn else { return nil }
            let username = identifier.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            let credential = Credential(username: username, password: password.stringValue)
            if credential.isWithinLimits {
                return credential
            }
            alert.informativeText = "Both fields are required (identifier up to \(Credential.usernameLength.upperBound) "
                + "characters, password up to \(Credential.passwordLength.upperBound)). Enter the sign-in for profile '\(profile)', or Cancel."
        }
    }
}
