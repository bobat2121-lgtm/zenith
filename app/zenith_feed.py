"""Shared code for Zenith's pages.

Coverage Universe reads /v1/feed and labels through /v1/feedback, exactly as the
single-page app did. Auxiliary Names reads /v1/aux/feed and labels through
/v1/aux/feedback. Both read /v1/stats (auxiliary counts live under stats.aux), and
in For You at Broad 60+ and Balanced 70+ also /v1/near-miss (the near-miss shelf;
nothing is drawn when it cannot answer).
Tuning reads /v1/calibration, /v1/expansion/candidates, /v1/source-yield,
/v1/left-out and /v1/ops and writes /v1/expansion/decide (approve, reject,
reopen), /v1/source-prefs and /v1/left-out/grade; it also reads /v1/recall
(counts only) and /v1/ledger (the daily ledger checks, counts only), and links to
the portal's /p/archive. The Coverage page shows /v1/ops as its grader strip and
/v1/news-ops as its ops strip. Brief reads /v1/brief and /v1/calendar. Every page
(Coverage, Brief, Auxiliary, Tuning) also reads /v1/ops for the grader banner at
the top. A route an older zenith-core lacks shows "not available yet".
Owner grades (1-100, raise only): only while the feeds' rows carry owner_score (zenith-core's
OWNER_GRADES on), the cards read /v1/scale and post owner_score through the label routes, and
Tuning reads /v1/tune/state first ("Your tuning", read only). Otherwise none of it is requested or drawn.
Segment filter (Physical AI / AI Apps / All, from worker/src/segments.json in this checkout): All, the
default, sends every request as before; a segment adds segment= to /v1/feed and narrows the Companies list,
the near-miss shelf, the site changes and what the Brief page draws.
Titles, excerpts and grader text are untrusted: every string that reaches HTML
is escaped, links must be http(s), and excerpts render as plain text.
"""
from __future__ import annotations

import html
import json
import os
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote_plus, urlparse

import requests
import streamlit as st

# This file's mtime and size when this copy was loaded. streamlit_app.py compares it with the file
# on disk on every run and loads the file again when they differ (a push the host did not load).
_loaded_from = os.stat(__file__)
LOADED_STAT = (_loaded_from.st_mtime_ns, _loaded_from.st_size)


def setting(name: str) -> str:
    try:
        if name in st.secrets:
            return str(st.secrets[name])
    except Exception:
        pass
    return os.environ.get(name, "")


def api_base() -> str:
    return setting("ZENITH_API").rstrip("/")


def auth_headers() -> dict:
    return {"authorization": f"Bearer {setting('ZENITH_APP_TOKEN')}"}


LABELS = [("high", "High"), ("medium", "Medium"), ("low", "Low"), ("noise", "Noise")]
# Directional labels: the score shown should have been lower / higher.
DIRECTIONAL = [("too_high", "Too high"), ("too_low", "Too low")]
LABEL_TEXT = dict(LABELS + DIRECTIONAL)
MODES = ("For You", "Latest", "To label")
# Optional reason codes on a label (the feedback POST's reason). "Missed detail" is
# the "too low" reason: the grader missed a figure.
REASONS = [("not_material", "Not material"), ("duplicate", "Duplicate"), ("wrong_company", "Wrong company"),
           ("stale", "Stale"), ("marketing", "Marketing"), ("not_my_focus", "Not my focus"), ("missed_detail", "Missed detail")]
REASON_TEXT = dict(REASONS)
DOWN_REASONS = [v for v, _ in REASONS[:6]]
UP_REASONS = ["missed_detail"]
SIGNALS = {60: "Broad 60+", 70: "Balanced 70+", 80: "Tight 80+", 90: "Lead 90+"}
# What each label does (the "How labels work" popover; plain text, our own words).
# Two versions: the feed answers raise_on (true while a Medium or Too low raises its own
# card to the 70 line). Without it (an older zenith-core, or the raise switched off) the
# app shows the _PLAIN text, so the words always match what the feed did.
LABEL_GUIDE_PLAIN = [
    ("High", "must see. Always shows in For You, whatever the score. Teaches the grader to score items like this 80+."),
    ("Medium", "worth knowing. Teaches the grader that items like this belong around 60-89. Where the card shows doesn't change."),
    ("Low", "minor. Teaches the grader 30-69. Where the card shows doesn't change."),
    ("Noise", "not useful. Removes the card from For You. Teaches the grader to score items like this under 30."),
    ("Too high / Too low", "the score is off in that direction. Teaches the grader. Where the card shows doesn't change."),
    ("Reason (optional)", "tells the grader why, e.g. stale, wrong company or marketing."),
]
LABEL_GUIDE = [
    ("High", "must see. Shows in For You whatever the score, unless the card is a duplicate, skipped, held or from a "
             "muted source, and pins like a Lead while recent. Marked \"Raised by you\"; the grader's score stays on "
             "the card. Teaches the grader to score items like this 80+."),
    ("Medium", "worth knowing. Raises this card into For You at the Balanced 70+ and Broad 60+ settings, marked "
               "\"Raised by you\"; the grader's score stays on the card. Teaches the grader that items like this "
               "belong around 60-89."),
    ("Low", "minor. Teaches the grader 30-69. Where the card shows doesn't change."),
    ("Noise", "not useful. Removes the card from For You. Teaches the grader to score items like this under 30."),
    ("Too low", "the score should be higher. Raises this card into For You like Medium. Teaches the grader."),
    ("Too high", "the score should be lower. Teaches the grader. Where the card shows doesn't change."),
    ("Reason (optional)", "tells the grader why, e.g. stale, wrong company or marketing."),
]
LABEL_GUIDE_FOOTER = ("A label never rewrites this card's score. Every hourly grader run reads your labels from the last "
                      "30 days and applies them to similar new items. You can change a label any time; the latest one counts.")
# The footer's last sentence, shown only while the feed answers raise_on.
LABEL_GUIDE_RAISE_NOTE = "A raise moves only its own card."
# The label control's tooltip: the guide, shortened.
LABEL_HELP_PLAIN = ("High: always in For You. Noise: out of For You. Medium, Low, Too high, Too low: the card stays where it is. "
                    "Every label teaches the grader on its hourly run; it never rewrites this card's score.")
LABEL_HELP = ("High: always in For You. Medium and Too low: raised to your For You line (70). Noise: out of For You. "
              "Low and Too high: the card stays where it is. Every label teaches the grader on its hourly run; it never "
              "rewrites this card's score.")
# A Medium or Too low ranks its card at this line (zenith-core raise.js RAISE_RANK).
RAISE_LINE = 70
RAISE_LABELS = ("medium", "too_low")
# For You ranks a demoted source's cards this many points lower (zenith-core tuning.js DEMOTE_POINTS).
DEMOTE_POINTS = 15
# Session key: whether the last feed answer was built with the raise in effect.
RAISE_ON = "raise_on"
# Session key: whether the last feed answer's rows carry owner_score (zenith-core sends the key,
# null or not, only while its OWNER_GRADES switch is on). The grade controls and "Your tuning"
# are drawn only while it is True.
OWNER_ON = "owner_on"
# The grade scale (zones, fixed note, label map) and the owner's tuning, read only while OWNER_ON.
SCALE_PATH = "/v1/scale"
TUNE_STATE_PATH = "/v1/tune/state"
# The quick grades beside "Save grade" (raise only: no lower step).
QUICK_GRADES = ((95, "Lead 95"), (80, "Digest 80"))
# Session key: the full run whose /v1/scale GET failed, so the other cards of that run do not ask again.
SCALE_MISS = "scale_miss"
# Session key: the number of the current full app run (begin_run). A fragment-only rerun
# keeps it, so feed() can tell whether its label guide placeholder is still the latest one.
FULL_RUN = "full_run"
# The near-miss shelf ("Just below your line", zenith-core /v1/near-miss): at most this many
# cards, and where its "more" link goes (portal Today over 14 days, on the API's origin).
NEAR_LIMIT = 12
NEAR_MORE_PATH = "/p/today?range=14d"
# Session key: whether the last /v1/near-miss answer was a working shelf (not a 404, an
# error or the switch off); the caption at Tight 80+ and Lead 90+ is shown only then.
NEAR_OK = "near_ok"
PAGE_SIZE = 40
MAX_LIMIT = 200
# Band names double as CSS classes, so only these reach a class attribute.
BANDS = ("lead", "digest", "borderline", "reject", "duplicate", "covered")
ROLE_BADGE = {"relationship": "Partner", "customer": "Customer", "program": "Program", "rival": "Rival", "index_event": "Index"}
STATUS_TAG = {"public": "Public", "private": "Private", "program": "Program", "media": "Media"}
# Read-through direction as shown on the chip ("→ RCAT −").
DIRECTION = {"+": "+", "-": "−", "−": "−", "±": "±"}


@dataclass(frozen=True)
class FeedPage:
    kind: str            # "cov" | "aux": prefixes this page's widget keys
    title: str
    tagline: str
    feed_path: str
    feedback_path: str
    filter_label: str
    filter_param: str    # the feed's filter parameter for one selected name
    filter_placeholder: str


COVERAGE = FeedPage("cov", "Coverage Universe", "covered-universe research feed", "/v1/feed", "/v1/feedback",
                    "Companies", "ticker", "All covered companies")
AUXILIARY = FeedPage("aux", "Auxiliary Names", "material news beyond coverage", "/v1/aux/feed", "/v1/aux/feedback",
                     "Names", "entity", "All auxiliary names")


# ---- pure helpers (unit tested) ---------------------------------------------
def feed_params(mode: str, min_score: int | None, unlabeled: bool) -> dict:
    """Feed query for the For You | Latest switch and the Unlabeled only toggle.

    For You: graded at or above the Signal floor, recent Leads pinned first (the
    API's default); zenith-core also keeps every card you labelled High (graded or
    not, recent ones pinned, owner_pick when only your label put it there) and drops
    every card you labelled Noise. When the feed answers raise_on, a card you labelled
    Medium or Too low also ranks at the 70 line, so it shows at Balanced 70+ and Broad 60+.
    Latest: newest first, everything not skipped, pending included.
    To label: graded cards you have not labelled, the ones that teach the grader most
    first (sort=to_label); Unlabeled only is implied.
    """
    if mode == MODES[2]:
        return {"sort": "to_label", "unlabeled": "1", "state": "graded"}
    params: dict = {"min_score": min_score} if mode == MODES[0] and min_score is not None else {"order": "newest"}
    if unlabeled:
        # The old Label queue: graded cards you have not labelled yet.
        params.update(unlabeled="1", state="graded")
    return params


def near_miss_params(page: FeedPage, min_score: int | None, picked) -> dict | None:
    """The /v1/near-miss query of the shelf, or None where there is no shelf: outside For You
    (min_score None), above Balanced 70+ (a Raise ranks the card 70, under that Signal, so the
    card would leave the shelf and not enter For You), and on Auxiliary with names picked (the
    shelf has no name filter). The shelf ends just under the Signal: 69 at 70, 59 at 60."""
    if min_score is None or min_score > RAISE_LINE or (page.kind == "aux" and picked):
        return None
    params = {"kind": "aux" if page.kind == "aux" else "coverage", "max_score": min(RAISE_LINE - 1, min_score - 1),
              "limit": NEAR_LIMIT}
    if picked:
        params["tickers"] = ",".join(sorted(picked))
    return params


# ---- segment filter (Physical AI / AI Apps / All; unit tested) ----
# The mapping is the Worker's worker/src/segments.json (read from this checkout): the tickers it lists
# under ai_apps are AI Apps, every other covered ticker is Physical AI. All (the default) changes nothing:
# no request carries a segment and every list is shown as it was. A missing or unreadable file draws no
# control, so the pages stay as they were.
SEGMENTS = (("all", "All"), ("physical_ai", "Physical AI"), ("ai_apps", "AI Apps"))
SEGMENT_TEXT = dict(SEGMENTS)
SEGMENT_ALL = "all"
SEGMENT_FILE = Path(__file__).resolve().parents[1] / "worker" / "src" / "segments.json"
SEGMENT_OK = "segment_ok"
BRIEF_WAITING_ROWS = 60  # /v1/brief lists at most this many waiting rows (brief.js)


def load_segment_map(path: Path | None = None) -> frozenset | None:
    """The AI Apps tickers from segments.json (upper case), or None when the file cannot be read."""
    try:
        data = json.loads((path or SEGMENT_FILE).read_text(encoding="utf-8"))
        names = data.get("ai_apps") if isinstance(data, dict) else None
        if not isinstance(names, list):
            return None
        return frozenset(str(t).upper() for t in names if isinstance(t, str) and t)
    except (OSError, ValueError):
        return None


def segment_of(ticker, ai_apps) -> str:
    """ai_apps when the mapping lists the ticker, else physical_ai."""
    return "ai_apps" if str(ticker or "").upper() in (ai_apps or ()) else "physical_ai"


def segment_tickers(tickers, segment: str | None, ai_apps) -> list:
    """The tickers of one segment, in their order; All (or no mapping) returns them unchanged."""
    if segment not in ("physical_ai", "ai_apps") or ai_apps is None:
        return list(tickers or [])
    return [t for t in tickers or [] if segment_of(t, ai_apps) == segment]


def segment_picks(picks, segment: str | None, ai_apps) -> tuple[list, list]:
    """The Companies filter's picks split by segment: (kept, dropped). A pick outside the chosen segment is
    dropped, so the feed, the near-miss shelf and the site changes all follow the same names. All (or no
    mapping) keeps every pick."""
    picks = list(picks or [])
    if segment not in ("physical_ai", "ai_apps") or ai_apps is None:
        return picks, []
    return [p for p in picks if segment_of(p, ai_apps) == segment], [p for p in picks if segment_of(p, ai_apps) != segment]


def _waiting_since(r: dict) -> str:
    """When a waiting row started waiting, as /v1/brief's oldest counts it: the later of nm_first_seen and ingested_at."""
    return max(str(r.get("nm_first_seen") or ""), str(r.get("ingested_at") or ""))


def brief_for_segment(data: dict, segment: str | None, ai_apps) -> dict:
    """The /v1/brief answer narrowed to one segment, as a copy: Leads and Digests, counterparty rows,
    the waiting rows, the next 7 days, council outcomes and the picks to label keep that segment's
    tickers only; the waiting count becomes the rows kept, marked "more" when the server's list was full
    (BRIEF_WAITING_ROWS), and the oldest is the kept rows' oldest by the server's rule (the later of
    nm_first_seen and ingested_at, per row). Health stays whole. All (or no mapping)
    returns the answer itself, unchanged."""
    if segment not in ("physical_ai", "ai_apps") or ai_apps is None or not isinstance(data, dict):
        return data
    keep = lambda r: isinstance(r, dict) and segment_of(r.get("ticker"), ai_apps) == segment  # noqa: E731
    out = dict(data)
    for k in ("leads_digests", "counterparty", "catalysts", "council_outcomes", "to_label"):
        if isinstance(data.get(k), list):
            out[k] = [r for r in data[k] if keep(r)]
    w = data.get("waiting")
    if isinstance(w, dict):
        listed = [r for r in w.get("items") or [] if isinstance(r, dict)]
        items = [r for r in listed if keep(r)]
        seen = sorted(s for s in map(_waiting_since, items) if s)
        out["waiting"] = {**w, "items": items, "count": len(items), "oldest": seen[0] if seen else None,
                          "segment": segment, "more": len(listed) >= BRIEF_WAITING_ROWS}
    return out


def segment_control(container, key: str):
    """The Physical AI / AI Apps / All control in `container`, or All with no control when the mapping
    cannot be read. Returns (segment, ai_apps)."""
    ai_apps = load_segment_map()
    if ai_apps is None:
        return SEGMENT_ALL, None
    seg = container.segmented_control("Segment", [k for k, _ in SEGMENTS], format_func=SEGMENT_TEXT.get, default=SEGMENT_ALL,
                                      required=True, key=key, persist_state="session") or SEGMENT_ALL
    return seg, ai_apps


def shown_name(page: FeedPage, it: dict) -> str:
    if page.kind == "aux":
        name = str(it.get("entity") or it.get("entity_key") or "")
        # Routed names carry peer-note tags ("NeutraDC (Telkom Indonesia subsidiary; ...)"):
        # the card shows the name alone so the head line stays short.
        short = name.split(" (", 1)[0].strip()
        return short or name
    # A cross-ticker card is shown (and labelled) under its own ticker.
    return str(it.get("grade_ticker") or it.get("ticker") or "")


def label_choices(it: dict) -> list[str]:
    """Labels a card offers: High / Medium / Low / Noise always, graded or not (zenith-core
    records a label on an ungraded card); Too high / Too low only when there is a score."""
    return [v for v, _ in LABELS] + ([v for v, _ in DIRECTIONAL] if it.get("score") is not None else [])


def label_guide(raise_on: bool) -> list[tuple[str, str]]:
    """The "How labels work" rows: the raise wording only while the feed answers raise_on."""
    return LABEL_GUIDE if raise_on else LABEL_GUIDE_PLAIN


def label_guide_footer(raise_on: bool) -> str:
    return f"{LABEL_GUIDE_FOOTER} {LABEL_GUIDE_RAISE_NOTE}" if raise_on else LABEL_GUIDE_FOOTER


def label_help(raise_on: bool) -> str:
    """The label control's tooltip, worded like the guide."""
    return LABEL_HELP if raise_on else LABEL_HELP_PLAIN


def feed_raise_on(answers) -> bool:
    """True only when every feed answer of one load says raise_on (missing reads false)."""
    answers = list(answers)
    return bool(answers) and all(isinstance(a, dict) and bool(a.get("raise_on")) for a in answers)


def for_you_score(it: dict):
    """The card's For You score: the grader's score, less DEMOTE_POINTS for a demoted source."""
    score = it.get("score")
    if not isinstance(score, (int, float)) or isinstance(score, bool):
        return None
    return score - (DEMOTE_POINTS if it.get("demoted") else 0)


def label_toast(label: str, text: str | None = None, *, raise_on: bool = False, score=None, floor=None) -> str:
    """What a label click did, in the toast: High pins, Noise removes, the rest teach.
    While the feed answers raise_on, Medium and Too low say whether they raised the card:
    only one under the 70 line (score: its For You score) moves, and at Tight 80+ or
    Lead 90+ (floor) a card ranked 70 shows only at the lower settings."""
    text = text or LABEL_TEXT.get(label, label)
    if label == "high":
        return f"Labeled {text}: pinned to For You"
    if label == "noise":
        return f"Labeled {text}: removed from For You"
    if raise_on and label in RAISE_LABELS:
        if score is not None and score >= RAISE_LINE:
            return f"Labeled {text}"
        if floor is not None and floor > RAISE_LINE:
            return f"Labeled {text}: raised to 70. Shows at Balanced 70+ and Broad 60+"
        return f"Labeled {text}: raised to your For You line (70)"
    return f"Labeled {text}: the grader will learn from it"


def note_toast(before: str | None, label: str, **raise_kw) -> str:
    """The toast after Save in "Why it matters": what the label did too, when the note changed it."""
    return "Saved" if before == label else f"Saved · {label_toast(label, **raise_kw)}"


def reason_choices(label: str | None) -> list[str]:
    """Reason codes offered under a label: why the card is worth less (Low, Noise,
    Too high) or more (High, Too low) than graded. Medium and no label offer none."""
    if label in ("low", "noise", "too_high"):
        return DOWN_REASONS
    if label in ("high", "too_low"):
        return UP_REASONS
    return []


def label_request(page: FeedPage, it: dict, label: str, note: str | None = None,
                  reason: str | None = None, owner_score: int | None = None) -> tuple[str, dict]:
    """(path, body) of the POST that records a label (and its optional reason) for this card. owner_score: the
    owner's grade a re-post of the grade's own label keeps (owner grades on only); None sends today's body."""
    if page.kind == "aux":
        # Recorded against the item's current auxiliary grade server-side.
        body = {"item_id": it["item_id"], "label": label}
        if note:
            body["note"] = note
    else:
        body = {"item_id": it["item_id"], "label": label, "note": note or None,
                "ticker": it.get("grade_ticker") or it["ticker"]}
        if it.get("grade_id") is not None:
            body["grade_id"] = it["grade_id"]
    if reason:
        body["reason"] = reason
    if owner_score is not None:
        body["owner_score"] = owner_score
    return page.feedback_path, body


# ---- owner grades 1-100 (raise only; drawn only while the feeds carry owner_score) ----------
def feed_owner_on(answers) -> bool | None:
    """True when any row of any feed answer carries the owner_score key (null counts), False when
    rows came back and none has it, None when there were no rows (the previous value stands)."""
    rows = [r for a in answers or [] if isinstance(a, dict) and isinstance(a.get("items"), list)
            for r in a["items"] if isinstance(r, dict)]
    if not rows:
        return None
    return any("owner_score" in r for r in rows)


def _int_1_100(v) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= 100


def scale_label_map(scale) -> list[tuple[int, str]]:
    """The /v1/scale label map as [(min, label)], keeping only rows the label control offers; [] when unusable."""
    rows = scale.get("label_map") if isinstance(scale, dict) else None
    if not isinstance(rows, list):
        return []
    return [(r[0], r[1]) for r in rows if isinstance(r, (list, tuple)) and len(r) == 2 and _int_1_100(r[0])
            and isinstance(r[1], str) and r[1] in dict(LABELS)]


