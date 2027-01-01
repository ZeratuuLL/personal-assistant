// The agent server's HTTP interface (packages/agent/server.py) as this app uses it.
// Foundation only, so it also compiles into the macOS checks.
import Foundation

struct Runtime: Decodable, Identifiable, Equatable {
    let name: String
    let installed: Bool
    var id: String { name }
    var label: String { Runtime.label(name) }

    static func label(_ name: String) -> String {
        ["claude-code-local": "Claude Code", "codex-local": "Codex",
         "openai-api": "OpenAI API", "anthropic-api": "Anthropic API",
         "local-api": "Local models"][name] ?? name
    }
}

struct CatalogModel: Decodable, Identifiable, Hashable {
    let id: String
    let label: String?
    let resolvedId: String?
    let efforts: [String]?
    let defaultEffort: String?

    var title: String { label.flatMap { $0.isEmpty ? nil : $0 } ?? id }
    /// Whether this is the model a choice shows. A plain name may have moved on: a chat saved on Opus 5.5
    /// is not on the Opus 5.6 that "opus" lists now. One without a version runs what is listed.
    func isCurrent(_ id: String, name: String) -> Bool { self.id == id && (name == title || name == plainName(id) ?? id) }
    /// A model can be chosen only when the catalog says which efforts it takes.
    var selectable: Bool { !(efforts ?? []).isEmpty }

    /// The wanted effort if this model takes it, else its default, else its first.
    func effort(for wanted: String) -> String {
        let listed = efforts ?? []
        if listed.contains(wanted) { return wanted }
        if let defaultEffort, listed.contains(defaultEffort) { return defaultEffort }
        return listed.first ?? ""
    }
}

/// "Opus" for the plain name "opus", which states no version. Nil for any other ID.
func plainName(_ id: String) -> String? {
    id.range(of: "^[a-z]+$", options: .regularExpression) == nil ? nil : id.capitalized
}

struct Catalog: Decodable, Equatable {
    let status: String
    let reason: String?
    let models: [CatalogModel]
    /// Known but no longer offered: only a chat already on one can use it. Absent on older servers.
    let older: [CatalogModel]?
}

struct Conversation: Decodable, Identifiable, Equatable {
    let id: String
    let runtime: String
    var model: String
    var modelName: String?  // what a person is shown instead of the ID; absent on older servers
    var effort: String
    let createdAt: String
    var title: String?  // the server's short name for it, once it has one
    var preview: String?
    var running: Bool?  // a turn is in progress on the server; absent on older servers

    /// What the chat is called where it is shown. Nil before its first message.
    var name: String? { [title, preview].compactMap { $0 }.first { !$0.isEmpty } }

    var date: Date? { Date(server: createdAt) }
}

struct ConversationList: Decodable, Equatable {
    let conversations: [Conversation]
    /// The server keeps a turn running without a listener and lets clients join it. Absent on older ones.
    let follow: Bool?
    /// What one message may carry. Absent on servers that take no pictures.
    let pictureLimits: PictureLimits?
}

struct PictureLimits: Decodable, Equatable {
    let count: Int
    let bytes: Int  // each

    /// Why a message with that many pictures cannot be sent to a server with these limits; nil when it can.
    static func refusal(_ pictures: Int, _ limits: PictureLimits?) -> String? {
        guard pictures > 0 else { return nil }
        guard let limits else {
            return "The agent server on the Mac cannot take pictures. Update and restart it, or remove the pictures to send the text."
        }
        guard pictures > limits.count else { return nil }
        return "A message can have at most \(limits.count) pictures. Remove \(pictures - limits.count) to send this one."
    }
}

struct Message: Decodable, Equatable {
    let turn: Int
    let role: String
    let text: String
    let status: String?
    let errorCode: String?
    let reason: String?
    let pictures: [String]?  // file names, in order; only on a message that has some
}

struct TurnInfo: Decodable, Equatable {
    let turn: Int
    let model: String?
    let modelName: String?  // absent on older servers
    let effort: String?
    let dismissed: Bool
    let calls: [ToolCall]?  // absent on older servers
    let thinking: [Thinking]?  // absent on older servers
}

struct Transcript: Decodable, Equatable {
    var model: String
    var modelName: String?  // absent on older servers
    var effort: String
    let messages: [Message]
    let turns: [TurnInfo]

    /// The message whose reply the server is still working on.
    var running: Message? { messages.last { $0.role == "user" && $0.status == "running" } }
}

