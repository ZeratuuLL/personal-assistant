// The phone's own position, sent with a message unless the person turned that off. It is found while a
// message is written, and Send takes the newest one without waiting. It is held in memory only: nothing
// but the choice in Settings is saved on the phone, and nothing is logged.
import CoreLocation
import SwiftUI

enum Sharing {
    case off, unasked, refused, on

    /// The choice in Settings, nil when never made, and iOS's permission, nil while it has no answer.
    /// Only a choice of Off turns sharing off. Only `unasked` lets the app make iOS ask.
    init(choice: Bool?, allowed: Bool?) {
        if choice == false { self = .off } else {
            switch allowed {
            case nil: self = .unasked
            case false?: self = .refused
            case true?: self = .on
            }
        }
    }
}

/// iOS's question. It is put only while iOS has no answer, and once until it is answered or the app
/// comes back to the front, so an Allow Once that has ended is asked for again.
struct Question {
    private(set) var open = false

    /// Whether to put the question now.
    mutating func put(_ sharing: Sharing) -> Bool {
        guard sharing == .unasked, !open else { return false }
        open = true
        return true
    }

    mutating func answered(_ sharing: Sharing) { if sharing != .unasked { open = false } }
    mutating func returned() { open = false }
}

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
        location = ["unavailable": sharing == .off ? "off" : "not_allowed"]  // iOS may not have asked yet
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

    private var choice = UserDefaults.standard.object(forKey: "shareLocation") as? Bool
    private var status: CLAuthorizationStatus
    @ObservationIgnored private let manager = CLLocationManager()
    @ObservationIgnored private var position: Position?  // the newest one only
    @ObservationIgnored private var failed = false
    @ObservationIgnored private var idle: Task<Void, Never>?
    @ObservationIgnored private var boxInUse = false  // someone is in a message box
    @ObservationIgnored private var spoken = false    // one that nobody was in holds spoken text
    @ObservationIgnored fileprivate private(set) var question = Question()

    override private init() {
        status = manager.authorizationStatus
        super.init()
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
        manager.delegate = self
        // Followed here, because no message box may be on screen when the app leaves or returns.
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(returned), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    var sharing: Sharing {
        Sharing(choice: choice, allowed: status == .notDetermined ? nil
                : status == .authorizedWhenInUse || status == .authorizedAlways)
    }

    /// The switch in Settings.
    func share(_ on: Bool) {
        choice = on
        UserDefaults.standard.set(on, forKey: "shareLocation")
        if on { ask() } else { drop() }
    }

    /// Someone tapped into a message box, or left it.
    func box(inUse: Bool, text: String) {
        (boxInUse, spoken) = (inUse, false)
        if inUse { begin() } else if text.isEmpty { stop() }
    }

    /// The text in the box changed.
    func writing(_ text: String) {
        if text.isEmpty { stop() } else { begin() }
    }

    /// Spoken text was put into the box, which takes no tap in it.
    func spoke() { spoken = !boxInUse }

    @objc private func left() { stop() }

    @objc private func returned() {
        question.returned()
        if boxInUse || spoken { begin() }  // an Allow Once may have ended meanwhile
    }

    /// Look for the position until they send, clear the text or pause for a minute. While iOS has no
    /// answer, let it ask first.
    private func begin() {
        ask()
        guard sharing == .on else { return }
        manager.startUpdatingLocation()
        idle?.cancel()
        idle = Task {
            try? await Task.sleep(for: .seconds(60))
            if !Task.isCancelled { stop() }
        }
    }

    private func ask() {
        guard UIApplication.shared.applicationState == .active, question.put(sharing) else { return }
        manager.requestWhenInUseAuthorization()
    }

    /// Stop looking. What was found is dropped once it is too old to send.
    private func stop() {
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
        spoken = false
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
        MainActor.assumeIsolated {
            status = self.manager.authorizationStatus
            question.answered(sharing)
            if boxInUse || spoken { begin() }
        }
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
            if locator.sharing == .unasked {
                Text("iOS will ask the next time you tap a message box or speak a message.").foregroundStyle(.secondary)
            }
            if locator.sharing == .refused {
                Label("Not allowed. iOS does not let this app use your location, so none is sent.", systemImage: "location.slash.fill")
                    .foregroundStyle(.red)
                Button("Allow it in iOS Settings") {
                    UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!)
                }
            }
        } footer: {
            Text("On until you turn it off. While you write, this device finds its position and, when available, sends it to your Mac with your message. The assistant sees it only when it looks it up, for example for the weather here. iOS asks the first time you tap a message box or speak a message, and again after an Allow Once has ended.")
        }
    }
}

extension View {
    /// On a message box: find the position for the message being written in it, with this as its text.
    func findsLocation(for text: String) -> some View { modifier(FindsLocation(text: text)) }
}

private struct FindsLocation: ViewModifier {
    let text: String
    @FocusState private var inUse: Bool
    @State private var interrupted = false  // iOS's question took the keyboard away
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .focused($inUse)
            .onChange(of: inUse) {
                if !inUse, Locator.shared.question.open { interrupted = true }
                Locator.shared.box(inUse: inUse, text: text)
            }
            .onChange(of: text) { Locator.shared.writing(text) }
            .onChange(of: phase) {
                if phase == .active, interrupted { (interrupted, inUse) = (false, true) }
            }
            .onDisappear { Locator.shared.box(inUse: false, text: "") }
    }
}
#endif
