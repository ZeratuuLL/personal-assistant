import SwiftUI

struct ChatList: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @State private var showSettings = false

    var body: some View {
        @Bindable var app = app
        NavigationStack(path: $app.path) {
            List {
                if let error = app.listError, app.listLoaded {
                    Label(error, systemImage: "wifi.exclamationmark").font(.footnote).foregroundStyle(.orange)
                }
                ForEach(app.conversations) { item in
                    NavigationLink(value: Route.chat(item.id)) {
                        ChatRow(item: item, running: app.isRunning(item))
                    }
                    .swipeActions(allowsFullSwipe: false) {
                        Button("Delete", systemImage: "trash", role: .destructive) { app.delete(item.id) }
                            .tint(.red)  // the app-wide tint would replace the red of its role
                    }
                }
            }
            .listStyle(.plain)
            .overlay { if app.conversations.isEmpty { empty } }
            .refreshable { await app.refresh(backends: true) }
            .navigationTitle("Chats")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Settings", systemImage: "gearshape") { showSettings = true }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New chat", systemImage: "square.and.pencil") { app.path = [.new] }
                }
            }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .new: ChatScreen(chat: nil).toolbar(.hidden, for: .tabBar)
                case .chat(let id): ChatScreen(chat: app.chat(id)).toolbar(.hidden, for: .tabBar)
                }
            }
            .sheet(isPresented: $showSettings) {
                NavigationStack { ServerForm(first: false) }
            }
        }
        .alert(app.listNotice?.title ?? "", isPresented: Binding(get: { app.listNotice != nil }, set: { if !$0 { app.listNotice = nil } })) {
            Button("OK") {}
        } message: {
            Text(app.listNotice?.text ?? "")
        }
        .task(id: Watching(server: app.server, active: phase == .active, listShown: app.path.isEmpty)) {
            guard phase == .active else { return }
            await app.watchList()
        }
    }

    private struct Watching: Equatable {
        let server: URL?
        let active: Bool
        let listShown: Bool
    }

    @ViewBuilder private var empty: some View {
        if app.listLoaded {
            ContentUnavailableView {
                Label("No chats yet", systemImage: "bubble.left.and.bubble.right")
            } actions: {
                Button("New chat") { app.path = [.new] }.buttonStyle(.borderedProminent)
            }
        } else if let error = app.listError {
            ContentUnavailableView {
                Label("Not connected", systemImage: "wifi.exclamationmark")
            } description: {
                Text(error)
            } actions: {
                Button("Try again") { Task { await app.refresh(backends: true) } }.buttonStyle(.borderedProminent)
                Button("Server address") { showSettings = true }
            }
        } else {
            ProgressView()
        }
    }
}

private struct ChatRow: View {
    @Environment(AppModel.self) private var app
    let item: Conversation
    let running: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(item.name ?? "No messages yet")
                    .font(.body.weight(.medium)).lineLimit(2)
                Spacer(minLength: 8)
                if running {
                    HStack(spacing: 4) {
                        ProgressView().controlSize(.mini)
                        Text("Running").font(.footnote).foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            HStack {
                Text("\(Runtime.label(item.runtime)) · \(app.name(item.model, item.modelName, runtime: item.runtime)) · \(item.effort)").lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                if let date = item.date { Text(Self.time(date)).layoutPriority(1) }
            }
            .font(.footnote).foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
    }

    static func time(_ date: Date) -> String {
        if Calendar.current.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
        let thisYear = Calendar.current.isDate(date, equalTo: .now, toGranularity: .year)
        return date.formatted(thisYear ? .dateTime.month(.abbreviated).day() : .dateTime.year().month(.abbreviated).day())
    }
}

/// The server address, with a check that says what worked or what did not.
struct ServerForm: View {
    let first: Bool
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var typed = ""
    @State private var checking = false
    @State private var found: (url: URL, runtimes: [Runtime])?
    @State private var problem: String?

    var body: some View {
        Form {
            Section {
                TextField("Address", text: $typed, prompt: Text(verbatim: "https://my-mac.example.ts.net"))
                    .keyboardType(.URL).textContentType(.URL)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.go).onSubmit(check)
            } header: {
                Text("Server address")
            } footer: {
                Text("The https address that Tailscale Serve shows on your Mac, with its port if it has one. Tailscale must be connected on this device.")
            }
            Section {
                Button(action: check) {
                    HStack {
                        Text(first ? "Connect" : "Check connection")
                        if checking { Spacer(); ProgressView() }
                    }
                }
                .disabled(checking || typed.trimmingCharacters(in: .whitespaces).isEmpty)
                if let found { result(found.runtimes) }
                if let problem {
                    Label(problem, systemImage: "xmark.octagon.fill").foregroundStyle(.red)
                    if let url = AgentAPI.address(typed), url != app.server {
                        Button("Save this address anyway") { save(url, []) }
                    }
                }
            }
            if !first {
                LocationSection()
                Section {
                    LabeledContent("App version", value: "\(Self.bundle("CFBundleShortVersionString")) (\(Self.bundle("CFBundleVersion")))")
                }
            }
        }
        .navigationTitle(first ? "Personal Assistant" : "Settings")
        .toolbar {
            if !first {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .onAppear { if typed.isEmpty { typed = app.server?.absoluteString ?? "" } }
        .onChange(of: typed) { found = nil; problem = nil }
    }

    @ViewBuilder private func result(_ runtimes: [Runtime]) -> some View {
        let installed = runtimes.filter(\.installed).map(\.label)
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text("Connected to the agent server.")
                Text(installed.isEmpty ? "No backend is installed on the Mac, so a new chat cannot start."
                     : "Available: \(installed.formatted()).").font(.footnote).foregroundStyle(.secondary)
            }
        } icon: {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        }
    }

    private func check() {
        found = nil
        problem = nil
        guard let url = AgentAPI.address(typed) else {
            problem = "This is not a web address. It should look like https://my-mac.example.ts.net."
            return
        }
        checking = true
        Task {
            defer { checking = false }
            do {
                let runtimes = try await AgentAPI(server: url).runtimes()
                guard AgentAPI.address(typed) == url else { return }
                found = (url, runtimes)
                save(url, runtimes)
            } catch {
                problem = (error as? APIError)?.message ?? error.localizedDescription
            }
        }
    }

    private static func bundle(_ key: String) -> String { Bundle.main.infoDictionary?[key] as? String ?? "" }

    private func save(_ url: URL, _ runtimes: [Runtime]) {
        app.use(url, runtimes: runtimes)
    }
}