def label_for(o, label_map) -> str | None:
    """The label stored with grade o: the first [min, label] of /v1/scale's map with o >= min (no copy kept here)."""
    for row in label_map or []:
        if isinstance(row, (list, tuple)) and len(row) == 2 and isinstance(row[0], int) and o >= row[0]:
            return row[1]
    return None


def scale_zones(scale, kind: str) -> list[dict]:
    """The slider's zones for this page kind ("aux" or the coverage default): rows whose lo and hi are
    integers within 1-100. An empty list means no slider."""
    zones = scale.get("aux" if kind == "aux" else "coverage") if isinstance(scale, dict) else None
    if not isinstance(zones, list):
        return []
    return [z for z in zones if isinstance(z, dict) and _int_1_100(z.get("lo")) and _int_1_100(z.get("hi"))
            and z["lo"] <= z["hi"]]


def zone_of(o, zones) -> dict | None:
    return next((z for z in zones or [] if z["lo"] <= o <= z["hi"]), None)


def zone_text(z: dict) -> str:
    """ "Digest 70-89: in For You at the default Signal line" (plain text)."""
    return f"{one_line(z.get('label'))} {z['lo']}-{z['hi']}: {one_line(z.get('does'))}"


def _clamp_grade(v) -> int:
    return max(1, min(100, int(round(v))))


def grade_default(it: dict) -> int:
    """Where the slider opens: the owner's last grade, else the grader's score, else 50, within 1-100."""
    for v in (it.get("owner_score"), it.get("score")):
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            return _clamp_grade(v)
    return 50


def zone_bar_html(zones, value) -> str:
    """The zone bar over the slider, 1 on the left: one segment per zone, as wide as its range, its
    meaning and effect on hover, the value's zone marked z-on. Every string is escaped."""
    spans = []
    for z in sorted(zones, key=lambda z: z["lo"]):
        band = z.get("band") if z.get("band") in BANDS else "other"
        on = " z-on" if z["lo"] <= value <= z["hi"] else ""
        tip = html.escape(f"{one_line(z.get('meaning'))} — {one_line(z.get('does'))}", quote=True)
        spans.append(f'<span class="z-zone z-{band}{on}" style="flex:{int(z["hi"]) - int(z["lo"]) + 1}" '
                     f'title="{tip}">{html.escape(one_line(z.get("label")))}</span>')
    return f'<div class="z-zones">{"".join(spans)}</div>'


def grade_request(page: FeedPage, it: dict, o: int, label_map) -> tuple[str, dict]:
    """(path, body) of the POST that records grade o. The grade's own label goes with it, so a core whose
    switch was turned off since saves the label alone instead of refusing the grade."""
    if page.kind == "aux":
        return page.feedback_path, {"item_id": it["item_id"], "owner_score": o, "label": label_for(o, label_map)}
    body = {"item_id": it["item_id"], "owner_score": o, "label": label_for(o, label_map),
            "ticker": it.get("grade_ticker") or it["ticker"]}
    if it.get("grade_id") is not None:
        body["grade_id"] = it["grade_id"]
    return page.feedback_path, body


