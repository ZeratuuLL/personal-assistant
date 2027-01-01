// App state: the server, its chats and model lists, and the turns this device shows live.
// A turn runs on the server whether or not this app listens. A message is sent at most once:
// nothing here retries a turn, and joining one again only reads.
import SwiftUI

enum Route: Hashable {
    case new
    case chat(String)
}

struct CatalogState: Equatable {
    var status = "loading"  // or the server's: ok, unavailable, unsupported
    var reason: String?
    var models: [CatalogModel] = []
    var older: [CatalogModel] = []  // no longer offered; never a choice, only a chat's saved model

    var listed: [CatalogModel]? { status == "ok" ? models : nil }
    func model(_ id: String) -> CatalogModel? { listed?.first { $0.id == id } }
    func olderModel(_ id: String) -> CatalogModel? { model(id) == nil ? older.first { $0.id == id } : nil }

    /// Why switching away from a chat's saved model is final: the server accepts only an offered
    /// model as a new choice. Nil for an offered model, and while the list is not known.
    func oneWay(_ id: String, name: String?) -> String? {
        guard listed != nil, !id.isEmpty, model(id) == nil else { return nil }
        return "This chat uses \(self.name(id, name)), which is \(olderModel(id) == nil ? "not in the current model list" : "no longer offered")"
    }

    /// What a person is shown instead of a model's ID: the name the server sent beside it, which needs
    /// no model list. An older server sends none; then the plain name, the list's label or the ID.
    func name(_ id: String, _ sent: String?) -> String { sent ?? plainName(id) ?? (model(id) ?? olderModel(id))?.title ?? id }

    /// Why models cannot be chosen now; nil when the list is usable.
    func problem(_ runtime: String) -> String? {
        let name = Runtime.label(runtime)
        switch status {
        case "ok": return models.isEmpty ? "\(name) listed no models." : nil
        case "loading": return "Loading the models for \(name)…"
        case "unsupported": return "\(name) does not provide a model list."
        default: break
        }
        switch reason {
        case "runtime_not_installed": return "\(name) is not installed on the Mac."
        case "runtime_not_logged_in": return "\(name) is not logged in. Log in with its own command-line tool on the Mac, then retry."
        case "catalog_timeout": return "The model list for \(name) took too long to load."
        case "network": return "The agent server could not be reached."
        default: return "The model list for \(name) could not be loaded."
        }
    }
}

/// The last choices made for a new chat, kept on the device.
struct Preferences: Codable {
    var runtime = ""
    var models: [String: String] = [:]
    var efforts: [String: String] = [:]

    static func load() -> Preferences {
        UserDefaults.standard.data(forKey: "newChat").flatMap { try? JSONDecoder().decode(Self.self, from: $0) } ?? Self()
    }

    func save() { UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: "newChat") }
}

/// A model and effort being chosen.
struct Choice: Equatable {
    var model = ""
    var name: String?  // the model's, as the server gave it
    var effort = ""
    var note: String?

    /// Move onto a model, saying so when the effort had to change.
    mutating func apply(_ next: CatalogModel) {
        let fitted = next.effort(for: effort)
        note = !effort.isEmpty && fitted != effort
            ? "Effort changed from \(effort) to \(fitted): \(next.title) does not support \(effort)." : nil
        model = next.id
        name = next.title
        effort = fitted
    }
}

struct ListNotice: Equatable {
    let title: String
    let text: String
}

@MainActor @Observable final class AppModel {
    private(set) var server: URL?
    private(set) var runtimes: [Runtime] = []
    private var all: [Conversation] = []       // as the server last listed them, newest first
    private var deleting: Set<String> = []     // hidden while the server is asked to delete them
    var conversations: [Conversation] { all.filter { !deleting.contains($0.id) } }
    private(set) var catalogs: [String: CatalogState] = [:]
    private(set) var follows = false  // the server's turns outlive their streams and can be joined
    private(set) var titles = false  // the server titles chats and wants to know when one is left
    private(set) var pictureLimits: PictureLimits?  // nil while the server is not known to take pictures
    private(set) var listLoaded = false
    private(set) var listError: String?
    var listNotice: ListNotice?  // why a delete did not happen, or where a new chat went
    var path: [Route] = [] {
        didSet {
            for route in oldValue where !path.contains(route) { left(route) }
            if !path.contains(.new) { newChat = nil }
        }
    }
    @ObservationIgnored var newChat: NewChat?  // the one sent from the new chat's screen
    var tab = AppTab.chats
    let reminders = Reminders()
    @ObservationIgnored private var loadingCatalogs: [String: UUID] = [:]  // the current read of each runtime
    @ObservationIgnored private var listEpoch = 0  // bumps when this app adds or removes a chat
    private var chats: [String: Chat] = [:]
    let voice = Voice(microphone: Recorder())

