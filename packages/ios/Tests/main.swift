// Checks of the pieces that need no device: event parsing, a live turn, decoding, addresses, model
// ranking, Markdown blocks, a draft, shrinking pictures, reminder alerts and a message's location. Run by
// test.sh as a plain macOS program.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

var failures = 0
func check(_ passed: Bool, _ what: String, line: Int = #line) {
    if !passed { failures += 1; print("FAILED line \(line): \(what)") }
}

func events(_ stream: String) -> [TurnEvent] {
    var parser = SSEParser()
    return Array(stream.utf8).compactMap { parser.feed($0) }.compactMap { TurnEvent(name: $0.name, data: $0.data) }
}

check(events("""
event: turn_started\ndata: {"seq": 1, "turn": 3}\n
: keepalive\n
event: text\ndata: {"turn": 3, "text": "caf\\u00e9 你好: a\\n\\nb"}\n
event: tool_progress\ndata: {"turn": 3, "call_id": "c1"}\n
event: tool_readiness\ndata: {"turn": 3, "call_id": "c1", "message": "Sign in."}\n
event: tool_result\ndata: {"turn": 3, "call_id": "c1", "status": "ok"}\n
event: turn_failed\ndata: {"turn": 3, "error_code": "runtime_failed", "reason": "runtime failed"}\n
event: text\ndata: {"text": "cut off
""") == [.started(turn: 3), .text("café 你好: a\n\nb"), .toolStarted(call: "c1"),
         .readiness(call: "c1", message: "Sign in."), .toolEnded(call: "c1"), .finished],
      "a turn's events, with comments skipped and an unfinished event dropped")

let transcript = try AgentAPI.decoder.decode(Transcript.self, from: Data("""
{"id": "x", "runtime": "codex-local", "model": "m", "effort": "high", "created_at": "2026-01-02T03:04:05.123456+00:00",
 "next_actor": "user", "messages": [{"turn": 1, "role": "user", "text": "hi", "status": "failed",
 "error_code": "runtime_not_logged_in", "reason": "login required"}],
 "turns": [{"turn": 1, "model": null, "effort": null, "dismissed": true, "usage": null}]}
""".utf8))
check(transcript.messages[0].reason == "login required" && transcript.messages[0].errorCode == "runtime_not_logged_in"
      && transcript.turns[0].dismissed, "a failed, dismissed turn")
check(transcript.modelName == nil && transcript.turns[0].modelName == nil, "a chat from a server that sends no model names")
let named = try AgentAPI.decoder.decode(Transcript.self, from: Data("""
{"model": "opus", "model_name": "Opus 5.6", "effort": "high", "messages": [],
 "turns": [{"turn": 1, "model": "opus", "model_name": "Opus", "effort": "high", "dismissed": false}]}
""".utf8))
check(named.model == "opus" && named.modelName == "Opus 5.6" && named.turns[0].modelName == "Opus", "model names beside their IDs")
let listed = try AgentAPI.decoder.decode(Conversation.self, from: Data("""
{"id": "x", "runtime": "r", "model": "m", "model_name": "M 1", "effort": "e", "created_at": "2026-01-02T03:04:05.123456+00:00", "preview": "p"}
""".utf8))
check(listed.date.map { Int($0.timeIntervalSince1970) } == 1767323045, "the server's microsecond timestamps")
check(listed.modelName == "M 1", "a listed chat's model name")

