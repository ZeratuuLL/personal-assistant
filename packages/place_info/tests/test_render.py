import unittest

from packages.place_info.render import render


class RenderTests(unittest.TestCase):
    def base(self, **changes):
        return {"schema_version": "place-info.v1", "status": "ok", "groups": {},
                "warnings": [], "source": "Google Maps", **changes}

    def test_success_renders_exact_false_and_business_status(self):
        result = self.base(place={"place_id": "p", "display_name": {"text": "Cafe"},
                                  "google_maps_uri": "https://maps.google.com/p", "attributions": []},
            groups={"hours": {"status": "available", "data": {"current": {"open_now": False},
                     "business_status": "CLOSED_TEMPORARILY"}}})
        output = render(result)
        self.assertIn("Open now (provider observation): no", output)
        self.assertIn("CLOSED_TEMPORARILY", output)

    def test_direct_id_error_stub_preserves_typed_status(self):
        output = render(self.base(status="not_found", message="No place", place={"place_id": "missing"}))
        self.assertIn("Place information: not_found", output)
        self.assertIn("Place ID: missing", output)

    def test_query_resolution_failure_without_maps_uri_renders(self):
        place = {"place_id": "p", "display_name": {"text": "Cafe"}, "formatted_address": "1 Main", "attributions": []}
        output = render(self.base(status="provider_error", message="Try again", place=place))
        self.assertIn("Place information: provider_error", output)
        self.assertIn("Cafe", output)

    def test_candidate_attribution_renders_with_candidate(self):
        candidate = {"place_id": "p", "label": "Cafe — 1 Main",
                     "attributions": [{"provider": "Third Party", "uri": "https://example.test/source"}]}
        output = render(self.base(status="needs_clarification", candidates=[candidate]))
        self.assertIn("Candidate: Cafe — 1 Main | place_id: p", output)
        self.assertIn("Additional attribution: Third Party https://example.test/source", output)

    def test_preflight_error_does_not_invent_group_results(self):
        output = render({"schema_version": "place-info.v1", "status": "setup_required", "message": "Enroll a key."})
        self.assertIn("Enroll a key.", output)
        self.assertNotIn("Hours:", output)
        self.assertNotIn("Rating:", output)
        self.assertNotIn("Reviews:", output)
        self.assertNotIn("Website:", output)


if __name__ == "__main__":
    unittest.main()