    init() {
        server = UserDefaults.standard.string(forKey: "server").flatMap(URL.init)
        reminders.app = self
    }

    var api: AgentAPI? { server.map(AgentAPI.init) }

    func use(_ address: URL, runtimes found: [Runtime] = []) {
        UserDefaults.standard.set(address.absoluteString, forKey: "server")
        guard address != server else { return }
        server = address
        runtimes = found
        all = []
        deleting = []
        catalogs = [:]
        loadingCatalogs = [:]
        chats = [:]
        follows = false
        titles = false
        pictureLimits = nil
        listLoaded = false
        listError = nil
        path = []
        reminders.forget()
    }

    /// Read the chat list. The backends rarely change, so they are read only when asked for or not known yet.
    func refresh(backends: Bool = false) async {
        guard let api else { return }
        let epoch = listEpoch
        let wanted = backends || runtimes.isEmpty
        do {
            async let runtimes: [Runtime]? = wanted ? api.runtimes() : nil
            let list = try await api.conversations()
            let found = try await runtimes
            guard api.server == server else { return }
            // A list read from before a chat was added or removed here would undo that on screen.
            guard epoch == listEpoch else { return await refresh(backends: backends) }
            // The list is read every few seconds, so only a change redraws it.
            if let found, self.runtimes != found { self.runtimes = found }
            let sorted = list.conversations.sorted { ($0.createdAt, $0.id) > ($1.createdAt, $1.id) }
            if all != sorted { all = sorted }
            if follows != (list.follow == true) {
                follows = list.follow == true
                streamsChanged()
            }
            if titles != (list.titles == true) { titles = list.titles == true }
            if pictureLimits != list.pictureLimits { pictureLimits = list.pictureLimits }
            for item in all { chats[item.id]?.update(item) }
            for (id, chat) in chats where chat.live == nil && !all.contains(where: { $0.id == id }) {
                chats[id] = nil  // deleted elsewhere
            }
            listLoaded = true
            listError = nil
        } catch let error as APIError {
            if api.server == server, !Task.isCancelled { listError = error.message }
        } catch {}
    }

