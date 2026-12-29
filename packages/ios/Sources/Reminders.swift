// The reminders on the server and this iPhone's alerts for them. The server keeps the list; the
// phone reads it and brings its own notifications in line, so an alert needs no connection.
import SwiftUI
import UserNotifications

@MainActor @Observable final class Reminders: NSObject, UNUserNotificationCenterDelegate {
    /// What this device remembers of the list, also after a restart without a connection.
    private struct Saved: Codable {
        var items: [Reminder] = []
        var set: [String: Date] = [:]   // each open reminder whose alert was set here, and for when
        var seen: [String: Date] = [:]  // the missed ones that were on screen
        var loaded = false
    }

    enum AlertState { case set, unset, alerted, missed }

    @ObservationIgnored weak var app: AppModel?
    private var saved: Saved
    private(set) var problem: String?    // why the last read failed
    private(set) var refused = false     // the person does not allow notifications
    private(set) var now = Date()        // of the last read, so that rows move on as time passes
    private(set) var changing: Set<String> = []
    private var deleting: Set<String> = []  // hidden while the server is asked to delete them
    var notice: String?  // why a change made in the list did not happen
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var again = false
    @ObservationIgnored private var confirmed: [(inout [Reminder]) -> Void] = []  // changes the server made, not in the list yet

    override init() {
        saved = UserDefaults.standard.data(forKey: "reminders").flatMap { try? JSONDecoder().decode(Saved.self, from: $0) } ?? Saved()
        super.init()
        // Set while the app starts, so that the tap that started it is delivered too.
        UNUserNotificationCenter.current().delegate = self
    }

    var loaded: Bool { saved.loaded }
    var sections: ReminderSections { ReminderSections(saved.items.filter { !deleting.contains($0.id) }, now: now) }

    func alertState(_ item: Reminder) -> AlertState {
        let set = saved.set[item.id] == item.due
        if item.due > now { return set ? .set : .unset }
        return set ? .alerted : .missed
    }

    // MARK: missed ones not looked at yet

    private var missed: [Reminder] { sections.passed.filter { alertState($0) == .missed } }
    var unseen: Int { missed.filter { saved.seen[$0.id] != $0.due }.count }

    func markSeen() {
        guard unseen > 0 else { return }
        saved.seen = Dictionary(uniqueKeysWithValues: missed.map { ($0.id, $0.due) })
        save()
    }

    private func save() { UserDefaults.standard.set(try? JSONEncoder().encode(saved), forKey: "reminders") }

