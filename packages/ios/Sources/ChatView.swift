import SwiftUI

/// One chat, or the choices for a new one until its first message is sent.
struct ChatScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @State var chat: Chat?
    @State private var setup = NewChatChoice()
    @State private var new = NewChat()
    @State private var showSettings = false
    @AppStorage("showThinking") private var showsThinking = true

    var body: some View {
        // Not a Group: that would make the bar below anew, with its text box and keyboard, when a
        // new chat's form gives way to the created chat.
        ZStack {
            if chat?.gone == true {
                ContentUnavailableView("This chat was deleted", systemImage: "trash",
                                       description: Text("It is no longer on the agent server."))
            } else if let chat { TranscriptView(chat: chat, showsThinking: showsThinking) } else { NewChatForm(setup: $setup) }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if chat?.gone != true { bottomBar }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let chat, !chat.gone {
                let thinks = chat.exchanges.contains { !$0.thoughts.isEmpty }
                ToolbarItem(placement: .topBarTrailing) {
                    if thinks {
                        Button(showsThinking ? "Hide thinking" : "Show thinking",
                               systemImage: showsThinking ? "lightbulb" : "lightbulb.slash") { showsThinking.toggle() }
                    } else {
                        // Not a disabled button: that lets the tap through to the bar, which scrolls
                        // the chat to the top. As wide as the button, so that the bar does not move.
                        Image(systemName: "lightbulb")
                            .foregroundStyle(Color.primary.opacity(0.35))
                            .frame(width: 36, height: 44)
                            .contentShape(Rectangle())
                            .onTapGesture {}
                            .accessibilityRepresentation { Button("No thinking in this chat") {}.disabled(true) }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Model and effort", systemImage: "slider.horizontal.3") { showSettings = true }
                        .popover(isPresented: $showSettings) {
                            ChatSettings(chat: chat).frame(minWidth: 340, minHeight: 420).environment(app)
                        }
                }
            }
        }
        .task(id: chat?.id) {
            guard let chat else { return }
            await chat.watch()
        }
        .task(id: chat?.id) { if let chat { await app.loadCatalog(chat.runtime) } }
        .onChange(of: phase) {
            if phase == .active, let chat { Task { await chat.returned() } }
        }
    }

    private var bottomBar: some View {
        VStack(spacing: 0) {
            if let text = chat?.notice ?? new.problem {
                Banner(text: text) { chat?.notice = nil; new.problem = nil }
            }
            VoiceNotice(draft: chat?.draft ?? new.draft)
            // One box for both states, so that typing goes on while the chat is created.
            let shown = chat?.stoppable
            Composer(draft: chat?.draft ?? new.draft, limits: app.pictureLimits, canSend: chat?.canSend ?? canCreate,
                     running: chat?.isRunning ?? new.creating, stopping: chat?.stopping ?? false, canStop: shown != nil,
                     send: { if let chat { Task { await chat.send() } } else { create() } },
                     stop: { if let chat, let shown { Task { await chat.stop(shown) } } })
        }
        .background(.bar)
    }

    private var title: String {
        guard let chat else { return "New chat" }
        let first = chat.info.preview.flatMap { $0.isEmpty ? nil : $0 } ?? chat.exchanges.first.flatMap { $0.user.isEmpty ? nil : $0.user }
        // The bar shortens it to the width there is, with an ellipsis.
        return first.map { $0.split(whereSeparator: \.isNewline).joined(separator: " ") } ?? Runtime.label(chat.runtime)
    }

    private var canCreate: Bool {
        !new.creating && new.draft.isReady
            && app.runtimes.contains { $0.name == setup.runtime && $0.installed }
            && app.catalogs[setup.runtime]?.model(setup.choice.model)?.efforts?.contains(setup.choice.effort) == true
    }

    private func create() {
        Task { await new.send(runtime: setup.runtime, choice: setup.choice, app: app) { chat = $0 } }
    }
}

private struct Banner: View {
    let text: String
    let close: () -> Void

