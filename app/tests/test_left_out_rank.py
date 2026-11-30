"""Left out's order control: newest in the last 14 days (the default, unchanged) or every skipped row ranked
by its report-only triage score (`sort=triage`), with the score and hit codes as a caption. Unit tests of the
pure helpers and AppTest pages (synthetic fixtures only: TST, TS2, syn_* sources, example.com URLs).

Run from the repository root:
  app/.venv/Scripts/python -m unittest discover -s app/tests -v
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import zenith_feed as zf  # noqa: E402
import test_app as ta  # noqa: E402  (fixtures and the AppTest base; imported as a module so its tests do not run twice)

iso = ta.iso

RANKED = [
    {"id": 41, "kind": "coverage", "ticker": "TST", "source_key": "syn_wire", "url": "https://example.com/syn/41",
     "title": "Synthco <wins> a contract", "first_seen": iso(400), "skip_reason": "archive_seed", "copy_of": None,
     "blocked": None, "gradeable": True, "triage": {"score": 85, "hits": ["c:record", "own", "name", "form"]}},
    {"id": 40, "kind": "coverage", "ticker": "TS2", "source_key": "syn_press", "url": "https://example.com/syn/40",
     "title": "Testmark update", "first_seen": iso(30), "skip_reason": "stale_on_arrival", "copy_of": None,
     "blocked": "syn_press is still muted: set it back to normal first", "gradeable": False,
     "triage": {"score": 20, "hits": ["c:press", "<b>bad</b>", 7, "money"]}},
    {"id": 802, "kind": "aux", "entity": "Synthco", "source_key": "syn_aux", "url": "https://example.com/syn/802",
     "title": "Synthco aux item", "first_seen": iso(5), "skip_reason": "stale_on_arrival", "copy_of": None,
     "blocked": None, "gradeable": True, "triage": {"score": 30, "hits": ["c:issuer", "subj"]}},
]


def ranked(params: dict) -> dict:
    """/v1/left-out?sort=triage as zenith-core answers it; without sort=triage, the newest-first fixture."""
    if params.get("sort") != "triage":
        return ta.left_out(params)
    kind = params.get("kind", "coverage")
    rows = [r for r in RANKED if r["kind"] == kind]
    counts: dict = {}
    for r in rows:
        counts[r["skip_reason"]] = counts.get(r["skip_reason"], 0) + 1
    reason = params.get("reason")
    items = [r for r in rows if not reason or r["skip_reason"] == reason]
    return {"kind": kind, "sort": "triage", "reason": reason, "days": None, "version": "t1-0000abcd", "counts": counts,
            "unscored": 3 if kind == "coverage" else 0, "items": items[:int(params.get("limit", 50))], "next": None}


class TriageHelpers(unittest.TestCase):
    def test_caption_names_the_score_and_the_codes(self):
        self.assertEqual(zf.triage_caption(RANKED[0]), "Triage score 85 · c:record · own · name · form")
        # Only short lower-case codes: markup, numbers and odd strings are dropped.
        self.assertEqual(zf.triage_caption(RANKED[1]), "Triage score 20 · c:press · money")
        self.assertEqual(zf.triage_caption({"triage": {"score": 0, "hits": []}}), "Triage score 0")

    def test_no_caption_without_a_score(self):
        for it in ({}, {"triage": None}, {"triage": {"hits": ["own"]}}, {"triage": {"score": "85"}}, {"triage": {"score": True}}, None):
            self.assertIsNone(zf.triage_caption(it), it)

    def test_ranked_counts_have_no_window(self):
        out = zf.left_out_ranked_html({"counts": {"archive_seed": 2, "stale_on_arrival": 5, "x<y": 1}, "unscored": 4})
        self.assertIn(f"Skipped, all dates: {zf.skip_text('stale_on_arrival')} 5 · Archive seed 2 · x&lt;y 1</div>", out)
        self.assertIn("Not scored yet at the current version: 4 (the hourly triage pass scores new rows; the daily sweep at 00:40 UTC scores"
                      " the rest)</div>", out)
        self.assertNotIn("<y", out)
        self.assertNotIn("Not scored yet", zf.left_out_ranked_html({"counts": {}, "unscored": 0}))
        self.assertIn("Skipped, all dates: nothing", zf.left_out_ranked_html({}))


class LeftOutOrderPages(ta.AppBase):
    def open_tuning(self):
        self.run_app()
        self.at.switch_page("views/tuning.py")
        return self.run_app()

    def left_cards(self) -> list[str]:
        return [m.value for m in self.at.markdown if "z-badge reject" in m.value]

    def captions(self) -> list[str]:
        return [c.value for c in self.at.caption]

    def test_the_default_order_asks_what_it_asked_before(self):
        self.api.routes["/v1/left-out"] = ranked
        self.open_tuning()
        control = self.at.segmented_control(key="tune-left-order")
        self.assertEqual(control.value, "newest")
        self.assertEqual(control.options, ["Newest, last 14 days", "Most likely to matter, all dates"])
        self.assertEqual(self.api.feed_calls("/v1/left-out"), [{"days": 14, "kind": "coverage", "limit": 20}])
        self.assertFalse([c for c in self.captions() if c.startswith("Triage score")])

    def test_most_likely_to_matter_ranks_every_date_with_the_score_as_a_caption(self):
        self.api.routes["/v1/left-out"] = ranked
        self.open_tuning()
        self.at.segmented_control(key="tune-left-order").set_value("triage")
        self.run_app()
        self.assertEqual(self.api.feed_calls("/v1/left-out")[-1], {"kind": "coverage", "limit": 20, "sort": "triage"})
        text = self.page_text()
        self.assertIn(f"Skipped, all dates: Archive seed 1 · {zf.skip_text('stale_on_arrival')} 1</div>", text)
        self.assertIn("Not scored yet at the current version: 3 (the hourly triage pass scores new rows; the daily sweep at 00:40 UTC scores"
                      " the rest)", text)
        cards = self.left_cards()
        self.assertEqual(len(cards), 2, "the archive seed row is listed too")
        self.assertIn("Synthco &lt;wins&gt; a contract</a>", cards[0])
        self.assertEqual([c for c in self.captions() if c.startswith("Triage score")],
                         ["Triage score 85 · c:record · own · name · form", "Triage score 20 · c:press · money"])
        self.assertEqual(self.at.selectbox(key="tune-left-reason").options[0], "All reasons")
        # Grade it is unchanged; a blocked row says why.
        self.assertIn("Can't grade it: syn_press is still muted", "\n".join(m.value for m in self.at.markdown).replace("&#x27;", "'"))
        self.at.button(key="tune-grade-coverage-41").click()
        self.run_app()
        self.assertEqual(self.api.posts[-1][:2], ("/v1/left-out/grade", {"kind": "coverage", "id": 41}))
        self.assertEqual(self.api.feed_calls("/v1/left-out")[-1], {"kind": "coverage", "limit": 20, "sort": "triage"})

    def test_reason_and_kind_keep_the_order(self):
        self.api.routes["/v1/left-out"] = ranked
        self.open_tuning()
        self.at.segmented_control(key="tune-left-order").set_value("triage")
        self.run_app()
        self.at.selectbox(key="tune-left-reason").set_value("archive_seed")
        self.run_app()
        self.assertEqual(self.api.feed_calls("/v1/left-out")[-1], {"kind": "coverage", "limit": 20, "sort": "triage", "reason": "archive_seed"})
        self.assertEqual(len(self.left_cards()), 1)
        self.at.selectbox(key="tune-left-reason").set_value("")
        self.at.segmented_control(key="tune-left-kind").set_value("aux")
        self.run_app()
        self.assertEqual(self.api.feed_calls("/v1/left-out")[-1], {"kind": "aux", "limit": 20, "sort": "triage"})
        self.assertIn("Triage score 30 · c:issuer · subj", self.captions())
        self.assertNotIn("Not scored yet", self.page_text())

    def test_an_older_zenith_core_answers_newest_first(self):
        # A zenith-core without the ranking ignores sort=triage: no sort field, no triage scores.
        self.api.routes["/v1/left-out"] = lambda params: ta.left_out({k: v for k, v in params.items() if k != "sort"})
        self.open_tuning()
        self.at.segmented_control(key="tune-left-order").set_value("triage")
        self.run_app()
        self.assertIn("Ranking needs a newer zenith-core: newest first, last 14 days.", self.captions())
        self.assertIn("Skipped in the last 14 days:", self.page_text())
        self.assertEqual(len(self.left_cards()), 2)
        self.assertFalse([c for c in self.captions() if c.startswith("Triage score")])
        self.at.button(key="tune-grade-coverage-301").click()
        self.run_app()
        self.assertEqual(self.api.posts[-1][:2], ("/v1/left-out/grade", {"kind": "coverage", "id": 301}))

    def test_no_scores_stored_yet(self):
        self.api.routes["/v1/left-out"] = lambda params: {"available": False, "items": []} if params.get("sort") == "triage" else ta.left_out(params)
        self.open_tuning()
        self.at.segmented_control(key="tune-left-order").set_value("triage")
        self.run_app()
        self.assertIn("Triage scores are not stored yet: nothing to rank.", self.captions())
        self.assertEqual(self.left_cards(), [])
        self.at.segmented_control(key="tune-left-order").set_value("newest")
        self.run_app()
        self.assertEqual(len(self.left_cards()), 2, "newest first again (the cached default answer)")


if __name__ == "__main__":
    unittest.main()
