import SwiftUI

struct ReminderScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @State private var form: ReminderForm.Subject?

    private var reminders: Reminders { app.reminders }

    var body: some View {
        @Bindable var reminders = app.reminders
        let sections = reminders.sections
        NavigationStack {
            List {
                if let problem = reminders.problem, reminders.loaded {
                    Label("\(problem) This is the last list read.", systemImage: "wifi.exclamationmark").font(.footnote).foregroundStyle(.orange)
                }
                if reminders.refused {
                    Label {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Notifications are off for this app, so no reminder can alert on this iPhone.").foregroundStyle(.orange)
                            Button("Open Settings", action: openSettings).buttonStyle(.bordered)
                        }
                    } icon: {
                        Image(systemName: "bell.slash.fill").foregroundStyle(.orange)
                    }
                    .font(.footnote)
                }
                section("Upcoming", sections.upcoming)
                section("Time passed", sections.passed)
                section("Done", sections.done)
            }
            .listStyle(.plain)
            .overlay { if sections.isEmpty { empty } }
            .refreshable { await reminders.refresh() }
            .navigationTitle("Reminders")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New reminder", systemImage: "plus") { form = .new }
                }
            }
            .sheet(item: $form) { subject in
                NavigationStack { ReminderForm(subject: subject) }
            }
        }
        .alert("Reminder not changed", isPresented: Binding(get: { reminders.notice != nil }, set: { if !$0 { reminders.notice = nil } })) {
            Button("OK") {}
        } message: {
            Text(reminders.notice ?? "")
        }
        .onChange(of: app.tab == .reminders && phase == .active && reminders.unseen > 0, initial: true) { _, unseen in
            if unseen { reminders.markSeen() }
        }
    }

    @ViewBuilder private func section(_ title: String, _ items: [Reminder]) -> some View {
        if !items.isEmpty {
            Section(title) {
                ForEach(items) { item in
                    ReminderRow(item: item) { form = .existing(item) }
                        .swipeActions(allowsFullSwipe: false) {
                            Button("Delete", systemImage: "trash", role: .destructive) { Task { await reminders.delete(item.id) } }
                                .tint(.red)  // the app-wide tint would replace the red of its role
                        }
                }
            }
        }
    }

    @ViewBuilder private var empty: some View {
        if reminders.loaded {
            if reminders.problem == nil, !reminders.refused {
                ContentUnavailableView {
                    Label("No reminders yet", systemImage: "bell")
                } description: {
                    Text("Add one here, or ask in a chat: “Remind me at 5\u{a0}pm to water the plants.”")
                } actions: {
                    Button("New reminder") { form = .new }.buttonStyle(.borderedProminent)
                }
            }
        } else if let problem = reminders.problem {
            ContentUnavailableView {
                Label("Reminders not available", systemImage: "wifi.exclamationmark")
            } description: {
                Text(problem)
            } actions: {
                Button("Try again") { Task { await reminders.refresh() } }.buttonStyle(.borderedProminent)
            }
        } else {
            ProgressView()
        }
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
    }
}

private struct ReminderRow: View {
    let item: Reminder
    let edit: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Button { Task { await app.reminders.set(item, done: !item.isDone) } } label: {
                Image(systemName: item.isDone ? "checkmark.circle.fill" : "circle").font(.title3)
                    .foregroundStyle(item.isDone ? Color.accent : .secondary)
            }
            .disabled(app.reminders.changing.contains(item.id))
            .accessibilityLabel(item.isDone ? "Mark as not done" : "Mark as done")
            Button(action: edit) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.text).font(.body.weight(.medium)).foregroundStyle(item.isDone ? .secondary : .primary)
                    if let notes = item.notes, !notes.isEmpty {
                        Text(notes).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
                    }
                    HStack {
                        Text(Self.time.string(from: item.due))
                        Spacer(minLength: 8)
                        if !item.isDone { alert }
                    }
                    .font(.footnote).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .accessibilityHint("Edits this reminder")
        }
        .buttonStyle(.plain)
        .padding(.vertical, 4)
    }

    @ViewBuilder private var alert: some View {
        switch app.reminders.alertState(item) {
        case .set: state("Alert set", "bell.fill")
        case .unset: state("No alert set", "bell.slash")
        case .alerted: state("Alerted", "bell")
        case .missed: state("Missed", "exclamationmark.circle.fill").foregroundStyle(.orange)
        }
    }

    /// Not a Label, which in a list row takes the wide icon column and moves the row's separator.
    private func state(_ text: String, _ icon: String) -> some View {
        HStack(spacing: 4) {
            Image(systemName: icon)
            Text(text)
        }
    }

    /// "Today at 5:00 PM", in the phone's zone.
    private static let time: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        formatter.doesRelativeDateFormatting = true
        return formatter
    }()
}

/// The text and time of a new reminder or of one in the list.
struct ReminderForm: View {
    enum Subject: Identifiable {
        case new
        case existing(Reminder)

        var id: String { if case .existing(let item) = self { item.id } else { "" } }
    }

    let subject: Subject
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var due: Date
    @State private var unanswered: [String: Any]?  // a new reminder the server may have already; only this is sent again
    @State private var saving = false
    @State private var problem: String?
    @FocusState private var writing: Bool

    init(subject: Subject) {
        self.subject = subject
        if case .existing(let item) = subject {
            _text = State(initialValue: item.text)
            _due = State(initialValue: item.due)
        } else {
            _text = State(initialValue: "")
            _due = State(initialValue: Calendar.current.nextDate(after: .now, matching: DateComponents(minute: 0), matchingPolicy: .nextTime) ?? .now)
        }
    }

    var body: some View {
        Form {
            Section {
                TextField("Reminder", text: $text, axis: .vertical).lineLimit(1...5).focused($writing)
                DatePicker("Time", selection: $due)
            } footer: {
                if timeChanged, due <= .now { Text("Choose a time in the future.") }
            }
            .disabled(saving || unanswered != nil)
            if let problem {
                Label(problem, systemImage: "xmark.octagon.fill").foregroundStyle(.red)
            }
        }
        .navigationTitle(original == nil ? "New reminder" : "Edit reminder")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
            ToolbarItem(placement: .confirmationAction) {
                if saving { ProgressView() } else {
                    Button(unanswered != nil ? "Try again" : "Save") { Task { await save() } }.disabled(!canSave)
                }
            }
        }
        .interactiveDismissDisabled(saving)
        .onAppear { writing = original == nil }
    }

    private var original: Reminder? { if case .existing(let item) = subject { item } else { nil } }
    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var timeChanged: Bool { due != original?.due }
    private var canSave: Bool { !trimmed.isEmpty && (unanswered != nil || !timeChanged || due > .now) }

    private func save() async {
        saving = true
        defer { saving = false }
        problem = nil
        if let original {
            let change = ReminderChange(text: trimmed == original.text ? nil : trimmed, due: timeChanged ? due : nil)
            if !change.body.isEmpty { problem = await app.reminders.change(original.id, change) }
        } else {
            let body = unanswered ?? AgentAPI.newReminder(text: trimmed, due: due)
            do {
                try await app.reminders.add(body)
            } catch let error as APIError {
                if error.refused { unanswered = nil } else if !error.neverSent { unanswered = body }
                problem = unanswered != nil ? "The agent server did not confirm this reminder. Try again: it is saved only once." : error.message
            } catch {}
        }
        if problem == nil { dismiss() }
    }
}