    var body: some View {
        HStack(alignment: .top) {
            Label(text, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(.orange)
            Spacer(minLength: 8)
            Button("Close", systemImage: "xmark", action: close).labelStyle(.iconOnly).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 16).padding(.top, 10)
        .frame(maxWidth: 760)
    }
}

private struct Composer: View {
    @Environment(AppModel.self) private var app
    @Bindable var draft: Draft
    let limits: PictureLimits?
    let canSend: Bool
    let running: Bool
    let stopping: Bool
    let canStop: Bool
    let send: () -> Void
    let stop: () -> Void

    var body: some View {
        VStack(spacing: 8) {
            DraftPictures(draft: draft)
            row
        }
        .padding(.leading, 12).padding(.trailing, 8).padding(.vertical, 8)
        .frame(maxWidth: 760)
    }

    private var row: some View {
        HStack(alignment: .bottom, spacing: 8) {
            if let limits { PictureButton(draft: draft, limits: limits) }
            TextField(running ? "Wait for reply…" : "Message", text: $draft.text, axis: .vertical)
                .findsLocation(for: draft.text)
                .lineLimit(1...7)
                .padding(.horizontal, 14).padding(.vertical, 9)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20))
                .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color(.separator), lineWidth: 0.5))
            HStack(spacing: 4) {
                VoiceButton(draft: draft, replying: running)
                if running {
                    Button(action: stop) { RowIcon(name: stopping || !canStop ? nil : "stop.circle.fill") }
                        .disabled(stopping || !canStop)
                        .accessibilityLabel(stopping ? "Stopping" : "Stop")
                } else {
                    Button(action: send) { RowIcon(name: "arrow.up.circle.fill") }
                        // Pictures could go without the words that are still on their way.
                        .disabled(!canSend || app.voice.isBusy)
                        .keyboardShortcut(.return, modifiers: .command)
                        .accessibilityLabel("Send")
                }
            }
            .padding(.vertical, -2)  // centred on a field with one line, which is 40 high
        }
    }
}

/// The label of a button beside the message box: a symbol, or a spinner without one. It is as large to
/// tap in every state, so that nothing in the row moves.
struct RowIcon: View {
    let name: String?

    var body: some View {
        ZStack {
            if let name { Image(systemName: name).font(.system(size: 34)) } else { ProgressView() }
        }
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
}

private struct TranscriptView: View {
    let chat: Chat
    let showsThinking: Bool

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    ForEach(chat.exchanges) { ExchangeView(chat: chat, exchange: $0, showsThinking: showsThinking, scroll: proxy) }
                    if let error = chat.loadError {
                        Label(error, systemImage: "wifi.exclamationmark").font(.footnote).foregroundStyle(.orange)
                        Button("Reload") { Task { await chat.catchUp() } }.buttonStyle(.bordered)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(16)
                .frame(maxWidth: 760)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .overlay {
                if chat.exchanges.isEmpty, chat.loadError == nil {
                    if chat.saved == nil { ProgressView() } else {
                        ContentUnavailableView("No messages yet", systemImage: "bubble.left")
                    }
                }
            }
            .onChange(of: chat.live == nil) { if chat.live != nil { toEnd(proxy) } }
            // Opening a chat, and a turn ending with a notice, end at the newest line. A finished
            // reply does not move, so a person who scrolled up to read stays there.
            .onChange(of: chat.exchanges.last?.status, initial: true) { old, new in
                if old == nil || old == new || new != "completed" { toEnd(proxy) }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in toEnd(proxy) }
        }
    }

    private func toEnd(_ proxy: ScrollViewProxy) {
        withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("end", anchor: .bottom) }
    }
}