    /// Keep the list current while the app is in front: replies start and finish on other devices
    /// too, and an open chat learns from it that one began there.
    /// An older server does not say which chats are running, so there one answer is enough.
    func watchList() async {
        await refresh(backends: true)
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(5))
            if follows || !listLoaded, !Task.isCancelled { await refresh() }
        }
    }

    func chat(_ id: String) -> Chat? {
        if let chat = chats[id] { return chat }
        guard let api, let item = conversations.first(where: { $0.id == id }) else { return nil }
        let chat = Chat(item, api: api, app: self)
        // Not published: looking a chat up while drawing must not redraw.
        _chats[id] = chat
        return chat
    }

    /// The person went from that screen back to the list, to another chat or out of the app. What only covers
    /// a chat, such as a sheet or the Reminders tab, is no leaving.
    private func left(_ route: Route) {
        switch route {
        case .chat(let id): chats[id]?.leave()
        case .new: newChat?.leave()
        }
    }

    func enteredBackground() { path.forEach(left) }

    /// Delete a chat: the server moves its files to a trash folder on the Mac. The row goes at
    /// once and comes back, with the reason, when the server refuses or does not confirm.
    @discardableResult func delete(_ id: String) -> Task<Void, Never>? {
        guard let api, deleting.insert(id).inserted else { return nil }
        return Task {
            var failure: APIError?
            do { try await api.delete(id) } catch { failure = error as? APIError }
            var gone = failure == nil
            var listed: Bool?  // what the server lists now, when its answer left that open
            if let failure, failure.status == 404 || !(failure.refused || failure.neverSent) {
                listed = try? await api.conversations().conversations.contains { $0.id == id }
                gone = listed == false
            }
            guard api.server == server else { return }
            if gone {
                forget(id)
                path.removeAll { $0 == .chat(id) }
                deleting.remove(id)
                return
            }
            withAnimation { _ = deleting.remove(id) }
            if failure?.code == "turn_in_progress" {
                listNotice = ListNotice(title: "Chat not deleted", text: "This chat is still replying. Stop the reply or wait for it, then delete the chat.")
            } else if failure?.status == 404, listed == true {
                listNotice = ListNotice(title: "Chat not deleted", text: "The agent server on the Mac is an older version that cannot delete chats. Update and restart it.")
            } else if failure?.neverSent == true || (failure?.refused == true && failure?.status != 404) {
                listNotice = ListNotice(title: "Chat not deleted", text: failure?.message ?? "")
            } else if listed == true {
                // The request may still be waiting on the server.
                listNotice = ListNotice(title: "Delete not confirmed", text: "The agent server did not confirm this. The chat is still listed for now, but it may be deleted a moment later. Pull down on the list to check.")
            } else {
                listNotice = ListNotice(title: "Delete not confirmed", text: "The agent server did not confirm this, so the chat may or may not be deleted. The list will show which once it reloads.")
            }
        }
    }

    /// Drop a chat that no longer exists. A chat on screen says so itself.
    func forget(_ id: String) {
        listEpoch += 1
        all.removeAll { $0.id == id }
        chats[id] = nil
    }

    /// What a person is shown instead of a model's ID.
    func name(_ model: String, _ sent: String?, runtime: String) -> String { (catalogs[runtime] ?? CatalogState()).name(model, sent) }

    /// The server's word, or this device's own stream where the list is older or does not say.
    func isRunning(_ item: Conversation) -> Bool { item.running == true || chats[item.id]?.live?.ended == false }

    func create(runtime: String, choice: Choice, draft: Draft) async throws -> Chat {
        guard let api else { throw APIError(status: 0, code: "address", message: "Set the server address first.", neverSent: true) }
        do {
            let item = try await api.create(runtime: runtime, model: choice.model, effort: choice.effort)
            var preferences = Preferences.load()
            preferences.runtime = runtime
            preferences.models[runtime] = choice.model
            preferences.efforts[runtime] = choice.effort
            preferences.save()
            let chat = Chat(item, api: api, app: self, draft: draft)
            chat.opening = true
            // The message still goes to the server it was written for.
            guard api.server == server else {
                listNotice = ListNotice(title: "New chat is on the other server", text: "You changed the server while the chat was being created. Switch back to see it." + (draft.isBlank ? "" : " This was not sent: \(draft.text)"))
                return chat
            }
            listEpoch += 1
            chats[item.id] = chat
            all.insert(item, at: 0)
            return chat
        } catch let error as APIError {
            if error.staleCatalog { Task { await loadCatalog(runtime) } }
            throw error
        }
    }

    /// Read one runtime's model list. A list already shown stays usable while it is read again.
    /// Every screen shares the read, so it goes on when the screen that asked cancels its task: a new
    /// chat's first task does that as soon as its backend is set, and the next one finds this read running.
    func loadCatalog(_ runtime: String, refresh: Bool = false) async {
        guard let api, !runtime.isEmpty, loadingCatalogs[runtime] == nil else { return }
        let read = UUID()
        loadingCatalogs[runtime] = read
        await Task { await readCatalog(runtime, refresh, api, read) }.value
    }

    private func readCatalog(_ runtime: String, _ refresh: Bool, _ api: AgentAPI, _ read: UUID) async {
        if refresh || catalogs[runtime]?.status != "ok" { catalogs[runtime] = CatalogState() }
        var state: CatalogState
        do {
            let catalog = try await api.catalog(runtime, refresh: refresh)
            state = CatalogState(status: catalog.status, reason: catalog.reason, models: catalog.models, older: catalog.older ?? [])
        } catch {
            state = CatalogState(status: "unavailable", reason: (error as? APIError)?.code)
        }
        guard loadingCatalogs[runtime] == read else { return }  // the server was changed meanwhile
        loadingCatalogs[runtime] = nil
        if catalogs[runtime] != state { catalogs[runtime] = state }
    }

    /// On an older server a closed stream stops the turn, and a locked phone suspends the app. So
    /// there, and only there, the screen stays on while a reply streams. It always does while
    /// a recording is made or turned into text.
    func streamsChanged() {
        UIApplication.shared.isIdleTimerDisabled = voice.isBusy || !follows && chats.values.contains { $0.live?.ended == false }
    }
}