enum TurnEvent: Equatable {
    case started(turn: Int)
    case text(String)
    case toolStarted(call: String)
    /// What a task tool asks the person to do now, such as signing in.
    case readiness(call: String, message: String)
    case toolEnded(call: String)
    /// A tool call as the reply records it. Its ID may differ from the one the three cases above
    /// use, so the app tracks the two apart. The API backends use one ID for both.
    case callStarted(call: String, tool: String, skill: String?, at: Int)
    case callEnded(call: String, outcome: String)
    /// The next piece of a block of the model's thinking.
    case thinking(Thinking)
    case finished
}

struct APIError: Error, Equatable {
    /// The HTTP status, or 0 when no usable answer arrived.
    let status: Int
    let code: String
    let message: String
    /// The request certainly never reached the server.
    var neverSent = false

    /// The server answered and refused, so nothing changed.
    var refused: Bool { (400..<500).contains(status) || code == "catalog_unavailable" }
    /// The app's copy of a model list is out of date.
    var staleCatalog: Bool { ["catalog_unavailable", "model_not_in_catalog", "effort_invalid"].contains(code) }
}

/// Splits a `text/event-stream` body into events. Fed bytes, so a character split across
/// network packets is never decoded in halves.
struct SSEParser {
    private var line: [UInt8] = []
    private var name = "message"
    private var data: [String] = []

    mutating func feed(_ byte: UInt8) -> (name: String, data: String)? {
        guard byte == 0x0A else {
            line.append(byte)
            return nil
        }
        if line.last == 0x0D { line.removeLast() }
        let text = String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)
        if text.isEmpty {
            defer { name = "message"; data = [] }
            return data.isEmpty ? nil : (name, data.joined(separator: "\n"))
        }
        let parts = text.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
        var value = parts.count > 1 ? parts[1] : ""
        if value.first == " " { value = value.dropFirst() }
        switch parts[0] {
        case "event": name = String(value)
        case "data": data.append(String(value))
        default: break  // comments (keepalives) and fields this server does not send
        }
        return nil
    }
}

extension TurnEvent {
    init?(name: String, data: String) {
        struct Body: Decodable { let turn: Int?; let text: String?; let callId: String?; let message: String?
                                let tool: String?; let skill: String?; let outcome: String?; let at: Int?
                                let index: Int?; let after: Int? }
        guard let body = try? AgentAPI.decoder.decode(Body.self, from: Data(data.utf8)) else { return nil }
        let call = body.callId ?? ""
        switch name {
        case "turn_started": self = .started(turn: body.turn ?? 0)
        case "text": self = .text(body.text ?? "")
        case "tool_progress": self = .toolStarted(call: call)
        case "tool_readiness": self = .readiness(call: call, message: body.message ?? "")
        case "tool_result": self = .toolEnded(call: call)
        case "call_started": self = .callStarted(call: call, tool: body.tool ?? "", skill: body.skill, at: body.at ?? 0)
        case "call_ended": self = .callEnded(call: call, outcome: body.outcome ?? "uncertain")
        case "thinking": self = .thinking(Thinking(index: body.index, text: body.text ?? "", at: body.at ?? 0, after: body.after ?? 0))
        case "turn_completed", "turn_failed", "turn_cancelled": self = .finished
        default: return nil
        }
    }
}

/// One tool call of a reply, live or saved.
struct ToolCall: Decodable, Equatable {
    var id: String?  // only while live
    let tool: String
    var skill: String?  // only on a skill load: which one, or "" when that is not known
    var outcome: String?  // nil while it runs
    let at: Int  // how many UTF-16 units of the reply's text came before it

    func line(count: Int = 1) -> String {
        let line: String
        if let skill {
            let words = switch outcome {
            case nil: "Loading skill"
            case "completed": "Skill loaded"
            case "failed": "Skill failed"
            case "cancelled": "Skill stopped"
            default: "Skill interrupted, result unknown"
            }
            line = skill.isEmpty ? words : "\(words): \(skill)"
        } else {
            switch outcome {
            case nil: line = "Calling tool \(tool)…"
            case "completed": line = "Tool \(tool) succeeded"
            case "failed": line = "Tool \(tool) failed"
            case "cancelled": line = "Tool \(tool) stopped"
            default: line = "Tool \(tool) interrupted, result unknown"
            }
        }
        return count > 1 ? line + " (\(count) calls)" : line
    }
}