private struct ExchangeView: View {
    let chat: Chat
    let exchange: Exchange
    let showsThinking: Bool
    let scroll: ScrollViewProxy
    @State private var opened: Set<Int> = []  // which of the thinking cards are shown in full, by place

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if exchange.showsSettings, let model = exchange.modelName {
                Text([model, exchange.effort].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity)
            }
            if !exchange.pictures.isEmpty { MessagePictures(api: chat.api, pictures: exchange.pictures) }
            if !exchange.user.isEmpty {
                HStack {
                    Spacer(minLength: 48)
                    Text(exchange.user)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14).padding(.vertical, 9)
                        .background(Color.userBubble, in: RoundedRectangle(cornerRadius: 18))
                        .contextMenu { Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = exchange.user } }
                        .accessibilityLabel("You: \(exchange.user)")
                }
            }
            let parts = replyParts(exchange.reply ?? exchange.live?.text, exchange.live?.bubbles ?? exchange.calls,
                                   showsThinking ? exchange.thoughts : [])
            ForEach(parts.indices, id: \.self) { index in
                switch parts[index] {
                case .text(let text): MarkdownView(source: text)
                case .call(let call, let count): CallBubble(call: call, count: count)
                case .thinking(let text):
                    let card = parts[..<index].filter { if case .thinking = $0 { true } else { false } }.count
                    let place = "thinking \(exchange.id) \(card)"
                    ThinkingCard(text: text, running: exchange.status == "running" && index == parts.count - 1,
                                 open: opened.contains(card)) {
                        opened.formSymmetricDifference([card])
                        // Once laid out: a chat at its end would stay there, far from the card's start.
                        Task { scroll.scrollTo(place, anchor: .top) }
                    }
                    .id(place)
                }
            }
            if let reply = exchange.reply, !reply.isEmpty {
                Button("Copy reply", systemImage: "doc.on.doc") { UIPasteboard.general.string = reply }
                    .labelStyle(.iconOnly).font(.footnote).foregroundStyle(.secondary)
                    .frame(minWidth: 44, minHeight: 32, alignment: .leading).contentShape(Rectangle())
            }
            if exchange.status == "running" {
                if let live = exchange.live, !live.finished, !live.ended || chat.follows {
                    ForEach(live.prompts) { call in
                        Label(call.message ?? "", systemImage: "person.badge.key.fill")
                            .font(.callout).padding(12).frame(maxWidth: .infinity, alignment: .leading)
                            .background(.orange.opacity(0.15), in: RoundedRectangle(cornerRadius: 12))
                    }
                }
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(progress).font(.footnote).foregroundStyle(.secondary)
                }
            } else if exchange.status != "completed" {
                ended
            }
        }
    }

    private var progress: String {
        guard let live = exchange.live else { return "Running, but its live reply is not shown here…" }
        if live.ended {
            return live.finished ? "Reading the saved reply…"
                : chat.follows ? "Connection lost. Reconnecting…" : "Connection lost. Checking what the server saved…"
        }
        if live.turn == nil { return "Sending…" }
        if !live.started { return "Catching up…" }
        if !live.prompts.isEmpty { return "Waiting for you, then continues by itself…" }
        return live.calls.isEmpty ? "Working on a reply…" : "Running a task tool…"
    }

    private var ended: some View {
        let name = exchange.status.capitalized
        let reason = exchange.reason.flatMap { $0.lowercased() == "turn \(exchange.status)" ? nil : $0 }
        return VStack(alignment: .leading, spacing: 6) {
            Label(reason.map { "\(name): \($0)" } ?? name,
                  systemImage: exchange.status == "failed" ? "xmark.octagon.fill" : "stop.circle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(exchange.status == "failed" ? .red : .orange)
            Text(exchange.status == "interrupted"
                 ? "\(exchange.reason == "server stopped" ? "The server stopped before the reply finished." : "The reply was interrupted before it finished.") No reply was saved, and nothing is sent again by itself. If it was changing something for you, check that before asking again."
                 : "No reply was saved, and nothing is sent again by itself.")
                .font(.footnote).foregroundStyle(.secondary)
            if let turn = exchange.turn {
                Button("Dismiss") { Task { await chat.dismiss(turn) } }
                    .font(.footnote).buttonStyle(.bordered)
                    .accessibilityHint("Hides this message here. The saved record is kept.")
            }
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
    }
}

private struct CallBubble: View {
    let call: ToolCall
    let count: Int

    var body: some View {
        HStack(spacing: 6) {
            switch call.outcome {
            case nil: ProgressView().controlSize(.mini)
            case "completed": Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
            case "failed": Image(systemName: "xmark.octagon.fill").foregroundStyle(.red)
            default: Image(systemName: "stop.circle.fill").foregroundStyle(.orange)
            }
            Text(call.line(count: count)).foregroundStyle(.secondary)
        }
        .font(.footnote)
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(call.line(count: count))
    }
}

/// A model's thinking, quieter than its reply: at most six lines, the latest while it goes on and the
/// first afterwards, until the person asks for all of it. It cannot be selected or copied.
private struct ThinkingCard: View {
    let text: String
    let running: Bool
    let open: Bool
    let toggle: () -> Void
    @State private var cut = false  // six lines do not hold it
    /// More than six lines ever need. Only this much of a long text is laid out while it is not open.
    private static let excerpt = 1200

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label(running ? "Thinking…" : "Thinking", systemImage: "lightbulb").fontWeight(.medium)
                Spacer(minLength: 8)
                // Beside the label, where it changes no height when it appears.
                if !running, open || cut || !text.dropFirst(Self.excerpt).isEmpty { Button(open ? "Show less" : "Show all", action: toggle).foregroundStyle(.tint) }
            }
            if running { latest } else if open {
                Text(inlineMarkdown(text))
                Button("Show less", action: toggle).foregroundStyle(.tint).frame(maxWidth: .infinity, alignment: .trailing)
            } else { beginning }
        }
        .font(.footnote).foregroundStyle(.secondary)
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
    }

    private var latest: some View {
        let end = Text(inlineMarkdown(String(text.suffix(Self.excerpt))))
        return end.lineLimit(6).frame(maxWidth: .infinity, alignment: .leading).hidden()
            .overlay(alignment: .bottomLeading) { end.fixedSize(horizontal: false, vertical: true) }
            .clipped()
    }

    private var beginning: some View {
        let start = Text(inlineMarkdown(String(text.prefix(Self.excerpt))))
        return start.lineLimit(6).frame(maxWidth: .infinity, alignment: .leading)
            .background {
                ViewThatFits(in: .vertical) {
                    start.hidden().onAppear { cut = false }
                    Color.clear.onAppear { cut = true }
                }
            }
    }
}

