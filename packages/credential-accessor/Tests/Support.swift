import Foundation

/// Minimal assertion harness: no XCTest dependency, one binary, non-zero exit on failure.
enum TestRun {
    static var passes = 0
    static var failures = 0

    static func check(_ condition: Bool, _ message: String, file: String = #file, line: Int = #line) {
        if condition {
            passes += 1
        } else {
            failures += 1
            print("FAIL \(URL(fileURLWithPath: file).lastPathComponent):\(line): \(message)")
        }
    }

    static func expectFailure(_ expected: AccessorStatus, _ message: String, file: String = #file,
                              line: Int = #line, _ body: () throws -> Void) {
        do {
            try body()
            check(false, "\(message): expected \(expected.rawValue), no error thrown", file: file, line: line)
        } catch let failure as AccessorFailure {
            check(failure.status == expected, "\(message): expected \(expected.rawValue), got \(failure.status.rawValue)",
                  file: file, line: line)
        } catch {
            check(false, "\(message): unexpected error type", file: file, line: line)
        }
    }

    static func finish() -> Never {
        print("native tests: \(passes) passed, \(failures) failed")
        exit(failures == 0 ? 0 : 1)
    }
}