/// One block of a model's thinking, live or saved. It is never part of the reply.
struct Thinking: Decodable, Equatable {
    var index: Int?  // which block of the turn; only while live
    var text: String
    let at: Int      // how many UTF-16 units of the reply's text came before it
    let after: Int   // how many tool calls came before it
}

extension [ToolCall] {
    /// Follow a live turn.
    mutating func apply(_ event: TurnEvent) {
        switch event {
        case .callStarted(let call, let tool, let skill, let at): append(ToolCall(id: call, tool: tool, skill: skill, at: at))
        case .callEnded(let call, let outcome):
            if let index = lastIndex(where: { $0.id == call }) { self[index].outcome = outcome }
        default: break
        }
    }
}

enum ReplyPart: Equatable {
    case text(String)
    case call(ToolCall, count: Int)
    case thinking(String)
}

/// A reply's text with its calls and thinking where they happened. Neighbouring calls of one tool, or
/// loads of one skill, with the same outcome share a bubble, and neighbouring thinking shares a card.
/// A saved turn that ended without a reply has calls but no text; a running one has its text so far.
/// Same rule as the web client.
func replyParts(_ text: String?, _ calls: [ToolCall], _ thinking: [Thinking] = []) -> [ReplyPart] {
    let units = Array((text ?? "").utf16)
    var parts: [ReplyPart] = []
    var done = 0
    func upTo(_ end: Int) {
        guard end > done else { return }
        parts.append(.text(String(decoding: units[done..<end], as: UTF16.self)))
        done = end
    }
    var waiting = thinking
    func think(upTo calls: Int) {
        for block in waiting where block.after <= calls {
            let thought = block.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if thought.isEmpty { continue }
            upTo(min(block.at, units.count))
            if case .thinking(let last)? = parts.last {
                parts[parts.count - 1] = .thinking(last + "\n\n" + thought)
            } else {
                parts.append(.thinking(thought))
            }
        }
        waiting.removeAll { $0.after <= calls }
    }
    for (number, call) in calls.enumerated() {
        think(upTo: number)
        upTo(min(call.at, units.count))
        if case .call(let last, let count)? = parts.last, call.outcome != nil,
           last.tool == call.tool, last.skill == call.skill, last.outcome == call.outcome, last.at == call.at {
            parts[parts.count - 1] = .call(last, count: count + 1)
        } else {
            parts.append(.call(call, count: 1))
        }
    }
    think(upTo: .max)
    upTo(units.count)
    return parts
}