struct Exchange: Identifiable {
    let turn: Int?
    let user: String
    var pictures: [PictureSource] = []
    var status = "running"
    var reason: String?
    var reply: String?
    var calls: [ToolCall] = []
    var thinking: [Thinking] = []
    var live: LiveTurn?
    var model: String?
    var modelName: String?
    var effort: String?
    var showsSettings = false
    var id: Int { turn ?? -1 }
    var thoughts: [Thinking] { live?.thinking ?? thinking }
}

@MainActor @Observable final class Chat: Identifiable {
    let id: String
    let runtime: String
    let api: AgentAPI
    private(set) var info: Conversation
    private(set) var saved: Transcript?
    private(set) var live: LiveTurn?
    private(set) var savingSettings = false
    private(set) var settingsNote: String?
    private(set) var settingsFailed = false
    private(set) var stopping = false
    private(set) var loadError: String?
    private(set) var gone = false  // deleted, here or on another device
    var notice: String?  // something the person should know about their last action
    let draft: Draft
    var opening = false  // new, and its first message is not handed over yet
    private var outgoing: [Data] = []       // the pictures of the message sent last
    private var sent: [Int: [Data]] = [:]   // those of each turn sent from here, so they are not fetched back
    @ObservationIgnored private weak var app: AppModel?
    @ObservationIgnored private var unreportedLeave = false  // the server is told once it has the message sent last
    @ObservationIgnored private var settingsEpoch = 0
    @ObservationIgnored private var reads = 0       // transcript reads started
    @ObservationIgnored private var newestRead = 0  // the latest started one that `saved` shows
    @ObservationIgnored private var streaming: Task<Void, Never>?  // the stream that feeds `live`
    @ObservationIgnored private var flush: Task<Void, Never>?

    init(_ info: Conversation, api: AgentAPI, app: AppModel, draft: Draft = Draft()) {
        id = info.id
        runtime = info.runtime
        self.info = info
        self.api = api
        self.app = app
        self.draft = draft
    }

    var isRunning: Bool { live != nil || savedRunning }
    var savedRunning: Bool { saved?.running != nil }
    var follows: Bool { app?.follows == true }
    private var ready: Bool { !gone && !opening && !isRunning && !savingSettings && saved != nil }
    var canSend: Bool { ready && draft.isReady }

    func update(_ item: Conversation) {
        if !savingSettings, info != item { info = item }
    }

    // MARK: reading

    func load(trustSettings: Bool = false) async {
        let ended = live?.ended == true ? live?.stream : nil
        let epoch = settingsEpoch
        reads += 1
        let number = reads
        var read: Transcript
        do {
            read = try await api.transcript(id)
        } catch let error as APIError where error.status == 404 && error.code == "not_found" {
            gone = true
            live = nil
            loadError = nil
            app?.forget(id)
            app?.streamsChanged()
            return
        } catch {
            if !Task.isCancelled, number > newestRead { loadError = (error as? APIError)?.message }
            return
        }
        // Reads can overlap, and one that started earlier must not undo a later one.
        if number > newestRead {
            newestRead = number
            saved = read
            loadError = nil
        } else if trustSettings, let saved {
            read = saved
        } else { return }
        // A read that overlapped a settings change may carry either side of it.
        if trustSettings || (epoch == settingsEpoch && !savingSettings) {
            info.model = read.model
            info.modelName = read.modelName
            info.effort = read.effort
        }
        guard let live else { return }
        if let turn = live.turn {
            // The stream is gone but the turn runs on: what is shown stays until it is joined again.
            if read.running?.turn == turn, follows || !live.ended { return }
            // Read before this turn began.
            if !live.ended, !read.messages.contains(where: { $0.turn == turn }) { return }
            if !live.ended {
                // The saved outcome is here before its stream noticed.
                streaming?.cancel()
                Task { await app?.refresh() }
            }
        } else {
            // Whether an unanswered message arrived is settled by a read that began after its stream was over.
            guard live.stream == ended else { return }
            var arrived: Message?
            for message in read.messages where live.mayBe(message) {
                // Nothing is decided while a picture cannot be read; the next read tries again.
                guard let same = await samePictures(message) else { return }
                if same { arrived = message; break }
            }
            guard self.live?.stream == ended else { return }  // another read decided meanwhile
            if let arrived {
                sent[arrived.turn] = outgoing
                reportLeave()
            } else {
                giveBack(live.userText, outgoing)
                notice = Chat.unseen
            }
        }
        self.live = nil
        stopping = false
        app?.streamsChanged()
    }

