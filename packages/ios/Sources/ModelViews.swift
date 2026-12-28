import SwiftUI

struct NewChatChoice {
    var runtime = ""
    var choice = Choice()
    var seeded = false

    /// Start from the last model used with this backend, and keep a choice only while it is listed.
    mutating func reconcile(_ catalog: CatalogState?) {
        guard let catalog, catalog.listed != nil else { return }
        if !seeded {
            seeded = true
            let last = Preferences.load()
            if let model = catalog.model(last.models[runtime] ?? ""), model.selectable {
                choice = Choice(model: model.id, effort: model.effort(for: last.efforts[runtime] ?? ""))
            }
        }
        guard !choice.model.isEmpty else { return }
        if let model = catalog.model(choice.model), model.selectable {
            if model.efforts?.contains(choice.effort) != true { choice.apply(model) }
        } else {
            choice = Choice()
        }
    }
}

struct NewChatForm: View {
    @Environment(AppModel.self) private var app
    @Binding var setup: NewChatChoice

    var body: some View {
        Form {
            Section {
                if app.runtimes.isEmpty {
                    Label(app.listError ?? "Loading backends…", systemImage: "server.rack").foregroundStyle(.secondary)
                } else {
                    Picker("Backend", selection: $setup.runtime) {
                        ForEach(app.runtimes) { runtime in
                            Text(runtime.installed ? runtime.label : "\(runtime.label) (not installed)")
                                .tag(runtime.name).selectionDisabled(!runtime.installed)
                        }
                    }
                }
                if !setup.runtime.isEmpty {
                    ModelAndEffort(runtime: setup.runtime, choice: setup.choice) { setup.choice = $0 }
                }
            } footer: {
                if !app.runtimes.isEmpty, !app.runtimes.contains(where: \.installed) {
                    Text("No backend is installed on the Mac. Install and log in to Codex or Claude Code there.")
                } else {
                    Text("The backend stays fixed for the chat. You can change the model and effort later.")
                }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .task { if app.runtimes.isEmpty { await app.refresh() } }
        .onChange(of: app.runtimes, initial: true) {
            guard setup.runtime.isEmpty else { return }
            let installed = app.runtimes.filter(\.installed).map(\.name)
            let last = Preferences.load().runtime
            setup.runtime = installed.contains(last) ? last : installed.first ?? ""
        }
        .task(id: setup.runtime) { await app.loadCatalog(setup.runtime) }
        .onChange(of: setup.runtime, initial: true) {
            setup.choice = Choice()
            setup.seeded = false
            setup.reconcile(app.catalogs[setup.runtime])
        }
        .onChange(of: app.catalogs[setup.runtime]) { setup.reconcile(app.catalogs[setup.runtime]) }
    }
}

/// The model row, the effort row and whatever keeps them from being used.
struct ModelAndEffort: View {
    @Environment(AppModel.self) private var app
    let runtime: String
    let choice: Choice
    let change: (Choice) -> Void
    @State private var picking = false

    var body: some View {
        let catalog = app.catalogs[runtime] ?? CatalogState()
        let older = catalog.olderModel(choice.model)
        let model = catalog.model(choice.model) ?? older
        Button { picking = true } label: {
            LabeledContent("Model") {
                HStack {
                    Text(model?.title ?? (choice.model.isEmpty ? "Choose" : choice.model))
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                }
            }
        }
        .foregroundStyle(.primary)
        .disabled(catalog.listed?.isEmpty != false)
        .sheet(isPresented: $picking) {
            ModelPicker(models: catalog.listed ?? [], current: choice.model, leaving: catalog.oneWay(choice.model)) { picked in
                var next = choice
                next.apply(picked)
                change(next)
            }
        }
        if let model, let efforts = model.efforts, !efforts.isEmpty {
            Picker("Effort", selection: Binding(get: { choice.effort }, set: { change(Choice(model: choice.model, effort: $0)) })) {
                if !efforts.contains(choice.effort) { Text("\(choice.effort) (not supported)").tag(choice.effort) }
                ForEach(efforts, id: \.self) { Text($0).tag($0) }
            }
        } else if !choice.effort.isEmpty {
            LabeledContent("Effort", value: choice.effort)
        }
        if let note = choice.note { Text(note).font(.footnote).foregroundStyle(.secondary) }
        if let problem = catalog.problem(runtime) {
            HStack {
                if catalog.status == "loading" { ProgressView().controlSize(.small) }
                Text(problem).font(.footnote).foregroundStyle(catalog.status == "loading" ? AnyShapeStyle(.secondary) : AnyShapeStyle(.orange))
                Spacer()
                if catalog.status == "unavailable" {
                    Button("Retry") { Task { await app.loadCatalog(runtime, refresh: true) } }.font(.footnote).buttonStyle(.bordered)
                }
            }
        } else if let older {
            Text("\(older.title) is no longer offered. You can keep using it here\(older.selectable ? " and change its effort" : ""). If you switch to another model, you cannot switch back.")
                .font(.footnote).foregroundStyle(.secondary)
        } else if model == nil, !choice.model.isEmpty {
            Text("“\(choice.model)” is not in the current model list. You can keep sending with it. Its effort cannot be changed. If you switch to another model, you cannot switch back.")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }
}

private struct ModelPicker: View {
    let models: [CatalogModel]
    let current: String
    let leaving: String?  // why there is no way back to the current model, when there is none
    let pick: (CatalogModel) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var confirming: CatalogModel?

    var body: some View {
        NavigationStack {
            let shown = rankModels(models, query)
            List(shown) { model in
                Button {
                    if leaving == nil { choose(model) } else { confirming = model }
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(model.title).foregroundStyle(.primary)
                            if let detail = detail(model) { Text(detail).font(.footnote).foregroundStyle(.secondary) }
                        }
                        Spacer()
                        if model.id == current { Image(systemName: "checkmark").foregroundStyle(.tint) }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!model.selectable)
                .opacity(model.selectable ? 1 : 0.5)
            }
            .overlay { if shown.isEmpty { ContentUnavailableView.search(text: query) } }
            .alert("Switch to \(confirming?.title ?? "this model")?",
                   isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                   presenting: confirming) { model in
                Button("Switch", role: .destructive) { choose(model) }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("This cannot be undone. \(leaving ?? ""), so you will not be able to switch back.")
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search models")
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .navigationTitle("Model").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .tint(.accent)
    }

    private func choose(_ model: CatalogModel) {
        pick(model)
        dismiss()
    }

    private func detail(_ model: CatalogModel) -> String? {
        var parts: [String] = []
        if model.id != model.title { parts.append(model.id) }
        if let resolved = model.resolvedId, resolved != model.id, resolved != model.title { parts.append("→ \(resolved)") }
        if !model.selectable { parts.append("(effort options unknown, cannot be chosen)") }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }
}

/// Model and effort of an existing chat. A choice is saved at once, for the next turn.
struct ChatSettings: View {
    let chat: Chat
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Backend", value: Runtime.label(chat.runtime))
                    ModelAndEffort(runtime: chat.runtime, choice: Choice(model: chat.info.model, effort: chat.info.effort)) { choice in
                        Task { await chat.saveSettings(choice) }
                    }
                    .disabled(chat.isRunning || chat.savingSettings)
                } footer: {
                    if chat.savingSettings {
                        Text("Saving…")
                    } else if let note = chat.settingsNote {
                        Text(note).foregroundStyle(chat.settingsFailed ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
                    } else if chat.isRunning {
                        Text("Model and effort are locked while a reply is running.")
                    } else {
                        Text("Changes apply to your next message. Another backend needs a new chat.")
                    }
                }
            }
            .navigationTitle("Model and effort").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(.accent)
    }
}
