// Checks of the pieces that need no device: event parsing, a live turn, decoding, addresses, model
// ranking, Markdown blocks and reminder alerts. Run by test.sh as a plain macOS program.
import Foundation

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
let listed = try AgentAPI.decoder.decode(Conversation.self, from: Data("""
{"id": "x", "runtime": "r", "model": "m", "effort": "e", "created_at": "2026-01-02T03:04:05.123456+00:00", "preview": "p"}
""".utf8))
check(listed.date.map { Int($0.timeIntervalSince1970) } == 1767323045, "the server's microsecond timestamps")

func list(_ chat: String, _ extra: String) throws -> ConversationList {
    try AgentAPI.decoder.decode(ConversationList.self, from: Data(#"{"conversations": [{"id": "x", "runtime": "r", "model": "m", "effort": "e", "created_at": "2026-01-02T03:04:05.123456+00:00", "preview": null\#(chat)}]\#(extra)}"#.utf8))
}
let joinable = try list(#", "running": true"#, #", "follow": true"#), older = try list("", "")
check(joinable.follow == true && joinable.conversations[0].running == true, "a list from a server whose turns can be joined")
check(older.follow == nil && older.conversations[0].running == nil, "a list from an older server")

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
let weather = TurnEvent.callStarted(call: "a", tool: "Weather", at: 4)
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

check(transcript.turns[0].calls == nil, "a turn from a server that does not report calls")
let called = try AgentAPI.decoder.decode(TurnInfo.self, from: Data("""
{"turn": 1, "model": "m", "effort": "e", "dismissed": false, "usage": null,
 "calls": [{"tool": "Weather", "outcome": "completed", "at": 4}, {"tool": "Hotel search", "outcome": null, "at": 9}]}
""".utf8))
check(called.calls == [rain, call("Hotel search", nil, 9)], "a turn's saved calls")

let callEvents = events("""
event: call_started\ndata: {"turn": 1, "call_id": "a", "tool": "Weather", "at": 4}\n
event: call_started\ndata: {"turn": 1, "call_id": "b", "tool": "Maps", "at": 6}\n
event: call_ended\ndata: {"turn": 1, "call_id": "a", "outcome": "failed"}\n
event: call_ended\ndata: {"turn": 1, "call_id": "unseen", "outcome": "completed"}\n\n
""")
check(callEvents.count == 4, "both call events")
var bubbles: [ToolCall] = []
for event in callEvents { bubbles.apply(event) }
check(bubbles == [ToolCall(id: "a", tool: "Weather", outcome: "failed", at: 4), ToolCall(id: "b", tool: "Maps", at: 6)],
      "a live call has the server's place and its own outcome, and an unseen one is ignored")
check(replyParts("ab🙂cd", bubbles) == [.text("ab🙂"), .call(bubbles[0], count: 1), .text("cd"), .call(bubbles[1], count: 1)],
      "a live call is placed even when later text came first")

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
check(origin(.off, age: 0) == ["unavailable": "off"] && origin(.refused, age: 0) == ["unavailable": "not_allowed"], "no position without the switch and permission")
check(originFields(kind: "ipad", .off, nil)["device"] as? NSDictionary == ["kind": "ipad", "client": "app"], "the device is named")

print(failures == 0 ? "All checks passed." : "\(failures) failed.")
exit(failures == 0 ? 0 : 1)
