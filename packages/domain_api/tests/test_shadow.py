"""The shadow report: known responses and proof lines in, the differences and the hidden verdict out."""
import unittest

from packages.domain_api import shadow

CLEAN = {"created": 1, "removed": 1, "front": 0, "presented": 0, "detached": 0, "replaced": 0, "childFront": 0, "complete": True}


def proof(requested=1, cleanup="confirmed", **hidden):
    return [{"event": "grant-open", "grant": "g1"},
            {"event": "grant-close", "grant": "g1", "cleanup": cleanup, "requested": requested, "hidden": {**CLEAN, **hidden}}]


def response(*hotels, observed="2026-12-24T10:00:00.000Z"):
    return {"status": "ok", "data": {"command": "search", "sections": [
        {"source": "ihg", "parts": [{"observedAt": observed, "result": {"hotels": list(hotels)}}]}]}}


def hotel(name, amount):
    return {"name": name, "price": {"amount": amount, "unit": "USD"}}


def call(**changes):
    return {"arguments": {"view": "hotels", "accounts": [{"source": "ihg", "profile": "personal"}]},
            "response": response(hotel("One", "101"), hotel("Two", "102")), "call_id": "real-1", "shadow_call_id": "c-1",
            "started": "2026-12-24T10:00:00.000+00:00", "ended": "2026-12-24T10:00:20.000+00:00",
            "checkout": "/checkout", "commit": "abc", "proof": proof(), "page_text": [[], []], "reads": [[], []], "texts": [[], []],
            "shadow": {"started": "2026-12-24T10:00:20.500+00:00", "ended": "2026-12-24T10:00:40.500+00:00",
                       "response": response(hotel("One", "101"), hotel("Two", "102"))}, **changes}


def answer(**changes):
    return shadow.render("run", [call(**changes)]).split("RESULT\n")[1].split("\n")[0]


class Differences(unittest.TestCase):
    def found(self, visible, hidden):
        return [(shadow._path(path), a, b) for path, a, b in shadow.differences(visible, hidden)]

    def test_every_unequal_field_is_listed_by_path_with_both_values(self):
        self.assertEqual(self.found(response(hotel("One", "101")), response(hotel("One", "101"))), [])
        self.assertEqual(self.found(response(hotel("One", "101")), response(hotel("One", "99"), observed="2026-12-24T10:00:30.000Z")), [
            ('data.sections[0 "ihg"].parts[0].observedAt', "2026-12-24T10:00:00.000Z", "2026-12-24T10:00:30.000Z"),
            ('data.sections[0 "ihg"].parts[0].result.hotels[0 "One"].price.amount', "101", "99")])

    def test_a_field_or_item_on_one_side_only_is_a_difference(self):
        self.assertEqual(self.found({"a": None}, {"b": [1]}), [("a", None, shadow.ABSENT), ("b", shadow.ABSENT, [1])])
        self.assertEqual(self.found({"a": [1, 2]}, {"a": [1]}), [("a[1]", 2, shadow.ABSENT)])
        self.assertEqual(self.found({"a": 1, "b": 1}, {"a": True, "b": "1"}), [("a", 1, True), ("b", 1, "1")])


class Verdict(unittest.TestCase):
    def test_a_clean_whole_life_is_proven(self):
        self.assertEqual(shadow.unproven(proof(), ["ihg"]), [])
        unused = [{"event": "grant-open", "grant": "g2"}, {"event": "grant-close", "grant": "g2", "cleanup": "confirmed", "requested": 0}]
        self.assertEqual(shadow.unproven(proof() + unused, ["ihg"]), [])

    def test_anything_else_names_the_failed_condition(self):
        for lines, reason in (
                ([], "no grant was opened"),
                (proof()[:1], "a grant has no matching close record"),
                (proof(cleanup="unconfirmed"), "cleanup = unconfirmed"),
                (proof(created=2), "requested = 1, created = 2, removed = 1"),
                (proof(removed=0), "requested = 1, created = 1, removed = 0"),
                (proof(requested=0, created=0, removed=0), "no tab was created"),
                (proof(front=1), "front = 1"), (proof(presented=1), "presented = 1"), (proof(detached=1), "detached = 1"),
                (proof(replaced=1), "replaced = 1"), (proof(childFront=1), "childFront = 1"),
                (proof(complete=False), "the record of the tabs is incomplete")):
            self.assertIn(reason, shadow.unproven(lines, ["ihg"]), reason)
        self.assertEqual(shadow.unproven(proof(), ["ihg", "hilton"]), ["the call read several sources"])