    /// Another server has another list, so this one's alerts go too.
    func forget() {
        let ids = saved.items.map(\.id)
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ids)
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids)
        confirmed = []
        saved = Saved()
        problem = nil
        save()
    }

    // MARK: reading

    /// Keep the list and the alerts current while the app is in front.
    func watch() async {
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(5))
        }
    }

    /// Read the list and set the alerts. One read at a time: a call during a read gets another one
    /// after it, so what is shown at the end is never older than the call.
    func refresh() async {
        again = true
        if reading == nil {
            reading = Task {
                while again {
                    again = false
                    await read()
                }
                reading = nil
            }
        }
        await reading?.value
    }

    private func read() async {
        guard let api = app?.api else { return }
        if !confirmed.isEmpty {
            // The alerts follow at once, in case the connection is gone before the list is read.
            for change in confirmed { change(&saved.items) }
            confirmed = []
            now = Date()
            await setAlerts()
        }
        do {
            let items = try await api.reminders()
            guard api.server == app?.server else { return }
            if saved.items != items { saved.items = items }
            saved.loaded = true
            problem = nil
            now = Date()
            await setAlerts()
        } catch {
            guard api.server == app?.server else { return }
            let failure = error as? APIError
            problem = failure?.status == 404 && failure?.code == "not_found"
                ? "The agent server on the Mac is an older version without reminders. Update and restart it."
                : failure?.message
            now = Date()
        }
    }

    // MARK: alerts

    private func setAlerts() async {
        let center = UNUserNotificationCenter.current()
        let items = saved.items
        var set = await center.pendingNotificationRequests().compactMap(ReminderAlert.init)
        let shown = await center.deliveredNotifications().compactMap { ReminderAlert($0.request) }
        let changes = AlertChanges(items, set: set, shown: shown, now: .now)
        center.removePendingNotificationRequests(withIdentifiers: changes.remove)
        center.removeDeliveredNotifications(withIdentifiers: changes.clear)
        set.removeAll { changes.remove.contains($0.id) }

        var permission = await center.notificationSettings().authorizationStatus
        if permission == .notDetermined, !changes.add.isEmpty {
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
            permission = await center.notificationSettings().authorizationStatus
        }
        refused = permission == .denied
        if permission == .authorized {
            for alert in changes.add {
                guard saved.items == items else { return }  // another server was chosen meanwhile
                if (try? await center.add(alert.request)) != nil { set.append(alert) }
            }
        } else {
            set = []
        }

        guard saved.items == items else { return }
        var kept: [String: Date] = [:]
        for item in items where !item.isDone {
            // Once its time has passed, an alert is no longer listed as set.
            if set.contains(item.alert) || (item.due <= .now && saved.set[item.id] == item.due) { kept[item.id] = item.due }
        }
        saved.set = kept
        save()
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler show: @escaping (UNNotificationPresentationOptions) -> Void) {
        show([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler done: @escaping () -> Void) {
        MainActor.assumeIsolated { app?.tab = .reminders }
        done()
    }

    // MARK: changes

    /// Mark done or undo.
    func set(_ item: Reminder, done: Bool) async {
        notice = await change(item.id, ReminderChange(done: done))
    }

    /// Change a reminder. Returns why it did not happen.
    func change(_ id: String, _ change: ReminderChange) async -> String? {
        changing.insert(id)
        defer { changing.remove(id) }
        return await settle(id, made: { $0.map(change.isMade) ?? false }) { api in
            let changed = try await api.changeReminder(id, change)
            return { items in items = items.map { $0.id == id ? changed : $0 } }
        }
    }

    /// The row goes at once and comes back, with the reason, when the server refuses.
    func delete(_ id: String) async {
        deleting.insert(id)
        notice = await settle(id, made: { $0 == nil }) { api in
            try await api.deleteReminder(id)
            return { items in items.removeAll { $0.id == id } }
        }
        withAnimation { _ = deleting.remove(id) }
    }

    /// Send a change once, then read the list: it says what became of a change that got no answer.
    private func settle(_ id: String, made: (Reminder?) -> Bool,
                        _ send: (AgentAPI) async throws -> (inout [Reminder]) -> Void) async -> String? {
        guard let api = app?.api else { return nil }
        var failure: APIError?
        do { confirm(try await send(api), by: api) } catch { failure = error as? APIError }
        await refresh()
        guard let failure, problem != nil || !made(saved.items.first { $0.id == id }) else { return nil }
        if failure.refused || failure.neverSent { return failure.message }
        return problem == nil ? "The agent server did not confirm this change. The list shows what it has now."
            : "The agent server did not confirm this change, so it may or may not be saved. The list will show which once it reloads."
    }

    /// Add a reminder. Throws when the server did not confirm it; the same `body` may be sent again.
    func add(_ body: [String: Any]) async throws {
        guard let api = app?.api else { return }
        let added = try await api.addReminder(body)
        confirm({ items in items.removeAll { $0.id == added.id }; items.append(added) }, by: api)
        await refresh()
    }

    /// Hand a change the server answered to the next read, which starts with it.
    private func confirm(_ change: @escaping (inout [Reminder]) -> Void, by api: AgentAPI) {
        if api.server == app?.server { confirmed.append(change) }
    }
}

extension ReminderAlert {
    init?(_ request: UNNotificationRequest) {
        guard let due = request.content.userInfo["due"] as? Date else { return nil }
        self.init(id: request.identifier, text: request.content.body, due: due)
    }

    var request: UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.body = text
        content.sound = .default
        content.userInfo = ["due": due]
        // With a zone in it the time is a fixed moment; without one it would move with the phone's zone.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let time = calendar.dateComponents([.calendar, .timeZone, .year, .month, .day, .hour, .minute, .second], from: due)
        return UNNotificationRequest(identifier: id, content: content,
                                     trigger: UNCalendarNotificationTrigger(dateMatching: time, repeats: false))
    }
}