def _real(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def grade_toast(o: int, zone, answer, label_map, score) -> str:
    """What a grade did: "Graded 85 · Digest.", then how it moved the card's source or company toward
    the lift (zenith-core's lift object). An answer without lift is a core with owner grades off: the
    label alone was saved. Never a title or a scope key."""
    answer = answer if isinstance(answer, dict) else {}
    if "lift" not in answer:
        label = label_for(o, label_map)
        return f"Saved as {LABEL_TEXT.get(label, label)} (owner grades are off)."
    name = one_line(zone.get("label")) if isinstance(zone, dict) else ""
    text = f"Graded {o} · {name}." if name else f"Graded {o}."
    lift = answer.get("lift")
    scope = lift.get("scope") if isinstance(lift, dict) else None
    kind = scope.get("kind") if isinstance(scope, dict) else None
    if kind not in ("source", "company"):
        return text
    before, after = _real(lift.get("before")), _real(lift.get("after"))
    if before is not None and after is not None and after > before:
        tail = "." if lift.get("in_force") is True else " once the lift is on."
        return f"{text} Similar cards on this {kind} rise +{after:g}{tail}"
    n, of, score = _real(lift.get("n_agree")), _real(lift.get("of")), _real(score)
    if score is not None and o > score and n is not None and of is not None and n < of:
        return f"{text} Raise {n:g} of {of:g} on this {kind}."
    return text


def _tenth(v, signed: bool = False) -> str:
    v = _real(v)
    if v is None:
        return "-"
    return f"{v:+.1f}" if signed else f"{v:.1f}"


def your_tuning_parts(state) -> tuple[list[str], list[list], dict[str, list[list]]]:
    """(plain-text lines, scope rows, gap rows by pipeline) for "Your tuning", from /v1/tune/state.
    Read only: what the lift does with the owner's raises, never a control."""
    state = state if isinstance(state, dict) else {}
    params = state.get("params") if isinstance(state.get("params"), dict) else {}
    k = params.get("k") if _real(params.get("k")) is not None else "?"
    days = params.get("max_age_days") if _real(params.get("max_age_days")) is not None else "?"
    lines = ["Lift is on." if state.get("lift_switch") == "on" else
             "Lift is off: your grades place their own card; the lifts below apply once it is on."]
    scopes = [s for s in state.get("scopes") or [] if isinstance(s, dict)] if isinstance(state.get("scopes"), list) else []
    rows = [[one_line(s.get("pipeline")), one_line(s.get("scope_kind")), one_line(s.get("scope_key")),
             f"+{_tenth(s.get('lift'))}", f"{_num(s.get('n_agree'))} of {k}", "yes" if s.get("applied") is True else "no"]
            for s in scopes]
    gap = state.get("gap") if isinstance(state.get("gap"), dict) else {}
    gaps = {}
    for p in ("coverage", "aux"):
        weeks = [w for w in gap.get(p) or [] if isinstance(w, dict)] if isinstance(gap.get(p), list) else []
        if weeks:
            gaps[p] = [[one_line(w.get("week")), _num(w.get("n")), _tenth(w.get("mean_signed"), True), _tenth(w.get("mean_abs"))]
                       for w in weeks]
    force = state.get("labels_in_force")
    parts = force if isinstance(force, dict) else {}
    total = sum(_num(parts.get(p)) for p in ("coverage", "aux")) if parts else _num(force)
    if not rows and not gaps and not total:
        lines.append("No owner grades in force yet.")
    else:
        split = f" (coverage {_num(parts.get('coverage'))}, auxiliary {_num(parts.get('aux'))})" if parts else ""
        lines.append(f"{_plural(total, 'raise')} in force over the last {days} days{split}.")
    lines.append(f"As of {utc_text(state.get('as_of'))}.")
    return lines, rows, gaps


def card_reason(it: dict) -> str | None:
    """The reason saved with the card's label (feeds return my_reason beside the label)."""
    reason = it.get("my_reason")
    return reason if reason in REASON_TEXT else None


def to_label_key(it: dict) -> tuple:
    """zenith-core's sort=to_label order (worker lib.js TO_LABEL_ORDER): confidence under
    0.6 first, then scores 60-79 nearest 70 first, then the rest; within each step score
    highest first, then newest first (item id; the aux feed breaks that tie by nm_rowid).
    A full order, so a kept card re-sorts back into the place it had."""
    conf, score = it.get("confidence"), it.get("score")
    score = score if isinstance(score, (int, float)) else None
    item_id = it.get("item_id")
    tail = (-(score if score is not None else -1), -(item_id if isinstance(item_id, int) else 0))
    if isinstance(conf, (int, float)) and conf < 0.6:
        return (0, 0) + tail
    if score is not None and 60 <= score <= 79:
        return (1, abs(score - 70)) + tail
    return (2, 0) + tail


def merge_items(batches, sort: str | None = None) -> list[dict]:
    # One item can match several selected names: show it once, in the API's
    # order (recent Leads first, then newest; or the To label order).
    items = {i["item_id"]: i for batch in batches for i in batch}
    if sort == "to_label":
        return sorted(items.values(), key=to_label_key)
    return sorted(items.values(), key=lambda x: (x.get("pinned") or 0, x["item_id"]), reverse=True)


def short_date(day: str | None) -> str:
    try:
        return datetime.strptime(str(day)[:10], "%Y-%m-%d").strftime("%b %d")
    except ValueError:
        return str(day or "")[:10]


def ago(iso: str | None) -> str:
    if not iso:
        return ""
    try:
        t = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return iso[:10]
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    s = (datetime.now(timezone.utc) - t).total_seconds()
    if s < 3600:
        return f"{max(1, int(s // 60))}m"
    if s < 86400:
        return f"{int(s // 3600)}h"
    if s < 86400 * 7:
        return f"{int(s // 86400)}d"
    return t.strftime("%b %d")


def safe_url(url: str | None) -> bool:
    return bool(url) and urlparse(str(url)).scheme in ("http", "https")


def source_badge(key: str, role: str | None = None) -> str:
    # Counterparty sources (customers, partners, programs, rivals, index providers).
    if role:
        return ROLE_BADGE.get(role, "Counterparty")
    if key.startswith("edgar_") or key.endswith("_sec_northland"):
        return "SEC"
    if key.endswith("_press") or key in ("mbody", "draganfly"):
        return "Wire"
    return "Issuer"


def status_tag(status: str | None) -> str:
    return STATUS_TAG.get(str(status or ""), "Other")


def one_line(text) -> str:
    return " ".join(str(text or "").split())


# SEC forms as zenith-core's tag vocabulary names them. A title "names" a form when it
# has news-monitor's EDGAR shape "<company>: <form>[ [Items ...]] filed <date>"
# ("Agility Robotics, Inc.: 8-K/A filed 2026-11-13", "Aurora: 8-K [Items 7.01, 9.01] filed ...").
# Anchoring on ": " keeps prose such as "Series D filed with ..." from reading as Form D.
SEC_FORMS = (r"8-K/A|8-K|10-Q/A|10-Q|10-K/A|10-K|6-K/A|6-K|20-F|40-F|S-1/A|S-1|S-3/A|S-3|S-4|S-8|F-1|F-3|424B[1-8]"
             r"|SC 13D/A|SC 13D|SC 13G/A|SC 13G|13F-HR|Form 3|Form 4|Form 5|DEF 14A|DEFA14A|PRE 14A|25-NSE"
             r"|NT 10-Q|NT 10-K|1-U|1-K|C|D")
TITLE_FORM = re.compile(rf":\s+({SEC_FORMS})(?:\s+\[Items[^\]]*\])?\s+filed\b")


def title_form(title) -> str | None:
    """The SEC form an EDGAR title says was filed ("Acme: 8-K/A [Items 5.02] filed ..." -> "8-K/A"), else None."""
    m = TITLE_FORM.search(one_line(title))
    return m.group(1) if m else None


def link_text(it: dict) -> str:
    """Plain (unescaped) text of the card's title link: "<headline> - <tag>" once the
    grader wrote a headline; until then the original title, with " - <form>" when the
    title says which SEC form was filed."""
    # card_headline: the headline a card_line was written for, on a row that does not carry its headline.
    headline, tag = one_line(it.get("card_headline") or it.get("headline")), one_line(it.get("headline_tag"))
    if headline:
        return f"{headline} - {tag}" if tag else headline
    title = one_line(it.get("title"))
    form = title_form(title)
    return f"{title} - {form}" if form and not title.endswith(f" - {form}") else title


def band_badge(it: dict) -> str:
    band, score = it.get("band"), it.get("score")
    if not band:
        return '<span class="z-badge pending">grading…</span>'
    cls = band if band in BANDS else "other"
    text = html.escape(str(band))
    if score is None or band in ("duplicate", "covered"):
        return f'<span class="z-badge {cls}">{text}</span>'
    return f'<span class="z-badge {cls}">{html.escape(str(score))} · {text}</span>'


def read_through(value) -> list[dict]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return []
    return [r for r in value or [] if isinstance(r, dict) and r.get("ticker")]


def read_through_chips(value) -> str:
    chips = []
    for r in read_through(value):
        ticker = html.escape(str(r["ticker"]))
        sign = html.escape(DIRECTION.get(r.get("direction"), str(r.get("direction") or "")))
        chips.append(f'<span class="z-chip" title="reads through to {ticker}">→ {ticker} {sign}</span>')
    return "".join(chips)


# ---- Bill autonomy lines (unit tested) --------------------------------------------
# /v1/feed's bill_lines for a bill item (zenith-core bill-lines.js): status "ok" with
# groups of rows and totals in dollars, "retry" while the bill is read, or "failed".
def usd(value) -> str:
    """$1.23B / $726.0M / $509K / $250, like zenith-core's grader block; "-" when unknown."""
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return "-"
    a, sign = abs(value), "-" if value < 0 else ""
    if a >= 1e9:
        return f"{sign}${a / 1e9:.{1 if a >= 1e11 else 2}f}B"
    if a >= 1e6:
        return f"{sign}${a / 1e6:.1f}M"
    if a >= 1e3:
        return f"{sign}${round(a / 1e3)}K"
    return f"{sign}${a:g}"


def signed_usd(value) -> str:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return "-"
    if value == 0:
        return "0"
    return f"+{usd(value)}" if value > 0 else usd(value)


def _request_text(t: dict) -> str:
    return f"request {usd(t.get('request'))}" if t.get("request_lines") else "no request figures"


def bill_lines_summary(bl) -> str | None:
    """One plain line for the card: the bill, its stage and the overall autonomy total."""
    if not isinstance(bl, dict):
        return None
    status = bl.get("status")
    if status == "retry":
        if bl.get("error") == "not_bill_xml":
            return "Autonomy lines: the lines file (the bill's XML) is not up yet, so its lines are not read"
        return "Autonomy lines: reading the bill text"
    if status == "failed":
        return f"Autonomy lines: the bill text could not be read ({one_line(bl.get('error')) or 'error'})"
    if status != "ok":
        return None
    t = bl.get("totals") or {}
    name = one_line(f"{bl.get('bill') or ''} {bl.get('version') or ''}")
    stage = f" ({one_line(bl.get('stage'))})" if bl.get("stage") else ""
    report = str(bl.get("package") or "").startswith("CRPT-")
    # No lines, or no amount counted: never "$0" (the program amounts of an
    # appropriations act are in its committee report).
    if not t.get("lines"):
        return f"Autonomy lines: {name}{stage}: none in the {'report' if report else 'bill'} text"
    note = " (report text only)" if report else ""
    return f"Autonomy lines: {name}{stage}: {bill_lines_total_text(t)}{note}"


def bill_lines_total_text(t: dict) -> str:
    """'N lines, $X (request $Y)', or 'N lines, no amounts counted' when no counted
    line carries an amount."""
    if not (t.get("bill") or t.get("change") or t.get("request_lines")):
        return f"{_num(t.get('lines'))} lines, no amounts counted"
    return f"{_num(t.get('lines'))} lines, {usd(t.get('bill'))} ({_request_text(t)})"


def bill_line_rows(group: dict) -> list[list[str]]:
    """Item, account, request, bill, change for one group's table. A change made inside
    another line shows where it sits; changes listed under a line are shown under it
    with an arrow and are not added again."""
    out = []
    for r in group.get("rows") or []:
        if not isinstance(r, dict):
            continue
        item = one_line(r.get("item"))
        if r.get("note"):
            item += f" ({one_line(r['note'])})"
        where = one_line(r.get("account") or r.get("section"))
        if r.get("line"):
            where += f", line {one_line(r['line'])}"
        if r.get("inside"):
            where += f", inside {one_line(r['inside'])}"
        if r.get("kind") == "provision":
            out.append([item, where, "-", "no amount", "-"])
            continue
        out.append([item, where, usd(r.get("request")), usd(r.get("bill")), signed_usd(r.get("change"))])
        for c in (r.get("changes") or [])[:12]:
            if isinstance(c, dict):
                out.append([f"↳ {one_line(c.get('item'))}", "", "", "", signed_usd(c.get("change"))])
    return out


def bill_lines_html(bl) -> str:
    """Grouped, collapsible tables: one <details> per group, its header carrying the
    group's total. Every string is escaped (html_table)."""
    if not isinstance(bl, dict) or bl.get("status") != "ok":
        return ""
    parts = []
    for g in bl.get("groups") or []:
        if not isinstance(g, dict):
            continue
        sums = "no amounts" if g.get("name") == "Provisions (no amount)" else f"{usd(g.get('bill'))} ({_request_text(g)})"
        head = html.escape(f"{one_line(g.get('name'))}: {_num(g.get('lines'))} lines, {sums}")
        table = html_table(["Item", "Account", "Request", "Bill", "Change"], bill_line_rows(g), wrap=0)
        parts.append(f'<details class="z-bl"><summary>{head}</summary>{table}</details>')
    more = _num(bl.get("more"))
    if more:
        parts.append(f'<div class="z-bl-more">+{more} smaller lines not stored (they are in the totals)</div>')
    return "".join(parts)


# zenith-core's dup_check words (dup-fold.js), as the badge's tooltip says them.
DUP_CHECK_TIP = {
    "bad_ref": "Its original is not a usable item id.",
    "missing": "Its original is not stored.",
    "self": "It names itself as its original.",
    "target_reject": "Its original is graded Reject.",
    "target_duplicate": "Its original is itself a duplicate.",
    "target_hidden": "Its original is not shown (skipped, held, muted or no longer covered).",
}


def why_html(it: dict, why: str) -> str:
    """The line under a card's title: zenith-core's card_line in place of the grader's why when the row has
    one (CARD_LINES=on), shown whole where feed.css cuts why at two lines; then card_watch, its dated line, in bold."""
    line, watch = one_line(it.get("card_line")), one_line(it.get("card_watch"))
    out = (f'<div class="z-why" style="-webkit-line-clamp:none">{html.escape(line)}</div>' if line
           else f'<div class="z-why">{html.escape(why)}</div>' if why else "")
    return out + (f'<div class="z-why"><b>{html.escape(watch)}</b></div>' if watch else "")


def card_html(page: FeedPage, it: dict) -> str:
    """Line 1: name, source/status tag, score · band, age. Line 2: the link text
    (headline - tag, else the original title; see link_text).
    Line 3: the card's line, else the grader's one-line why (clamped by CSS; why_html); read-through chips."""
    name = html.escape(shown_name(page, it))
    if page.kind == "aux":
        tag = status_tag(it.get("status"))
        extra = ""
    else:
        tag = source_badge(str(it.get("source_key") or ""), it.get("role"))
        extra = "".join(f'<span class="z-badge also">also {html.escape(a)}</span>' for a in str(it.get("also") or "").split(",") if a)
    seen = it.get("first_seen")
    age = f'<span class="z-age" title="first seen {html.escape(str(seen or ""), quote=True)}">{html.escape(ago(seen))}</span>' if seen else ""
    # The event date, when it is older than news-monitor's first sighting.
    event = f'<span class="z-age">· event {html.escape(short_date(it["event_date"]))}</span>' if it.get("event_date") else ""
    # Your label put the card above the grader's score (zenith-core raised). An older
    # zenith-core sends only owner_pick: in For You only because of the owner's High.
    if it.get("raised"):
        tip = html.escape("Your label put this card above the grader's score. The grader's score is unchanged.", quote=True)
        pick = f'<span class="z-badge raised" title="{tip}">{html.escape("Raised by you")}</span>'
    else:
        pick = '<span class="z-badge pick">Your pick</span>' if it.get("owner_pick") else ""
    # Lifted by tuning (zenith-core lifted, points above the grader's score); none until the lift is on.
    lifted = it.get("lifted")
    if isinstance(lifted, (int, float)) and not isinstance(lifted, bool) and lifted > 0:
        tip = html.escape("You raised three or more similar cards. Upward only.", quote=True)
        pick += f'<span class="z-badge raised" title="{tip}">{html.escape(f"Lifted by your tuning +{lifted:g}")}</span>'
    # A duplicate shown on its own: its original is not a card here (zenith-core dup_check, DUP_FOLD; absent otherwise).
    check = it.get("dup_check")
    if isinstance(check, str) and check:
        tip = html.escape(DUP_CHECK_TIP.get(check, "Its original is not shown as a card."), quote=True)
        pick += f'<span class="z-badge dup" title="{tip}">Duplicate of a card not shown</span>'
    head = (f'<b class="z-name">{name}</b><span class="z-badge src">{html.escape(tag)}</span>'
            f'{band_badge(it)}{pick}{age}{event}{extra}')
    title_text = html.escape(link_text(it))
    title = (f'<a href="{html.escape(str(it["url"]), quote=True)}" target="_blank" rel="noopener noreferrer">{title_text}</a>'
             if safe_url(it.get("url")) else title_text)
    why = why_html(it, one_line(it.get("why")))
    # Read-through chips: an auxiliary row's grade, or a covered peer's own Coverage row (zenith-core
    # relations.js readThrough; other Coverage rows carry no reads_through).
    chips = read_through_chips(it.get("reads_through"))
    rt = f'<div class="z-rt">{chips}</div>' if chips else ""
    # A bill item's autonomy total (the grouped table is in the card's expander).
    summary = bill_lines_summary(it.get("bill_lines")) if page.kind != "aux" else None
    bl = f'<div class="z-bl-sum">{html.escape(summary)}</div>' if summary else ""
    lead = " lead" if it.get("band") == "lead" else ""
    return (f'<div class="z-card{lead}"><div class="z-head">{head}</div>'
            f'<div class="z-title">{title}</div>{why}{bl}{rt}</div>')


def near_miss_cards(page: FeedPage, data) -> list[tuple[dict, str]]:
    """(item, card HTML) for each card of a /v1/near-miss answer, in the answer's order and
    once per item; [] for anything else (no answer, the switch off, an unexpected shape), so
    the shelf draws nothing rather than fail."""
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    cards, seen = [], set()
    try:
        for it in items:
            item_id = it.get("item_id") if isinstance(it, dict) else None
            if not isinstance(item_id, int) or isinstance(item_id, bool) or item_id in seen:
                continue
            seen.add(item_id)
            cards.append((it, card_html(page, it)))
    except Exception:  # noqa: BLE001
        return []
    return cards


def near_miss_caption(max_score: int, raise_on: bool) -> str:
    """The shelf's caption. What a Raise does follows the feed's raise_on, as the label guide
    does: without it (an older zenith-core, RAISE_OWN_CARD=off) a Raise only stores the label."""
    does = "Raise puts a card in For You as Medium." if raise_on else "Raise labels a card Medium."
    return f"Graded 40-{max_score} in the last 14 days, not labelled, not in For You. {does}"


# ---- Coverage page: source health and site changes (unit tested) ----------------
# From /v1/source-health and /v1/site-changes: news-monitor's EDGAR fast trigger,
# its Worker-egress probes and its site-structure watchers. Coverage page only.
SITE_DAYS = 14
SITE_LIMIT = 50
STRIP_NAMES = 4
PROBE_STALE_HOURS = 36
SITE_KIND = {
    "section_new": "New section", "section_gone": "Section gone", "child_new": "New sitemap",
    "child_gone": "Sitemap gone", "child_404": "Sitemap 404", "index_moved": "Sitemap moved", "index_gone": "No sitemap",
}


def _ago_text(iso: str | None) -> str:
    # "2h ago" for recent times; ago() gives a date ("Nov 12") past a week.
    a = ago(iso)
    return f"{a} ago" if a[:-1].isdigit() and a[-1:] in ("m", "h", "d") else a


def probes_stale(checked_at: str | None, now: datetime | None = None) -> bool:
    """True when the newest probe check is over PROBE_STALE_HOURS old (probes run once a day)."""
    if not checked_at:
        return False
    try:
        t = datetime.fromisoformat(str(checked_at).replace("Z", "+00:00"))
    except ValueError:
        return False
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return (now or datetime.now(timezone.utc)) - t > timedelta(hours=PROBE_STALE_HOURS)


def health_strip_html(health: dict) -> str:
    """One line: "SEC fast path: last 2h ago · IR probes: 2 failing (SYM events, KDK news)",
    failing names in red. Every value is escaped."""
    edgar = health.get("edgar_fast_path")
    if not isinstance(edgar, dict):
        sec = "unavailable"
    elif edgar.get("last_match_at"):
        sec = f"last {html.escape(_ago_text(edgar['last_match_at']))}"
    else:
        sec = "no matches yet"
    probes = health.get("ir_probes")
    if not isinstance(probes, dict):
        ir = "unavailable"
    elif probes_stale(probes.get("checked_at")):
        # Probes run daily: an old check says nothing about today (details in the popover).
        ir = f'<span class="z-bad">last checked {html.escape(_ago_text(probes["checked_at"]))}</span>'
    else:
        failing = [f for f in probes.get("failing") or [] if isinstance(f, dict)]
        if failing:
            names = [f'<span class="z-bad">{html.escape(str(f.get("label") or f.get("key") or "?"))}</span>'
                     for f in failing[:STRIP_NAMES]]
            more = f", +{len(failing) - STRIP_NAMES} more" if len(failing) > STRIP_NAMES else ""
            ir = f'<span class="z-bad">{len(failing)} failing</span> ({", ".join(names)}{more})'
        elif probes.get("ok"):
            ir = f"all {html.escape(str(probes['ok']))} OK"
        else:
            ir = "no checks yet"
    return f'<div class="z-health">SEC fast path: {sec} · IR probes: {ir}</div>'


def health_details(health: dict) -> list[str]:
    """Plain-text lines for the strip's popover (rendered with st.text, never Markdown)."""
    lines = []
    edgar = health.get("edgar_fast_path")
    if isinstance(edgar, dict):
        last = edgar.get("last_match_at")
        lines.append(f"SEC fast path (EDGAR latest-filings trigger): {edgar.get('matches_24h', 0)} filings matched in 24h, "
                     f"{edgar.get('matches_7d', 0)} in 7 days; last match {str(last)[:16].replace('T', ' ') + ' UTC' if last else 'none'}.")
    else:
        lines.append("SEC fast path: no data (edgar_latest_matches unavailable).")
    probes = health.get("ir_probes")
    if isinstance(probes, dict):
        failing = [f for f in probes.get("failing") or [] if isinstance(f, dict)]
        checked = probes.get("checked_at")
        lines.append(f"IR probes: {probes.get('ok', 0)} OK, {len(failing)} failing"
                     + (f"; last checked {_ago_text(checked)}." if checked else "."))
        for f in failing:
            since = str(f.get("since") or "")[:16].replace("T", " ")
            lines.append(f"  {f.get('label') or f.get('key')} ({f.get('key')}): {f.get('error') or 'failing'}"
                         + (f", failing as of {since} UTC" if since else ""))
    else:
        lines.append("IR probes: no data (probe results unavailable).")
    return lines


def site_changes_for(items, tickers) -> list[dict]:
    """The changes for the shown companies: notable first, then newest first."""
    shown = {str(t).upper() for t in tickers or []}
    rows = [c for c in items or [] if isinstance(c, dict) and str(c.get("ticker") or "").upper() in shown]
    rows.sort(key=lambda c: (str(c.get("detected_at") or ""), c.get("id") or 0), reverse=True)
    return sorted(rows, key=lambda c: not c.get("notable"))


def site_change_html(ch: dict) -> str:
    """Ticker · notable mark · kind · age, then the section and news-monitor's change text. Escaped."""
    ticker = html.escape(str(ch.get("ticker") or ""))
    kind = html.escape(SITE_KIND.get(str(ch.get("kind") or ""), str(ch.get("kind") or "change")))
    mark = '<span class="z-badge lead">notable</span>' if ch.get("notable") else ""
    seen = ch.get("detected_at")
    age = (f'<span class="z-age" title="detected {html.escape(str(seen), quote=True)}">{html.escape(ago(seen))}</span>'
           if seen else "")
    section = f'<code>{html.escape(str(ch["section"]))}</code> ' if ch.get("section") else ""
    detail = html.escape(one_line(ch.get("detail")))
    cls = " notable" if ch.get("notable") else ""
    return (f'<div class="z-site{cls}"><div class="z-head"><b class="z-name">{ticker}</b>{mark}'
            f'<span class="z-badge src">{kind}</span>{age}</div><div class="z-site-detail">{section}{detail}</div></div>')


# ---- Grader health (/v1/ops: Coverage strip and Tuning page; unit tested) --------------
GAP_NOTE = ("A gap usually means the account's usage limit refused a scheduled grader run: the routine "
            "stops in about a second, before it reaches zenith-core, so no run is recorded.")
BAD_STATUS = ("late", "down")


def _num(value) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _when(iso) -> datetime | None:
    try:
        t = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def run_ago(iso: str | None) -> str:
    """ "12 min ago", "3h ago", "2d ago", or a date past a week."""
    a = ago(iso)
    return f"{a[:-1]} min ago" if a.endswith("m") and a[:-1].isdigit() else _ago_text(iso)


def day_text(iso) -> str:
    """ "Nov 9" (no leading zero)."""
    t = _when(iso)
    return f"{t:%b} {t.day}" if t else str(iso or "")[:10]


def utc_text(iso) -> str:
    """ "Nov 22 13:00 UTC"."""
    t = _when(iso)
    if t is None:
        return str(iso or "")
    t = t.astimezone(timezone.utc)
    return f"{t:%b} {t.day} {t:%H:%M} UTC"


def _hours(value) -> str:
    try:
        return f"{round(float(value), 1):g} h"
    except (TypeError, ValueError):
        return "? h"


def grader_of(ops) -> dict | None:
    g = ops.get("grader") if isinstance(ops, dict) else None
    return g if isinstance(g, dict) else None


def grader_gaps(ops) -> list[dict]:
    return [x for x in (grader_of(ops) or {}).get("gaps_7d") or [] if isinstance(x, dict)]


def _plural(n: int, word: str) -> str:
    return f"{n} {word}" + ("" if n == 1 else "s")


def open_gap_of(g) -> dict | None:
    """The grader block's open gap (phase 1 /v1/ops), or None (none, or an older zenith-core)."""
    gap = g.get("open_gap") if isinstance(g, dict) else None
    return gap if isinstance(gap, dict) else None


def _missed(gap: dict) -> int:
    return max(1, _num(gap.get("missed_runs")))


def _every(g: dict, gap: dict | None = None) -> int | None:
    """Expected minutes between grader runs: the open gap's, else the grader block's."""
    for src in (gap or {}, g or {}):
        if src.get("expected_every_min") is not None and _num(src.get("expected_every_min")) > 0:
            return _num(src["expected_every_min"])
    return None


def released_by_source(backlog) -> tuple[list[dict], int | None]:
    """(rows, per_source) from backlog.released_by_source_today: rows of {source_key, n}, most
    first; per_source from the rows, the field's own object or backlog.budget. ([], None) when absent."""
    if not isinstance(backlog, dict):
        return [], None
    field = backlog.get("released_by_source_today")
    rows, cap = field, None
    if isinstance(field, dict):
        cap = field.get("per_source")
        rows = next((field[k] for k in ("top", "sources", "items") if isinstance(field.get(k), list)), [])
    rows = [r for r in rows or [] if isinstance(r, dict)] if isinstance(rows, list) else []
    if cap is None:
        cap = next((r["per_source"] for r in rows if r.get("per_source") is not None), None)
    budget = backlog.get("budget")
    if cap is None and isinstance(budget, dict):
        cap = budget.get("per_source")
    return sorted(rows, key=lambda r: -_num(r.get("n"))), (_num(cap) if cap is not None else None)


def grader_strip_html(ops) -> str:
    """One line: "Grader: last run 12 min ago · Aux backlog 96 (oldest Nov 9) · Headlines
    waiting 239 · Budget 20/20 today (max 4/5 per source)", the run part red when the grader
    is late or down or has missed runs. Escaped."""
    g = grader_of(ops)
    if g is None:
        return '<div class="z-health">Grader: not available yet</div>'
    last, status = g.get("last_run_at"), str(g.get("status") or "")
    run = f"last run {html.escape(run_ago(last))}" if last else "no runs yet"
    gap = open_gap_of(g)
    if gap is not None:
        run = f"{_plural(_missed(gap), 'run')} missed · {run}"
    if status in BAD_STATUS or gap is not None:
        run = f'<span class="z-bad">{html.escape(status or "late")} · {run}</span>'
    parts = [f"Grader: {run}"]
    backlog = g.get("backlog")
    if isinstance(backlog, dict):
        aux = f"Aux backlog {_num(backlog.get('aux_pending'))}"
        if _num(backlog.get("aux_pending")) and backlog.get("oldest_aux_pending_at"):
            aux += f" (oldest {html.escape(day_text(backlog['oldest_aux_pending_at']))})"
        parts += [aux, f"Headlines waiting {_num(backlog.get('headlines_waiting'))}"]
        budget = backlog.get("budget")
        if "released_today" in backlog and isinstance(budget, dict) and budget.get("total") is not None:
            use = f"Budget {_num(backlog.get('released_today'))}/{_num(budget.get('total'))} today"
            rows, cap = released_by_source(backlog)
            if rows:
                use += f" (max {_num(rows[0].get('n'))}/{cap if cap is not None else '?'} per source)"
            parts.append(use)
    return f'<div class="z-health">{" · ".join(parts)}</div>'


def open_gap_line(ops) -> str | None:
    """ "Now: no run since Nov 25 14:08 UTC (2 missed, expected every 30 min)." or None."""
    g = grader_of(ops)
    gap = open_gap_of(g)
    if gap is None:
        return None
    since = gap.get("from") or g.get("last_run_at")
    every = _every(g, gap)
    return (f"Now: no run since {utc_text(since)} ({_missed(gap)} missed"
            + (f", expected every {every} min" if every else "") + ").")


def gaps_header(ops) -> str:
    """The count of missed-run gaps in 7 days; never "No missed" while a gap is open."""
    gaps = grader_gaps(ops)
    if gaps:
        return f"Missed grader runs, last 7 days: {len(gaps)}."
    if open_gap_of(grader_of(ops)) is not None:
        return "No earlier missed grader runs in the last 7 days."
    return "No missed grader runs in the last 7 days."


def gap_lines(ops) -> list[str]:
    """Plain-text lines for the strip's popover: an open gap first, then the missed-run gaps in
    7 days, and why they happen."""
    if grader_of(ops) is None:
        return ["Grader health is not available yet (this zenith-core has no /v1/ops)."]
    now = open_gap_line(ops)
    lines = ([now] if now else []) + [gaps_header(ops)]
    for x in grader_gaps(ops):
        missed = f", {_num(x.get('missed_runs'))} missed" if x.get("missed_runs") is not None else ""
        lines.append(f"  {utc_text(x.get('from'))} to {utc_text(x.get('to'))} ({_hours(x.get('hours'))}{missed})")
    return lines + [GAP_NOTE]


def held_budget_text(backlog) -> str:
    """' N held for the daily grading budget (M released today of T).' when /v1/ops
    reports held rows (backlog.coverage_held / aux_held, released_today, budget.total);
    '' for an older zenith-core without those fields. Plain text (st.text)."""
    if not isinstance(backlog, dict) or not any(k in backlog for k in ("coverage_held", "aux_held")):
        return ""
    held = _num(backlog.get("coverage_held")) + _num(backlog.get("aux_held"))
    budget = backlog.get("budget")
    total = budget.get("total") if isinstance(budget, dict) else None
    if "released_today" in backlog:
        released = _num(backlog.get("released_today"))
        tail = f" ({released} released today of {_num(total)})" if total is not None else f" ({released} released today)"
    else:
        tail = ""
    return f" {held} held for the daily grading budget{tail}."


def grader_details(ops) -> list[str]:
    """Plain-text lines for the Tuning page's Grader section (gaps are a table there)."""
    g = grader_of(ops)
    if g is None:
        return ["Grader health is not available yet (this zenith-core has no /v1/ops)."]
    status, last = str(g.get("status") or "unknown"), g.get("last_run_at")
    lines = [f"Status: {status}. Last run {utc_text(last)} ({run_ago(last)})." if last
             else f"Status: {status}. No grader run recorded."]
    run = g.get("last_run")
    if isinstance(run, dict) and any(k in run for k in ("claimed", "graded")):
        lines.append("Last run: " + ", ".join(f"{k} {_num(run[k])}" for k in ("claimed", "graded") if k in run) + ".")
    if "runs_24h" in g:
        lines.append(f"Runs in the last 24 h: {_num(g['runs_24h'])}.")
    if _every(g):
        lines.append(f"Expected every {_every(g)} min.")
    backlog = g.get("backlog")
    if isinstance(backlog, dict):
        oldest = backlog.get("oldest_aux_pending_at")
        lines.append(f"Backlog: {_num(backlog.get('coverage_pending'))} coverage items pending, "
                     f"{_num(backlog.get('aux_pending'))} auxiliary pending"
                     + (f" (oldest first seen {utc_text(oldest)})" if oldest else "")
                     + f", {_num(backlog.get('headlines_waiting'))} graded cards waiting for a headline."
                     + held_budget_text(backlog))
    lines += grades_today_lines(g)
    if isinstance(backlog, dict):
        lines += backlog_phase1_lines(backlog)
    # Phase 2: one golden-replay line from ops.replay ({armed, last}; null or absent on an
    # older zenith-core). Counts and a verdict only: ops.replay carries no item codes.
    replay = ops.get("replay") if isinstance(ops, dict) else None
    if isinstance(replay, dict):
        armed, done = replay.get("armed"), replay.get("last")
        if isinstance(armed, dict):
            what = " ".join(p for p in (one_line(armed.get("kind")), one_line(armed.get("rubric_version"))) if p) or "?"
            scope = one_line(armed.get("scope"))
            line = f"Golden replay armed: {what}" + (f" (scope {scope})" if scope else "")
            if armed.get("n_items") is not None:
                line += f", {_num(armed.get('n_graded'))}/{_num(armed.get('n_items'))} graded"
            lines.append(line + ".")
        elif isinstance(done, dict):
            verdict = one_line(done.get("verdict")) or one_line(done.get("status")) or "unknown"
            when = done.get("finished_at")
            lines.append(f"Last golden replay: {one_line(done.get('kind')) or '?'}, {verdict}"
                         + (f" (finished {utc_text(when)})" if when else "") + ".")
    for c in g.get("checks") or []:
        if isinstance(c, dict):
            state = str(c.get("state") or "?")
            detail = one_line(c.get("detail")) if state != "ok" else ""
            lines.append(f"Check {c.get('key') or '?'}: {state}" + (f". {detail}" if detail else ""))
    return lines


def _grades_part(name: str, d) -> str:
    if not isinstance(d, dict):
        return ""
    paths = [("budgeted", "budgeted"), ("fast_path", "fast path"), ("regrade", "re-grades"), ("own_lane", "own lane")]
    inner = ", ".join(f"{text} {_num(d.get(k))}" for k, text in paths if k in d)
    return f"{name} {_num(d.get('n'))}" + (f" ({inner})" if inner else "")


def grades_today_lines(g) -> list[str]:
    """ "Grades today (UTC): coverage 12 (budgeted 4, fast path 7, re-grades 1, own lane 5);
    auxiliary 3 (...)." from grader.grades_today; [] for an older zenith-core."""
    today = g.get("grades_today") if isinstance(g, dict) else None
    if not isinstance(today, dict):
        return []
    parts = [p for p in (_grades_part("coverage", today.get("coverage")), _grades_part("auxiliary", today.get("aux"))) if p]
    return [f"Grades today (UTC): {'; '.join(parts)}."] if parts else []


def backlog_phase1_lines(backlog: dict) -> list[str]:
    """Tuning lines for the phase 1 backlog fields, each only when /v1/ops sends it."""
    lines = []
    rows, cap = released_by_source(backlog)
    if rows:
        lines.append("Released today by source: " + ", ".join(
            f"{one_line(r.get('source_key')) or '?'} {_num(r.get('n'))}/{cap if cap is not None else '?'}" for r in rows) + ".")
    stuck, stale = backlog.get("stuck_claims"), backlog.get("stale_claims")
    stuck = stuck if isinstance(stuck, dict) else {}
    stale = stale if isinstance(stale, dict) else {}
    counts = [_num(stuck.get("coverage")), _num(stuck.get("aux")), _num(stale.get("coverage")), _num(stale.get("aux"))]
    if any(counts):
        lines.append(f"Claims not returned after 15 min: coverage {counts[0]}, auxiliary {counts[1]} "
                     f"(lease expired: {counts[2]}/{counts[3]}).")
    held = _num(backlog.get("source_cap_held"))
    if held > 0:
        budget = backlog.get("budget")
        per = budget.get("per_source") if isinstance(budget, dict) else None
        lines.append(f"Held by the source cap: {held} (hidden from the feeds until released"
                     + (f", at most {_num(per)} per source a day" if per is not None else "") + ").")
    return lines


# ---- Phase 1: grader banner (/v1/ops on every Streamlit page; unit tested) -----------
# Red when the grader missed a scheduled run, is late or down, or left coverage claims
# unreturned. Aux stuck or stale claims and the queue_stale check never trigger it (aux
# lease expiries are routine; queue_stale is on Tuning). Never starts with "Grader:", the strip.
def grader_alert(ops) -> str | None:
    """Plain text for the banner, or None when all is well (or there is no grader block)."""
    g = grader_of(ops)
    if g is None:
        return None
    status = str(g.get("status") or "")
    gap = open_gap_of(g)
    unfinished = g.get("last_run_unfinished") is True
    if status not in BAD_STATUS and gap is None and not unfinished:
        return None
    parts = []
    if gap is not None:
        since = gap.get("from") or g.get("last_run_at")
        since = str(since) if since else None
        every = _every(g, gap)
        lead = (f"Grader down: missed {_plural(_missed(gap), 'run')}," if status == "down"
                else f"Grader missed {_plural(_missed(gap), 'run')}:")
        when = f"last activity {utc_text(since)} ({run_ago(since)})" if since else "no run recorded"
        parts.append(f"{lead} {when}" + (f", expected every {every} min" if every else ""))
    elif status in BAD_STATUS:
        # An older zenith-core (no open_gap): its status alone.
        last = g.get("last_run_at")
        parts.append(f"Grader {status}: " + (f"last run {run_ago(str(last))}" if last else "no run recorded"))
    if unfinished:
        backlog = g.get("backlog") if isinstance(g.get("backlog"), dict) else {}
        stuck = backlog.get("stuck_claims") if isinstance(backlog.get("stuck_claims"), dict) else {}
        c = _num(stuck.get("coverage"))
        what = f"{_plural(c, 'coverage item')}" if c else "coverage items"
        parts.append(f"Last run stopped part-way: {what} claimed over 15 min ago and not returned")
    return " · ".join(parts) or None


def grader_banner_html(ops) -> str:
    """The banner's HTML (escaped), or "" when there is nothing to show."""
    text = grader_alert(ops)
    return f'<div class="z-banner">{html.escape(text)}</div>' if text else ""


def grader_banner() -> None:
    """Every Streamlit page: the red grader banner, from the cached /v1/ops the strip shares."""
    ops, _ = optional_json("/v1/ops")
    try:
        banner = grader_banner_html(ops) if ops is not None else ""
    except Exception:
        # A malformed /v1/ops must not break a page that only shows the banner.
        banner = ""
    if banner:
        st.markdown(banner, unsafe_allow_html=True)


# ---- Zenith show (phase 0) ---------------------------------------------------------
# The Coverage page's news-monitor ops strip (/v1/news-ops), the Brief page (/v1/brief,
# /v1/calendar) and the Tuning page's Recall section (/v1/recall). Pure functions are
# unit tested; every server string is escaped and links must be http(s).

# ---- News-monitor ops strip (/v1/news-ops; unit tested) ----
OPS_NAMES = 3
ALERT_TEXT = {"outage": "outage", "break": "break", "crosscheck_missing_release": "release missing for a filing",
              "crosscheck_missing_filing": "filing missing for a release", "lateness": "late",
              "never_yielded": "never yielded", "owner_empty": "empty newsroom", "all_excluded": "all items excluded",
              "redirect_host": "redirected off-host", "feed_html": "page, not a feed", "no_state": "never polled",
              "scale_trigger": "capacity trigger", "silence": "silent", "layout_drift": "page layout changed"}
BING_NOTE = "Bing feed flaps are left out ({n} open now): they clear by themselves in about 18 minutes."


def rule_text(rule) -> str:
    rule = str(rule or "")
    return ALERT_TEXT.get(rule, rule.replace("_", " "))


def alert_name(a: dict) -> str:
    """ "lane:strategic_noncompany" -> "strategic noncompany lane"; "ticker:ONDS" -> "ONDS";
    "scale:..." -> "capacity"; otherwise the source key."""
    key = str((a or {}).get("source_key") or "?")
    if key.startswith("lane:"):
        return f"{key[5:].replace('_', ' ')} lane"
    if key.startswith("ticker:"):
        return key[7:]
    if key.startswith("scale:"):
        return "capacity"
    return key


def detail_text(v) -> str:
    """A detail value as text: a list joined with ", " (items 7.01, 9.01). The caller escapes it."""
    return ", ".join(str(x) for x in v) if isinstance(v, list) else str(v)


def _alerts_of(news_ops) -> dict | None:
    a = news_ops.get("alerts") if isinstance(news_ops, dict) else None
    return a if isinstance(a, dict) else None


def _managed_of(news_ops) -> dict | None:
    m = news_ops.get("managed") if isinstance(news_ops, dict) else None
    return m if isinstance(m, dict) else None


def _open_alerts(alerts: dict) -> list[dict]:
    return [a for a in alerts.get("open") or [] if isinstance(a, dict)]


def ops_strip_html(news_ops) -> str:
    """One line: "News-monitor: 3 open alerts (strategic noncompany lane late, ONDS release missing
    for a filing, pi outage) · Managed lane: 7 of 120 failing". A part is red only when its count is
    above 0; a missing block reads "unavailable". Every value is escaped."""
    alerts = _alerts_of(news_ops)
    if alerts is None:
        nm = "unavailable"
    else:
        counted = [a for a in _open_alerts(alerts) if not a.get("acknowledged") and not a.get("snoozed")]
        n = _num(alerts.get("open_count"))
        if n:
            names = [f"{alert_name(a)} {rule_text(a.get('rule'))}" for a in counted[:OPS_NAMES]]
            more = f", +{n - OPS_NAMES} more" if n > OPS_NAMES else ""
            listed = f" ({html.escape(', '.join(names))}{more})" if names else ""
            nm = f'<span class="z-bad">{n} open alert{"" if n == 1 else "s"}</span>{listed}'
        else:
            nm = "no open alerts"
    managed = _managed_of(news_ops)
    if managed is None:
        lane = "unavailable"
    else:
        failing = _num(managed.get("failing_count"))
        text = f"{failing} of {_num(managed.get('configured'))} failing"
        lane = f'<span class="z-bad">{text}</span>' if failing else text
    return f'<div class="z-health">News-monitor: {nm} · Managed lane: {lane}</div>'


def ops_details(news_ops) -> list[str]:
    """Plain-text lines for the strip's Alerts popover (st.text, never Markdown): each open alert,
    the Bing note, then each failing managed source. No grader gaps (the grader strip has them)."""
    lines = []
    alerts = _alerts_of(news_ops)
    if alerts is None:
        lines.append("News-monitor alerts: unavailable (ops_alerts could not be read).")
    else:
        rows = _open_alerts(alerts)
        if not rows:
            lines.append("News-monitor: no open alerts.")
        for a in rows:
            d = a.get("detail") if isinstance(a.get("detail"), dict) else {}
            line = f"{alert_name(a)}: {rule_text(a.get('rule'))}, open since {utc_text(a.get('opened_at'))}"
            if "fail_count" in d:
                line += f", {_num(d['fail_count'])} fails"
            if d.get("last_error"):
                line += f", {one_line(d['last_error'])}"
            if d.get("items") not in (None, "", []):
                line += f", items {detail_text(d['items'])}"
            if d.get("url") and safe_url(d.get("url")):
                line += f", {d['url']}"
            if a.get("acknowledged"):
                line += " (acknowledged)"
            if a.get("snoozed"):
                line += " (snoozed)"
            lines.append(line)
        lines.append(BING_NOTE.format(n=_num(alerts.get("bing_open"))))
    managed = _managed_of(news_ops)
    if managed is None:
        lines.append("Managed lane: unavailable (its tables could not be read).")
    else:
        failing = [f for f in managed.get("failing") or [] if isinstance(f, dict)]
        lines.append(f"Managed lane: {len(failing)} of {_num(managed.get('configured'))} sources failing (3 or more fails in a row).")
        for f in failing:
            last = f"last ok {day_text(f['last_ok'])}" if f.get("last_ok") else "never ok"
            err = f", {one_line(f['last_error'])}" if f.get("last_error") else ""
            lines.append(f"  {one_line(f.get('name')) or f.get('key')} ({f.get('key')}): {_num(f.get('fail_count'))} fails, {last}{err}")
    return lines


def ops_strip() -> None:
    """Coverage page: news-monitor's open alerts and the managed lane, details in a popover.
    It never calls /v1/ops (the grader strip above it does)."""
    news_ops, why = optional_json("/v1/news-ops")
    if news_ops is None:
        st.caption(f"News-monitor ops {why}")
        return
    row = st.container(horizontal=True, gap="small", vertical_alignment="center", key="zops")
    row.markdown(ops_strip_html(news_ops), unsafe_allow_html=True, width="content")
    with row.popover("Alerts", width="content"):
        for line in ops_details(news_ops):
            st.text(line)


# ---- Brief and calendar (/v1/brief, /v1/calendar; unit tested) ----
BRIEF_WINDOWS = {"12 h": 12, "24 h": 24, "3 days": 72}
BRIEF_DEFAULT = "24 h"
BRIEF_CAP = {"graded": 40, "counterparty": 15, "waiting": 20}
CAL_DAYS = 30
CAL_WINDOW_MAX_DAYS = 92
CAL_HIDDEN_KINDS = ("status_event",)
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def _clip(text, n: int) -> str:
    s = one_line(text)
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _link(url, text: str) -> str:
    """Escaped text, linked only when the url is http(s)."""
    t = html.escape(text)
    if safe_url(url):
        return f'<a href="{html.escape(str(url), quote=True)}" target="_blank" rel="noopener noreferrer">{t}</a>'
    return t


def brief_since(hours, now: datetime | None = None) -> str:
    """now - hours, floored to the UTC hour: a stable ?since= for get_json's 30 s cache."""
    t = (now or datetime.now(timezone.utc)).astimezone(timezone.utc) - timedelta(hours=float(hours))
    return t.strftime("%Y-%m-%dT%H:00:00Z")


def brief_item_html(r: dict) -> str:
    """A Lead or Digest row as a compact card: ticker, score · band, age; the link text
    (headline - tag, else the title); the why line clipped to 240."""
    ticker, item_ticker = str(r.get("ticker") or ""), str(r.get("item_ticker") or "")
    src = (f'<span class="z-badge src">from {html.escape(item_ticker)}</span>'
           if item_ticker and item_ticker != ticker else "")
    when = r.get("graded_at")
    age = f'<span class="z-age">{html.escape(ago(when))}</span>' if when else ""
    why = why_html(r, _clip(r.get("why"), 240))
    lead = " lead" if r.get("band") == "lead" else ""
    return (f'<div class="z-card{lead}"><div class="z-head"><b class="z-name">{html.escape(ticker)}</b>{band_badge(r)}{src}{age}</div>'
            f'<div class="z-title">{_link(r.get("url"), link_text(r))}</div>{why}</div>')


def brief_counterparty_html(r: dict) -> str:
    """TICKER ← role · score · link text — why (180)."""
    text = one_line(r.get("card_line")) or _clip(r.get("why"), 180)
    why = f" — {html.escape(text)}" if text else ""
    why += f"<br><b>{html.escape(one_line(r['card_watch']))}</b>" if r.get("card_watch") else ""
    return (f'<div class="z-cal"><b>{html.escape(str(r.get("ticker") or ""))}</b> ← {html.escape(str(r.get("role") or ""))}'
            f' · {html.escape(str(r.get("score") if r.get("score") is not None else "?"))} · {_link(r.get("url"), link_text(r))}{why}</div>')


def brief_waiting_html(r: dict) -> str:
    """TICKER · age since first seen · title link."""
    seen = r.get("nm_first_seen")
    age = f" · {html.escape(ago(seen))}" if seen else ""
    return f'<div class="z-cal"><b>{html.escape(str(r.get("ticker") or ""))}</b>{age} · {_link(r.get("url"), link_text(r))}</div>'


def brief_health_lines(h) -> list[str]:
    """Plain text: the grader's last run, grades in this window, and news-monitor's covered sources."""
    h = h if isinstance(h, dict) else {}
    last = h.get("grader_last_run")
    lines = [f"Grader last ran {utc_text(last)} ({run_ago(last)})." if last else "Grader has never run.",
             f"{_num(h.get('graded_in_window'))} grades in this window."]
    nm = h.get("news_monitor")
    if not isinstance(nm, dict) or nm.get("error"):
        err = one_line(nm.get("error")) if isinstance(nm, dict) else "no data"
        lines.append(f"news-monitor: unavailable ({err}).")
        return lines
    failing = [f for f in nm.get("failing") or [] if isinstance(f, dict)]
    if not failing:
        lines.append("news-monitor: all covered sources OK.")
        return lines
    lines.append(f"news-monitor: {len(failing)} covered source{'' if len(failing) == 1 else 's'} failing.")
    for f in failing:
        ok = f"last ok {utc_text(f['last_ok'])}" if f.get("last_ok") else "never ok"
        lines.append(f"  {f.get('key')} ({f.get('ticker')}): {_num(f.get('fail_count'))} fails, {ok}")
    return lines


def brief_label_html(r: dict) -> str:
    """item N · TICKER score · title link · why it was picked."""
    return (f'<div class="z-cal">item {html.escape(str(r.get("item_id")))} · <b>{html.escape(str(r.get("ticker") or ""))}'
            f' {html.escape(str(r.get("score") if r.get("score") is not None else ""))}</b> · {_link(r.get("url"), link_text(r))}'
            f' · <i>{html.escape(one_line(r.get("why")))}</i></div>')


def _day(value) -> datetime | None:
    try:
        return datetime.strptime(str(value)[:10], "%Y-%m-%d")
    except ValueError:
        return None


def _span_days(e: dict) -> int:
    start, end = _day(e.get("start")), _day(e.get("end") or e.get("start"))
    return (end - start).days + 1 if start and end else 1


def calendar_groups(entries, today: str, ticker: str | None = None, review: bool = False) -> dict:
    """{"dated": [(day, [entries])], "weekly": [entries + weekday], "windows": [entries], "long": n}.
    Status events and context lines are always left out, review dates unless review."""
    keep = []
    for e in entries or []:
        if not isinstance(e, dict) or e.get("kind") in CAL_HIDDEN_KINDS or e.get("context"):
            continue
        if e.get("kind") == "open_item_expiry" and not review:
            continue
        if ticker and e.get("ticker") != ticker:
            continue
        keep.append(e)
    dated: dict[str, list] = {}
    weekly, seen, windows, long = [], set(), [], 0
    for e in keep:
        start = str(e.get("start") or "")
        if e.get("recurring"):
            key = (e.get("ticker"), e.get("text"))
            if key in seen:
                continue
            seen.add(key)
            d = _day(start)
            weekly.append({**e, "weekday": WEEKDAYS[d.weekday()] if d else ""})
        elif e.get("precision") == "day":
            if start >= str(today):
                dated.setdefault(start, []).append(e)
        elif _span_days(e) <= CAL_WINDOW_MAX_DAYS:
            windows.append(e)
        else:
            long += 1
    days = [(d, sorted(es, key=lambda e: (not e.get("confirmed"), str(e.get("ticker") or "")))) for d, es in sorted(dated.items())]
    windows.sort(key=lambda e: (str(e.get("start") or ""), str(e.get("ticker") or "")))
    return {"dated": days, "weekly": weekly, "windows": windows, "long": long}


def calendar_day_label(day) -> str:
    """ "Mon Nov 30"."""
    d = _day(day)
    return f"{d:%a} {d:%b} {d.day}" if d else str(day or "")


def calendar_entry_html(e: dict, show_day: bool = False, day_key: str = "start") -> str:
    """TICKER · text, then its tags (confirmed notice, council agenda (as first seen) or its outcome
    "decided: …" / "deferred: …", estimate, deadline, weekly, the time) and a source link (a decided
    or deferred agenda links its outcome row). A window says from when to when. show_day shows the
    entry's day_key day ("start", or "outcome_day" for council outcomes). Escaped."""
    tags = []
    kind = e.get("kind")
    url = e.get("url")
    if kind == "graded_notice":
        tags.append("confirmed notice")
    elif kind == "council_agenda" and (e.get("closed") or e.get("deferred")):
        tags.append(f"{'decided' if e.get('closed') else 'deferred'}: {one_line(e.get('outcome'))}")
        url = e.get("outcome_url") or url
    elif kind == "council_agenda":
        tags.append("council agenda (as first seen)")
    if e.get("approx"):
        tags.append("estimate")
    if e.get("deadline"):
        tags.append("deadline")
    if e.get("recurring"):
        tags.append(f"weekly{' on ' + e['weekday'] if e.get('weekday') else ''}")
    if e.get("time"):
        tags.append(f"({one_line(e['time'])})")
    when = ""
    if e.get("precision") != "day" and not e.get("recurring"):
        when = (f'<span class="z-age">from {html.escape(day_text(e.get("start")))} to {html.escape(day_text(e.get("end") or e.get("start")))}'
                f' ({html.escape(str(e.get("precision") or ""))})</span> ')
    elif show_day:
        when = f'<span class="z-age">{html.escape(calendar_day_label(e.get(day_key)))}</span> '
    tag = "".join(f' <span class="z-age">· {html.escape(t)}</span>' for t in tags)
    src = (f' · <a href="{html.escape(str(url), quote=True)}" target="_blank" rel="noopener noreferrer">source</a>'
           if safe_url(url) else "")
    return (f'<div class="z-cal">{when}<b>{html.escape(str(e.get("ticker") or ""))}</b> · '
            f'{html.escape(one_line(e.get("text")))}{tag}{src}</div>')


def _html_rows(rows) -> None:
    for r in rows:
        st.markdown(r, unsafe_allow_html=True)


def brief_sections(data: dict) -> None:
    """The brief's sections, in its own order, from GET /v1/brief."""
    groups = [g for g in data.get("leads_digests") or [] if isinstance(g, dict)]
    n_graded = sum(len(g.get("items") or []) for g in groups)
    st.markdown(f"##### Leads and Digests ({n_graded})")
    if not n_graded:
        st.caption("None graded in this window.")
    shown = 0
    for g in groups:
        if shown >= BRIEF_CAP["graded"]:
            break
        st.markdown(f"**{html.escape(str(g.get('ticker') or ''))}**")
        for r in g.get("items") or []:
            if shown >= BRIEF_CAP["graded"]:
                break
            if isinstance(r, dict):
                st.markdown(brief_item_html(r), unsafe_allow_html=True)
                shown += 1
    if n_graded > BRIEF_CAP["graded"]:
        st.caption(f"… and {n_graded - BRIEF_CAP['graded']} more on the Coverage page.")

    cp = [r for r in data.get("counterparty") or [] if isinstance(r, dict)]
    st.markdown(f"##### Counterparty items that passed ({len(cp)})")
    if not cp:
        st.caption("None.")
    _html_rows(brief_counterparty_html(r) for r in cp[: BRIEF_CAP["counterparty"]])
    if len(cp) > BRIEF_CAP["counterparty"]:
        st.caption(f"… and {len(cp) - BRIEF_CAP['counterparty']} more.")

    w = data.get("waiting") if isinstance(data.get("waiting"), dict) else {}
    items = [r for r in w.get("items") or [] if isinstance(r, dict)]
    count, cp_count = _num(w.get("count")), _num(w.get("counterparty_count"))
    oldest = f" · oldest {run_ago(w['oldest'])}" if w.get("oldest") else ""
    if w.get("segment") in SEGMENT_TEXT:
        # Segment picked (brief_for_segment): the covered rows of that segment among the listed ones.
        more = "+" if w.get("more") else ""
        st.markdown(f"##### Waiting for a grade ({count}{more} covered, {SEGMENT_TEXT[w['segment']]}){html.escape(oldest)}")
    else:
        st.markdown(f"##### Waiting for a grade ({count} covered, {cp_count} counterparty){html.escape(oldest)}")
    if not items:
        st.caption("Queue is clear.")
    _html_rows(brief_waiting_html(r) for r in items[: BRIEF_CAP["waiting"]])
    if count > BRIEF_CAP["waiting"]:
        st.caption(f"… and {count - BRIEF_CAP['waiting']} more.")

    cats = [e for e in data.get("catalysts") or [] if isinstance(e, dict)]
    st.markdown(f"##### Next 7 days ({len(cats)})")
    if not cats:
        st.caption("Nothing dated.")
    _html_rows(calendar_entry_html(e, show_day=True) for e in cats)

    # Council agendas decided or deferred in the last 7 days (an older zenith-core sends none).
    outcomes = [e for e in data.get("council_outcomes") or [] if isinstance(e, dict)]
    if outcomes:
        st.markdown(f"##### Council outcomes, last 7 days ({len(outcomes)})")
        _html_rows(calendar_entry_html(e, show_day=True, day_key="outcome_day") for e in outcomes)

    st.markdown("##### Health")
    for line in brief_health_lines(data.get("health")):
        st.text(line)

    picks = [r for r in data.get("to_label") or [] if isinstance(r, dict)]
    st.markdown(f"##### Label these ({len(picks)})")
    if not picks:
        st.caption("Nothing unlabelled this week.")
    else:
        st.caption("Label it on the Coverage page.")
    _html_rows(brief_label_html(r) for r in picks)


def brief_calendar(segment: str = SEGMENT_ALL, ai_apps=None) -> None:
    """The next 30 days from GET /v1/calendar: dated entries by day, weekly lines, then windows.
    A picked segment keeps that segment's companies (entries and the Company list); All is unchanged."""
    st.markdown(f"##### Calendar · next {CAL_DAYS} days")
    data, why = optional_json("/v1/calendar", (("days", CAL_DAYS),))
    if data is None:
        st.caption(f"Calendar {why}.")
        return
    entries = [e for e in data.get("entries") or [] if isinstance(e, dict)]
    if segment != SEGMENT_ALL and ai_apps is not None:
        entries = [e for e in entries if segment_of(e.get("ticker"), ai_apps) == segment]
    today = str(data.get("from") or datetime.now(timezone.utc).strftime("%Y-%m-%d"))
    stats, _ = optional_json("/v1/stats")
    tickers = [str(t) for t in (stats or {}).get("tickers") or [] if t] or sorted({str(e["ticker"]) for e in entries if e.get("ticker")})
    tickers = segment_tickers(tickers, segment, ai_apps)
    ctl = st.container(horizontal=True, gap="small", vertical_alignment="center", key="zcal")
    pick = ctl.selectbox("Company", ["All"] + tickers, key="cal-ticker", persist_state="session", width=180)
    review = ctl.toggle("Show review dates", key="cal-review")
    groups = calendar_groups(entries, today, None if pick in (None, "All") else pick, review)
    if not groups["dated"]:
        st.caption(f"Nothing dated in the next {CAL_DAYS} days.")
    for day, es in groups["dated"]:
        st.markdown(f'<div class="z-cal-day">{html.escape(calendar_day_label(day))}</div>', unsafe_allow_html=True)
        _html_rows(calendar_entry_html(e) for e in es)
    if groups["weekly"]:
        st.markdown('<div class="z-cal-day">Weekly</div>', unsafe_allow_html=True)
        _html_rows(calendar_entry_html(e) for e in groups["weekly"])
    with st.expander(f"Windows open in the next {CAL_DAYS} days ({len(groups['windows'])})", expanded=False):
        if not groups["windows"]:
            st.caption("No windows.")
        _html_rows(calendar_entry_html(e) for e in groups["windows"])
        if groups["long"]:
            st.caption(f"{groups['long']} longer spans (over {CAL_WINDOW_MAX_DAYS} days) are not listed.")
    st.caption("Dates come from the company sheets, graded date notices and council agendas.")


def render_brief() -> None:
    """The Brief page: the brief as data (no model, nothing sent anywhere), then the calendar."""
    with st.sidebar:
        st.markdown('<div class="z-brand">ZEN<span>I</span>TH</div><div class="z-sub">brief and calendar</div>',
                    unsafe_allow_html=True)
        st.write("")
        if st.button("Refresh", key="brief-refresh"):
            get_json.clear()
            st.rerun()
    _show_flash()
    grader_banner()
    st.markdown("#### Brief")
    window = st.segmented_control("Window", list(BRIEF_WINDOWS), default=BRIEF_DEFAULT, required=True, key="brief-window",
                                  persist_state="session", label_visibility="collapsed") or BRIEF_DEFAULT
    with st.sidebar:
        # Physical AI / AI Apps / All: narrows what this page draws; the request is the same for every segment.
        segment, ai_apps = segment_control(st, "brief-segment")
    data, why = optional_json("/v1/brief", (("since", brief_since(BRIEF_WINDOWS.get(window, 24))),))
    if data is None:
        st.caption(f"Brief {why}.")
    else:
        st.caption(f"Since {utc_text(data.get('from'))} · built {utc_text(data.get('generated_at'))} from the database, no model")
        if segment != SEGMENT_ALL and ai_apps is not None:
            st.caption(f"Showing {SEGMENT_TEXT[segment]} only. Health covers every company.")
        brief_sections(brief_for_segment(data, segment, ai_apps))
    brief_calendar(segment, ai_apps)


# ---- Recall scoreboard (/v1/recall; unit tested) ----
RECALL_STATUS = [("on_time", "On time"), ("late", "Late"), ("partial", "Partial"), ("missed", "Missed")]
RECALL_KIND_TEXT = {"filing": "Filings", "regulator": "Regulators", "local_government": "Local government",
                    "program_award": "Program awards", "register": "Registers", "trade_press": "Trade press",
                    "news": "Releases and news"}
RECALL_CAPTION = ("Material events from the audit miss test. On time: captured and graded promptly. Late: captured 3 or "
                  "more days after the event. Partial: part of it captured. Missed: not captured.")


def recall_rows(data) -> list[list]:
    """An All row (from by_status and total), then one row per kind: [kind, on time, late, partial, missed, total]."""
    data = data if isinstance(data, dict) else {}
    st_ = data.get("by_status") if isinstance(data.get("by_status"), dict) else {}
    rows = [["All"] + [_num(st_.get(k)) for k, _ in RECALL_STATUS] + [_num(data.get("total"))]]
    for k in data.get("by_kind") or []:
        if isinstance(k, dict):
            kind = str(k.get("kind") or "")
            rows.append([RECALL_KIND_TEXT.get(kind, kind.replace("_", " "))] + [_num(k.get(s)) for s, _ in RECALL_STATUS]
                        + [_num(k.get("total"))])
    return rows


def recall_summary(data) -> str:
    """ "7 events · 3 on time (43%) · 2 late · 1 partial · 1 missed · checked Nov 24" (synthetic numbers)."""
    data = data if isinstance(data, dict) else {}
    st_ = data.get("by_status") if isinstance(data.get("by_status"), dict) else {}
    total = _num(data.get("total"))
    on_time = _num(st_.get("on_time"))
    pct = f" ({round(100 * on_time / total)}%)" if total else ""
    parts = [f"{total} event{'' if total == 1 else 's'}", f"{on_time} on time{pct}", f"{_num(st_.get('late'))} late",
             f"{_num(st_.get('partial'))} partial", f"{_num(st_.get('missed'))} missed"]
    if data.get("checked_at"):
        parts.append(f"checked {day_text(data['checked_at'])}")
    return " · ".join(parts)


def tuning_recall() -> None:
    """Tuning page: the recall scoreboard. Counts only; no event text reaches the app."""
    data, why = optional_json("/v1/recall")
    if data is None:
        st.caption(f"Recall {why}.")
        return
    if not _num(data.get("total")):
        st.info("Recall scoreboard not loaded yet.")
        return
    st.markdown(f'<div class="z-health">{html.escape(recall_summary(data))}</div>', unsafe_allow_html=True)
    _table(["Kind", "On time", "Late", "Partial", "Missed", "Total"], recall_rows(data))
    st.caption(RECALL_CAPTION)


# ---- Tuning page (unit tested) ------------------------------------------------------
YIELD_DAYS = 30
LEFT_DAYS = 14
LEFT_SHOW = 20
PREFS = [("mute", "Mute"), ("demote", "Demote"), ("normal", "Normal")]
PREF_TEXT = dict(PREFS)
PREF_HELP = ("Mute: muted sources are not graded. New items from the source are skipped and its graded cards are "
             "hidden from both feeds; Mute asks for a confirm click. Demote: For You ranks its cards 15 points lower; "
             "Latest, bands and alerts are unchanged. Normal: no change. SEC filings and a covered company's own "
             "newsroom cannot be muted.")
LEFT_KINDS = {"coverage": "Coverage", "aux": "Auxiliary"}
SKIP_TEXT = {"archive_seed": "Archive seed", "muted_source": "Muted source", "rival_no_key_account": "Rival, no key account",
             "grading_failed": "Grading failed", "undated_burst": "Undated burst",
             "story_dup": "Copy of a queued story", "own_words": "None of the words asked for"}
VERDICT_TEXT = {"too_high": "graded too high", "too_low": "graded too low"}


def html_table(headers, rows, wrap: int | None = None) -> str:
    """An escaped HTML table that scrolls inside its own box on a narrow screen.
    Column `wrap` (an index) may wrap; the others stay on one line."""
    head = "".join(f"<th>{html.escape(str(h))}</th>" for h in headers)
    cell = lambda i: '<td class="wrap">' if i == wrap else "<td>"  # noqa: E731
    body = "".join("<tr>" + "".join(f"{cell(i)}{html.escape(str(c))}</td>" for i, c in enumerate(r)) + "</tr>"
                   for r in rows)
    return f'<div class="z-scroll"><table class="z-table"><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>'


def calibration_parts(cal) -> tuple[dict | None, dict | None, dict]:
    """(coverage, aux, reasons) from /v1/calibration. An older zenith-core returns the
    coverage report alone, at the top level: no aux and no reasons then."""
    if not isinstance(cal, dict):
        return None, None, {}
    if any(k in cal for k in ("coverage", "aux", "reasons")):
        cov, aux = cal.get("coverage"), cal.get("aux")
    else:
        cov, aux = (cal if "all_time" in cal else None), None
    reasons = cal.get("reasons") if isinstance(cal.get("reasons"), dict) else {}
    return (cov if isinstance(cov, dict) else None), (aux if isinstance(aux, dict) else None), reasons


def _summary(part: dict | None, which: str) -> dict:
    s = (part or {}).get(which)
    return s if isinstance(s, dict) else {}


def _agreement(s: dict) -> str:
    a = s.get("agreement")
    return f"{a}% of {_num(s.get('scored'))}" if isinstance(a, (int, float)) else "n/a"


def calibration_rows(cov: dict | None, aux: dict | None) -> list[list]:
    """Rows of the agreement table: labels, agreement and too-high / too-low counts, all time and this week."""
    rows = []
    for name, part in (("Coverage", cov), ("Auxiliary", aux)):
        if part is None:
            rows.append([name, "not available yet", "", "", "", ""])
            continue
        a, w = _summary(part, "all_time"), _summary(part, "this_week")
        rows.append([name, _num(a.get("n")), _agreement(a), _num(a.get("too_high")), _num(a.get("too_low")), _agreement(w)])
    return rows


def calibration_by_owner(cov: dict | None, aux: dict | None) -> bool:
    """True when zenith-core judges by your number and your own label lines (the honest calibration)."""
    return any(isinstance(p, dict) and p.get("judged_by") == "owner" for p in (cov, aux))


def calibration_number_rows(cov: dict | None, aux: dict | None) -> list[list]:
    """Your number against Claude's score now, all time: cards, mean you minus Claude, mean distance, under 10 apart."""
    rows = []
    for name, part in (("Coverage", cov), ("Auxiliary", aux)):
        s = _summary(part, "all_time").get("numbered")
        if not isinstance(s, dict) or not _num(s.get("n")):
            continue
        signed = s.get("mean_signed")
        signed = f"{signed:+g}" if isinstance(signed, (int, float)) else "n/a"
        pct = s.get("within_10_pct")
        under = f"{_num(s.get('within_10'))} ({pct}%)" if isinstance(pct, (int, float)) else _num(s.get("within_10"))
        rows.append([name, _num(s.get("n")), signed, s.get("mean_abs") if isinstance(s.get("mean_abs"), (int, float)) else "n/a", under])
    return rows


def calibration_misses(cov: dict | None, aux: dict | None, top: int = 5) -> list[list]:
    """The top misses of each page: name, grade, your label, which way, title."""
    rows = []
    for name, part in (("Coverage", cov), ("Auxiliary", aux)):
        for m in [m for m in (part or {}).get("misses") or [] if isinstance(m, dict)][:top]:
            score = m.get("score")
            rows.append([name, m.get("ticker") or m.get("entity") or "", "dup" if score is None else score,
                         LABEL_TEXT.get(m.get("label"), m.get("label") or ""),
                         VERDICT_TEXT.get(m.get("verdict"), m.get("verdict") or ""), one_line(m.get("title"))])
    return rows


def reason_rows(reasons: dict) -> list[list]:
    """[reason, count], most first."""
    rows = [(str(k), _num(v)) for k, v in (reasons or {}).items() if _num(v) > 0]
    rows.sort(key=lambda r: (-r[1], r[0]))
    return [[REASON_TEXT.get(k, k), n] for k, n in rows]


def calibration_empty(cov: dict | None, aux: dict | None, reasons: dict) -> bool:
    return not any(_num(_summary(p, "all_time").get("n")) for p in (cov, aux)) and not reason_rows(reasons)


def pref_of(row: dict) -> str:
    """The source's saved preference: mute, demote or normal (no row)."""
    p = row.get("pref")
    if isinstance(p, dict):
        p = p.get("action")
    return p if p in ("mute", "demote") else "normal"


def suggest_of(row: dict) -> str | None:
    s = row.get("suggest")
    return s if s in ("mute", "demote") else None


def yield_rows(rows) -> list[dict]:
    """Suggested rows first, then the server's order (most graded first)."""
    rows = [r for r in rows or [] if isinstance(r, dict) and r.get("source_key")]
    # One row per widget key: a repeated key (or two that slug alike) would collide.
    unique: dict[str, dict] = {}
    for r in rows:
        unique.setdefault(widget_slug(r["source_key"]), r)
    return sorted(unique.values(), key=lambda r: suggest_of(r) is None)


LOCK_TEXT = {"sec": "SEC filings — can't be muted", "own_channel": "Own channel — can't be muted"}


def pref_locked(row: dict) -> str | None:
    """Why zenith-core refuses Mute / Demote for this source (mutable false), else None.
    An older zenith-core has no mutable field: every row keeps its control."""
    if row.get("mutable") is not False:
        return None
    return LOCK_TEXT.get(str(row.get("lock") or ""), "Own channel / SEC — can't be muted")


# ---- Expansion queue (unit tested; plans/round5-expansion-approve-queue.md D3) ---------
EXP_LIMIT = 50
EXP_EVIDENCE = 3
# The status filter. Compiled rows take no decisions, so they are not offered.
EXP_STATUSES = [("pending", "Pending"), ("approved", "Approved"), ("rejected", "Rejected"), ("known", "Known")]
EXP_STATUS_TEXT = dict(EXP_STATUSES + [("compiled", "Compiled")])
# D2: why the owner rejects a candidate (zenith-core's REJECT_REASONS, in its order).
EXP_REASONS = [("not_relevant", "Not relevant"), ("wrong_name", "Wrong name"), ("duplicate", "Duplicate"),
               ("already_tracked", "Already tracked"), ("too_small", "Too small"), ("no_free_source", "No free source")]
EXP_REASON_TEXT = dict(EXP_REASONS)
ORIGIN_TEXT = {"grader_relation": "Grader", "sec_filing": "SEC filing", "aux_entity": "Aux entity"}
# What the candidate is to the subject (the subject's ticker or aux entity).
RELATION_TEXT = {"acquired": "acquired by {s}", "acquirer": "acquirer of {s}", "customer": "customer of {s}",
                 "partner": "partner of {s}", "supplier": "supplier to {s}", "subsidiary": "subsidiary of {s}",
                 "award": "awarded {s}"}
# What zenith-core may do with a row in each status (its allowedActions), for a row without actions.
EXP_ACTIONS = {"pending": ["approve", "reject"], "approved": ["reject"], "rejected": ["approve"], "known": ["reopen"]}
EXP_HELP = ("Names Zenith already sees that have no source of their own. Approve adds the name to the weekly compile, "
            "which gives it its own source; Reject keeps it out, also when it is seen again. Nothing is added without "
            "your approval.")


def exp_id(row) -> int | None:
    """The candidate's numeric id (the only server value in its widget keys), else None."""
    v = row.get("id") if isinstance(row, dict) else None
    return v if isinstance(v, int) and not isinstance(v, bool) and v > 0 else None


def exp_rows(rows) -> list[dict]:
    """Candidate rows with a numeric id, once each, in the server's order (newest seen first)."""
    out, seen = [], set()
    for r in rows or []:
        i = exp_id(r)
        if i is not None and i not in seen:
            seen.add(i)
            out.append(r)
    return out


def exp_actions(row: dict) -> list[str]:
    acts = row.get("actions")
    if isinstance(acts, list):
        return [a for a in acts if a in ("approve", "reject", "reopen")]
    return list(EXP_ACTIONS.get(str(row.get("status") or ""), []))


def _str_list(v) -> list[str]:
    return [str(x) for x in v if isinstance(x, (str, int)) and str(x).strip()] if isinstance(v, list) else []


def relation_text(row: dict) -> str:
    """"acquired by UMAC", "partner of SPAI"; the subject alone, or "" for an aux entity row."""
    subject = one_line(row.get("subject"))
    rel = str(row.get("relation") or "")
    if rel in RELATION_TEXT and subject:
        return RELATION_TEXT[rel].format(s=subject)
    if rel:
        return rel.replace("_", " ")
    return f"related to {subject}" if subject else ""


def known_note(note) -> str:
    """One registry match in plain words: "already a SPAI key account, no source"."""
    kind, _, what = str(note or "").partition(":")
    return {"sheet_term": f"already a {what} sheet term, no source",
            "key_account": f"already a {what} key account, no source",
            "aux_item_prefix": f"maybe the source {what} (name prefix only)",
            "covered": f"a covered name ({what})",
            "aux_source": f"own source {what}",
            "aux_item": f"own source {what} (Auxiliary items)"}.get(kind, str(note or ""))


def similar_text(similar) -> str:
    """"similar: #12 Genesis AI, #9 Genesis" (a word-prefix match; nothing is merged)."""
    parts = [f"#{s['id']} {one_line(s.get('name'))}".strip() for s in similar or []
             if isinstance(s, dict) and isinstance(s.get("id"), int)]
    return f"similar: {', '.join(parts)}" if parts else ""


def decision_text(row: dict) -> str:
    """The latest decision: "Approved Nov 24 for UMAC", "Rejected Nov 24: Too small"."""
    d = row.get("decision")
    if not isinstance(d, dict) or not d.get("action"):
        return ""
    action = str(d["action"])
    out = {"approve": "Approved", "reject": "Rejected", "reopen": "Reopened", "compiled": "Compiled"}.get(action, action)
    if d.get("at"):
        out += f" {day_text(d['at'])}"
    tickers = _str_list(d.get("tickers"))
    if action == "approve":
        out += f" for {', '.join(tickers)}" if tickers else " with no tickers"
    if action == "reject" and d.get("reason"):
        out += f": {EXP_REASON_TEXT.get(str(d['reason']), str(d['reason']))}"
    if one_line(d.get("note")):
        out += f" ({one_line(d['note'])})"
    return out


def evidence_html(ev: dict) -> str:
    """One evidence line: Coverage #18 · SEC filing · party, then the item's title link. Escaped."""
    kind = {"coverage": "Coverage", "aux": "Auxiliary"}.get(str(ev.get("kind") or ""), "Item")
    bits = [f"{kind} #{ev['item_id']}" if isinstance(ev.get("item_id"), int) else kind]
    if ev.get("origin"):
        bits.append(ORIGIN_TEXT.get(str(ev["origin"]), str(ev["origin"])))
    if ev.get("at"):
        bits.append(day_text(ev["at"]))
    party = one_line(ev.get("party"))
    text = html.escape(one_line(ev.get("title")) or "(no title)")
    link = (f'<a href="{html.escape(str(ev["url"]), quote=True)}" target="_blank" rel="noopener noreferrer">{text}</a>'
            if safe_url(ev.get("url")) else text)
    return (f'<div class="z-exp-ev"><span class="z-health">{html.escape(" · ".join(bits))}</span>'
            + (f' <span class="z-badge src">party: {html.escape(party)}</span>' if party else "")
            + f"<div>{link}</div></div>")


def web_search_url(name) -> str | None:
    """A Bing search for the quoted name, or None when there is no name."""
    name = one_line(name)
    if not name:
        return None
    return "https://www.bing.com/search?q=" + quote_plus(f'"{name}"')


def about_html(row: dict) -> str:
    """What the candidate is: "What it is: <about>" (grader text), else a muted "Seen as: <about_fallback>",
    then a "Search the web" link for the quoted name. Escaped."""
    about = one_line(row.get("about"))
    fallback = one_line(row.get("about_fallback"))
    if about:
        text = f'<span class="z-exp-about-text">What it is: {html.escape(about)}</span>'
    elif fallback:
        text = f'<span class="z-health">Seen as: {html.escape(fallback)}</span>'
    else:
        text = ""
    url = web_search_url(row.get("name"))
    link = (f'<a class="z-exp-search" href="{html.escape(url, quote=True)}" target="_blank" rel="noopener noreferrer">Search the web</a>'
            if url and safe_url(url) else "")
    if not text and not link:
        return ""
    return f'<div class="z-exp-about">{text}{" " if text and link else ""}{link}</div>'


def expansion_card_html(row: dict) -> str:
    """Name, relation and subject, tickers, sightings, origins; what it is (or how it was seen) and a web search
    link; notes, then up to 3 evidence links. Escaped."""
    head = [f'<b class="z-name">{html.escape(one_line(row.get("name")) or "?")}</b>']
    rel = relation_text(row)
    if rel:
        head.append(f'<span class="z-age">{html.escape(rel)}</span>')
    for t in _str_list(row.get("tickers")):
        head.append(f'<span class="z-badge also">{html.escape(t)}</span>')
    for o in _str_list(row.get("origins")):
        head.append(f'<span class="z-badge src">{html.escape(ORIGIN_TEXT.get(o, o))}</span>')
    n = _num(row.get("sightings"))
    head.append(f'<span class="z-age">{n} sighting{"" if n == 1 else "s"}</span>')
    lines = []
    status = str(row.get("status") or "")
    if status == "compiled":
        lines.append("Compiled into the build list")
    known = [known_note(k) for k in _str_list(row.get("known"))]
    if known:
        lines.append("Known: " + "; ".join(known))
    sim = similar_text(row.get("similar"))
    if sim:
        lines.append(sim)
    dec = decision_text(row)
    if dec:
        lines.append(dec)
    blocked = one_line(row.get("blocked"))
    if blocked:
        lines.append(blocked[:1].upper() + blocked[1:])
    notes = "".join(f'<div class="z-health">{html.escape(x)}</div>' for x in lines)
    evidence = [e for e in row.get("evidence") or [] if isinstance(e, dict)][:EXP_EVIDENCE]
    ev = "".join(evidence_html(e) for e in evidence)
    return f'<div class="z-card z-exp"><div class="z-head">{"".join(head)}</div>{about_html(row)}{notes}{ev}</div>'


def exp_counts_text(counts) -> str:
    """"Pending 4 · Approved 1 · Rejected 0 · Known 2 · Compiled 0"."""
    counts = counts if isinstance(counts, dict) else {}
    return " · ".join(f"{EXP_STATUS_TEXT[s]} {_num(counts.get(s))}" for s in ("pending", "approved", "rejected", "known", "compiled"))


def decide_body(row: dict, action: str, reason: str | None = None, tickers=None) -> dict:
    """The /v1/expansion/decide body: id and action; reject's reason; approve's tickers when picked."""
    body: dict = {"id": exp_id(row), "action": action}
    if action == "reject":
        body["reason"] = reason
    if action == "approve" and tickers is not None:
        body["tickers"] = sorted({str(t).upper() for t in tickers})
    return body


def decide_toast(row: dict, body: dict) -> str:
    name = one_line(row.get("name")) or f"#{body.get('id')}"
    if body["action"] == "approve":
        tk = body.get("tickers", _str_list(row.get("tickers")))
        return f"Approved {name}" + (f" for {', '.join(tk)}" if tk else "") + ": the weekly compile gives it a source"
    if body["action"] == "reject":
        return f"Rejected {name}: {EXP_REASON_TEXT.get(body.get('reason'), body.get('reason'))}"
    return f"Reopened {name}: back in Pending"


def left_blocked(it: dict) -> str | None:
    """Why Grade it would be refused (gradeable false), else None; an older zenith-core has no gradeable."""
    if it.get("gradeable") is not False:
        return None
    return one_line(it.get("blocked")) or "it can't be sent back to the grader from here"


def yield_line_html(row: dict, kind: str) -> str:
    """Source key, suggestion and counts for one Source yield row. Escaped."""
    key = html.escape(str(row["source_key"]))
    sug = suggest_of(row)
    mark = f'<span class="z-badge lead">suggested: {sug}</span>' if sug else ""
    stats = [f"graded {_num(row.get('graded'))}", f"high {_num(row.get('high'))}", f"reject {_num(row.get('reject'))}",
             f"duplicate {_num(row.get('duplicate'))}"]
    if kind == "aux":
        stats.append(f"covered {_num(row.get('covered'))}")
    stats.append(f"last high {day_text(row['last_high_at'])}" if row.get("last_high_at") else "no high yet")
    return (f'<div class="z-yield"><div class="z-head"><b class="z-name">{key}</b>{mark}</div>'
            f'<div class="z-yield-stats">{html.escape(" · ".join(stats))}</div></div>')


def widget_slug(value) -> str:
    # Server keys go into widget keys only as [A-Za-z0-9_-].
    return re.sub(r"[^A-Za-z0-9_-]", "_", str(value))[:80]


# Phase 0 gates: archive pages are left out of the main list; undated_burst (a
# later burst of undated pages) is counted with archive_seed.
ARCHIVE_REASONS = ("archive_seed", "undated_burst")


def left_out_counts(counts) -> tuple[list[tuple[str, int]], int]:
    """([(skip_reason, n)] most first, without archive_seed and undated_burst; their count together)."""
    counts = counts if isinstance(counts, dict) else {}
    rows = sorted(((str(k), _num(v)) for k, v in counts.items() if k not in ARCHIVE_REASONS and _num(v) > 0),
                  key=lambda r: (-r[1], r[0]))
    return rows, sum(_num(counts.get(k)) for k in ARCHIVE_REASONS)


def skip_text(reason) -> str:
    return SKIP_TEXT.get(str(reason or ""), str(reason or "?"))


def left_out_counts_html(counts) -> str:
    rows, seed = left_out_counts(counts)
    shown = " · ".join(f"{html.escape(skip_text(k))} {n}" for k, n in rows) or "nothing"
    out = f'<div class="z-health">Skipped in the last {LEFT_DAYS} days: {shown}</div>'
    if seed:
        out += (f'<div class="z-health">Archive seed (history loaded at first ingest, never news): {seed}</div>')
    return out


def copy_of_id(it: dict) -> int | None:
    """The item a story copy points to (the Worker's `copy_of`), as a positive int; None when absent or not an id."""
    v = it.get("copy_of")
    if v is None or isinstance(v, bool):
        return None
    try:
        n = int(str(v).strip())
    except ValueError:
        return None
    return n if n > 0 else None


def left_out_item_html(it: dict) -> str:
    """Name · skip reason · source · age (· copy of item N), then the title link. Escaped."""
    name = html.escape(str(it.get("ticker") or it.get("entity") or ""))
    seen = it.get("first_seen")
    age = f'<span class="z-age">{html.escape(ago(seen))}</span>' if seen else ""
    copy_of = copy_of_id(it)
    copy = f'<span class="z-age">· copy of item {html.escape(str(copy_of))}</span>' if copy_of else ""
    head = (f'<b class="z-name">{name}</b><span class="z-badge reject">{html.escape(skip_text(it.get("skip_reason")))}</span>'
            f'<span class="z-badge src">{html.escape(str(it.get("source_key") or ""))}</span>{age}{copy}')
    text = html.escape(one_line(it.get("title")) or "(no title)")
    title = (f'<a href="{html.escape(str(it["url"]), quote=True)}" target="_blank" rel="noopener noreferrer">{text}</a>'
             if safe_url(it.get("url")) else text)
    return f'<div class="z-card"><div class="z-head">{head}</div><div class="z-title">{title}</div></div>'


# ---- API ----------------------------------------------------------------------
@st.cache_data(ttl=30, show_spinner=False)
def get_json(path: str, params: tuple) -> dict:
    r = requests.get(f"{api_base()}{path}", headers=auth_headers(), params=dict(params), timeout=20)
    r.raise_for_status()
    return r.json()


# The grade scale changes only with a rubric deploy: kept for an hour, and get_json.clear() leaves it.
# Read only while the feeds carry owner_score (owner_scale), so the app never asks for it otherwise.
@st.cache_data(ttl=3600, show_spinner=False)
def scale_json() -> dict:
    r = requests.get(f"{api_base()}{SCALE_PATH}", headers=auth_headers(), timeout=20)
    r.raise_for_status()
    return r.json()


def owner_scale() -> dict | None:
    """/v1/scale for the grade controls, or None when it cannot answer. A failed GET is not asked
    again by the other cards of the same full run."""
    run = (st.session_state.get(FULL_RUN),)
    if st.session_state.get(SCALE_MISS) == run:
        return None
    try:
        scale = scale_json()
    except Exception:  # noqa: BLE001
        st.session_state[SCALE_MISS] = run
        return None
    return scale if isinstance(scale, dict) else None


def is_not_found(e: Exception) -> bool:
    """True for a 404: the route is newer than the zenith-core that answered."""
    status = getattr(getattr(e, "response", None), "status_code", None)
    return status == 404 or str(e).startswith("404")


def status_of(e: Exception) -> int | None:
    """The HTTP status of a failed request: its response's, else the leading 3 digits of its text."""
    status = getattr(getattr(e, "response", None), "status_code", None)
    if isinstance(status, int):
        return status
    m = re.match(r"\d{3}", str(e))
    return int(m.group()) if m else None


def optional_json(path: str, params: tuple = ()) -> tuple[dict | None, str | None]:
    """(data, None), or (None, why) when the route cannot answer: "not available yet"
    for a route this zenith-core does not have."""
    try:
        data = get_json(path, params)
    except Exception as e:  # noqa: BLE001
        return None, "not available yet" if is_not_found(e) else f"unavailable: {e}"
    return (data, None) if isinstance(data, dict) else (None, "not available yet")


def post_json(path: str, body: dict) -> None:
    r = requests.post(f"{api_base()}{path}", headers=auth_headers(), json=body, timeout=20)
    if r.status_code >= 400:
        # zenith-core explains a refusal ("too_high needs a scored grade ...").
        try:
            reason = r.json().get("error")
        except Exception:  # noqa: BLE001
            reason = None
        raise RuntimeError(reason or f"HTTP {r.status_code}")
    get_json.clear()


def post_answer(path: str, body: dict) -> dict:
    """post_json that also returns the answer (an owner grade's carries `lift`); {} when it has no JSON object."""
    r = requests.post(f"{api_base()}{path}", headers=auth_headers(), json=body, timeout=20)
    if r.status_code >= 400:
        try:
            reason = r.json().get("error")
        except Exception:  # noqa: BLE001
            reason = None
        raise RuntimeError(reason or f"HTTP {r.status_code}")
    try:
        answer = r.json()
    except Exception:  # noqa: BLE001
        answer = {}
    get_json.clear()
    return answer if isinstance(answer, dict) else {}


def post_label(page: FeedPage, it: dict, label: str, note: str | None = None, reason: str | None = None,
               owner_score: int | None = None) -> None:
    post_json(*label_request(page, it, label, note, reason, owner_score))


def segment_applied(answers, segment) -> bool:
    """Whether every feed answer says it filtered by `segment` (an older zenith-core ignores the parameter)."""
    return all(isinstance(a, dict) and a.get("segment") == segment for a in answers)


def fetch_items(page: FeedPage, params: dict, picked: tuple) -> list[dict]:
    if not picked:
        data = get_json(page.feed_path, tuple(sorted(params.items())))
        # The guide, the label help and the toast follow the feed's raise_on.
        st.session_state[RAISE_ON] = feed_raise_on([data])
        _note_owner([data])
        if params.get("segment"):
            st.session_state[SEGMENT_OK] = segment_applied([data], params["segment"])
        return data["items"]
    answers = [get_json(page.feed_path, tuple(sorted({**params, page.filter_param: p}.items()))) for p in picked]
    st.session_state[RAISE_ON] = feed_raise_on(answers)
    _note_owner(answers)
    if params.get("segment"):
        st.session_state[SEGMENT_OK] = segment_applied(answers, params["segment"])
    return merge_items((a["items"] for a in answers), params.get("sort"))


def _note_owner(answers) -> None:
    # Whether the feed's rows carry owner_score; an answer with no rows keeps the last value.
    on = feed_owner_on(answers)
    if on is not None:
        st.session_state[OWNER_ON] = on


def raise_on_now() -> bool:
    """The last feed answer's raise_on (false before any feed has answered)."""
    return bool(st.session_state.get(RAISE_ON))


def begin_run() -> None:
    """Count a full app run. streamlit_app.py calls it first, so a run that stops early
    (st.stop, an error) still counts; a fragment-only rerun never runs that script."""
    st.session_state[FULL_RUN] = st.session_state.get(FULL_RUN, 0) + 1


def shown_floor(page: FeedPage):
    """The For You floor a raise is worded against: the shown list's min_score in For You,
    else (Latest, To label) the Signal kept for this page; None before the slider was drawn."""
    sig = st.session_state.get(f"{page.kind}-sig") or ((), ())
    floor = dict(sig[0]).get("min_score")
    if floor is None:
        floor = st.session_state.get(f"{page.kind}-signal")
    return floor if isinstance(floor, int) and not isinstance(floor, bool) else None


# ---- labels -------------------------------------------------------------------
FLASH = "z-flash"


def _flash(message: str, error: bool = False) -> None:
    # Callbacks run before the page; the toast shows on the run that follows.
    st.session_state[FLASH] = (message, error)


def _show_flash() -> None:
    message, error = st.session_state.pop(FLASH, (None, False))
    if message:
        st.toast(message, icon=":material/error:" if error else ":material/check:")


def _sync_label(key: str, server_label: str | None) -> None:
    # The label control shows the server's label: set it before the widget is
    # drawn whenever the server's value changed (or the widget state was dropped).
    seen = f"{key}:srv"
    if key not in st.session_state or st.session_state.get(seen, "\0") != server_label:
        st.session_state[key] = server_label
        st.session_state[seen] = server_label


def _kept_key(page: FeedPage) -> str:
    return f"{page.kind}-kept"


def _remember(page: FeedPage, it: dict, key: str, label: str | None, reason: str | None, note=None,
              owner_score: int | None = None) -> None:
    # To label leaves labelled cards out, and For You drops a card labelled Noise (or one
    # that was in only by your High): one labelled here stays on screen (with its new
    # label) until the sort or filter changes, so its reason can still be set.
    card = {**it, "label": label, "my_reason": reason}
    if note is not None:
        card["label_note"] = note or None
    if owner_score is not None or "owner_score" in it:
        # Owner grades on: the grade the server's latest row now holds (None after a label sent without one).
        card["owner_score"] = owner_score
    st.session_state.setdefault(_kept_key(page), {})[key] = card


def _kept_grade(it: dict, label: str | None) -> int | None:
    """The owner's grade that a re-post of this card's label (a reason, a note) carries, so the new latest row
    keeps it: only while owner grades are on, and only under the label stored with that grade."""
    if st.session_state.get(OWNER_ON) is not True or label is None or it.get("label") != label:
        return None
    o = it.get("owner_score")
    return o if _int_1_100(o) else None


def _on_label(page: FeedPage, it: dict, key: str) -> None:
    value, seen = st.session_state.get(key), f"{key}:srv"
    if value is None or value == st.session_state.get(seen):
        return
    try:
        post_label(page, it, value)
    except Exception as e:  # noqa: BLE001
        st.session_state[key] = st.session_state.get(seen)
        _flash(f"Label not saved: {e}", error=True)
        return
    st.session_state[seen] = value
    _remember(page, it, key, value, None, "")
    _flash(label_toast(value, **_raise_kw(page, it)))


def _raise_kw(page: FeedPage, it: dict) -> dict:
    # What the toast needs to say whether a Medium or Too low raised this card.
    return {"raise_on": raise_on_now(), "score": for_you_score(it), "floor": shown_floor(page)}


def _on_reason(page: FeedPage, it: dict, key: str, rkey: str) -> None:
    # Saving a reason re-posts the card's current label (and its note) with the reason.
    label, reason = st.session_state.get(f"{key}:srv"), st.session_state.get(rkey)
    if not label or reason == st.session_state.get(f"{rkey}:srv"):
        return
    owner = _kept_grade(it, label)
    try:
        post_label(page, it, label, it.get("label_note") or None, reason, owner)
    except Exception as e:  # noqa: BLE001
        st.session_state[rkey] = st.session_state.get(f"{rkey}:srv")
        _flash(f"Reason not saved: {e}", error=True)
        return
    st.session_state[f"{rkey}:srv"] = reason
    _remember(page, it, key, label, reason, owner_score=owner)
    _flash(f"Reason saved: {REASON_TEXT[reason]}" if reason else "Reason cleared")


def _on_note(page: FeedPage, it: dict, key: str) -> None:
    value = st.session_state.get(f"{key}:nl")
    if value is None:
        _flash("Pick a label to save the note with", error=True)
        return
    before = st.session_state.get(f"{key}:srv")
    note = (st.session_state.get(f"{key}:note") or "").strip()
    # The saved reason goes with the note while the label it belongs to stays.
    reason = card_reason(it) if it.get("label") == value else None
    # So does the owner's grade (owner grades on), under the label stored with it.
    owner = _kept_grade(it, value)
    try:
        post_label(page, it, value, note or None, reason, owner)
    except Exception as e:  # noqa: BLE001
        _flash(f"Note not saved: {e}", error=True)
        return
    st.session_state[key] = value
    st.session_state[f"{key}:srv"] = value
    st.session_state[f"{key}:note"] = ""
    _remember(page, it, key, value, reason, note, owner)
    _flash(note_toast(before, value, **_raise_kw(page, it)))


def _on_raise(page: FeedPage, it: dict) -> None:
    # The near-miss shelf's one tap: a Medium label through the usual label route. While the
    # feed answers raise_on it ranks the card at the 70 line, and the shelf is offered only at
    # Broad 60+ and Balanced 70+, so the card is then in For You. post_json clears the cached
    # GETs: the full rerun shows it in For You and no longer on the shelf (it has a label).
    try:
        post_label(page, it, "medium")
    except Exception as e:  # noqa: BLE001
        _flash(f"Not raised: {e}", error=True)
        return
    if not raise_on_now():
        # An older zenith-core or RAISE_OWN_CARD=off: the label is stored, the card does not move.
        _flash("Labeled Medium")
    elif shown_unlabeled(page):
        # Unlabeled only leaves labelled cards out of the list on screen: say how to see the card.
        _flash("Raised: now in For You. Turn off Unlabeled only to see it.")
    else:
        _flash("Raised: now in For You")


def shown_unlabeled(page: FeedPage) -> bool:
    """Whether the shown list leaves labelled cards out (Unlabeled only), read from the query
    the feed last ran, as shown_floor reads the Signal."""
    sig = st.session_state.get(f"{page.kind}-sig") or ((), ())
    return dict(sig[0]).get("unlabeled") == "1"


def card_key(page: FeedPage, it: dict) -> str:
    # Coverage: the item under the ticker it is shown for. Auxiliary: the item
    # alone (grader text never goes into a widget key).
    if page.kind == "aux":
        return f"aux-lbl-{it['item_id']}"
    return f"cov-lbl-{it['item_id']}-{shown_name(page, it)}"


def excerpt_lines(it: dict) -> tuple[str | None, list[str]]:
    """(expander label, plain-text lines) for the card's Excerpt expander, or (None, []).
    The original title comes first ("Original: ..."), so it stays readable once the
    link shows the grader's headline; a card with only a note hook keeps "Note hook"."""
    title = one_line(it.get("title"))
    if it.get("snippet") or (one_line(it.get("headline")) and title):
        lines = [f"Original: {title}"] if title else []
        label = "Excerpt"
    elif it.get("note_hook"):
        lines, label = [], "Note hook"
    else:
        return None, []
    if it.get("note_hook"):
        lines.append(f"Note hook: {it['note_hook']}")
    if it.get("snippet"):
        lines.append(str(it["snippet"]))
    return label, lines


def dup_lines(it: dict) -> tuple[str | None, list[str]]:
    """(expander label, plain-text lines) for the duplicates folded under a card (zenith-core `dups`,
    DUP_FOLD), or (None, []) when there are none: one line each with the title, source and age, newest
    first, and how many more are not listed."""
    d = it.get("dups")
    n = d.get("n") if isinstance(d, dict) else None
    if not isinstance(n, int) or isinstance(n, bool) or n < 1:
        return None, []
    items = [x for x in (d.get("items") or []) if isinstance(x, dict)]
    lines = []
    for x in items:
        age = ago(x.get("first_seen"))
        parts = [one_line(x.get("title")) or "(untitled)", one_line(x.get("source_key")), f"{age} ago" if age else "",
                 "also shown on its own" if x.get("alone") else ""]
        lines.append(" · ".join(p for p in parts if p))
    if n > len(items):
        lines.append(f"{n - len(items)} more not listed")
    return f"{n} duplicate{'' if n == 1 else 's'} of this card", lines


def render_card(page: FeedPage, it: dict) -> None:
    st.markdown(card_html(page, it), unsafe_allow_html=True)
    label, lines = excerpt_lines(it)
    if label:
        with st.expander(label, expanded=False):
            # Third-party and grader text: st.text, never Markdown or HTML.
            for line in lines:
                st.text(line)
    # Duplicates folded under this card (DUP_FOLD): plain text, never Markdown or HTML.
    label, lines = dup_lines(it)
    if label:
        with st.expander(label, expanded=False):
            for line in lines:
                st.text(line)
    table = bill_lines_html(it.get("bill_lines")) if page.kind != "aux" else ""
    if table:
        t = it["bill_lines"].get("totals") or {}
        amount = usd(t.get("bill")) if (t.get("bill") or t.get("change") or t.get("request_lines")) else "no amounts counted"
        with st.expander(f"Autonomy lines ({_num(t.get('lines'))}, {amount})", expanded=False):
            # Escaped in bill_lines_html; only its own tags reach the page.
            st.markdown(table, unsafe_allow_html=True)
    choices = label_choices(it)
    if not choices:
        return
    key = card_key(page, it)
    _sync_label(key, it.get("label"))
    # One wrapping row (not fixed columns): each button keeps its word on one
    # line, and on a narrow screen the row breaks onto a second line inside the card.
    row = st.container(horizontal=True, gap="small", vertical_alignment="center", key=f"zlabels-{key}")
    row.segmented_control("Label", choices, format_func=LABEL_TEXT.get, required=True, key=key, help=label_help(raise_on_now()),
                          label_visibility="collapsed", width="content", on_change=_on_label, args=(page, it, key))
    with row.popover("Why it matters", width="content"):
        st.text_area("Your note", key=f"{key}:note", placeholder="One line on why this matters (or doesn't)")
        current = it.get("label")
        # No label yet: nothing is picked, so a note never records (and pins) High unasked.
        st.radio("Label", choices, format_func=LABEL_TEXT.get, horizontal=True, key=f"{key}:nl",
                 index=choices.index(current) if current in choices else None)
        picked = st.session_state.get(f"{key}:nl")
        if picked is None:
            st.caption("Pick a label to save the note with.")
        st.button("Save", key=f"{key}:save", on_click=_on_note, args=(page, it, key), disabled=picked is None)
    reason_picker(page, it, key)
    owner_controls(page, it, key)


def reason_picker(page: FeedPage, it: dict, key: str) -> None:
    """Under the label row: an optional reason for the saved label. One compact select,
    so it stays one line at 375 px (feed.css st-key-zreason-*)."""
    label = st.session_state.get(f"{key}:srv")
    choices = reason_choices(label)
    # An older zenith-core has no my_reason in its feed and drops the reason it is sent.
    if not choices or "my_reason" not in it:
        return
    # One widget per reason set, so a label change never leaves a foreign option selected.
    rkey = f"{key}:rsn-{'up' if choices == UP_REASONS else 'down'}"
    reason = card_reason(it) if it.get("label") == label else None
    _sync_label(rkey, reason if reason in choices else None)
    st.container(key=f"zreason-{key}").selectbox(
        "Reason", choices, index=None, format_func=REASON_TEXT.get, key=rkey, placeholder="Reason (optional)",
        label_visibility="collapsed", width=220, on_change=_on_reason, args=(page, it, key, rkey))


def owner_controls(page: FeedPage, it: dict, key: str) -> None:
    """Under the label row, only while the feeds carry owner_score and /v1/scale answered: the zone bar,
    the "Your grade" slider (moving it posts nothing), Save grade, the quick grades and Match Claude, and
    the slider value's zone. A grade only raises: below the card's own placement it never moves it down."""
    if st.session_state.get(OWNER_ON) is not True:
        return
    scale = owner_scale()
    zones = scale_zones(scale, page.kind)
    if not zones or not scale_label_map(scale):
        return
    og, seen = f"{key}:og", f"{key}:ogsrv"
    # The slider opens at the card's grade, and follows it when the server's value changes.
    start = grade_default(it)
    if og not in st.session_state or st.session_state.get(seen) != start:
        st.session_state[og] = start
        st.session_state[seen] = start
    value = st.session_state[og]
    st.markdown(zone_bar_html(zones, value), unsafe_allow_html=True)
    row = st.container(horizontal=True, gap="small", vertical_alignment="center", key=f"zgrade-{key}")
    row.slider("Your grade", 1, 100, key=og, label_visibility="collapsed")
    row.button("Save grade", key=f"{key}:ogs", on_click=_on_grade, args=(page, it, key, None))
    for v, text in QUICK_GRADES:
        row.button(text, key=f"{key}:og{v}", on_click=_on_grade, args=(page, it, key, v))
    score = _real(it.get("score"))
    if score is not None:
        row.button(f"Match Claude ({score:g})", key=f"{key}:ogc", on_click=_on_grade, args=(page, it, key, _clamp_grade(score)))
    zone = zone_of(st.session_state.get(og, value), zones)
    if zone:
        st.caption(zone_text(zone))


def _on_grade(page: FeedPage, it: dict, key: str, value) -> None:
    o = value if value is not None else st.session_state.get(f"{key}:og")
    scale = owner_scale()
    label_map, zones = scale_label_map(scale), scale_zones(scale, page.kind)
    if not _int_1_100(o) or not label_map:
        _flash("Grade not saved: the grade scale is unavailable", error=True)
        return
    try:
        answer = post_answer(*grade_request(page, it, o, label_map))
    except Exception as e:  # noqa: BLE001
        _flash(f"Grade not saved: {e}", error=True)
        return
    label = label_for(o, label_map)
    st.session_state[f"{key}:srv"] = label
    st.session_state[key] = label
    st.session_state[f"{key}:og"] = o
    # The kept card holds the grade the server stored (none when it saved the label alone).
    _remember(page, it, key, label, None, "", o if "lift" in answer else None)
    _flash(grade_toast(o, zone_of(o, zones), answer, label_map, it.get("score")))
    if "lift" not in answer:
        # A core with owner grades off saved the label alone: no grade controls until the feed says otherwise.
        st.session_state[OWNER_ON] = False


# ---- page -----------------------------------------------------------------------
def _more(limit_key: str) -> None:
    st.session_state[limit_key] = min(MAX_LIMIT, st.session_state.get(limit_key, PAGE_SIZE) + PAGE_SIZE)


# A timedelta (not "120s") keeps Streamlit from importing pandas, whose native
# DLLs are blocked by Windows Application Control on this machine.
@st.fragment(run_every=timedelta(seconds=120))
def feed(page: FeedPage, base: tuple, picked: tuple, guide, run) -> None:
    _show_flash()
    limit_key, sig_key = f"{page.kind}-limit", f"{page.kind}-sig"
    # A new sort, signal or filter starts again from one page of cards.
    if st.session_state.get(sig_key) != (base, picked):
        st.session_state[sig_key] = (base, picked)
        st.session_state[limit_key] = PAGE_SIZE
        st.session_state.pop(_kept_key(page), None)
    limit = st.session_state.setdefault(limit_key, PAGE_SIZE)
    to_label = dict(base).get("sort") == "to_label"
    for_you = "min_score" in dict(base) and not to_label
    try:
        items = fetch_items(page, {**dict(base), "limit": limit}, picked)
    except Exception as e:  # noqa: BLE001
        show_label_guide(guide, run)
        st.warning(f"{page.title} feed unavailable: {e}")
        return
    show_label_guide(guide, run)
    if dict(base).get("segment") and st.session_state.get(SEGMENT_OK) is False:
        st.caption("This zenith-core does not filter by segment yet: every covered company is shown.")
    # Duplicates shown on their own (dup_check, DUP_FOLD) come outside the server's limit: only the other cards
    # say whether a full page came back.
    fetched = sum(1 for i in items if not i.get("dup_check"))
    kept: dict = {}
    if to_label or for_you:
        # Cards labelled since this list opened stay in place (the server now leaves them out),
        # one card per item: an item the server still returns (under another picked name) wins,
        # and of two kept cards for one item the later label wins.
        shown = {i["item_id"] for i in items}
        kept = {c["item_id"]: c for c in (st.session_state.get(_kept_key(page)) or {}).values()
                if c["item_id"] not in shown}
        if kept:
            # The kept card keeps the pinned value it was shown with, so it sorts back into its place.
            items = merge_items([items, list(kept.values())], dict(base).get("sort"))
    if not items:
        st.info("Nothing to label: every graded card from the last 14 days has your label." if to_label else
                "Nothing here yet. The grader routine runs hourly; ungraded items show in Latest.")
        return
    for it in items:
        # Keyed so feed.css can style cards (class st-key-zcard-...).
        with st.container(border=True, key=f"zcard-{page.kind}-{it['item_id']}"):
            if for_you and it["item_id"] in kept:
                st.caption("Removed from For You: it stays here until you change the sort or filter.")
            render_card(page, it)
    if fetched >= limit and limit < MAX_LIMIT:
        st.button("Load more", key=f"{page.kind}-more", on_click=_more, args=(limit_key,))


def _metrics(page: FeedPage, stats: dict) -> None:
    src = stats if page.kind == "cov" else (stats.get("aux") or {})
    states = {s.get("state"): s.get("n", 0) for s in src.get("by_state") or []}
    bands = {b.get("band"): b.get("n", 0) for b in src.get("by_band") or []}
    c1, c2 = st.columns(2)
    c1.metric("Graded", states.get("graded", 0))
    c2.metric("Waiting", states.get("pending", 0) + states.get("claimed", 0))
    c1.metric("Lead", bands.get("lead", 0))
    if page.kind == "cov":
        c2.metric("Your labels", stats.get("labels", 0))
        run = stats.get("last_run") or {}
        st.caption(f"Rubric {stats.get('rubric_version')} · last grader run {ago(run.get('last_seen_at')) or 'never'}"
                   + (" ago" if run.get("last_seen_at") else ""))
    else:
        c2.metric("Names", len(src.get("entities") or []))
        last = src.get("last_ingest_at")
        st.caption(f"Last auxiliary ingest {ago(last)} ago" if last else "No auxiliary ingest yet")


def show_label_guide(guide, run) -> None:
    """The "How labels work" popover: what each label does, in plain words (our own text),
    worded by the last feed answer's raise_on. feed() fills it after each answer, into the
    placeholder (guide) that render() made in full run `run`.
    A label click and the 120 s refresh rerun only feed(), with the placeholder of the last
    full run that called it, and Streamlit accepts that write only while no later full run
    has started. A later run that ended before feed() (/v1/stats down, an error in render())
    leaves no fresh placeholder: the guide is left as it was until the next full run, and
    the cards still draw."""
    if run != st.session_state.get(FULL_RUN):
        return
    raise_on = raise_on_now()
    with guide.container():
        for name, text in label_guide(raise_on):
            st.markdown(f"**{name}:** {text}")
        st.caption(label_guide_footer(raise_on))
        # Owner grades on: the slider's fixed note and its zones, as plain text (never Markdown).
        if st.session_state.get(OWNER_ON) is True:
            scale = owner_scale()
            zones = scale_zones(scale, "coverage")
            if zones and scale_label_map(scale) and isinstance(scale.get("note"), str):
                st.caption(scale["note"])
                for z in zones:
                    st.text(zone_text(z))


def health_strip() -> None:
    """Coverage page: the one-line source-health strip, details in a popover."""
    try:
        health = get_json("/v1/source-health", ())
    except Exception:  # noqa: BLE001
        st.caption("Source health unavailable")
        return
    row = st.container(horizontal=True, gap="small", vertical_alignment="center", key="zhealth")
    row.markdown(health_strip_html(health), unsafe_allow_html=True, width="content")
    with row.popover("Details", width="content"):
        for line in health_details(health):
            st.text(line)


def grader_strip() -> None:
    """Coverage page: the one-line grader health strip from /v1/ops, gaps in a popover."""
    ops, why = optional_json("/v1/ops")
    if ops is None:
        st.caption(f"Grader health {why}")
        return
    row = st.container(horizontal=True, gap="small", vertical_alignment="center", key="zgrader")
    row.markdown(grader_strip_html(ops), unsafe_allow_html=True, width="content")
    with row.popover("Gaps", width="content"):
        for line in gap_lines(ops):
            st.text(line)


def site_changes(tickers) -> None:
    """Coverage page: the last 14 days of site-structure changes for the shown companies."""
    # The server filters by ticker before its limit, so a burst on one site cannot
    # crowd out another company; site_changes_for still filters (older workers ignore it).
    shown = ",".join(sorted({str(t).upper() for t in tickers or []}))
    try:
        items = get_json("/v1/site-changes", (("days", SITE_DAYS), ("limit", SITE_LIMIT), ("tickers", shown)))["items"]
    except Exception:  # noqa: BLE001
        return
    rows = site_changes_for(items, tickers)
    notable = sum(1 for c in rows if c.get("notable"))
    label = f"Site changes · last {SITE_DAYS} days ({len(rows)})" + (f" · {notable} notable" if notable else "")
    with st.expander(label, expanded=False, icon=":material/account_tree:"):
        if not rows:
            st.caption(f"No site structure changes for these companies in the last {SITE_DAYS} days.")
        for ch in rows:
            st.markdown(site_change_html(ch), unsafe_allow_html=True)


def near_miss(page: FeedPage, min_score: int | None, picked) -> None:
    """For You at Broad 60+ and Balanced 70+: the near-miss shelf ("Just below your line",
    /v1/near-miss), unlabelled cards graded 40 to just under the Signal in the last 14 days,
    newest first, each with one Raise. Drawn by the full run above the cards, outside feed()'s
    fragment; it only adds a collapsed list and never changes the feed's cards. A failed or
    missing route (an older zenith-core answers 404), the switch off or an empty list draws
    nothing and shows no warning. At Tight 80+ and Lead 90+ there is no request and no shelf,
    only a caption saying where those cards are, and only once the shelf has answered.
    Returns (caption placeholder, top score) when a shelf is drawn, else None: the shelf is
    drawn before feed() reads raise_on, so render() words the caption again after feed()."""
    params = near_miss_params(page, min_score, picked)
    if params is None:
        if min_score is not None and min_score > RAISE_LINE and st.session_state.get(NEAR_OK):
            st.caption("Just below your line is shown at Balanced 70+ and Broad 60+. "
                       f"Cards graded 70 to {min_score - 1} are in Latest.")
        return None
    data, _ = optional_json("/v1/near-miss", tuple(sorted(params.items())))
    ok = isinstance(data, dict) and isinstance(data.get("items"), list) and not data.get("off")
    st.session_state[NEAR_OK] = ok
    cards = near_miss_cards(page, data) if ok else []
    if not cards:
        return None
    more = data.get("more") is True
    with st.expander(f"Just below your line · {len(cards)}{'+' if more else ''}", expanded=False):
        note = st.empty()
        note.caption(near_miss_caption(params["max_score"], raise_on_now()))
        for it, card in cards:
            with st.container(border=True, key=f"znear-{page.kind}-{it['item_id']}"):
                st.markdown(card, unsafe_allow_html=True)
                st.button("Raise", key=f"{page.kind}-near-{it['item_id']}", on_click=_on_raise, args=(page, it))
        if more:
            st.link_button("More below your line", f"{api_base()}{NEAR_MORE_PATH}")
    return note, params["max_score"]


def filter_options(page: FeedPage, stats: dict) -> tuple[list[str], dict]:
    """(options, counts) for the sidebar filter: covered tickers, or auxiliary
    names graded in the last 30 days (most first)."""
    if page.kind == "cov":
        return list(stats.get("tickers") or []), {}
    entities = [e for e in (stats.get("aux") or {}).get("entities") or [] if isinstance(e, dict) and e.get("name")]
    return [str(e["name"]) for e in entities], {str(e["name"]): e.get("n") for e in entities}


def render(page: FeedPage) -> None:
    with st.sidebar:
        st.markdown(f'<div class="z-brand">ZEN<span>I</span>TH</div><div class="z-sub">{html.escape(page.tagline)}</div>',
                    unsafe_allow_html=True)
        st.write("")
        try:
            stats = get_json("/v1/stats", ())
        except Exception as e:  # noqa: BLE001
            st.error(f"API unavailable: {e}")
            st.stop()

    # Phase 1: after the sidebar, so /v1/stats stays the first GET.
    grader_banner()
    head, switch = st.columns([3, 2], vertical_alignment="bottom")
    head.markdown(f"#### {page.title}")
    # The sort control and, beside it, what each label does; the pair wraps at 375 px (feed.css st-key-zmode-*).
    ctl = switch.container(horizontal=True, gap="small", vertical_alignment="center", key=f"zmode-{page.kind}")
    mode = ctl.segmented_control("Sort", MODES, default=MODES[0], required=True, key=f"{page.kind}-mode",
                                 label_visibility="collapsed", width="content", persist_state="session") or MODES[0]
    with ctl.popover("How labels work", width="content"):
        # Filled by feed() (show_label_guide), so its words follow the latest raise_on.
        guide = st.empty()
    if page.kind == "cov":
        health_strip()
        grader_strip()
        # Zenith show (phase 0): news-monitor alerts and the managed lane.
        ops_strip()

    with st.sidebar:
        options, counts = filter_options(page, stats)
        segment, ai_apps = SEGMENT_ALL, None
        if page.kind == "cov":
            # Physical AI / AI Apps / All (All: the page as it was). A segment narrows the Companies list,
            # the feed (segment=), the near-miss shelf and the site changes to that segment's names.
            segment, ai_apps = segment_control(st, "cov-segment")
            options = segment_tickers(options, segment, ai_apps)
        fkey = f"{page.kind}-filter"
        # A segment switch drops the picks of the other segment (said once, here), so the feed, the shelf and
        # the site changes follow the same names.
        kept, dropped = segment_picks(st.session_state.get(fkey), segment, ai_apps)
        if dropped:
            st.session_state[fkey] = kept
            st.caption(f"Cleared from the filter (not {SEGMENT_TEXT[segment]}): {', '.join(map(str, dropped))}.")
        # Keep a selected name that has dropped out of the list selectable.
        options += [n for n in st.session_state.get(fkey) or [] if n not in options]
        picked = st.multiselect(page.filter_label, options, key=fkey, placeholder=page.filter_placeholder,
                                format_func=lambda n: f"{n} ({counts[n]})" if counts.get(n) else n,
                                persist_state="session")
        min_score = None
        if mode == MODES[0]:
            min_score = st.select_slider("Signal", options=list(SIGNALS), value=70, format_func=SIGNALS.get,
                                         key=f"{page.kind}-signal", persist_state="session")
        if mode == MODES[2]:
            unlabeled = True  # To label is unlabeled graded cards by definition.
            st.caption("To label: your unlabeled graded cards from the last 14 days, the ones that teach the "
                       "grader most first (low confidence, then scores nearest 70).")
        else:
            unlabeled = st.toggle("Unlabeled only", key=f"{page.kind}-unlabeled", persist_state="session",
                                  help="Graded cards you have not labelled yet")
        st.divider()
        _metrics(page, stats)
        if st.button("Refresh", key=f"{page.kind}-refresh"):
            get_json.clear()
            st.session_state.pop(_kept_key(page), None)
            st.rerun()

    if page.kind == "cov":
        # The shown companies: the filter's picks, else every covered ticker.
        site_changes(picked or options)
    segmented = segment != SEGMENT_ALL and ai_apps is not None
    # For You: the near-miss shelf, above the cards and outside feed()'s fragment. With a segment and no
    # picks, the segment's names are the shelf's tickers (none covered yet: no shelf).
    shelf_names = tuple(picked) if picked or not segmented else tuple(options)
    shelf = near_miss(page, min_score, shelf_names) if shelf_names or not segmented else None
    params = feed_params(mode, min_score, unlabeled)
    if segmented:
        params["segment"] = segment
    feed(page, tuple(sorted(params.items())), tuple(picked), guide, st.session_state.get(FULL_RUN))
    if shelf:
        # The shelf's caption says what a Raise does by the raise_on feed() has just read.
        note, top = shelf
        note.caption(near_miss_caption(top, raise_on_now()))


# ---- Tuning page ------------------------------------------------------------------
def _table(headers, rows, wrap: int | None = None) -> None:
    st.markdown(html_table(headers, rows, wrap), unsafe_allow_html=True)


def tuning_calibration() -> None:
    cal, why = optional_json("/v1/calibration")
    if cal is None:
        st.caption(f"Calibration {why}.")
        return
    cov, aux, reasons = calibration_parts(cal)
    if calibration_empty(cov, aux, reasons):
        st.info("No labels yet. The To label sort shows the cards that teach the grader most.")
        return
    _table(["", "Labels", "Agreement", "Too high", "Too low", "This week"], calibration_rows(cov, aux))
    if calibration_by_owner(cov, aux):
        st.caption("Agreement: Claude's score now is under 10 points from your number, or, where you gave no number, "
                   "inside your own lines (high 90-100, medium 70-89, low 30-69, noise 0-29). One row per card and ticker. "
                   "Too high / too low: Claude's score now is above / below it. All time, except This week.")
        nums = calibration_number_rows(cov, aux)
        if nums:
            st.markdown("**Your number**")
            _table(["", "Cards", "You minus Claude", "Average distance", "Under 10 apart"], nums)
    else:
        st.caption("Agreement: the grade falls in your label's range (high 80-100, medium 60-89, low 30-69, noise 0-29). "
                   "Too high / too low: the grade was above / below it. All time, except This week.")
    misses = calibration_misses(cov, aux)
    if misses:
        st.markdown("**Largest misses this week**")
        _table(["Page", "Name", "Grade", "Your label", "Miss", "Title"], misses, wrap=5)
    rows = reason_rows(reasons)
    if rows:
        st.markdown("**Reasons given**")
        _table(["Reason", "Labels"], rows)
    elif "reasons" not in cal:
        st.caption("Reason counts not available yet.")


def _on_pref(source_key: str, key: str) -> None:
    value, srv = st.session_state.get(key), st.session_state.get(f"{key}:srv")
    st.session_state.pop(f"{key}:confirm", None)
    if value is None or value == srv:
        return
    if value == "mute":
        st.session_state[f"{key}:confirm"] = True  # Mute waits for a confirm click.
        return
    _save_pref(source_key, value, key)


def _save_pref(source_key: str, action: str, key: str) -> None:
    st.session_state.pop(f"{key}:confirm", None)
    try:
        post_json("/v1/source-prefs", {"source_key": source_key, "action": action})
    except Exception as e:  # noqa: BLE001
        st.session_state[key] = st.session_state.get(f"{key}:srv")
        _flash(f"{source_key} not saved: {e}", error=True)
        return
    st.session_state[key] = action
    st.session_state[f"{key}:srv"] = action
    _flash({"mute": f"Muted {source_key}: its new items are not graded", "demote": f"Demoted {source_key}"}
           .get(action, f"{source_key} back to normal"))


def _cancel_pref(key: str) -> None:
    st.session_state.pop(f"{key}:confirm", None)
    st.session_state[key] = st.session_state.get(f"{key}:srv")


def yield_row(kind: str, row: dict) -> None:
    source_key, slug = str(row["source_key"]), widget_slug(row["source_key"])
    key = f"tune-pref-{kind}-{slug}"
    _sync_label(key, pref_of(row))
    box = st.container(horizontal=True, gap="small", vertical_alignment="center", key=f"zyield-{kind}-{slug}")
    box.markdown(yield_line_html(row, kind), unsafe_allow_html=True)
    locked = pref_locked(row)
    if locked:
        # zenith-core always refuses these: no Mute / Demote to click.
        box.markdown(f'<div class="z-health">{html.escape(locked)}</div>', unsafe_allow_html=True)
        return
    box.segmented_control("Preference", [v for v, _ in PREFS], format_func=PREF_TEXT.get, required=True, key=key,
                          label_visibility="collapsed", width="content", help=PREF_HELP,
                          on_change=_on_pref, args=(source_key, key))
    if st.session_state.get(f"{key}:confirm"):
        ask = st.container(horizontal=True, gap="small", vertical_alignment="center", key=f"zconfirm-{kind}-{slug}")
        ask.caption(f"Mute {source_key}? Muted sources are not graded: its new items are skipped and its cards hidden.")
        ask.button("Confirm mute", key=f"{key}:yes", type="primary", on_click=_save_pref, args=(source_key, "mute", key))
        ask.button("Cancel", key=f"{key}:no", on_click=_cancel_pref, args=(key,))


def tuning_yield() -> None:
    data, why = optional_json("/v1/source-yield", (("days", YIELD_DAYS),))
    if data is None:
        st.caption(f"Source yield {why}.")
        return
    st.caption(f"Last {YIELD_DAYS} days, latest grade per item; high is a score of 70 or more. Muted sources are not "
               "graded; Demote ranks a source's cards 15 points lower in For You.")
    for kind, title in (("coverage", "Coverage"), ("aux", "Auxiliary")):
        rows = yield_rows(data.get(kind))
        suggested = sum(1 for r in rows if suggest_of(r))
        label = f"{title} · {len(rows)} sources" + (f" · {suggested} suggested" if suggested else "")
        with st.expander(label, expanded=bool(suggested)):
            if not rows:
                st.caption(f"No graded {title.lower()} items in the last {YIELD_DAYS} days.")
            for row in rows:
                yield_row(kind, row)


def _grade_left(kind: str, item_id: int) -> None:
    try:
        post_json("/v1/left-out/grade", {"kind": kind, "id": item_id})
    except Exception as e:  # noqa: BLE001
        _flash(f"Not queued: {e}", error=True)
        return
    _flash("Queued: the next grader run grades it")


# TRIAGE: Left out's order. "triage" asks zenith-core for sort=triage: every skipped row of any date and
# reason, highest report-only triage score first (the score admits nothing; Grade it is unchanged).
LEFT_ORDERS = {"newest": f"Newest, last {LEFT_DAYS} days", "triage": "Most likely to matter, all dates"}
TRIAGE_HIT_RE = re.compile(r"[a-z0-9_]{1,12}(?::[a-z0-9_]{1,12})?")


def triage_caption(it: dict) -> str | None:
    """'Triage score 72 · c:record · own · name' for a ranked Left out item; None without a score (an older zenith-core)."""
    t = it.get("triage") if isinstance(it, dict) else None
    score = t.get("score") if isinstance(t, dict) else None
    if isinstance(score, bool) or not isinstance(score, (int, float)):
        return None
    hits = t.get("hits") if isinstance(t.get("hits"), list) else []
    codes = [h for h in hits if isinstance(h, str) and TRIAGE_HIT_RE.fullmatch(h)][:12]
    return " · ".join([f"Triage score {int(score)}", *codes])


def left_out_ranked_html(data: dict) -> str:
    """Skipped rows per reason over every date, and the rows without a current-version score. Escaped.
    The hourly pass scores only rows skipped after its mark; a row skipped later, or one holding a score of
    an older version, waits for the daily sweep at 00:40 UTC (or the triage_backfill action)."""
    counts = data.get("counts") if isinstance(data.get("counts"), dict) else {}
    rows = sorted(((str(k), _num(v)) for k, v in counts.items() if _num(v) > 0), key=lambda r: (-r[1], r[0]))
    shown = " · ".join(f"{html.escape(skip_text(k))} {n}" for k, n in rows) or "nothing"
    out = f'<div class="z-health">Skipped, all dates: {shown}</div>'
    unscored = _num(data.get("unscored"))
    if unscored > 0:
        out += (f'<div class="z-health">Not scored yet at the current version: {unscored} (the hourly triage pass scores new rows;'
                ' the daily sweep at 00:40 UTC scores the rest)</div>')
    return out


def tuning_left_out() -> None:
    kind = st.segmented_control("Kind", list(LEFT_KINDS), format_func=LEFT_KINDS.get, default="coverage", required=True,
                                key="tune-left-kind", label_visibility="collapsed") or "coverage"
    order = st.segmented_control("Order", list(LEFT_ORDERS), format_func=LEFT_ORDERS.get, default="newest", required=True,
                                 key="tune-left-order", label_visibility="collapsed") or "newest"
    base = ((("kind", kind), ("limit", LEFT_SHOW), ("sort", "triage")) if order == "triage"
            else (("days", LEFT_DAYS), ("kind", kind), ("limit", LEFT_SHOW)))
    data, why = optional_json("/v1/left-out", base)
    if data is None:
        st.caption(f"Left out {why}.")
        return
    if order == "triage" and data.get("available") is False:
        st.caption("Triage scores are not stored yet: nothing to rank.")
        return
    # An older zenith-core ignores sort=triage and answers its newest-first list.
    ranked = order == "triage" and data.get("sort") == "triage"
    if order == "triage" and not ranked:
        st.caption(f"Ranking needs a newer zenith-core: newest first, last {LEFT_DAYS} days.")
    st.markdown(left_out_ranked_html(data) if ranked else left_out_counts_html(data.get("counts")), unsafe_allow_html=True)
    rows, seed = left_out_counts(data.get("counts"))
    options = [""] + [k for k, _ in rows] + (["archive_seed"] if seed else [])
    # Keep a picked reason selectable when the other kind has none of it.
    picked = st.session_state.get("tune-left-reason")
    if picked and picked not in options:
        options.append(picked)
    reason = st.selectbox("Skip reason", options, key="tune-left-reason",
                          format_func=lambda r: skip_text(r) if r else ("All reasons" if ranked else "All reasons (archive seed apart)"))
    if reason:
        data, why = optional_json("/v1/left-out", base + (("reason", reason),))
        if data is None:
            st.caption(f"Left out {why}.")
            return
    items = [i for i in data.get("items") or [] if isinstance(i, dict)][:LEFT_SHOW]
    if not items:
        st.caption("Nothing left out for this reason." if ranked else f"Nothing left out for this reason in the last {LEFT_DAYS} days.")
    for n, it in enumerate(items):
        item_id = it.get("id")
        # The position keeps the key unique when items have no id.
        with st.container(border=True, key=f"zcard-left-{kind}-{n}-{widget_slug(item_id)}"):
            st.markdown(left_out_item_html(it), unsafe_allow_html=True)
            caption = triage_caption(it) if ranked else None
            if caption:
                st.caption(caption)
            blocked = left_blocked(it)
            if blocked:
                st.markdown(f'<div class="z-health">Can\'t grade it: {html.escape(blocked)}</div>', unsafe_allow_html=True)
            elif isinstance(item_id, int):
                st.button("Grade it", key=f"tune-grade-{kind}-{item_id}", on_click=_grade_left, args=(kind, item_id),
                          help="Back to pending: the next grader run grades it.")


def tuning_grader() -> None:
    ops, why = optional_json("/v1/ops")
    if ops is None:
        st.caption(f"Grader health {why}.")
        return
    st.markdown(grader_strip_html(ops), unsafe_allow_html=True)
    for line in grader_details(ops):
        st.text(line)
    now = open_gap_line(ops)
    if now:
        st.text(now)
    gaps = grader_gaps(ops)
    if gaps:
        _table(["From", "To", "Gap"], [[utc_text(g.get("from")), utc_text(g.get("to")), _hours(g.get("hours"))] for g in gaps])
    else:
        st.caption(gaps_header(ops))
    st.caption(GAP_NOTE + (f" As of {utc_text(ops['as_of'])}." if ops.get("as_of") else ""))


def _exp_key(row: dict) -> str:
    # The numeric id only: no server text goes into a widget key.
    return f"tune-exp-{exp_id(row)}"


def _decide(row: dict, action: str) -> None:
    key = _exp_key(row)
    reason = st.session_state.get(f"{key}:reason") if action == "reject" else None
    tickers = st.session_state.get(f"{key}:tk") if action == "approve" else None
    # Any decision clears the reject picker and its confirm together, saved or not:
    # a reason left showing with no confirm row could not be re-picked to get it back.
    st.session_state.pop(f"{key}:confirm", None)
    st.session_state[f"{key}:reason"] = None
    body = decide_body(row, action, reason, tickers)
    try:
        post_json("/v1/expansion/decide", body)
    except Exception as e:  # noqa: BLE001
        _flash(f"{one_line(row.get('name')) or body['id']} not saved: {e}", error=True)
        return
    _flash(decide_toast(row, body))


def _on_exp_reason(key: str) -> None:
    # Reject waits for a confirm click, like Mute.
    if st.session_state.get(f"{key}:reason"):
        st.session_state[f"{key}:confirm"] = True
    else:
        st.session_state.pop(f"{key}:confirm", None)


def _cancel_exp(key: str) -> None:
    st.session_state.pop(f"{key}:confirm", None)
    st.session_state[f"{key}:reason"] = None


def expansion_row(row: dict, covered: list[str]) -> None:
    key = _exp_key(row)
    with st.container(border=True, key=f"zcard-exp-{exp_id(row)}"):
        st.markdown(expansion_card_html(row), unsafe_allow_html=True)
        actions = exp_actions(row)
        if not actions:
            return
        box = st.container(horizontal=True, gap="small", vertical_alignment="center", key=f"zexp-{exp_id(row)}")
        if "approve" in actions:
            mine = [t for t in _str_list(row.get("tickers")) if t]
            options = sorted(set(covered) | set(mine))
            if options:
                box.multiselect("Tickers", options, default=[t for t in mine if t in options], key=f"{key}:tk",
                                placeholder="Tickers (optional)", label_visibility="collapsed", width=220,
                                help="The covered companies this name's source affects. Optional.")
            box.button("Approve", key=f"{key}:approve", type="primary", on_click=_decide, args=(row, "approve"),
                       help="The weekly compile gives it its own source (with your OK on each deploy).")
        if "reject" in actions:
            box.selectbox("Reject reason", [v for v, _ in EXP_REASONS], index=None, format_func=EXP_REASON_TEXT.get,
                          key=f"{key}:reason", placeholder="Reject: pick a reason", label_visibility="collapsed",
                          width=220, on_change=_on_exp_reason, args=(key,))
        if "reopen" in actions:
            box.button("Not the same company", key=f"{key}:reopen", on_click=_decide, args=(row, "reopen"),
                       help="A name-only match can be wrong: back to Pending, where you can approve or reject it.")
        reason = st.session_state.get(f"{key}:reason")
        if "reject" in actions and reason and st.session_state.get(f"{key}:confirm"):
            ask = st.container(horizontal=True, gap="small", vertical_alignment="center", key=f"zexpconfirm-{exp_id(row)}")
            ask.caption(f"Reject {one_line(row.get('name'))} ({EXP_REASON_TEXT.get(reason, reason)})? "
                        "It stays rejected when it is seen again; you can approve it later.")
            ask.button("Confirm reject", key=f"{key}:yes", type="primary", on_click=_decide, args=(row, "reject"))
            ask.button("Cancel", key=f"{key}:no", on_click=_cancel_exp, args=(key,))


def tuning_expansion() -> None:
    status = st.segmented_control("Status", [v for v, _ in EXP_STATUSES], format_func=dict(EXP_STATUSES).get,
                                  default="pending", required=True, key="tune-exp-status",
                                  label_visibility="collapsed") or "pending"
    data, why = optional_json("/v1/expansion/candidates", (("limit", EXP_LIMIT), ("status", status)))
    if data is None:
        st.caption(f"Expansion queue {why}.")
        return
    st.caption(EXP_HELP)
    st.markdown(f'<div class="z-health">{html.escape(exp_counts_text(data.get("counts")))}</div>', unsafe_allow_html=True)
    stats, _ = optional_json("/v1/stats")
    covered = _str_list((stats or {}).get("tickers"))
    rows = exp_rows(data.get("candidates"))
    if not rows:
        days = data.get("days")
        st.caption(f"No {EXP_STATUS_TEXT.get(status, status).lower()} names"
                   + (f" in the last {_num(days)} days." if days else "."))
    for row in rows:
        expansion_row(row, covered)


# ---- Tuning page: the ledger (zenith-core GET /v1/ledger, unit tested) ----------------
# The daily checks of the grade record and the For You valve, one plain line each, and the
# way into the portal's archive. A tile only informs: nothing here hides or changes a card.
# An older zenith-core (404), an error or an answer of another shape shows one caption, and
# every other Tuning section is unchanged.
ARCHIVE_PATH = "/p/archive"
LEDGER_HEAD = {"ok": "ok", "warn": "a warning", "red": "a problem", "error": "a check could not run",
               "stale": "stale: the daily check has not run for over a day", "none": "no check has run yet"}
LEDGER_STATUS = {"ok": "ok", "warn": "a warning", "red": "a problem", "error": "the check could not run",
                 "stale": "out of date"}
LEDGER_PIPES = (("coverage", "Coverage"), ("aux", "Auxiliary"))
LEDGER_LABEL_MAX = 160
# Why a card at the floor or above is not in For You, from the valve's independent count:
# (key, one, many). The auxiliary count adds covered names and rival twins.
VALVE_CAUSES = (("duplicate_any", "duplicate", "duplicates"), ("held", "held", "held"),
                ("skipped_with_grade", "graded but skipped", "graded but skipped"),
                ("outside_universe", "for names no longer covered", "for names no longer covered"),
                ("covered", "covered name", "covered names"), ("rival_twin", "rival twin", "rival twins"))


def _count(value) -> int | None:
    """A whole-number count from the answer, or None (missing, a bool, text, not finite)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        return int(value)
    except (ValueError, OverflowError):
        return None


def _count_of(d, key: str) -> int:
    """d[key] as a count; a missing or unusable value reads as 0."""
    n = _count(d.get(key)) if isinstance(d, dict) else None
    return n if n is not None else 0


def ledger_lines(data) -> list[str]:
    """ "Ledger checks: ok · ran Nov 29 00:50 UTC", then one line per tile: what it checks and
    ok, a warning or a problem, with its count ("Grades and labels are sealed: ok (10 of 10)").
    [] for anything but a /v1/ledger answer (no answer, another shape)."""
    if not isinstance(data, dict) or not isinstance(data.get("status"), str) or not isinstance(data.get("tiles"), list):
        return []
    status = data["status"]
    head = f"Ledger checks: {LEDGER_HEAD.get(status, 'unknown')}"
    if status != "none" and data.get("ran_at"):
        head += f" · ran {_clip(utc_text(data['ran_at']), 40)}"
    lines = [head]
    for t in data["tiles"]:
        if not isinstance(t, dict):
            continue
        what = _clip(t.get("label") or t.get("id") or t.get("check_id") or "", LEDGER_LABEL_MAX)
        if not what:
            continue
        status = t.get("status")
        line = f"{what}: {LEDGER_STATUS.get(status, 'unknown') if isinstance(status, str) else 'unknown'}"
        value, expect = _count(t.get("value")), _count(t.get("expect"))
        if value is not None and expect is not None:
            # A check that counts problems expects 0; one that counts parts expects all of them.
            line += f" ({value} of {expect})" if expect else f" ({value}, should be 0)"
        lines.append(line)
    return lines


def valve_sentence(name: str, v) -> str:
    """The valve in words: what For You shows over the window, what the grader's scores alone
    would show, what the owner's raises added, and what hides cards; a warning when anything
    else hid a card or For You shows fewer than the independent count says it should. Missing
    numbers read as 0; an older zenith-core without added_raised gives added."""
    v = v if isinstance(v, dict) else {}
    untuned = _count_of(v, "untuned")
    raised = _count_of(v, "added_raised") if "added_raised" in v else _count_of(v, "added")
    lifted = _count_of(v, "added_lifted")
    other = _count_of(v, "removed_other")
    floor = _count_of(v, "floor") or 70
    days = _count_of(v, "window_days") or 14
    hide = _count_of(v, "removed_noise") + _count_of(v, "removed_demote") + _count_of(v, "muted_hidden")
    out = [f"{name}: For You shows {_plural(_count_of(v, 'shown'), 'card')} ({days} days).",
           f"The grader's scores alone would show {untuned}.", f"You raised {raised}."]
    if lifted > 0:
        out.append(f"Your tuning lifted {lifted}.")
    out.append(f"Your Noise, Demote and Mute hide {hide}.")
    base = v.get("base") if isinstance(v.get("base"), dict) else {}
    expected = _count(base.get("shown_expected"))
    if other > 0:
        are = "is" if other == 1 else "are"
        out.append(f"Warning: {_plural(other, 'card')} at {floor} or more {are} hidden by something else.")
    if expected is not None and expected != untuned:
        out.append(f"Warning: For You shows {untuned} of the {expected} cards it should.")
    return " ".join(out)


def valve_causes(name: str, v) -> str | None:
    """ "Coverage, not in For You: 2 duplicates, 1 held." from the valve's independent count,
    only the causes above 0; None when there is no count or every cause is 0."""
    base = v.get("base") if isinstance(v, dict) else None
    if not isinstance(base, dict):
        return None
    parts = []
    for key, one, many in VALVE_CAUSES:
        n = _count_of(base, key)
        if n > 0:
            parts.append(f"{n} {one if n == 1 else many}")
    return f"{name}, not in For You: {', '.join(parts)}." if parts else None


def chars_line(data) -> str | None:
    """ "About 1,234 characters served per grade (roughly 308 tokens).", or None without a count."""
    runs = data.get("runs") if isinstance(data, dict) else None
    n = _count(runs.get("chars_per_grade")) if isinstance(runs, dict) else None
    if n is None or n < 0:
        return None
    return f"About {n:,} characters served per grade (roughly {n // 4:,} tokens)."


def ledger_report(data) -> list[str]:
    """Every line of the Ledger section: the checks, the two valve sentences and their causes
    (when the answer holds them) and the characters line. [] when the answer is not usable;
    never raises."""
    try:
        lines = ledger_lines(data)
        if not lines:
            return []
        valve = data.get("valve") if isinstance(data.get("valve"), dict) else {}
        for key, name in LEDGER_PIPES:
            v = valve.get(key)
            if isinstance(v, dict) and ("shown" in v or "untuned" in v):
                lines.append(valve_sentence(name, v))
                causes = valve_causes(name, v)
                if causes:
                    lines.append(causes)
        chars = chars_line(data)
        if chars:
            lines.append(chars)
        return lines
    except Exception:  # noqa: BLE001
        return []


def tuning_ledger() -> None:
    """Tuning page: the Archive link first, always (the portal asks for sign-in without a
    session), then the ledger as plain text. Counts and fixed labels only."""
    st.link_button("Archive (every grade)", f"{api_base()}{ARCHIVE_PATH}")
    data, why = optional_json("/v1/ledger")
    lines = ledger_report(data)
    if not lines:
        st.caption(f"Ledger {why or 'not available yet'}.")
        return
    for line in lines:
        st.text(line)


TUNE_PIPES = {"coverage": "Coverage", "aux": "Auxiliary"}


def your_tuning() -> None:
    """Tuning page, first, only while the feeds carry owner_score: what the lift does with your
    raises (/v1/tune/state), read only. 409 (owner grades off) and 404 draw nothing."""
    if st.session_state.get(OWNER_ON) is not True:
        return
    try:
        state = get_json(TUNE_STATE_PATH, ())
    except Exception as e:  # noqa: BLE001
        status = status_of(e)
        if status == 409:
            st.session_state.pop(OWNER_ON, None)
        elif status != 404:
            st.caption(f"Your tuning unavailable: {e}")
        return
    lines, scopes, gaps = your_tuning_parts(state)
    st.markdown("##### Your tuning")
    for line in lines:
        st.text(line)
    if scopes:
        _table(["Pipeline", "Scope", "Key", "Lift", "Agreeing raises", "Applied"], scopes, wrap=2)
    for p, rows in gaps.items():
        _table([f"{TUNE_PIPES[p]} week", "Grades", "You minus Claude", "Average gap"], rows)


def render_tuning() -> None:
    grader_banner()
    with st.sidebar:
        st.markdown('<div class="z-brand">ZEN<span>I</span>TH</div><div class="z-sub">grader tuning</div>',
                    unsafe_allow_html=True)
        st.write("")
        if st.button("Refresh", key="tune-refresh"):
            get_json.clear()
            st.rerun()
    _show_flash()
    st.markdown("#### Tuning")
    your_tuning()
    st.markdown("##### Calibration")
    tuning_calibration()
    st.markdown("##### Expansion queue")
    tuning_expansion()
    st.markdown("##### Source yield")
    tuning_yield()
    st.markdown("##### Left out")
    tuning_left_out()
    st.markdown("##### Grader")
    tuning_grader()
    # Grade ledger: the daily checks, the valve and the Archive link.
    st.markdown("##### Ledger")
    tuning_ledger()
    # Zenith show (phase 0): the recall scoreboard, last.
    st.markdown("##### Recall")
    tuning_recall()
