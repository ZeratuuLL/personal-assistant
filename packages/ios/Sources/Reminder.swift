// Reminders as the server lists them, and which alerts this iPhone should hold for them.
// Foundation only, so it also compiles into the macOS checks.
import Foundation

struct Reminder: Codable, Identifiable, Equatable {
    let id: String
    var text: String
    var notes: String?
    var due: Date
    var status: String

    var isDone: Bool { status == "completed" }
    var alert: ReminderAlert { ReminderAlert(id: id, text: text, due: due) }
}

struct ReminderList: Decodable, Equatable {
    let reminders: [Reminder]
}

struct ReminderAnswer: Decodable {
    let reminder: Reminder
}

/// The list as the screen shows it: what comes next, what is open but past its time, what is done.
struct ReminderSections: Equatable {
    let upcoming: [Reminder]
    let passed: [Reminder]
    let done: [Reminder]
    var isEmpty: Bool { upcoming.isEmpty && passed.isEmpty && done.isEmpty }

    init(_ reminders: [Reminder], now: Date) {
        let open = reminders.filter { !$0.isDone }.sorted { ($0.due, $0.id) < ($1.due, $1.id) }
        upcoming = open.filter { $0.due > now }
        passed = open.filter { $0.due <= now }.reversed()
        done = reminders.filter(\.isDone)  // the server lists the most recently done first
    }
}

/// A notification of this iPhone for one reminder.
struct ReminderAlert: Hashable {
    let id: String
    let text: String
    let due: Date
}

/// What to do so that iOS holds one alert for each open future reminder, and shows none in
/// Notification Center that is done, deleted or changed. iOS keeps only 64, so the soonest are set.
struct AlertChanges: Equatable {
    static let limit = 60
    let add: [ReminderAlert]  // one with the ID of an alert already set replaces it
    let remove: [String]
    let clear: [String]       // from Notification Center

    init(_ reminders: [Reminder], set: [ReminderAlert], shown: [ReminderAlert], now: Date) {
        let sections = ReminderSections(reminders, now: now)
        let wanted = sections.upcoming.prefix(Self.limit).map(\.alert)
        let passed = sections.passed.map(\.alert)
        add = wanted.filter { !set.contains($0) }
        remove = set.map(\.id).filter { id in !wanted.contains { $0.id == id } }
        clear = shown.filter { !passed.contains($0) }.map(\.id)
    }
}

/// An edit. Only what the person changed is sent.
struct ReminderChange {
    var text: String?
    var due: Date?
    var done: Bool?

    var body: [String: Any] {
        var body: [String: Any] = [:]
        if let text { body["text"] = text }
        if let due { body.merge(AgentAPI.moment(due)) { $1 } }
        if let done { body["status"] = done ? "completed" : "open" }
        return body
    }

    /// Whether the reminder already is what this asks for.
    func isMade(in reminder: Reminder) -> Bool {
        (text == nil || text == reminder.text) && (due == nil || due == reminder.due) && (done == nil || done == reminder.isDone)
    }
}

extension Date {
    /// A time as the server writes it, with or without fractions of a second.
    init?(server text: String) {
        let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        guard let date = (try? style.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text)) else { return nil }
        self = date
    }
}

extension AgentAPI {
    func reminders() async throws -> [Reminder] {
        try await call("v1/reminders", timeout: 15, as: ReminderList.self).reminders
    }

    /// Repeating this with the same body gives the same reminder, never a second one.
    func addReminder(_ body: [String: Any]) async throws -> Reminder {
        try await call("v1/reminders", body: body, timeout: 15, as: ReminderAnswer.self).reminder
    }

    func changeReminder(_ id: String, _ change: ReminderChange) async throws -> Reminder {
        try await call("v1/reminders/\(id)", body: change.body, timeout: 15, as: ReminderAnswer.self).reminder
    }

    func deleteReminder(_ id: String) async throws {
        struct Body: Decodable {}
        _ = try await call("v1/reminders/\(id)/delete", body: [:], timeout: 15, as: Body.self)
    }

    static func newReminder(text: String, due: Date) -> [String: Any] {
        ["request_id": UUID().uuidString, "text": text].merging(moment(due)) { $1 }
    }

    /// A time picked on this iPhone, with the zone it was picked in.
    static func moment(_ date: Date, in zone: TimeZone = .current) -> [String: Any] {
        let style = Date.ISO8601FormatStyle(timeZoneSeparator: .colon, timeZone: zone)
        return ["due": date.formatted(style), "timezone": zone.identifier]
    }
}