struct MarkdownView: View {
    let source: String

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(MarkdownBlock.parse(source)) { block in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if block.depth > 0 {
                        Text(block.marker ?? "").foregroundStyle(.secondary).monospacedDigit()
                            .frame(minWidth: 18, alignment: .trailing)
                    }
                    content(block).foregroundStyle(block.quoted ? .secondary : .primary)
                }
                .padding(.leading, CGFloat(max(block.depth - 1, 0)) * 22)
                .padding(.leading, block.quoted ? 12 : 0)
                .overlay(alignment: .leading) {
                    if block.quoted { Capsule().fill(Color(.separator)).frame(width: 3) }
                }
            }
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func content(_ block: MarkdownBlock) -> some View {
        switch block.kind {
        case .paragraph: Text(block.text)
        case .heading(let level):
            Text(block.text).font(level == 1 ? .title2.bold() : level == 2 ? .title3.bold() : .headline)
                .padding(.top, 4).accessibilityAddTraits(.isHeader)
        case .rule: Divider()
        case .code:
            ScrollView(.horizontal) {
                Text(block.text).font(.system(.footnote, design: .monospaced)).padding(12)
            }
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
        case .table(let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .topLeading, horizontalSpacing: 16, verticalSpacing: 8) {
                    ForEach(rows.indices, id: \.self) { row in
                        GridRow {
                            ForEach(rows[row].indices, id: \.self) { column in
                                TableCell { Text(rows[row][column]).fontWeight(row == 0 ? .semibold : .regular) }
                            }
                        }
                        if row < rows.count - 1 { Divider().gridCellUnsizedAxes(.horizontal) }
                    }
                }
                .font(.subheadline).padding(12)
            }
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
        }
    }
}

/// One text of a table: as wide as the text, at most 220 points, and as tall as it is at that width.
/// The sideways scroll view offers a table no width. A frame with only a maximum passes that on, so the
/// rows would get the height of one line and the wrapped text would run over its neighbours.
private struct TableCell: Layout {
    private let limit = ProposedViewSize(width: 220, height: nil)

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews[0].sizeThatFits(limit)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, proposal: limit)
    }
}
