// The phone's own position, sent with a message while the switch in Settings is on. It is found while
// a message is written, and Send takes the newest one without waiting. It is held in memory only:
// nothing but the switch itself is saved on the phone, and nothing is logged.
import CoreLocation
import SwiftUI

enum Sharing { case off, refused, on }

struct Position: Equatable {
    let latitude: Double
    let longitude: Double
    let accuracy: Double  // metres
    let at: Date

    static let usable: TimeInterval = 120  // an older one is never sent
}

/// What a message says about the device it was written on: its kind, and its position or why there is
/// none (packages/agent/origin.py).
func originFields(kind: String, _ sharing: Sharing, _ position: Position?, failed: Bool = false,
                  now: Date = .now, zone: TimeZone = .current) -> [String: Any] {
    let location: [String: Any]
    if sharing != .on {
        location = ["unavailable": sharing == .off ? "off" : "not_allowed"]
    } else if let position, now.timeIntervalSince(position.at) <= Position.usable {
        location = ["latitude": position.latitude, "longitude": position.longitude, "accuracy_m": position.accuracy,
                    "at": position.at.formatted(.iso8601), "time_zone": zone.identifier]
    } else {
        location = ["unavailable": failed ? "failed" : "not_ready"]
    }
    return ["device": ["kind": kind, "client": "app"], "location": location]
}

#if os(iOS)
@MainActor @Observable final class Locator: NSObject, CLLocationManagerDelegate {
    static let shared = Locator()

    private var wanted = UserDefaults.standard.bool(forKey: "shareLocation")
    private var status: CLAuthorizationStatus
    @ObservationIgnored private let manager = CLLocationManager()
    @ObservationIgnored private var position: Position?  // the newest one only
    @ObservationIgnored private var failed = false
    @ObservationIgnored private var idle: Task<Void, Never>?

    override private init() {
        status = manager.authorizationStatus
        super.init()
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
        manager.delegate = self
    }

    /// Without an answer from the person the switch is off: they were never asked, or their Allow Once
    /// ended. After a refusal it stays on and says why nothing is sent, and works once iOS allows it.
    var sharing: Sharing {
        guard wanted, status != .notDetermined else { return .off }
        return status == .authorizedWhenInUse || status == .authorizedAlways ? .on : .refused
    }

    /// The switch. Turning it on is the only thing that makes iOS ask.
    func share(_ on: Bool) {
        wanted = on
        UserDefaults.standard.set(on, forKey: "shareLocation")
        if on, status == .notDetermined { manager.requestWhenInUseAuthorization() }
        if !on { drop() }
    }

    /// Someone is writing: look for the position until they send, clear the text or pause for a minute.
    func writing(_ text: String) {
        guard !text.isEmpty, sharing == .on else { return stop() }
        manager.startUpdatingLocation()
        idle?.cancel()
        idle = Task {
            try? await Task.sleep(for: .seconds(60))
            if !Task.isCancelled { stop() }
        }
    }

    /// Stop looking. What was found is dropped once it is too old to send.
    func stop() {
        manager.stopUpdatingLocation()
        idle?.cancel()
        guard position != nil else { return }
        idle = Task {
            try? await Task.sleep(for: .seconds(Position.usable))
            if !Task.isCancelled { drop() }
        }
    }

    /// What goes with the message taken from the box now. It never waits, and the next message gets its own.
    func take() -> [String: Any] {
        defer { drop() }
        return originFields(kind: UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone",
                            sharing, position, failed: failed)
    }

    private func drop() {
        manager.stopUpdatingLocation()
        idle?.cancel()
        position = nil
        failed = false
    }

    // Core Location calls these on the main thread, where the manager was made.
    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated { status = self.manager.authorizationStatus }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last, last.horizontalAccuracy >= 0 else { return }  // negative: not valid
        let found = Position(latitude: last.coordinate.latitude, longitude: last.coordinate.longitude,
                             accuracy: last.horizontalAccuracy, at: last.timestamp)
        MainActor.assumeIsolated { position = found }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        MainActor.assumeIsolated { failed = true }
    }
}

/// The switch in Settings.
struct LocationSection: View {
    private let locator = Locator.shared

    var body: some View {
        Section {
            Toggle("Share my location", isOn: Binding(get: { locator.sharing != .off }, set: locator.share))
            if locator.sharing == .refused {
                Label("Not allowed. iOS does not let this app use your location, so none is sent.", systemImage: "location.slash.fill")
                    .foregroundStyle(.red)
                Button("Allow it in iOS Settings") {
                    UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!)
                }
            }
        } footer: {
            Text("While you write, this device finds its position and sends it with your message. The assistant sees it only when it looks it up, for example for the weather here. If you choose Allow Once, sharing turns off again after you leave the app.")
        }
    }
}

extension View {
    /// Look for the position while this text is being written, and only with the app in front.
    func locates(whileWriting text: String) -> some View { modifier(Locating(text: text)) }
}

private struct Locating: ViewModifier {
    let text: String
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .onChange(of: text) { Locator.shared.writing(text) }
            .onChange(of: phase) { if phase == .background { Locator.shared.stop() } }
    }
}
#endif