    /// Whether a saved message holds the pictures sent last, byte for byte. Nil when one could not be read.
    private func samePictures(_ message: Message) async -> Bool? {
        for (name, picture) in zip(message.pictures ?? [], outgoing) {
            guard let saved = try? await api.picture(id, name: name) else { return nil }
            if saved != picture { return false }
        }
        return true
    }

    /// While the chat is on screen: join a turn this device is not streaming, and keep trying after
    /// a lost connection. Reading and joining are safe to repeat.
    func watch() async {
        await catchUp()
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(2))
            if Task.isCancelled || gone { return }
            // The list may still say running just after a reply ended; that costs a read or two.
            let startedElsewhere = follows && live == nil && info.running == true
            if startedElsewhere || (live == nil && savedRunning) || notice == Chat.unseen || live?.ended == true || loadError != nil { await catchUp() }
        }
    }

    func catchUp() async {
        await load()
        guard follows, !gone, loadError == nil, live == nil || live?.ended == true, let running = saved?.running else { return }
        // Not yet known whether this picture message arrived: it stays until `load` could compare it.
        if let live, live.turn == nil, live.pictures > 0 { return }
        if live?.turn != running.turn {
            let settings = saved?.turns.last { $0.turn == running.turn }
            live = LiveTurn(userText: running.text, pictures: (running.pictures ?? []).count, model: settings?.model, effort: settings?.effort, turn: running.turn)
        }
        join()
    }

    /// Back from the background: a stream iOS suspended may look alive for a while, so it is not waited for.
    func returned() async {
        if follows, let live, live.turn != nil, !live.finished { join() }
        else if live == nil || live?.ended == true { await catchUp() }
    }

    private func join() {
        guard let stream = live?.join() else { return }
        streaming?.cancel()
        streaming = Task {
            // Any refusal only means: read the chat.
            try? await api.follow(id) { self.receive($0, stream) }
            await closed(stream)
        }
    }

    /// A stream is over: read what the server saved. A retired stream was cancelled and changes nothing.
    private func closed(_ stream: UUID) async {
        guard !Task.isCancelled else { return }
        live?.end(stream)
        app?.streamsChanged()
        await load()
        if live == nil { await app?.refresh() }
    }

    // MARK: sending

    /// One read cannot prove that a message never arrives, so the chat is read on while this shows.
    static let unseen = "The connection was lost and the agent server did not show your message, so it is back in the text box. It may still arrive: check this chat before sending it again."

    func send() async {
        guard canSend else { return }
        await send(draft.take(), pictures: draft.takePictures(), origin: Locator.shared.take())
    }

    func send(_ text: String, pictures: [Data], origin: [String: Any]) async {
        guard ready else {
            giveBack(text, pictures)
            return
        }
        // Asked here, because the answer can change while a new chat is created. After a change of
        // server it is about another one than this chat's.
        if let app, app.server == api.server, let refusal = PictureLimits.refusal(pictures.count, app.pictureLimits) {
            giveBack(text, pictures)
            notice = refusal
            return
        }
        notice = nil
        settingsNote = nil
        outgoing = pictures
        let sending = LiveTurn(userText: text, pictures: pictures.count, model: info.model, effort: info.effort, after: saved?.messages.last?.turn ?? 0)
        let stream = sending.stream
        live = sending
        app?.streamsChanged()
        // Leaving the app gives a short grace period, enough for a reply that is nearly done.
        var background = UIBackgroundTaskIdentifier.invalid
        let release: @MainActor @Sendable () -> Void = {
            guard background != .invalid else { return }
            UIApplication.shared.endBackgroundTask(background)
            background = .invalid
        }
        background = UIApplication.shared.beginBackgroundTask(expirationHandler: release)
        defer { release() }
        let turn = Task {
            do {
                try await api.turn(id, text: text, pictures: pictures, origin: origin) { self.receive($0, stream) }
            } catch {
                let failure = error as? APIError
                if live?.stream == stream, failure?.refused == true || failure?.neverSent == true {
                    // Nothing started, so the message goes back for the person to decide.
                    live = nil
                    giveBack(text, pictures)
                    notice = failure?.message
                }
            }
            await closed(stream)
        }
        streaming = turn
        await turn.value
    }

    private func receive(_ event: TurnEvent, _ stream: UUID) {
        guard live?.stream == stream else { return }
        let unanswered = live?.turn == nil
        guard live?.apply(event, from: stream) == true else {
            // Another turn has begun since the chat was read.
            streaming?.cancel()
            live?.end(stream)
            Task { await catchUp() }
            return
        }
        if unanswered, let turn = live?.turn {
            sent[turn] = outgoing
            reportLeave()
        }
        if event == .started(turn: 1) { Task { await app?.refresh() } }  // the list now has a preview for it
        if case .callEnded = event { Task { await app?.reminders.refresh() } }  // it may have changed a reminder
        switch event {
        case .text, .thinking:
            guard flush == nil else { return }
            flush = Task {
                try? await Task.sleep(for: .milliseconds(80))
                flush = nil
                live?.show()
            }
        default: break
        }
    }

    /// The message was not sent: it goes back into the box, and a leave has nothing new to report.
    private func giveBack(_ text: String, _ pictures: [Data]) {
        unreportedLeave = false
        draft.giveBack(text, pictures: pictures)
    }

    // MARK: leaving

    /// The person left this chat. The server hears of it at once, or after the message on its way has arrived,
    /// so that its title covers that message.
    func leave() {
        unreportedLeave = true
        if !opening, live == nil || live?.turn != nil { reportLeave() }
    }

    /// Asked once. Without an answer the title only stays as it is.
    private func reportLeave() {
        guard unreportedLeave else { return }
        unreportedLeave = false
        guard !gone, let app, app.titles, app.server == api.server else { return }
        Task {
            guard (try? await api.left(id)) != nil else { return }
            await app.refresh()
        }
    }

    /// The turn on screen that Stop would end. An unacknowledged message has none yet, and a
    /// finished reply none any more.
    var stoppable: Int? {
        guard let live else { return saved?.running?.turn }
        return !live.finished && (!live.ended || follows) ? live.turn : nil
    }

    /// Stop the turn that was on screen when the person tapped, never one that began since.
    /// Whatever the answer, the saved record says how it ended.
    func stop(_ turn: Int) async {
        stopping = true
        do {
            try await api.cancel(id, turn: turn)
        } catch {
            stopping = false
            if (error as? APIError)?.code != "not_running" { notice = (error as? APIError)?.message }
        }
        await load()
        if live?.turn != turn { stopping = false }
    }

    func dismiss(_ turn: Int) async {
        do {
            try await api.dismiss(id, turn: turn)
        } catch {
            notice = (error as? APIError)?.message
        }
        await load()
    }

    // MARK: model and effort

    /// Save the choice for the next turn. It never rewrites earlier turns.
    func saveSettings(_ choice: Choice) async {
        guard !savingSettings, !isRunning, choice.model != info.model || choice.name != info.modelName || choice.effort != info.effort else { return }
        savingSettings = true
        settingsFailed = false
        settingsNote = nil
        defer { savingSettings = false }
        do {
            let item = try await api.saveSettings(id, model: choice.model, effort: choice.effort)
            settingsEpoch += 1
            info.model = item.model
            info.modelName = item.modelName
            info.effort = item.effort
            settingsNote = [choice.note, "Saved. Your next message uses these settings."].compactMap { $0 }.joined(separator: " ")
        } catch {
            settingsEpoch += 1
            settingsFailed = true
            let failure = error as? APIError
            if failure?.refused == true || failure?.neverSent == true {
                settingsNote = "Not saved. \(failure?.message ?? "")"
                if failure?.staleCatalog == true { Task { await app?.loadCatalog(runtime) } }
            } else {
                await load(trustSettings: true)
                settingsNote = loadError == nil
                    ? "The change got no answer. The server now shows \(app?.name(info.model, info.modelName, runtime: runtime) ?? info.model) · \(info.effort)."
                    : "The change got no answer, so it may or may not be saved."
            }
        }
        await app?.refresh()
    }

    // MARK: what the thread shows

    var exchanges: [Exchange] {
        var list: [Exchange] = []
        let turns = Dictionary((saved?.turns ?? []).map { ($0.turn, $0) }, uniquingKeysWith: { $1 })
        for message in saved?.messages ?? [] where turns[message.turn]?.dismissed != true {
            if message.role == "user" {
                list.append(Exchange(turn: message.turn, user: message.text, pictures: pictures(message.turn, message.pictures ?? []), status: message.status ?? "running",
                                     reason: message.reason, calls: turns[message.turn]?.calls ?? [], thinking: turns[message.turn]?.thinking ?? [], model: turns[message.turn]?.model, effort: turns[message.turn]?.effort))
            } else if list.last?.turn == message.turn {
                list[list.count - 1].reply = message.text
            }
        }
        if let live {
            // An unanswered message is not shown beside the saved one it may be.
            let turn = live.turn ?? saved?.messages.last(where: live.mayBe)?.turn
            if let at = list.firstIndex(where: { $0.turn == turn }) {
                if list[at].status == "running" { list[at].live = live }
            } else {
                list.append(Exchange(turn: live.turn, user: live.userText, pictures: pictures(live.turn), live: live, model: live.model, effort: live.effort))
            }
        }
        // Only a change of model or effort is announced.
        var previous: Exchange?
        for at in list.indices {
            guard let model = list[at].model else { continue }
            // A turn not read back yet runs with the chat's settings, which stay as they are meanwhile.
            let sent = list[at].turn.flatMap { turns[$0]?.modelName } ?? (list[at].live == nil ? nil : info.modelName)
            list[at].modelName = app?.name(model, sent, runtime: runtime) ?? sent ?? model
            list[at].showsSettings = previous == nil || previous?.modelName != list[at].modelName || previous?.effort != list[at].effort
            previous = list[at]
        }
        return list
    }

    /// A message's pictures: the bytes this device sent, else the files on the Mac.
    private func pictures(_ turn: Int?, _ names: [String] = []) -> [PictureSource] {
        let own = if let turn { sent[turn] ?? [] } else { outgoing }
        return own.isEmpty ? names.map { .saved(chat: id, name: $0) } : own.map { .sent($0) }
    }
}

/// A chat that exists only on this screen until its first message is sent.
@MainActor @Observable final class NewChat {
    let draft = Draft()
    var problem: String?
    private(set) var creating = false
    @ObservationIgnored private var chat: Chat?
    @ObservationIgnored private var left = false  // before there was a chat

    func leave() { if let chat { chat.leave() } else { left = creating } }

    /// Send what is written now. Anything typed while the chat is created stays in `draft`, which
    /// the chat takes over.
    func send(runtime: String, choice: Choice, app: AppModel, opened: (Chat) -> Void) async {
        guard !creating else { return }
        problem = PictureLimits.refusal(draft.pictures.count, app.pictureLimits)
        guard problem == nil else { return }
        let text = draft.take(), pictures = draft.takePictures(), origin = Locator.shared.take()
        creating = true
        left = false
        defer { creating = false }
        do {
            let chat = try await app.create(runtime: runtime, choice: choice, draft: draft)
            self.chat = chat
            if left { chat.leave() }
            await chat.load()
            opened(chat)
            chat.opening = false
            await chat.send(text, pictures: pictures, origin: origin)
        } catch {
            draft.giveBack(text, pictures: pictures)
            problem = (error as? APIError)?.message ?? error.localizedDescription
        }
    }
}