class Report(unittest.TestCase):
    def test_the_answer_comes_first(self):
        self.assertEqual(answer(), "1. hotels, ihg: MATCH, 0 differences; shadow proven hidden")
        other = {**call()["shadow"], "response": response(hotel("One", "99"), hotel("Two", "98"), observed="2026-12-24T10:00:21.000Z")}
        self.assertEqual(answer(shadow=other, proof=proof(front=1)),
                         "1. hotels, ihg: DIFFERENT, 3 differences (amount 2, observedAt 1); NOT proven hidden: front = 1")
        self.assertIn("(21.0 s apart)", shadow.render("run", [call(shadow=other)]))

    def test_a_call_without_a_hidden_response_says_why(self):
        self.assertEqual(answer(shadow=None, not_run="the site refused the visible read (ACCESS_DENIED)"),
                         "1. hotels, ihg: NOT COMPARED: the site refused the visible read (ACCESS_DENIED)")
        self.assertEqual(answer(shadow=None), "1. hotels, ihg: NOT COMPARED: the shadow did not finish: the tool server ended")

    def test_a_refused_or_stopped_shadow_is_named(self):
        refused = {"status": "error", "error": "ACCESS_DENIED", "message": "denied"}
        line = answer(shadow={**call()["shadow"], "response": refused},
                      proof=proof() + [{"event": "stopped", "at": "sign-in-or-verification"}])
        self.assertTrue(line.startswith("1. hotels, ihg: DIFFERENT, 4 differences"), line)
        self.assertTrue(line.endswith("the shadow stopped at sign-in-or-verification; the site refused the hidden read (ACCESS_DENIED)"), line)

    def test_each_source_counts_its_own_section(self):
        def both(ihg, hilton):
            return {"status": "ok", "data": {"sections": [{"source": "ihg", "price": ihg}, {"source": "hilton", "price": hilton}]}}
        groups = shadow.by_source(list(shadow.differences(both(1, 1), {**both(1, 2), "extra": 1})), ["ihg", "hilton"])
        self.assertEqual({source: len(found) for source, found in groups.items()}, {"ihg": 0, "hilton": 1, "whole call": 1})

    def test_the_page_text_behind_the_information_is_compared_by_digest(self):
        def arm(digest, dur):
            return [{"step": "hotel-info", "phase": "end", "cause": digest, "dur": dur}]
        same = shadow.render("run", [call(page_text=[arm("sha256.a", 31200), arm("sha256.a", 28900)])])
        self.assertIn("page text behind `information`: identical; extraction seconds: visible 31.2, hidden 28.9", same)
        self.assertIn("page text behind `information`: not identical", shadow.render("run", [call(page_text=[arm("sha256.a", 1), arm("sha256.b", 1)])]))

    def test_the_information_of_one_extraction_only_is_not_compared(self):
        arm = [{"step": "hotel-info", "phase": "end", "cause": "sha256.a", "dur": 1}]
        self.assertIn("page text behind `information`: not compared, no extraction recorded for hidden",
                      shadow.render("run", [call(page_text=[arm, []])]))

    def text_lines(self, visible, hidden, reads=((), ())):
        text = shadow.render("run", [call(arguments={"view": "details", "accounts": [{"source": "marriott"}]},
                                          texts=[visible, hidden], reads=reads)])
        return text.split("hidden proof: shadow proven hidden\n")[1].split("\ndifferences:")[0].split("\n")

    def test_the_page_text_lines_only_one_call_has_are_listed_in_order(self):
        self.assertEqual(self.text_lines(["Pool\nParking 40\nPets\nPets"], ["Pool\nParking 45\nPets"]), [
            "page text 1: visible 4 lines, 25 characters; hidden 3 lines, 20 characters; differing lines: 2",
            "  line 2 / 2 (visible / hidden)", '    visible: "Parking 40"', '    hidden:  "Parking 45"',
            "  line 4 / none (visible / hidden)", '    visible: "Pets"', "    hidden:  (absent)"])
        self.assertEqual(self.text_lines(["Pool\nPets"], ["Pool\nPets"], [[{"sections": 2, "complete": 1}], [{"sections": 2, "complete": 0}]]), [
            "sections read, visible: sections 2, complete 1", "sections read, hidden: sections 2, complete 0",
            "page text 1: visible 2 lines, 9 characters; hidden 2 lines, 9 characters; every line identical"])

    def test_a_missing_capture_or_a_cut_line_is_said(self):
        self.assertEqual(self.text_lines([], []), ["page text lines: not captured for either call, so the same input is not established"])
        self.assertEqual(self.text_lines(["Pool"], []),
                         ["page text 1: visible 1 lines, 4 characters; hidden not captured; the same input is not established"])
        lines = self.text_lines(["Pool\n" + "a" * 2000], ["Pool\n" + "a" * 1999])
        self.assertIn("(at the 2000-character read limit: line 2); hidden", lines[0])
        self.assertTrue(lines[2].endswith("whole in real-1-page-text.jsonl, page 1)"), lines[2][-80:])
        self.assertIn("numbered by extraction order", self.text_lines(["a", "b"], ["a", "b"])[0])

    def test_a_secret_is_not_printed(self):
        text = shadow.render("run", [call(response={"status": "ok", "token": "abc123xyz"})])
        self.assertNotIn("abc123xyz", text)
        self.assertIn("[redacted]", text)


if __name__ == "__main__":
    unittest.main()
