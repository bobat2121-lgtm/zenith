"""Zenith — four pages: Coverage Universe, Brief, Auxiliary Names, Tuning.

Coverage Universe (default): the covered universe, from zenith-core's /v1/feed,
labels to /v1/feedback. Brief: the brief as data from /v1/brief (no model,
nothing sent anywhere) and the next 30 days from /v1/calendar. Auxiliary Names:
material news on every other company or program news-monitor follows, from
/v1/aux/feed, labels to /v1/aux/feedback. Both feeds read /v1/stats; the
Coverage page also reads /v1/source-health, /v1/site-changes, /v1/ops and
/v1/news-ops (news-monitor alerts and the managed lane). Tuning reads
/v1/calibration, /v1/expansion/candidates, /v1/source-yield, /v1/left-out,
/v1/ops and /v1/recall (counts only), and saves /v1/expansion/decide,
/v1/source-prefs and /v1/left-out/grade. These are the only routes the app
calls; the app token may also call /v1/expansion/compiled, which only the
weekly compile uses (the recall loader is an admin route the app never calls). Shared code lives in zenith_feed.py; the
pages are in views/.
Configure with .streamlit/secrets.toml (ZENITH_API, ZENITH_APP_TOKEN) or the
same names as environment variables.
"""
from __future__ import annotations

import importlib
import logging
import os
import sys
import threading
from pathlib import Path

import streamlit as st


def load_fresh(name: str, *names: str) -> None:
    """Load the app module `name` again when this process holds a stale copy of it.

    After a push the host reruns this script from the new files, but the process can keep the old
    copy of a module in sys.modules (Streamlit drops it only for a session that was open when the
    file changed), and the import below then fails on any name added since ("cannot import name
    'begin_run'"). Stale: the copy's LOADED_STAT (its file's mtime and size when it was loaded; a
    copy from before this guard has none) is not the file's now, or the copy lacks one of `names`.
    A stale copy is dropped from sys.modules and the file imported again, as Streamlit itself does
    for a file it saw change. A normal run costs one stat.

    Several sessions run this at once, each on its own thread. A copy another run is still importing
    is left alone (the import below waits for it), and runs that find the same stale copy take turns
    on a lock kept on that copy (this script runs again on every rerun, so it cannot hold the lock
    itself): the first loads the file, the rest see the copy was replaced and do nothing.

    Never raises an error. When the load fails the reason goes to the log; the old copy goes back
    only if it has every one of `names`, and otherwise the import below reads the file itself and
    shows the real error.
    """
    old = sys.modules.get(name)
    if old is None:
        return  # not loaded in this process yet: the import below reads the file on disk
    if getattr(getattr(old, "__spec__", None), "_initializing", False):
        return  # another run is importing it right now: the import below waits until that is done
    try:
        disk = os.stat(old.__file__)
        if getattr(old, "LOADED_STAT", None) == (disk.st_mtime_ns, disk.st_size) and all(hasattr(old, n) for n in names):
            return
        with vars(old).setdefault("_RELOAD_LOCK", threading.Lock()):  # dict.setdefault: one lock per copy
            if sys.modules.get(name) is not old:
                return  # another run replaced (or dropped) this copy while this one waited
            try:
                sys.modules.pop(name, None)
                importlib.import_module(name)
            finally:
                if all(hasattr(old, n) for n in names):
                    sys.modules.setdefault(name, old)  # a failed import leaves no copy: put the old one back
    except Exception:  # noqa: BLE001
        logging.getLogger("zenith.app").warning("Could not load %s again", name, exc_info=True)


# Before the first import from zenith_feed. The pages (views/) run inside this script's run, from
# st.navigation(...).run() below, so they get the same fresh copy. A fragment-only rerun runs neither
# this script nor a page: only the fragment function the last full run stored.
load_fresh("zenith_feed", "api_base", "begin_run", "setting")
from zenith_feed import api_base, begin_run, setting  # noqa: E402

# First: a full run counts even when it stops early (the feed's label guide reads it).
begin_run()

# The Zenith icon (an anime lightning bolt); the emoji stays as the fallback if the file is missing.
_ICON = Path(__file__).with_name("zenith-icon.png")
st.set_page_config(page_title="Zenith", page_icon=str(_ICON) if _ICON.is_file() else "⚡", layout="centered")

css = Path(__file__).with_name("feed.css")
if css.exists():
    st.markdown(f"<style>{css.read_text(encoding='utf-8')}</style>", unsafe_allow_html=True)

if not api_base() or not setting("ZENITH_APP_TOKEN"):
    st.error("Set ZENITH_API and ZENITH_APP_TOKEN in .streamlit/secrets.toml.")
    st.stop()

st.navigation([
    st.Page("views/coverage.py", title="Coverage Universe", icon=":material/star:", default=True),
    st.Page("views/brief.py", title="Brief", icon=":material/today:", url_path="brief"),
    st.Page("views/auxiliary.py", title="Auxiliary Names", icon=":material/travel_explore:", url_path="auxiliary"),
    st.Page("views/tuning.py", title="Tuning", icon=":material/tune:", url_path="tuning"),
], position="top").run()
