// "Not shown here" on the Company page (/p/c/<T>) and on Search (/p/search): one line that
// says, by cause, which rows the view leaves out that no other line on the page counts, with
// links into the archive (/p/archive), which lists every grade with its flags. The counts come
// from the views' data (company.js companyData and search.js searchRows, behind NOT_SHOWN in
// view-switches.js): a not_shown key that is absent when the switch is off and null when its
// read failed, which prints "count unavailable". Rendering only: no statement, no write.
// Imports portal-html.js and et.js only (the portal import rule, S18). company.js renders
// nothing and must not reach portal-html.js, so its count statement lives in company.js.
import { html } from "./portal-html.js";
import { etParts, fmtDay } from "./et.js";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const whole = (v) => Math.max(0, Math.trunc(Number(v)) || 0);
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// The ET day an ISO instant falls on, or "".
function dayOf(isoString) {
  const ms = Date.parse(isoString || "");
  const day = Number.isFinite(ms) ? etParts(ms).date : "";
  return DAY_RE.test(day) ? day : "";
}
const archiveHref = (params) => `/p/archive?${new URLSearchParams(Object.entries(params).filter(([, v]) => v))}`;
const since = (day) => (day ? ` graded on or after ${fmtDay(day)}` : "");
// A capped count: " (counting stopped after 5,001 rows; there may be more)". cap is the count's cap: its
// statement reads cap + 1 rows to see that it is capped, and the counts cover every row it read.
const capNote = (cap) => (Number.isInteger(cap) && cap >= 0
  ? ` (counting stopped after ${(cap + 1).toLocaleString("en-US")} rows; there may be more)` : " (count capped; there may be more)");

// companyLine(ns, { ticker, fromIso, cap }): the Company page's paragraph. ns: the data's not_shown
// (null: "count unavailable"); fromIso: the window start; cap: the count's cap (capNote). Only causes
// above 0 are printed; with none, the line names the causes it counts (never "nothing is hidden").
// A muted source's ungraded rows are waiting, held or skipped, so they are not called "left out at
// intake". The link opens the name's grades from the window's first day.
export function companyLine(ns, { ticker, fromIso, cap }) {
  const day = dayOf(fromIso);
  const link = html` · <a href="${archiveHref({ ticker, from: day })}">Every grade for ${ticker}${since(day)} in the archive</a>`;
  if (!ns) return html`<p class="meta notshown">Not shown here: count unavailable${link}</p>`;
  const c = { muted: whole(ns.muted), muted_u: whole(ns.muted_ungraded), intake: whole(ns.skipped_intake), unplaced: whole(ns.unplaced),
    other: whole(ns.muted_other), replaced: whole(ns.replaced) };
  const parts = [
    c.muted ? count(c.muted, "graded row from a muted source", "graded rows from muted sources") : "",
    c.muted_u ? count(c.muted_u, "ungraded row from a muted source (waiting, held or skipped)", "ungraded rows from muted sources (waiting, held or skipped)") : "",
    c.other ? count(c.other, "auxiliary or also-graded row from a muted source", "auxiliary or also-graded rows from muted sources") : "",
    c.unplaced ? count(c.unplaced, "row in no section", "rows in no section") : "",
    c.replaced ? count(c.replaced, "earlier grade replaced or retracted", "earlier grades replaced or retracted") : "",
  ].filter(Boolean);
  const intake = c.intake ? `${c.intake} left out at intake (skipped for a muted source or a bad link)` : "";
  const none = "no row in this window is muted, skipped for a muted source or a bad link, in no section or replaced";
  const text = [parts.length ? parts.join(", ") : intake ? "" : none, intake].filter(Boolean).join(" · ");
  const capped = ns.capped ? capNote(cap) : "";
  return html`<p class="meta notshown" data-muted="${c.muted}" data-muted-ungraded="${c.muted_u}" data-skipped-intake="${c.intake}" data-unplaced="${
    c.unplaced}" data-muted-other="${c.other}" data-replaced="${c.replaced}">Not shown here: ${text}${capped}${link}</p>`;
}

// searchLine(ns, { pipeline, ticker, range, cap }): Search's paragraph. ns: the result's not_shown
// (null: "count unavailable"); pipeline "all", "coverage" or "aux"; range: the search's range (its
// start day for a custom range, else the ET day its window starts); cap: the per-pipeline count's
// cap (capNote). Links: the pipelines searched, and their duplicates, from that day.
export function searchLine(ns, { pipeline, ticker, range, cap }) {
  const day = range?.key === "custom" && DAY_RE.test(range.start || "") ? range.start : dayOf(range?.fromIso);
  const links = [];
  if (pipeline !== "aux") {
    links.push(html` · <a href="${archiveHref({ ticker, from: day })}">${ticker ? `${ticker} grades` : "Coverage grades"}${since(day)}</a> (<a href="${
      archiveHref({ ticker, band: "duplicate", from: day })}">duplicates</a>)`);
  }
  if (pipeline !== "coverage") {
    links.push(html` · <a href="${archiveHref({ pipeline: "aux", from: day })}">Auxiliary grades${since(day)}</a> (<a href="${
      archiveHref({ pipeline: "aux", band: "duplicate", from: day })}">duplicates</a>)`);
  }
  if (!ns) return html`<p class="meta notshown">Not shown here: count unavailable${links}</p>`;
  const cov = ns.coverage || {}, aux = ns.aux || {};
  const c = { duplicate: whole(cov.duplicate) + whole(aux.duplicate), muted: whole(cov.muted) + whole(aux.muted), outside: whole(cov.outside),
    twin: whole(ns.twin_copies) };
  const parts = [
    c.duplicate ? count(c.duplicate, "duplicate", "duplicates") : "",
    c.muted ? count(c.muted, "from a muted source", "from muted sources") : "",
    c.outside ? count(c.outside, "for a name no longer covered", "for names no longer covered") : "",
    c.twin ? count(c.twin, "copy of a row stored in both pipelines (shown once)", "copies of rows stored in both pipelines (shown once)") : "",
  ].filter(Boolean);
  const capped = cov.capped || aux.capped ? capNote(cap) : "";
  return html`<p class="meta notshown" data-duplicate="${c.duplicate}" data-muted="${c.muted}" data-outside="${c.outside}" data-twin-copies="${
    c.twin}">Not shown here: ${parts.length ? parts.join(", ") : "no other match is hidden"}${capped}${links}</p>`;
}
