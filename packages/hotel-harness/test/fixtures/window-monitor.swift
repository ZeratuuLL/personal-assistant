// Test-only macOS observer: records process IDs, never page titles or contents.
import AppKit
import CoreGraphics
import Foundation

func sample() {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let chrome = Set(windows.compactMap { window -> Int? in
        guard (window[kCGWindowOwnerName as String] as? String)?.contains("Chrome") == true else { return nil }
        return window[kCGWindowOwnerPID as String] as? Int
    })
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
    let data = try! JSONSerialization.data(withJSONObject: ["onScreen": Array(chrome), "front": Int(front)])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
}

sample()
let timer = Timer.scheduledTimer(withTimeInterval: 0.025, repeats: true) { _ in sample() }
RunLoop.main.run()