func list(_ chat: String, _ extra: String) throws -> ConversationList {
    try AgentAPI.decoder.decode(ConversationList.self, from: Data(#"{"conversations": [{"id": "x", "runtime": "r", "model": "m", "effort": "e", "created_at": "2026-01-02T03:04:05.123456+00:00", "preview": null\#(chat)}]\#(extra)}"#.utf8))
}
let joinable = try list(#", "running": true"#, #", "follow": true"#), older = try list("", "")
check(joinable.follow == true && joinable.conversations[0].running == true, "a list from a server whose turns can be joined")
check(older.follow == nil && older.conversations[0].running == nil, "a list from an older server")
let titled = try list(#", "title": "Flat bike tire""#, ""), untitled = try list(#", "title": null"#, "")
check(titled.conversations[0].title == "Flat bike tire" && untitled.conversations[0].title == nil, "titles from the server")
func shownName(_ title: String?, _ preview: String?) -> String? {
    var chat = older.conversations[0]
    (chat.title, chat.preview) = (title, preview)
    return chat.name
}
check([shownName("t", "p"), shownName("t", nil), shownName(nil, "p"), shownName("", "p"), shownName(nil, nil), shownName("", "")] == ["t", "t", "p", "p", nil, nil], "a chat's title, else its preview")
let taking = try list("", #", "picture_limits": {"count": 4, "bytes": 1048576}"#)
check(taking.pictureLimits == PictureLimits(count: 4, bytes: 1048576) && older.pictureLimits == nil, "whether a server takes pictures")
check([0, 1, 4].allSatisfy { PictureLimits.refusal($0, taking.pictureLimits) == nil } && PictureLimits.refusal(0, nil) == nil, "messages the server takes")
check(PictureLimits.refusal(6, taking.pictureLimits)?.contains("at most 4 pictures. Remove 2") == true, "too many pictures say how many to remove")
check(PictureLimits.refusal(1, nil)?.contains("cannot take pictures") == true, "no picture goes to an older server")

let pictured = try AgentAPI.decoder.decode(Transcript.self, from: Data("""
{"model": "m", "effort": "e", "turns": [], "messages": [
 {"turn": 1, "role": "user", "text": "", "status": "completed", "error_code": null, "reason": null, "pictures": ["1-1.jpg", "1-2.jpg"]},
 {"turn": 2, "role": "user", "text": "hi", "status": "running", "error_code": null, "reason": null}]}
""".utf8))
check(pictured.messages.map(\.pictures) == [["1-1.jpg", "1-2.jpg"], nil], "messages with and without pictures")

// A live turn across its streams.
func apply(_ live: inout LiveTurn, _ stream: UUID, _ events: [TurnEvent]) -> Bool {
    events.map { live.apply($0, from: stream) }.allSatisfy { $0 }
}
var live = LiveTurn(userText: "hi", model: "m", effort: "low")
let first = live.stream
check(apply(&live, first, [.started(turn: 2), .text("one "), .text("two ")]) && live.turn == 2 && live.text.isEmpty, "text waits to be shown")
live.show()
_ = live.apply(.text("lost"), from: first)
let second = live.join()
live.show()
live.end(first)
check(live.text == "one two " && !live.ended && !live.started, "a retired stream's late text and end change nothing")
check(apply(&live, second, [.started(turn: 2)]) && live.text == "one two " && live.started, "the text stays until the new stream has some")
check(apply(&live, first, [.text("stale"), .finished]) && !live.finished, "a retired stream's events are ignored")
_ = apply(&live, second, [.text("one two three "), .text("four")])
live.show()
_ = live.apply(.text(" five"), from: second)
live.end(second)
check(live.text == "one two three four five" && live.ended, "a joined stream shows the reply once, then goes on")
let third = live.join()
check(!live.apply(.started(turn: 3), from: third) && live.turn == 2, "a stream of another turn is reported")

// An unanswered message and the saved ones it may be.
let unanswered = LiveTurn(userText: "", pictures: 2, model: nil, effort: nil, after: 0)
check(pictured.messages.map(unanswered.mayBe) == [true, false], "a finished message with the same text and number of pictures may be it")
check(!LiveTurn(userText: "", pictures: 1, model: nil, effort: nil).mayBe(pictured.messages[0]), "another number of pictures is another message")
check(!LiveTurn(userText: "", pictures: 2, model: nil, effort: nil, after: 1).mayBe(pictured.messages[0]), "an earlier message is not it")
check(!LiveTurn(userText: "", pictures: 2, model: nil, effort: nil, turn: 3).mayBe(pictured.messages[0]), "an answered message is known by its number")

var waiting = LiveTurn(userText: "hi", model: nil, effort: nil, turn: 1)
let calls = waiting.stream
_ = apply(&waiting, calls, [.started(turn: 1), .toolStarted(call: "a"), .readiness(call: "a", message: "Sign in to A."),
                            .toolStarted(call: "b"), .readiness(call: "b", message: "Sign in to B."), .readiness(call: "b", message: "Approve B.")])
check(waiting.prompts.map(\.message) == ["Sign in to A.", "Approve B."], "each waiting call shows its latest prompt")
_ = waiting.apply(.toolEnded(call: "a"), from: calls)
check(waiting.prompts.map(\.message) == ["Approve B."], "one result leaves the other prompt")
_ = waiting.apply(.started(turn: 1), from: waiting.join())
check(waiting.calls.isEmpty, "joining again starts from the calls the server lists")

var calling = LiveTurn(userText: "hi", model: nil, effort: nil, turn: 1)
let weather = TurnEvent.callStarted(call: "a", tool: "Weather", skill: nil, at: 4)
_ = apply(&calling, calling.stream, [.started(turn: 1), .text("ab🙂"), weather])
check(calling.text == "ab🙂" && calling.bubbles.map(\.outcome) == [nil], "a call shows after the text that came before it")
let rejoined = calling.join()
_ = apply(&calling, rejoined, [.started(turn: 1), .text("ab🙂cd"), weather, .callEnded(call: "a", outcome: "completed")])
check(replyParts(calling.text, calling.bubbles) == [.text("ab🙂"), .call(calling.bubbles[0], count: 1), .text("cd")]
      && calling.bubbles[0].outcome == "completed", "joining again repeats each call once, in its place")

func catalog(_ extra: String) throws -> Catalog {
    try AgentAPI.decoder.decode(Catalog.self, from: Data(#"{"runtime": "r", "status": "ok", "reason": null, "models": []\#(extra)}"#.utf8))
}
check(try catalog("").older == nil, "a server without older models")
check(try catalog(#", "older": [{"id": "old", "label": "Old", "resolved_id": null, "family": null, "efforts": ["low"], "default_effort": null}]"#)
    .older?.first?.efforts == ["low"], "a model that is no longer offered")

for (typed, expected) in [("my-mac.example.ts.net:8443", "https://my-mac.example.ts.net:8443/"),
                          (" https://my-mac.example.ts.net/#/c/12 ", "https://my-mac.example.ts.net/"),
                          ("", nil), ("ftp://x", nil), ("two words", nil)] {
    check(AgentAPI.address(typed)?.absoluteString == expected, "address \(typed)")
}
let refusal = AgentAPI(server: AgentAPI.address("my-mac.example.ts.net")!)
    .refusal(403, Data(#"{"error": {"code": "host_not_allowed", "message": "no"}}"#.utf8))
check(refusal.refused && refusal.message.contains("--allow-host my-mac.example.ts.net"), "a refused host name says how to allow it")

func model(_ id: String, _ label: String) -> CatalogModel {
    CatalogModel(id: id, label: label, resolvedId: nil, efforts: ["low", "high"], defaultEffort: "high")
}
let models = [model("a-opus", "Opus"), model("a-sonnet", "Sonnet"), model("opus", "Old")]
check(rankModels(models, "opus").map(\.id) == ["a-opus", "opus"], "exact matches in catalog order")
check(rankModels(models, "snt").map(\.id) == ["a-sonnet"], "letters in order")
let opus = model("opus", "Opus 5.6")
check(opus.isCurrent("opus", name: "Opus 5.6") && opus.isCurrent("opus", name: "Opus") && !opus.isCurrent("opus", name: "Opus 5.5")
      && !opus.isCurrent("claude-opus-5-6", name: "Opus 5.6"), "a chat on an earlier version of a plain name")
check(plainName("opus") == "Opus" && plainName("gpt-7") == nil, "plain names")
check(models[0].effort(for: "max") == "high" && models[0].effort(for: "low") == "low", "effort fitting")

let blocks = MarkdownBlock.parse("""
# Title
One **bold**
line https://example.com/a?b=1 and `https://code.example`

3. three
   - nested
4. four

> quoted

```swift
let x = 1

let y = 2
```

| A | B |
|---|---|
| 1 |   |
| 3 | [four](javascript:x) |

---
<b>raw</b>
""")
func text(_ block: MarkdownBlock) -> String { String(block.text.characters) }
check(blocks.map(\.id) == Array(blocks.indices), "stable block ids")
check(blocks[0].kind == .heading(1) && text(blocks[0]) == "Title", "heading")
check(text(blocks[1]) == "One bold\nline https://example.com/a?b=1 and https://code.example", "a line break is kept")
check(blocks[1].text.runs.compactMap(\.link).map(\.absoluteString) == ["https://example.com/a?b=1"], "a bare address is tappable, code is not")
check(blocks[2...4].map(\.marker) == ["3.", "•", "4."] && blocks[2...4].map(\.depth) == [1, 2, 1], "nested lists")
check(blocks[5].quoted, "quote")
check(blocks[6].kind == .code && text(blocks[6]) == "let x = 1\n\nlet y = 2", "code block")
if case .table(let rows) = blocks[7].kind {
    check(rows.map { $0.map { String($0.characters) } } == [["A", "B"], ["1", ""], ["3", "four"]], "table with an empty cell")
    check(rows[2][1].runs.allSatisfy { $0.link == nil }, "an unsafe link is not tappable")
} else { check(false, "table") }
check(blocks[8].kind == .rule, "rule")
check(blocks.last.map(text)?.contains("<b>raw</b>") == true, "raw HTML shows as text")

// Tool calls in a reply.
func call(_ tool: String, _ outcome: String?, _ at: Int) -> ToolCall { ToolCall(tool: tool, outcome: outcome, at: at) }
let rain = call("Weather", "completed", 4)
check(replyParts("ab🙂cd", [rain]) == [.text("ab🙂"), .call(rain, count: 1), .text("cd")], "a call at its place, counted in UTF-16")
check(replyParts("ab🙂cd", [rain, rain]) == [.text("ab🙂"), .call(rain, count: 2), .text("cd")], "equal neighbours share a bubble")
check(replyParts("abcdef", [rain, call("Weather", "failed", 4), call("Weather", "failed", 5)]).count == 6, "another outcome or place is another bubble")
check(replyParts(nil, [call("Maps", nil, 0), call("Maps", nil, 0)]).count == 2, "open calls never share one, and need no text")
check(replyParts("ab", [rain]) == [.text("ab"), .call(rain, count: 1)], "a place past the end is the end")
check(replyParts("ab", []) == [.text("ab")] && replyParts("", []).isEmpty, "a reply without calls")
check([nil, "completed", "failed", "cancelled", "uncertain"].map { call("Maps", $0, 0).line() }
      == ["Calling tool Maps…", "Tool Maps succeeded", "Tool Maps failed", "Tool Maps stopped", "Tool Maps interrupted, result unknown"], "every line")
check(rain.line(count: 3) == "Tool Weather succeeded (3 calls)", "the number of calls")
func load(_ skill: String, _ outcome: String?) -> ToolCall { ToolCall(tool: "Skill", skill: skill, outcome: outcome, at: 0) }
check([nil, "completed", "failed", "cancelled", "uncertain"].flatMap { [load("weather", $0).line(), load("", $0).line()] }
      == ["Loading skill: weather", "Loading skill", "Skill loaded: weather", "Skill loaded", "Skill failed: weather", "Skill failed",
          "Skill stopped: weather", "Skill stopped", "Skill interrupted, result unknown: weather", "Skill interrupted, result unknown"],
      "every line of a skill load, with and without its name")
let loads = ["weather", "weather", "route-planning", ""].map { load($0, "completed") }
check(replyParts(nil, loads) == [.call(loads[0], count: 2), .call(loads[2], count: 1), .call(loads[3], count: 1)], "only loads of one skill share a bubble")

var question = Question()
func answer(_ sharing: Sharing) { question.answered(sharing) }
check(question.put(.unasked) && !question.put(.unasked), "asked once, not at every key while the question shows")
answer(.on)
check(!question.put(.on), "no question once allowed")
answer(.unasked)  // the Allow Once ended, with no message box on screen
check(question.put(.unasked), "the next tap into a box asks again")
question.returned()  // left without an answer
check(question.put(.unasked), "an unanswered question is put again after coming back")
answer(.refused)
check(!question.put(.refused) && !question.put(.off), "no second question after Don't Allow or Off")

check(transcript.turns[0].calls == nil, "a turn from a server that does not report calls")
let called = try AgentAPI.decoder.decode(TurnInfo.self, from: Data("""
{"turn": 1, "model": "m", "effort": "e", "dismissed": false, "usage": null,
 "calls": [{"tool": "Weather", "outcome": "completed", "at": 4}, {"tool": "Hotel search", "outcome": null, "at": 9},
           {"tool": "Skill", "skill": "weather", "outcome": "completed", "at": 0}, {"tool": "Skill", "skill": "", "outcome": "failed", "at": 0}]}
""".utf8))
check(called.calls == [rain, call("Hotel search", nil, 9), load("weather", "completed"), load("", "failed")], "a turn's saved calls and skill loads")

let callEvents = events("""
event: call_started\ndata: {"turn": 1, "call_id": "a", "tool": "Weather", "at": 4}\n
event: call_started\ndata: {"turn": 1, "call_id": "b", "tool": "Maps", "at": 6}\n
event: call_started\ndata: {"turn": 1, "call_id": "s", "tool": "Skill", "skill": "weather", "at": 6}\n
event: call_ended\ndata: {"turn": 1, "call_id": "a", "outcome": "failed"}\n
event: call_ended\ndata: {"turn": 1, "call_id": "unseen", "outcome": "completed"}\n\n
""")
check(callEvents.count == 5, "both call events")
var bubbles: [ToolCall] = []
for event in callEvents { bubbles.apply(event) }
check(bubbles == [ToolCall(id: "a", tool: "Weather", outcome: "failed", at: 4), ToolCall(id: "b", tool: "Maps", at: 6), ToolCall(id: "s", tool: "Skill", skill: "weather", at: 6)],
      "a live call has the server's place and its own outcome, and an unseen one is ignored")
check(replyParts("ab🙂cd", bubbles) == [.text("ab🙂"), .call(bubbles[0], count: 1), .text("cd"), .call(bubbles[1], count: 1), .call(bubbles[2], count: 1)],
      "a live call is placed even when later text came first")

// Thinking: one API turn whose first response is text, a call, thinking and another call.
let sharedStart = events("""
event: turn_started\ndata: {"seq": 1, "turn": 1}\n
event: text\ndata: {"turn": 1, "text": "🙂"}\n
event: thinking\ndata: {"turn": 1, "index": 0, "at": 2, "after": 1, "text": "AB"}\n\n
""")
let sharedRest = events("""
event: thinking\ndata: {"turn": 1, "index": 0, "at": 2, "after": 1, "text": "D"}\n
event: call_started\ndata: {"turn": 1, "call_id": "a", "tool": "Weather", "at": 2}\n
event: call_ended\ndata: {"turn": 1, "call_id": "a", "outcome": "completed"}\n
event: call_started\ndata: {"turn": 1, "call_id": "b", "tool": "Weather", "at": 2}\n
event: call_ended\ndata: {"turn": 1, "call_id": "b", "outcome": "completed"}\n
event: thinking\ndata: {"turn": 1, "index": 1, "at": 2, "after": 2, "text": "EF"}\n
event: text\ndata: {"turn": 1, "text": "Done."}\n\n
""")
func block(_ index: Int?, _ text: String, _ at: Int, _ after: Int) -> Thinking { Thinking(index: index, text: text, at: at, after: after) }
check(sharedStart.last == .thinking(block(0, "AB", 2, 1)) && sharedRest.count == 7, "thinking events")
/// The parts with each call as its tool and number.
func outline(_ parts: [ReplyPart]) -> [String] {
    parts.map { part in
        switch part {
        case .text(let text): "text \(text)"
        case .call(let call, let count): "\(call.tool) \(count)"
        case .thinking(let text): "thinking \(text)"
        }
    }
}
let sharedParts = ["text 🙂", "Weather 1", "thinking ABCD", "Weather 1", "thinking EF", "text Done."]

var thinker = LiveTurn(userText: "hi", model: nil, effort: nil, turn: 1)
func thinkerParts() -> [String] { outline(replyParts(thinker.text, thinker.bubbles, thinker.thinking)) }
_ = apply(&thinker, thinker.stream, sharedStart)
check(thinker.thinking.isEmpty, "thinking waits to be shown, as text does")
thinker.show()
check(thinkerParts() == ["text 🙂", "thinking AB"], "live thinking whose call is not known yet follows the text")
let summary: [TurnEvent] = [.started(turn: 1), .text("🙂"), .thinking(block(0, "ABC", 2, 1))]
_ = apply(&thinker, thinker.join(), summary)  // lost at once
let rejoining = thinker.join()
_ = apply(&thinker, rejoining, [summary[0], summary[1]])
thinker.show()
check(thinkerParts() == ["text 🙂", "thinking AB"], "a card stays until the joined stream repeats it")
_ = apply(&thinker, rejoining, [summary[2]] + sharedRest)
thinker.show()
check(thinkerParts() == sharedParts, "after two joins each piece is there once, in its place")
// Joined again after all of it was shown: at every step of the repetition, and when it breaks off there,
// the parts are the ones already shown.
let repeated: [TurnEvent] = [.started(turn: 1), .text("🙂Done."), .thinking(block(0, "ABCD", 2, 1))] + sharedRest[1...4] + [.thinking(block(1, "EF", 2, 2))]
for count in 1...repeated.count {
    var broken = thinker
    let stream = broken.join()
    for event in repeated.prefix(count) {
        _ = broken.apply(event, from: stream)
        broken.show()
        check(outline(replyParts(broken.text, broken.bubbles, broken.thinking)) == sharedParts, "the parts stay as they are while they are repeated (\(count))")
    }
    broken.end(stream)
    check(outline(replyParts(broken.text, broken.bubbles, broken.thinking)) == sharedParts, "and when that breaks off after event \(count)")
    let next = broken.join()
    _ = apply(&broken, next, repeated + [.text(" Bye."), .finished])
    broken.end(next)
    check(outline(replyParts(broken.text, broken.bubbles, broken.thinking)) == sharedParts.dropLast() + ["text Done. Bye."], "the next stream goes on")
}

var silent = LiveTurn(userText: "hi", model: nil, effort: nil, turn: 1)
_ = apply(&silent, silent.stream, [.started(turn: 1), .thinking(block(0, "A", 0, 0))])
silent.show()
check(silent.thinking.map(\.text) == ["A"] && silent.text.isEmpty, "a stream with only thinking shows it")
_ = apply(&silent, silent.join(), [.started(turn: 1), .thinking(block(0, "AB", 0, 0)), .thinking(block(0, "C", 0, 0))])
silent.show()
check(silent.thinking.map(\.text) == ["ABC"], "and again after joining")

let thoughtful = try AgentAPI.decoder.decode(TurnInfo.self, from: Data("""
{"turn": 1, "model": "m", "effort": "e", "dismissed": false, "usage": null,
 "calls": [{"tool": "Weather", "outcome": "completed", "at": 2}, {"tool": "Weather", "outcome": "completed", "at": 2}],
 "thinking": [{"text": "ABCD", "at": 2, "after": 1}, {"text": "EF", "at": 2, "after": 2}]}
""".utf8))
check(thoughtful.thinking == [block(nil, "ABCD", 2, 1), block(nil, "EF", 2, 2)] && called.thinking == nil, "a turn's saved thinking, absent on an older server")
check(outline(replyParts("🙂Done.", thoughtful.calls!, thoughtful.thinking!)) == sharedParts, "saved thinking is in the same places")
check(outline(replyParts("🙂Done.", thoughtful.calls!)) == ["text 🙂", "Weather 2", "text Done."], "hidden thinking leaves the calls grouped as before")
let oneCall = [call("Weather", "completed", 2)]
check(outline(replyParts("🙂Done.", oneCall, [block(nil, "ABCD", 2, 0), block(nil, "EF", 2, 1)]))
      == ["text 🙂", "thinking ABCD", "Weather 1", "thinking EF", "text Done."], "thinking on both sides of one call")
check(outline(replyParts("ab", [], [block(nil, " A\n", 0, 0), block(nil, "\n\n", 1, 0), block(nil, "B", 0, 0)])) == ["thinking A\n\nB", "text ab"], "neighbours share a card, and a blank one is skipped")
check(outline(replyParts(nil, oneCall, [block(nil, "A", 9, 1)])) == ["Weather 1", "thinking A"], "a turn without a reply keeps its thinking")

let quiet = inlineMarkdown("**Plan**\n  - see [this](https://example.com) and `x`\n```\na\nb\n```")
check(String(quiet.characters) == "Plan\n  - see this and x\n```\na\nb\n```", "thinking keeps its lines: \(String(quiet.characters).debugDescription)")
check(quiet.runs.allSatisfy { $0.link == nil } && quiet.runs.first?.inlinePresentationIntent == .stronglyEmphasized, "with emphasis, and nothing tappable")

let draft = Draft()
draft.text = "first"
check(draft.take() == "first" && draft.isBlank, "sending takes the text and empties the box")
draft.text = "typed since"
draft.giveBack("first")
check(draft.text == "first\n\ntyped since", "an unsent message comes back in front of what was typed since")

// Reminders: their order, and the alerts they need.
let noon = Date(server: "2026-12-29T12:00:00-08:00")!
func reminder(_ id: String, _ minutes: Double, _ status: String = "open", text: String = "Stretch") -> Reminder {
    Reminder(id: id, text: text, due: noon + minutes * 60, status: status)
}
let due = try AgentAPI.decoder.decode(ReminderList.self, from: Data("""
{"list": "s", "version": 4, "reminders": [
 {"id": "a", "text": "Stretch", "notes": null, "due": "2026-12-29T12:05:00-08:00", "timezone": "America/Los_Angeles", "status": "open", "revision": 1},
 {"id": "b", "text": "Stretch", "notes": "", "due": "2026-12-30T04:50:00.000+08:00", "timezone": "Asia/Shanghai", "status": "completed", "revision": 2}]}
""".utf8)).reminders
check(due.map(\.due) == [noon + 300, noon + 3000] && due.map(\.isDone) == [false, true], "a list of reminders, each a moment in its own zone")
let sent = AgentAPI.moment(noon, in: TimeZone(identifier: "Asia/Shanghai")!)
check(sent["due"] as? String == "2026-12-30T04:00:00+08:00" && sent["timezone"] as? String == "Asia/Shanghai", "a picked time goes with its zone")

let sections = ReminderSections([reminder("late", -60), reminder("later", 90), reminder("soon", 5), reminder("just", -1), reminder("done", 5, "completed")], now: noon)
check(sections.upcoming.map(\.id) == ["soon", "later"] && sections.passed.map(\.id) == ["just", "late"] && sections.done.map(\.id) == ["done"], "upcoming by time, then the latest passed, then done")

let alerts = [reminder("same", 5), reminder("moved", 5), reminder("done", 5), reminder("gone", 5)].map(\.alert)
let kept = [reminder("same", 5), reminder("moved", 9), reminder("done", 5, "completed"), reminder("new", 7), reminder("past", -1)]
let changes = AlertChanges(kept, set: alerts, shown: [], now: noon)
check(changes.add == [reminder("new", 7).alert, reminder("moved", 9).alert] && changes.remove == ["done", "gone"], "alerts follow the list; an unchanged one stays, and a passed one gets none")
let after = AlertChanges([reminder("rang", -1), reminder("edited", -1, text: "Walk"), reminder("done", -1, "completed")], set: [],
                         shown: ["rang", "edited", "done", "gone"].map { reminder($0, -1).alert }, now: noon)
check(after.add.isEmpty && after.clear == ["edited", "done", "gone"], "Notification Center keeps only what is still open and unchanged")
let many = (1...70).map { reminder("r\($0)", Double($0)) }
let full = AlertChanges(many, set: many.suffix(60).map(\.alert), shown: [], now: noon)
check(full.add.map(\.id) == (1...10).map { "r\($0)" } && full.remove == (61...70).map { "r\($0)" }, "only the soonest 60 are set, and a later one makes room")
check(ReminderChange(done: true).body.keys.sorted() == ["status"] && ReminderChange(due: noon).body.keys.sorted() == ["due", "timezone"], "an edit sends only what changed")

// Where a message says it was written: the landmark is the Space Needle.
let writtenAt = Date(timeIntervalSince1970: 1_798_532_102)
func origin(_ sharing: Sharing, age: TimeInterval?, failed: Bool = false) -> NSDictionary {
    let position = age.map { _ in Position(latitude: 47.6205, longitude: -122.3493, accuracy: 35, at: writtenAt) }
    return originFields(kind: "iphone", sharing, position, failed: failed, now: writtenAt + (age ?? 0),
                        zone: TimeZone(identifier: "America/Los_Angeles")!)["location"] as! NSDictionary
}
let fresh: NSDictionary = ["latitude": 47.6205, "longitude": -122.3493, "accuracy_m": 35.0,
                          "at": "2026-12-29T08:15:02Z", "time_zone": "America/Los_Angeles"]
check(origin(.on, age: 0) == fresh && origin(.on, age: 120, failed: true) == fresh, "a position up to 2 minutes old goes with a message")
check(origin(.on, age: 121) == ["unavailable": "not_ready"] && origin(.on, age: nil) == ["unavailable": "not_ready"], "an older one never does")
check(origin(.on, age: nil, failed: true) == ["unavailable": "failed"], "the phone could not find its position")
check(origin(.off, age: 0) == ["unavailable": "off"] && origin(.refused, age: 0) == ["unavailable": "not_allowed"]
      && origin(.unasked, age: 0) == ["unavailable": "not_allowed"], "no position after a choice of Off or without permission")
let permissions: [Bool?] = [nil, false, true]
check([nil, true].allSatisfy { choice in permissions.map { Sharing(choice: choice, allowed: $0) } == [.unasked, .refused, .on] },
      "never chosen is like on: iOS is asked only while it has no answer")
check(permissions.allSatisfy { Sharing(choice: false, allowed: $0) == .off }, "a saved Off stays off and never asks")
check(originFields(kind: "ipad", .off, nil)["device"] as? NSDictionary == ["kind": "ipad", "client": "app"], "the device is named")

let one = Data([1]), two = Data([2])
let album = Draft()
check(!album.isReady, "an empty box has nothing to send")
album.pictures = [one]
check(album.isReady && album.isBlank, "a picture needs no text")
album.preparing = 1
check(!album.isReady, "a picture still being prepared is waited for")
album.preparing = 0
check(album.take() == "" && album.takePictures() == [one] && !album.isReady, "sending takes the pictures")
album.text = "typed since"
album.pictures = [two]
album.giveBack("", pictures: [one])
check(album.text == "typed since" && album.pictures == [one, two], "unsent pictures come back in front, without adding to the text")
album.pictures = [one, two, one]
album.remove(one, at: 2)
check(album.pictures == [one, two], "the tapped one of two equal pictures is removed")
album.remove(one, at: 1)
album.remove(one, at: 2)
check(album.pictures == [one, two], "a place that no longer holds the picture is left alone")

/// A JPEG whose upper half, as stored, is red and whose lower half is blue.
func photo(_ width: Int, _ height: Int, _ properties: [CFString: Any] = [:]) -> Data {
    let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height / 2))
    context.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
    context.fill(CGRect(x: 0, y: height / 2, width: width, height: height - height / 2))
    let data = NSMutableData()
    let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, context.makeImage()!, properties as CFDictionary)
    CGImageDestinationFinalize(destination)
    return data as Data
}
func properties(_ jpeg: Data) -> [CFString: Any] {
    CGImageSourceCopyPropertiesAtIndex(CGImageSourceCreateWithData(jpeg as CFData, nil)!, 0, nil) as! [CFString: Any]
}
func size(_ jpeg: Data?) -> [Int]? {
    jpeg.map(properties).map { [$0[kCGImagePropertyPixelWidth] as! Int, $0[kCGImagePropertyPixelHeight] as! Int] }
}
/// Whether the middle of the left edge is red.
func redLeft(_ jpeg: Data) -> Bool {
    let image = CGImageSourceCreateImageAtIndex(CGImageSourceCreateWithData(jpeg as CFData, nil)!, 0, nil)!
    var pixel = [UInt8](repeating: 0, count: 4)
    let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    context.draw(image, in: CGRect(x: -10, y: -image.height / 2, width: image.width, height: image.height))
    return pixel[0] > 200 && pixel[2] < 50
}
let mebibyte = 1_048_576
let large = PictureCoder.jpeg(from: photo(4000, 3000), limit: mebibyte)
check(size(large) == [2000, 1500] && large!.count <= mebibyte, "a large picture is shrunk")
check(size(PictureCoder.jpeg(from: photo(400, 300), limit: mebibyte)) == [400, 300], "a small one is not enlarged")
check(PictureCoder.jpeg(from: Data("no picture".utf8), limit: mebibyte) == nil, "a file that is not a picture")
let quality = PictureCoder.jpeg(from: photo(4000, 3000), limit: large!.count - 1)
check(quality.map { $0.count < large!.count } == true && size(quality) == [2000, 1500], "a lower limit costs quality, not size")
// Tag 8: stored lying down, shown after a quarter turn to the left, which puts the stored top on the left.
let tagged = photo(4000, 3000, [kCGImagePropertyOrientation: 8, kCGImagePropertyExifDictionary: [kCGImagePropertyExifLensModel: "Lens"],
    kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFModel: "Camera"],
    kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 1.5, kCGImagePropertyGPSLatitudeRef: "N"]])
let upright = PictureCoder.jpeg(from: tagged, limit: mebibyte)!
check(size(upright) == [1500, 2000] && redLeft(upright), "a photo is turned upright")
check(properties(tagged)[kCGImagePropertyGPSDictionary] != nil && properties(upright)[kCGImagePropertyGPSDictionary] == nil
      && properties(upright)[kCGImagePropertyOrientation] == nil && upright.range(of: Data("Lens".utf8)) == nil && upright.range(of: Data("Camera".utf8)) == nil
      && tagged.range(of: Data("Lens".utf8)) != nil && tagged.range(of: Data("Camera".utf8)) != nil, "its location, camera and turn are not in the copy")

let translate = Draft()
translate.text = "Translate into English:"
translate.add(spoken: "我明天十点要去 Palo Alto 开会")
check(translate.text == "Translate into English:\n我明天十点要去 Palo Alto 开会", "spoken text goes on a new line after what was typed")
let empty = Draft()
empty.add(spoken: "hi")
check(empty.text == "hi", "spoken text in an empty box")

// A recording, from Record until its text is in a message box. This microphone writes a fixed file.
@MainActor final class MadeUpMicrophone: Microphone {
    var permitted = true
    func allowed() async -> Bool { permitted }
    func start(_ file: URL) throws { try Data("sound".utf8).write(to: file) }
    func stop() {}
    var peak: Float?
    var input: String? { nil }
}

/// Readings for the level bar, 10 for a second, that go up and down by a few dB.
func wobble(_ middle: Float, by: Float = 3, _ count: Int = 50) -> [Float] {
    (0..<count).map { middle + by * [0, 1, -0.6, 0.3, -1, 0.7, -0.2][$0 % 7] }
}
func bar(_ readings: [Float]) -> [Double] {
    var meter = VoiceMeter()
    return readings.map { meter.level($0) }
}
let silence = [Float](repeating: -160, count: 10)
check(bar(silence).allSatisfy { $0 == 0 }, "no bar in digital silence")
for noise: Float in [-70, -55, -45, -38] {
    let room = wobble(noise)
    check(bar(room).allSatisfy { $0 == 0 }, "no bar in room noise of \(noise) dB")
    check(bar(silence + room + silence + room).allSatisfy { $0 == 0 }, "digital silence does not count as the room, \(noise) dB")
    // Speech here has a pause of 0.3 s in every 1.5 s.
    func speech(_ peak: Float) -> [Float] { (0..<4).flatMap { _ in wobble(peak, 12) + wobble(noise, 3) } }
    let quiet = bar(room + speech(-28)).dropFirst(room.count), normal = bar(room + speech(-18)).dropFirst(room.count)
    check(quiet.filter { $0 > 0 }.count == 4 * 12 && quiet.max()! > 0.25, "quiet speech moves the bar over \(noise) dB")
    check(normal.filter { $0 > 0.3 }.count >= 4 * 11, "normal speech fills more of it over \(noise) dB")
}
check(bar(wobble(-28, 100)).allSatisfy { $0 > 0 }, "quiet speech from the first reading, without a pause for 10 s")
let louder = bar(wobble(-55) + wobble(-40, 100))
check(louder[50] > 0 && louder.dropFirst(50 + 30).allSatisfy { $0 == 0 }, "more noise during the recording: empty again after 3 s")
let near = (0..<20).map { $0 % 2 == 0 ? Float(-43) : -41 }  // over a room of -50 dB
check(bar([-50] + near).allSatisfy { $0 == 0 }, "sound around the start does not show the bar")
check(bar([-50, -30] + near).dropFirst().allSatisfy { $0 > 0 }, "nor empty it")
check(bar([0, 3]).allSatisfy { $0 == 1 } && bar([-1])[0] < 1, "full only at 0 dB")

let folder = URL(filePath: "dist/voice-checks")
try? FileManager.default.removeItem(at: folder)
let microphone = MadeUpMicrophone(), voice = Voice(microphone: microphone, folder: folder)
var fileKept: Bool { FileManager.default.fileExists(atPath: voice.file.path) }
let chatA = Draft(), chatB = Draft()

microphone.permitted = false
await voice.record()
if case .blocked(let why) = voice.state { check(why.contains("Settings"), "a refused microphone says where to allow it") } else { check(false, "refused") }
microphone.permitted = true
await voice.record()
check(voice.isRecording && !voice.canRecord && fileKept, "recording")
check(voice.readLevel() == nil, "no level while it is interrupted")
microphone.peak = -28
let freshLevel = voice.readLevel()!
microphone.peak = -55
check(freshLevel > 0 && voice.readLevel() == 0, "sound, then the room")
microphone.peak = -28
check(voice.readLevel()! > freshLevel, "the bar starts lower in a quiet room")
microphone.peak = nil
check(voice.readLevel() == nil, "interrupted again")
check(wobble(-38).allSatisfy { microphone.peak = $0; return voice.readLevel() == 0 }, "no bar in a louder room after the interruption")
microphone.peak = -55
check(voice.readLevel() == 0, "a quiet room at the end")
microphone.peak = -28
voice.delete()
await voice.record()
check(voice.readLevel() == freshLevel, "each recording starts afresh")
check(try voice.file.deletingLastPathComponent().resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true, "no backup of it")
voice.shown = chatA
await voice.write(into: chatA) { check(try Data(contentsOf: $0) == Data("sound".utf8) && voice.state == .working, "the recording is handed over"); return "one" }?.value
check(chatA.text == "one" && voice.state == .idle && !fileKept, "text into the box on screen, and the recording is gone")

await voice.record()
await voice.write(into: chatA) { _ in voice.shown = chatB; return "two" }?.value
check(chatA.text == "one" && chatB.text.isEmpty && voice.state == .kept(Voice.unplaced) && fileKept && !voice.canRecord, "another box on screen: no text anywhere, the recording stays")
await voice.write(into: chatB) { _ in throw APIError(status: 502, code: "x", message: "Why.") }?.value
check(voice.state == .kept("Your recording was not turned into text. Why.") && fileKept && chatB.text.isEmpty, "a failure gives its reason and keeps the recording")
for blank in ["", "  \n"] {
    await voice.write(into: chatB) { _ in blank }?.value
    check(voice.state == .kept("Your recording was not turned into text. No speech was heard in it.") && fileKept && chatB.text.isEmpty, "an answer without words is a failure")
}
let reopened = Voice(microphone: microphone, folder: folder)
check(reopened.state == .kept(Voice.unplaced), "it is still there after the app was closed")
var asked = 0
let taps = [1, 2].map { _ in voice.write(into: chatB) { _ in asked += 1; return "two" } }
for tap in taps { await tap?.value }
check(taps[1] == nil && asked == 1 && chatB.text == "two" && !fileKept, "two taps on Try again ask once and put the text there once")
check(Voice(microphone: microphone, folder: folder).state == .idle, "nothing is left after the text arrived")

await voice.record()
voice.inFront = false
let answered = voice.write(into: chatB) { _ in "three" }
try await Task.sleep(for: .milliseconds(100))
check(chatB.text == "two" && voice.state == .working && fileKept, "text that arrives while the app is not in front waits, with the recording fileKept")
voice.inFront = true
await answered?.value
check(chatB.text == "two\nthree" && !fileKept, "it is in the box once the app is in front again")
await voice.record()
await voice.write(into: chatB) { _ in throw APIError(status: 502, code: "x", message: "Why.") }?.value
voice.delete()
check(voice.state == .idle && !fileKept && chatB.text == "two\nthree", "Delete removes the recording and leaves the box")
try? FileManager.default.removeItem(at: folder)

print(failures == 0 ? "All checks passed." : "\(failures) failed.")
exit(failures == 0 ? 0 : 1)