struct AgentAPI {
    let server: URL

    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .custom {
            let value = try $0.singleValueContainer()
            let text = try value.decode(String.self)
            guard let date = Date(server: text) else { throw DecodingError.dataCorruptedError(in: value, debugDescription: text) }
            return date
        }
        return decoder
    }()

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config)
    }()

    /// The server address a person typed or pasted. `https` is assumed; a page fragment is dropped.
    static func address(_ typed: String) -> URL? {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !text.contains(where: \.isWhitespace),
              var parts = URLComponents(string: text.contains("://") ? text : "https://" + text),
              ["http", "https"].contains(parts.scheme?.lowercased()), let host = parts.host, !host.isEmpty
        else { return nil }
        parts.query = nil
        parts.fragment = nil
        if !parts.path.hasSuffix("/") { parts.path += "/" }
        return parts.url
    }

    func runtimes(timeout: TimeInterval = 60) async throws -> [Runtime] {
        struct Body: Decodable { let runtimes: [Runtime] }
        return try await call("v1/runtimes", timeout: timeout, as: Body.self).runtimes
    }

    func catalog(_ runtime: String, refresh: Bool) async throws -> Catalog {
        try await call("v1/runtimes/\(runtime)/models" + (refresh ? "/refresh" : ""),
                       body: refresh ? [:] : nil, as: Catalog.self)
    }

    func conversations() async throws -> ConversationList {
        try await call("v1/conversations", timeout: 15, as: ConversationList.self)
    }

    func create(runtime: String, model: String, effort: String) async throws -> Conversation {
        try await call("v1/conversations", body: ["runtime": runtime, "model": model, "effort": effort],
                       as: Conversation.self)
    }

    func transcript(_ id: String) async throws -> Transcript {
        try await call("v1/conversations/\(id)", timeout: 10, as: Transcript.self)
    }

    func saveSettings(_ id: String, model: String, effort: String) async throws -> Conversation {
        try await call("v1/conversations/\(id)/settings", body: ["model": model, "effort": effort],
                       as: Conversation.self)
    }

    /// Stop that turn and no other. Older servers ignore the number.
    func cancel(_ id: String, turn: Int) async throws {
        struct Body: Decodable {}
        _ = try await call("v1/conversations/\(id)/cancel", body: ["turn": turn], as: Body.self)
    }

    func delete(_ id: String) async throws {
        struct Body: Decodable {}
        _ = try await call("v1/conversations/\(id)/delete", body: [:], timeout: 15, as: Body.self)
    }

    /// Say that the person left this chat. The answer comes once a title this calls for is made, or after 15 seconds.
    func left(_ id: String) async throws {
        struct Body: Decodable {}
        _ = try await call("v1/conversations/\(id)/left", body: [:], as: Body.self)
    }

    func dismiss(_ id: String, turn: Int) async throws {
        struct Body: Decodable {}
        _ = try await call("v1/conversations/\(id)/dismiss", body: ["turn": turn], as: Body.self)
    }

    /// The words of a finished recording. The answer can take minutes, so a short question first
    /// finds out whether the Mac answers at all.
    func transcribe(_ recording: URL) async throws -> String {
        _ = try await runtimes(timeout: 15)
        struct Body: Decodable { let text: String }
        do {
            // The server gives up earlier and says why.
            return try await call("v1/transcriptions", audio: recording, timeout: 150, as: Body.self).text
        } catch let error as APIError where [404, 415].contains(error.status) {
            throw APIError(status: error.status, code: error.code,
                           message: "The agent server on the Mac is an older version that cannot do this. Update and restart it.")
        }
    }

    /// Send one message and deliver the reply's events until the stream ends. Never retried.
    ///
    /// Throws only when the turn was refused or got no answer at all. A stream that breaks
    /// later just returns: what the server saved is read back either way.
    func turn(_ id: String, text: String, pictures: [Data], origin: [String: Any],
              onEvent: @MainActor (TurnEvent) -> Void) async throws {
        var message = origin.merging(["text": text, "timezone": TimeZone.current.identifier]) { $1 }
        if !pictures.isEmpty { message["pictures"] = pictures.map { $0.base64EncodedString() } }
        try await stream(makeRequest("v1/conversations/\(id)/turns", body: message), onEvent)
    }

    /// One picture of a chat, as the JPEG file that was sent.
    func picture(_ id: String, name: String) async throws -> Data {
        try await answer("v1/conversations/\(id)/pictures/\(name)")
    }

    /// Join the turn in progress: its text so far, every tool call so far, the progress and prompts
    /// of the tools still open, then the rest as it happens.
    /// Only reads. Throws when the server refused or did not answer; the chat itself says why.
    func follow(_ id: String, onEvent: @MainActor (TurnEvent) -> Void) async throws {
        try await stream(makeRequest("v1/conversations/\(id)/events", body: nil), onEvent)
    }

    private func stream(_ request: URLRequest, _ onEvent: @MainActor (TurnEvent) -> Void) async throws {
        var request = request
        // The server writes a keepalive every 2 seconds, so silence this long is a dead connection.
        request.timeoutInterval = 20
        let bytes: URLSession.AsyncBytes, response: URLResponse
        do {
            (bytes, response) = try await Self.session.bytes(for: request)
        } catch {
            throw Self.unreachable(error, server)
        }
        do {
            guard Self.status(response) == 200 else {
                var body = Data()
                for try await byte in bytes { body.append(byte) }
                throw refusal(Self.status(response), body)
            }
            var parser = SSEParser()
            for try await byte in bytes {
                guard let (name, data) = parser.feed(byte), let event = TurnEvent(name: name, data: data) else { continue }
                await onEvent(event)
            }
        } catch let error as APIError {
            throw error
        } catch {}
    }

    // MARK: requests

    private func makeRequest(_ path: String, body: [String: Any]?) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: server) else {
            throw APIError(status: 0, code: "address", message: "The server address is not usable.", neverSent: true)
        }
        var request = URLRequest(url: url)
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return request
    }

    func call<T: Decodable>(_ path: String, body: [String: Any]? = nil, audio: URL? = nil, timeout: TimeInterval = 60,
                            as type: T.Type) async throws -> T {
        let data = try await answer(path, body: body, audio: audio, timeout: timeout)
        do {
            return try Self.decoder.decode(type, from: data)
        } catch {
            throw APIError(status: 0, code: "not_agent_server",
                           message: "Something answered at this address, but not a Personal Assistant agent server.")
        }
    }

    private func answer(_ path: String, body: [String: Any]? = nil, audio: URL? = nil, timeout: TimeInterval = 60) async throws -> Data {
        var request = try makeRequest(path, body: body)
        request.timeoutInterval = timeout
        let data: Data, response: URLResponse
        do {
            if let audio {
                request.httpMethod = "POST"
                request.setValue("audio/mp4", forHTTPHeaderField: "Content-Type")
                (data, response) = try await Self.session.upload(for: request, fromFile: audio)
            } else {
                (data, response) = try await Self.session.data(for: request)
            }
        } catch {
            throw Self.unreachable(error, server)
        }
        guard (200..<300).contains(Self.status(response)) else { throw refusal(Self.status(response), data) }
        return data
    }

    private static func status(_ response: URLResponse) -> Int { (response as? HTTPURLResponse)?.statusCode ?? 0 }

    /// The server's own refusal, or what an answer that did not come from it probably means.
    func refusal(_ status: Int, _ body: Data) -> APIError {
        struct Body: Decodable { struct Detail: Decodable { let code: String; let message: String }; let error: Detail }
        if let error = try? Self.decoder.decode(Body.self, from: body).error {
            let host = server.host() ?? "this name"
            return APIError(status: status, code: error.code, message: error.code == "host_not_allowed"
                ? "The agent server answered, but it does not accept the name \(host). Restart it with --allow-host \(host)."
                : error.message)
        }
        if (502...504).contains(status) {
            return APIError(status: status, code: "gateway",
                            message: "The Mac answered, but the agent server behind it did not (\(status)). Start it with bin/agent serve.")
        }
        return APIError(status: status, code: "http_\(status)",
                        message: "Something answered at this address, but not as the agent server (\(status)). Check the port.")
    }

    static func unreachable(_ error: Error, _ server: URL) -> APIError {
        let host = server.host() ?? "the server"
        let code = (error as? URLError)?.code
        let message: String, neverSent: Bool
        switch code {
        case .cannotFindHost?, .dnsLookupFailed?:
            (message, neverSent) = ("\(host) was not found. Check the spelling, and that Tailscale is connected on this device.", true)
        case .cannotConnectToHost?:
            (message, neverSent) = ("Nothing accepted the connection at \(host). Check the port, that the Mac is awake and that Tailscale Serve is on.", true)
        case .notConnectedToInternet?:
            (message, neverSent) = ("This device is offline.", true)
        case .appTransportSecurityRequiresSecureConnection?:
            (message, neverSent) = ("iOS allows only a secure address here. Use the https:// address from Tailscale Serve.", true)
        case .secureConnectionFailed?, .serverCertificateUntrusted?, .serverCertificateHasBadDate?,
             .serverCertificateNotYetValid?, .serverCertificateHasUnknownRoot?:
            (message, neverSent) = ("A secure connection to \(host) could not be made. Check that the address and port are the ones Tailscale Serve shows.", true)
        case .timedOut?:
            (message, neverSent) = ("\(host) did not answer in time. Check that the Mac is awake and Tailscale is connected on both devices.", false)
        default:
            (message, neverSent) = ("The connection to the agent server was lost.", false)
        }
        return APIError(status: 0, code: "network", message: message, neverSent: neverSent)
    }
}

/// The catalog models matching a typed query, best first: exact, prefix, substring, then the
/// query's characters in order. Equal ranks keep catalog order. Same rule as the web client.
func rankModels(_ models: [CatalogModel], _ query: String) -> [CatalogModel] {
    let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
    guard !needle.isEmpty else { return models }
    let letters = needle.filter { !$0.isWhitespace }
    func rank(_ field: String) -> Int {
        let text = field.lowercased()
        if text == needle { return 0 }
        if text.hasPrefix(needle) { return 1 }
        if text.contains(needle) { return 2 }
        var rest = Substring(text)
        for letter in letters {
            guard let at = rest.firstIndex(of: letter) else { return 4 }
            rest = rest[rest.index(after: at)...]
        }
        return 3
    }
    return models.enumerated()
        .map { (index: $0.offset, model: $0.element,
                rank: [$0.element.title, $0.element.id, $0.element.resolvedId ?? ""].map(rank).min()!) }
        .filter { $0.rank < 4 }
        .sorted { ($0.rank, $0.index) < ($1.rank, $1.index) }
        .map(\.model)
}
