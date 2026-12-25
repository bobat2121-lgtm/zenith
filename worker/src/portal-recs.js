// Portal (phase 4): the Recommendations panel, /p/recs (dark: RECS=on). One VIEWS line and one ROUTES
// line in portal.js; the NAV link is added by page() only when RECS is on (portal-shell.js).
//   RECS off  -> status 404 and one fixed sentence, with no statement (the view is not counted).
//   RECS on   -> tabs Open, Approved, Rejected, Snoozed, Known and the History filter (rows from the
//                365-day look-back, every status), a kind filter, then one card per row, strongest
//                first (strength DESC, last_seen_at DESC, id DESC), PAGE rows a page with a More link
//                (an offset), so every row is reachable. Strength and its zone words only order and
//                describe; nothing is hidden. The counts by status show here only.
// Each card: the kind and trigger chips in plain words, the name, the proposed link to a covered name,
// known-trap and Tuning-page chips, the strength, up to 3 evidence links, the proposed ids with their
// match, the feeds a probe found (status and host), the reopened line, and one-tap decisions that post
// JSON to /p/api/recs/decide (Approve with the edge kind prefilled, Reject with the reason prefilled
// not_relevant, Snooze 30 d, Reopen, Apply, Add website, and Approve selected). Reject is offered only
// on open and snoozed rows; there is no undo.
// A bad filter answers status 400 with no statement. Every database string goes through `html`
// interpolation and every URL through safeHref. Reads: recommendations and feed_probes of the
// caller's universe (universeOf); no news-monitor-db read, no fetch. Fails closed (403, no statement) unless
// vctx.auth?.ok === true.
// RECS_GATE on (rec-gate.js; off, unset or anything else: every byte as above): the Open tab shows the strong names only, each
// with why it is here, its best story and Save, Not for me and Later; every other open row waits, with its own best story and
// buttons, in one closed list at the foot ("Not shown yet"), in groups. One page, so no paging and no kind filter; the other
// tabs stay as they are. The rule is worked out on each opening from stored rows: SELECTs only, each bound to the caller's
// universe (entities and entity_ids are shared facts and carry none).
// Imports ./lib.js, ./portal-html.js, ./rec-gate.js, ./label-live.js and ./grade-current.js, and the two source lists (data) only (S18).
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";
import { universeOf, dedupeKey } from "./lib.js";
import { html, raw, safeHref, tickerHref, coName, decoded, eventWord, sourceLabel } from "./portal-html.js";
import { gateOn, gateList, followedKeys, GROUPS, STRONG, YOURS } from "./rec-gate.js";
import { labelRemoveOn, andLive } from "./label-live.js";
import { coverageCurrentSql } from "./grade-current.js";

const PATH = "/p/recs";
export const PAGE = 30;
export const OFF = "Recommendations are off.";
export const BAD_FILTER = "That filter is not valid.";
export const TABS = Object.freeze([["open", "Open"], ["approved", "Approved"], ["rejected", "Rejected"], ["snoozed", "Snoozed"], ["known", "Known"], ["history", "History"]]);
export const KIND_WORDS = Object.freeze({ entity: "New company", edge: "New link", ids: "New ids", alias: "Renamed", legistar: "City or county agenda", source_class: "Source class" });
export const TRIGGER_WORDS = Object.freeze({
  sec_201: "8-K Item 2.01", sec_2_1_signed: "Signed merger agreement", ex21_new: "New EX-21 subsidiary", rename: "Renamed", sec_101: "8-K Item 1.01",
  register_nominee: "Register: unlisted operator", sec_ex10_periodic: "Contract in a 10-Q or 10-K", grader_acquired: "Grader: acquired",
  owner_grade: "Your grade", grader_counterparty: "Grader: counterparty", aux_entity: "Auxiliary grade", repeated_rival: "Seen on 2 sites in 14 days",
  wide_net_place: "Place seen twice",
});
// The edge kinds offered on Approve (the registry's EDGE_KINDS that a recommendation may take); rival
// is offered but never prefilled.
const EDGE_CHOICES = ["watch", "relationship", "customer", "supplier", "partner", "program", "peer", "channel_partner", "rival"];
const PREFILL = ["watch", "relationship", "customer", "supplier", "partner", "program"];
const REASONS = [["not_relevant", "Not relevant"], ["wrong_entity", "Wrong company"], ["wrong_name", "Wrong name"], ["duplicate", "Duplicate"],
  ["already_tracked", "Already tracked"], ["too_small", "Too small"], ["no_free_source", "No free source"]];
const KINDS = Object.keys(KIND_WORDS);
const STATUSES = TABS.map(([s]) => s);

export const SQL = {
  rows: `SELECT id, kind, target_key, subject, name, top_trigger, triggers, strength, proposal, evidence, status, decisions, applied, history, probe_state,
  candidate_status, snooze_until, last_seen_at FROM recommendations WHERE universe_id = ?1 AND status = ?2 AND (?3 IS NULL OR kind = ?3)
  ORDER BY strength DESC, last_seen_at DESC, id DESC LIMIT ?4 OFFSET ?5`,
  history: `SELECT id, kind, target_key, subject, name, top_trigger, triggers, strength, proposal, evidence, status, decisions, applied, history, probe_state,
  candidate_status, snooze_until, last_seen_at FROM recommendations WHERE universe_id = ?1 AND history = ?2 AND (?3 IS NULL OR kind = ?3)
  ORDER BY strength DESC, last_seen_at DESC, id DESC LIMIT ?4 OFFSET ?5`,
  counts: "SELECT status, kind, COUNT(*) AS n, TOTAL(history) AS h FROM recommendations WHERE universe_id = ?1 GROUP BY status, kind",
  feeds: `SELECT id, target_key, kind, url, origin, status, detail FROM feed_probes WHERE target_key IN (SELECT value FROM json_each(?1))
  AND (origin = 'auto' OR origin = ?2) AND kind <> 'robots' ORDER BY id LIMIT 500`,
};

// What the gate reads. First: the open rows, the graded names with a strong story of their own, and what is already followed.
// Then: the stories themselves, by id. live: LABEL_REMOVE on, so a removed label counts for nothing.
export const GATE_SQL = {
  rows: `SELECT r.id, r.kind, r.subject, r.name, r.triggers, r.proposal, r.evidence, r.seen, r.created_at, c.relation, c.known, c.about
  FROM recommendations r LEFT JOIN expansion_candidates c ON c.id = r.candidate_id AND c.universe_id = r.universe_id
  WHERE r.universe_id = ?1 AND r.status = 'open' ORDER BY r.id`,
  strong: `SELECT g.item_id, g.entity FROM aux_grades g WHERE g.universe_id = ?1
  AND (g.score >= ${STRONG} OR g.item_id IN (SELECT item_id FROM aux_feedback WHERE universe_id = ?1 AND owner_score >= ${YOURS}))`,
  // Companies with a source of their own (never an outlet or a covered company's channel). told: whom a source added in news-monitor writes about.
  // last: a source that left the build's list and sent nothing for OWN_FOR is dropped, and no longer makes a name followed.
  own: `SELECT a.source_key, a.entity_key, a.entity_name, CASE WHEN a.source_key GLOB 'managed_*' OR a.source_key GLOB 'ia_*'
  THEN (SELECT g.entity FROM aux_grades g WHERE g.id = a.grade_id) END AS told, MAX(a.nm_first_seen) AS last FROM aux_items a
  WHERE a.universe_id = ?1 AND a.status <> 'media' AND a.coverage_subject = 0 GROUP BY 1, 2, 3, 4`,
  entities: "SELECT key, kind, name FROM entities WHERE retired_at IS NULL",
  ids: `SELECT entity_key, kind, scope, value FROM entity_ids WHERE retired_at IS NULL AND lens IN ('shared', ?1)
  AND kind IN ('display_name', 'legal_name', 'alias', 'register_name', 'term')`,
  edges: "SELECT from_key, to_key FROM entity_edges WHERE universe_id = ?1 AND retired_at IS NULL",
  // One row for each covered name a story is graded for now; typed: the owner's newest number for each name of the story.
  coverage: (live) => `SELECT i.id, i.ticker, i.url, i.title, i.headline, i.role, i.source_key, i.nm_first_seen AS at, i.named, g.ticker AS grade_ticker, g.score, g.event_type,
  (SELECT json_group_object(COALESCE(f.ticker, i.ticker, ''), f.owner_score) FROM feedback f WHERE f.universe_id = ?1 AND f.owner_score IS NOT NULL AND f.id IN (SELECT MAX(l.id) FROM feedback l
    WHERE l.item_id = i.id${andLive(live, "l", "coverage")} GROUP BY COALESCE(l.ticker, i.ticker, ''))) AS typed
  FROM json_each(?2) w JOIN items i ON i.id = w.value AND i.universe_id = ?1
  LEFT JOIN grades g ON g.item_id = i.id AND ${coverageCurrentSql("g", "i")}`,
  aux: (live) => `SELECT i.id, i.url, i.title, i.headline, i.status, i.source_key, i.nm_first_seen AS at, i.affects, g.entity, g.score, g.event_type, g.why, g.reads_through,
  (SELECT f.owner_score FROM aux_feedback f WHERE f.universe_id = ?1 AND f.id = (SELECT MAX(l.id) FROM aux_feedback l WHERE l.item_id = i.id${andLive(live, "l", "aux")})) AS typed
  FROM json_each(?2) w JOIN aux_items i ON i.id = w.value AND i.universe_id = ?1 LEFT JOIN aux_grades g ON g.id = i.grade_id`,
};

// Decisions without a page reload: a JSON POST per tap, same origin. Without JavaScript the panel
// reads as a list (a noscript line says so).
// said: how a saved decision is told, refused: how one that was not is, wait: what stops a second tap (browser source text).
const script = (said, refused = 'j.error || ("HTTP " + x.status)', wait = "") => `
(function () {
  var post = function (form, body) {
    var status = form.querySelector(".status");
    form.classList.add("busy");
    var x = new XMLHttpRequest();
    x.open("POST", "/p/api/recs/decide");
    x.setRequestHeader("content-type", "application/json");
    x.onload = function () {
      var j = {};
      try { j = JSON.parse(x.responseText); } catch (_) {}
      if (status) status.textContent = x.status >= 200 && x.status < 300 ? ${said} : "Not saved: " + (${refused});
      form.classList.remove("busy");
    };
    x.onerror = function () { if (status) status.textContent = "Not saved: network error"; form.classList.remove("busy"); };
    x.send(JSON.stringify(body));
  };
  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (!form.classList || !form.classList.contains("rec")) return;
    e.preventDefault();
    var btn = e.submitter;
    if (form.id === "recs-sel") {
      var ids = [];
      document.querySelectorAll("input[form=recs-sel]:checked").forEach(function (c) { ids.push(Number(c.value)); });
      if (!ids.length) { form.querySelector(".status").textContent = "Pick at least one."; return; }
      post(form, { ids: ids, action: "approve" });
      return;
    }
    if (!btn || !btn.value) return;${wait}
    var body = { id: Number(form.dataset.id), action: btn.value };
    var pick = function (name) { var el = form.querySelector("[name=" + name + "]"); return el && el.value ? el.value : null; };
    if (body.action === "approve" || body.action === "apply") {
      if (pick("edge_kind")) body.edge_kind = pick("edge_kind");
      if (pick("entity_key")) body.entity_key = pick("entity_key");
    }
    if (body.action === "reject") body.reason = pick("reason");
    if (body.action === "set_website") body.website = pick("website");
    post(form, body);
  });
})();`;
const SCRIPT = script('"Saved: " + body.action.replace("_", " ")');
// The gate's page: the route's refusals in plain words, and a second tap on a row sends nothing while the first is on its way or
// saved (its refusal would stand in place of the good answer).
const GATE_REFUSED = `(x.status === 401 || x.status === 403) ? "you are signed out. Sign in again, then try once more."
        : (function (t) {
          if (/ is (approved|rejected|snoozed|known)\\b|already applied|changed while/.test(t)) return "this one was already decided. Reload the page.";
          if (/Legistar/.test(t)) return "no meeting feed was found for this place.";
          if (/live name of another|is live with kind|exists retired|known trap/.test(t)) return "Zenith already has another entry under this name.";
          if (/person-name|no usable entity name|name must be|stopword/.test(t)) return "Zenith cannot record this name.";
          return "something went wrong in Zenith (" + x.status + "). Try again later.";
        })(String(j.error || ""))`;
const GATE_SCRIPT = script('(form.classList.add("said"), { approve: "Saved. It is under Approved now.", reject: "Moved to Rejected.", snooze: "Away for 30 days, under Snoozed." }[body.action])',
  GATE_REFUSED, ' if (form.classList.contains("busy") || form.classList.contains("said")) return;');

const parse = (text, fallback) => { try { const v = JSON.parse(text); return v ?? fallback; } catch { return fallback; } };
const isMissingTable = (e) => /no such table/i.test(String(e?.message || e));
const zone = (s) => (s >= 80 ? "act now" : s >= 50 ? "worth a look" : "background");
const hostOf = (u) => { try { return new URL(String(u)).hostname.replace(/^www\./, ""); } catch { return ""; } };

// The query: { status, kind, more } or null when a parameter is not valid.
export function parseQuery(url) {
  const q = url.searchParams;
  const status = q.get("status") ?? "open";
  if (!STATUSES.includes(status)) return null;
  const k = q.get("kind");
  const kind = k == null || k === "" ? null : k;
  if (kind !== null && !KINDS.includes(kind)) return null;
  const m = q.get("more");
  if (m != null && !/^\d{1,6}$/.test(m)) return null;
  return { status, kind, more: m == null ? 0 : Number(m) };
}

export function recsHref({ status = "open", kind = null, more = 0 } = {}) {
  const p = new URLSearchParams();
  if (status !== "open") p.set("status", status);
  if (kind) p.set("kind", kind);
  if (more > 0) p.set("more", String(more));
  const s = p.toString();
  return `${PATH}${s ? `?${s}` : ""}`;
}

function chips(r, p) {
  const out = [html`<span class="badge">${KIND_WORDS[r.kind] ?? r.kind}</span>`];
  if (r.status !== "open") out.push(html`<span class="badge">${r.status}</span>`);
  const seen = new Set();
  for (const t of Array.isArray(r.triggers) ? r.triggers : []) {
    const name = typeof t?.trigger === "string" ? t.trigger : null;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(html`<span class="badge">${TRIGGER_WORDS[name] ?? name}</span>`);
  }
  if (Number(r.history) === 1) out.push(html`<span class="badge">From the 365-day look-back</span>`);
  for (const k of Array.isArray(p.not_entity) ? p.not_entity : []) out.push(html`<span class="badge">not ${k} (known trap)</span>`);
  if (typeof r.candidate_status === "string" && r.candidate_status) out.push(html`<span class="badge">Tuning page says ${r.candidate_status}</span>`);
  if (r.status === "approved" && r.applied == null && r.kind !== "source_class") out.push(html`<span class="badge">not yet in the registry</span>`);
  return out;
}

function relationLine(r, p) {
  const edge = p.edge?.kind;
  const subject = typeof r.subject === "string" ? r.subject : "";
  const t = subject ? (tickerHref(subject) ? html`<a href="${tickerHref(subject)}">${subject}</a>` : subject) : "";
  const parts = [];
  if (subject && edge) parts.push(html`→ ${edge} → ${t}`);
  else if (subject) parts.push(html`about ${t}`);
  if (p.renamed_to) parts.push(html`renamed to ${p.renamed_to}`);
  if (p.parent) parts.push(html`parent ${p.parent}`);
  return parts.length ? html`<p class="why">${parts.map((x, i) => (i ? html` · ${x}` : x))}</p>` : "";
}

function evidenceList(evidence) {
  const list = (Array.isArray(evidence) ? evidence : []).slice(0, 3);
  if (!list.length) return "";
  return html`<p class="meta">${list.map((e, i) => {
    const href = safeHref(e?.url);
    const text = e?.title || e?.host || hostOf(e?.url) || e?.ref || "evidence";
    const when = typeof e?.at === "string" ? e.at.slice(0, 10) : "";
    return html`${i ? " · " : ""}${href ? html`<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>` : text}${when ? ` (${when})` : ""}`;
  })}</p>`;
}

function idsLine(p) {
  const ids = Array.isArray(p.ids) ? p.ids : [];
  if (!ids.length) return "";
  return html`<p class="meta">Ids: ${ids.slice(0, 8).map((x, i) => html`${i ? " · " : ""}${x?.kind ?? "id"} ${x?.value ?? ""}${x?.match ? ` (${x.match})` : ""}`)}</p>`;
}

function feedsLine(feeds) {
  if (!feeds.length) return "";
  return html`<p class="meta">Feeds: ${feeds.slice(0, 6).map((f, i) => {
    const d = parse(f.detail, {}) || {};
    const host = d.feed_host || hostOf(f.url);
    const href = safeHref(f.url);
    return html`${i ? " · " : ""}${f.kind} ${f.status}${host ? html` on ${href ? html`<a href="${href}" target="_blank" rel="noopener noreferrer">${host}</a>` : host}` : ""}`;
  })}</p>`;
}

function notes(r, p) {
  const out = [];
  const decisions = Array.isArray(r.decisions) ? r.decisions : [];
  const reopen = [...decisions].reverse().find((d) => d?.action === "reopen" && d?.by === "system");
  if (reopen && r.status === "open") out.push(reopen.why === "hosts" ? "reopened: seen on 3 more sites" : "reopened: a new primary record");
  if (r.status === "snoozed" && typeof r.snooze_until === "string") out.push(`snoozed until ${r.snooze_until.slice(0, 10)}`);
  if (r.kind === "legistar" && r.status === "approved") out.push("approved; fetched after the fan-out reads the registry");
  if (p.website) out.push(`website ${p.website}`);
  return out.length ? html`<p class="meta">${out.join(" · ")}</p>` : "";
}

function decideForm(r, p) {
  const s = r.status;
  const buttons = [];
  const fields = [];
  const approvable = ["open", "snoozed", "rejected"].includes(s);
  const applicable = s === "approved" && r.applied == null && r.kind !== "source_class";
  if (approvable || applicable) {
    if (r.kind !== "legistar" && r.kind !== "alias" && r.kind !== "source_class" && r.subject) {
      const def = PREFILL.includes(p.edge?.kind) ? p.edge.kind : "relationship";
      fields.push(html`<label>Link <select name="edge_kind">${EDGE_CHOICES.map((k) => html`<option value="${k}"${k === def ? html` selected` : ""}>${k}</option>`)}</select></label>`);
    }
    if (Array.isArray(p.ambiguous) && p.ambiguous.length) {
      fields.push(html`<label>Which one <select name="entity_key">${p.ambiguous.map((k) => html`<option value="${k}">${k}</option>`)}</select></label>`);
    }
    buttons.push(approvable ? html`<button type="submit" value="approve">Approve</button>` : html`<button type="submit" value="apply">Apply</button>`);
  }
  if (s === "open" || s === "snoozed") {
    fields.push(html`<label>Reason <select name="reason">${REASONS.map(([v, t]) => html`<option value="${v}"${v === "not_relevant" ? html` selected` : ""}>${t}</option>`)}</select></label>`);
    buttons.push(html`<button type="submit" value="reject">Reject</button>`);
  }
  if (s === "open") buttons.push(html`<button type="submit" value="snooze">Snooze 30 d</button>`);
  if (s === "rejected" || s === "snoozed") buttons.push(html`<button type="submit" value="reopen">Reopen</button>`);
  // The website field has a form of its own: Enter in a text field submits its form with that form's
  // first button, so it must never share a form with Approve or Apply.
  const site = r.probe_state === "none" && r.kind !== "legistar" && r.kind !== "source_class"
    ? html`<form class="rec" method="post" action="/p/api/recs/decide" data-id="${Number(r.id)}"><div class="dates"><label>Website <input type="text" name="website" maxlength="200" placeholder="https://example.com/" autocomplete="off"></label></div>
<div class="btns"><button type="submit" value="set_website">Add website</button></div><p class="status" aria-live="polite"></p></form>`
    : "";
  if (!buttons.length) return site;
  return html`<form class="rec" method="post" action="/p/api/recs/decide" data-id="${Number(r.id)}">${fields.length ? html`<div class="dates">${fields}</div>` : ""}
<div class="btns">${buttons}</div><p class="status" aria-live="polite"></p></form>${site}`;
}

function card(r, feeds) {
  const p = r.proposal && typeof r.proposal === "object" ? r.proposal : {};
  const strength = Number(r.strength) || 0;
  const pick = r.status === "open" ? html`<label class="badge"><input type="checkbox" name="ids" value="${Number(r.id)}" form="recs-sel"> select</label>` : "";
  return html`<article class="card rec" id="r${Number(r.id)}">
<div class="top"><span class="score">${strength}</span><span class="band">${zone(strength)}</span>${chips(r, p)}${pick}</div>
<h3>${r.name}</h3>
${relationLine(r, p)}${evidenceList(r.evidence)}${idsLine(p)}${feedsLine(feeds)}${notes(r, p)}
${decideForm(r, p)}
</article>`;
}

function controls(q, counts, gate) {
  const tabs = TABS.map(([s, label]) => {
    const n = s === "history" ? counts.history : counts[s] ?? 0;
    return html`<a href="${recsHref({ status: s, kind: gate && s === "open" ? null : q.kind })}"${q.status === s ? html` aria-current="true"` : ""}>${label} (${n})</a>`;
  });
  const kinds = [html`<a href="${recsHref({ status: q.status })}"${q.kind ? "" : html` aria-current="true"`}>Every kind</a>`,
    ...KINDS.map((k) => html`<a href="${recsHref({ status: q.status, kind: k })}"${q.kind === k ? html` aria-current="true"` : ""}>${KIND_WORDS[k]}</a>`)];
  if (gate && q.status === "open") return html`<nav class="presets" aria-label="Status">${tabs}</nav>`;
  return html`<nav class="presets" aria-label="Status">${tabs}</nav><nav class="presets" aria-label="Kind">${kinds}</nav>`;
}

// --- RECS_GATE: the Open tab with the strong names only -------------------------------------------------------
const EDGE_WORDS = { watch: "Watch", relationship: "Relationship", customer: "Customer", supplier: "Supplier", partner: "Partner", program: "Program", peer: "Peer",
  channel_partner: "Channel partner", rival: "Rival" };
const day = (at) => { const t = Date.parse(at ?? ""); return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" }) : ""; };
const company = (t) => (tickerHref(t) && coName(t) !== t ? `${coName(t)} (${t})` : t);
const listOf = (a) => (a.length > 1 ? `${a.slice(0, -1).join(", ")} and ${a.at(-1)}` : a.join(""));

function storyOf(kind, r) {
  const covered = kind === "coverage";
  const less = covered ? [] : (parse(r.reads_through, []) || []).filter((x) => x?.direction === "-").map((x) => x.ticker);
  const tagged = covered ? [] : String(r.affects ?? "").split(",");
  const [a, b] = [less, tagged].map((l) => [...new Set(l)].filter((t) => COVERED.tickers.includes(t)));
  return { ref: `${kind}:${r.id}`, covered, id: r.id, at: r.at, grade: r.score, typed: r.typed ?? null, event: r.event_type, ticker: r.grade_ticker || r.ticker || null,
    named: !(covered && r.named === ""), key: covered ? "" : dedupeKey(r.entity), touches: a.length > b.length ? a : b, text: [r.title, r.headline, r.why].join(" | "),
    title: decoded(r.headline || r.title), url: r.url, source: sourceLabel(r.source_key, { status: r.status ?? null, role: r.role ?? null }) };
}

// A coverage item as one story for each covered name it is graded for or the owner gave a number for; one without either when none is.
function coverageStories(rows) {
  const items = new Map();
  for (const r of rows) items.set(r.id, [...(items.get(r.id) || []), r]);
  return [...items.values()].flatMap((list) => {
    const typed = parse(list[0].typed, {}), graded = new Map(list.filter((r) => r.grade_ticker).map((r) => [r.grade_ticker, r]));
    const tickers = [...new Set([...graded.keys(), ...Object.keys(typed)])];
    return (tickers.length ? tickers : [list[0].ticker]).map((t) => storyOf("coverage",
      { ...(graded.get(t) || { ...list[0], score: null, event_type: null }), grade_ticker: t || null, typed: typed[t] ?? null }));
  });
}

// Every open row with what the gate decides on. Two rounds of reads, no write.
const OWN_FOR = 90 * 86_400_000;
async function readGate(env, u, now) {
  const db = env.DB, live = labelRemoveOn(env), q = GATE_SQL;
  const res = await db.batch([db.prepare(q.rows).bind(u), db.prepare(q.strong).bind(u), db.prepare(q.own).bind(u), db.prepare(q.entities), db.prepare(q.ids).bind(u),
    db.prepare(q.edges).bind(u), db.prepare(SQL.counts).bind(u)]);
  const [open, strong, own, entities, ids, edges, counts] = res.map((r) => r?.results || []);
  const rows = open.map((r) => ({ ...r, triggers: parse(r.triggers, []), proposal: parse(r.proposal, {}) || {}, evidence: parse(r.evidence, []), seen: parse(r.seen, []) }));
  const want = { coverage: new Set(), aux: new Set() }, keys = new Map(rows.map((r) => [dedupeKey(r.name), new Set()]));
  for (const ref of rows.flatMap((r) => r.seen)) { const [kind, id] = String(ref).split(":"); if (Object.hasOwn(want, kind) && /^\d+$/.test(id)) want[kind].add(Number(id)); }
  for (const g of strong) if (keys.has(dedupeKey(g.entity))) want.aux.add(g.item_id);
  const [cov, aux] = (await db.batch(["coverage", "aux"].map((k) => db.prepare(q[k](live)).bind(u, JSON.stringify([...want[k]]))))).map((r) => r?.results || []);
  const stories = new Map();
  for (const s of [...coverageStories(cov), ...aux.map((r) => storyOf("aux", r))]) { stories.set(s.ref, [...(stories.get(s.ref) || []), s]); keys.get(s.key)?.add(s.ref); }
  const spelled = new Map(entities.map((e) => [e.key, [e.name]]));
  for (const i of ids) if (["display_name", "alias", "legal_name", "term"].includes(i.kind)) spelled.get(i.entity_key)?.push(i.value);
  const linked = new Map();
  for (const e of edges) if (COVERED.tickers.includes(e.from_key)) linked.set(e.from_key, [...(linked.get(e.from_key) || []), ...(spelled.get(e.to_key) || []).map(dedupeKey)]);
  const facts = { covered: new Set(COVERED.tickers), sourceKeys: Object.keys({ ...COVERED.sources, ...COVERED.counterparty }), linked,
    agencies: new Set(entities.filter((e) => e.kind === "agency").map((e) => dedupeKey(e.name))),
    followed: followedKeys([...Object.values(AUX.sources).filter((s) => !s.coverage_subject).flatMap((s) => [s.name, s.entity]),
      ...entities.filter((e) => e.kind !== "media" && e.kind !== "feed").map((e) => e.name),
      ...ids.filter((i) => i.kind !== "term" && i.scope !== "title").map((i) => i.value),
      ...own.filter((a) => Object.hasOwn(AUX.sources, a.source_key) || now - Date.parse(a.last) < OWN_FOR).flatMap((a) => [...(["Other company", "Industry media"].includes(a.entity_name) ? [] : [a.entity_name, String(a.entity_key).replace(/_/g, " ")]), a.told])]) };
  const storiesOf = (row) => {
    const key = dedupeKey(row.name);
    return [...new Set([...row.seen, ...keys.get(key)])].flatMap((ref) => stories.get(ref) || []).map((s) => ({ ...s, own: s.key === key }));
  };
  return { rows, facts, storiesOf, counts, keys: new Set(entities.map((e) => e.key)) };
}

// The story the reason speaks of: the one shown, which opens the door too; for two strong stories, the covered one of them.
const toldOf = ({ best, open: { story, two } }) => (two ? story : best ?? story);

// Why a name is on the page. A purchase is claimed only as far as the stored relation or a filing says so.
function whyLine(entry) {
  const { row, open: { door, claim, two, by } } = entry, story = toldOf(entry), subject = company(row.subject);
  const namedIn = (what) => `Named in ${/^[aeiou]/i.test(company(story.ticker)) ? "an" : "a"} ${company(story.ticker)} ${what}`;
  if (door === "owned") {
    return { filing: `${subject} bought it or is buying it, by an SEC filing`, bought: `${subject} bought it or is buying it`, part: `Part of ${subject}`,
      buyer: `It bought ${subject} or is buying it` }[claim] ?? namedIn("deal story");
  }
  if (door === "covered") return namedIn(two ? `story, one of ${new Set(by.map((s) => s.ref)).size} strong stories over more than a week` : "story");
  if (door === "yours") return `In a story you graded ${story.typed}`;
  if (door === "big") return `Big news of its own: ${eventWord(story.event).toLowerCase() || "a story"}, amount stated`;
  return `Its own ${{ financing: "funding", ipo: "listing", program_award: "program win" }[story.event] || "contract"}, in the same field as ${listOf(story.touches)}`;
}

// The other story a card shows: the covered one its reason names, when the best one is another.
const alsoOf = (entry) => (entry.open?.two && entry.best && entry.open.story.ref !== entry.best.ref ? entry.open.story : null);

// Where a row with no story comes from.
const REGISTERS = [[/^nm:txdmv/, "the Texas vehicle register"], [/^nm:fmcsa/, "the U.S. truck safety register"]];
const originOf = (row) => (row.triggers.some((t) => t?.trigger === "register_nominee")
  ? `From ${REGISTERS.find(([re]) => row.triggers.some((t) => re.test(t?.ref ?? "")))?.[1] ?? "a government register"}; no story yet` : "No story is stored for it");

function storyLines(entry, s = entry.best) {
  const e = s ? null : entry.row.evidence.find((x) => x?.title || x?.url);
  if (!s && !e) return html`<p class="meta">${originOf(entry.row)}</p>`;
  const href = safeHref(s ? s.url : e.url), title = (s ? s.title : decoded(e.title || "")) || hostOf(s ? s.url : e.url) || "Evidence";
  const grade = !s ? "" : s.typed !== null ? `You graded it ${s.typed}` : s.grade != null ? `Graded ${s.grade}` : "Not graded";
  return html`<p class="why">${href ? html`<a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a>` : title}</p>
<p class="meta">${[grade, s ? s.source : hostOf(e.url), day(s ? s.at : e.at)].filter(Boolean).join(" · ")}</p>`;
}

// keys: the registry's entries. A link can only start at one, so the choice is offered only then (Save records the name either way).
function buttons({ id, kind, subject, proposal: p }, keys) {
  const def = PREFILL.includes(p.edge?.kind) ? p.edge.kind : "relationship";
  const link = !["legistar", "alias", "source_class"].includes(kind) && keys.has(subject)
    ? html`<label>Link to ${subject}<select name="edge_kind">${EDGE_CHOICES.map((k) => html`<option value="${k}"${k === def ? html` selected` : ""}>${EDGE_WORDS[k]}</option>`)}</select></label>` : "";
  const which = Array.isArray(p.ambiguous) && p.ambiguous.length
    ? html`<label>Which one<select name="entity_key">${p.ambiguous.map((k) => html`<option value="${k}">${k}</option>`)}</select></label>` : "";
  return html`<form class="rec" method="post" action="/p/api/recs/decide" data-id="${Number(id)}"><div class="btns"><button type="submit" value="approve">Save</button><button type="submit" value="reject">Not for me</button><button type="submit" value="snooze">Later (30 days)</button>
<details><summary>Change</summary><div class="dates">${link}${which}<label>Why not for me<select name="reason">${REASONS.map(([v, t]) => html`<option value="${v}"${v === "not_relevant" ? html` selected` : ""}>${t}</option>`)}</select></label></div></details></div><p class="status" aria-live="polite"></p></form>`;
}

// One card: its first name, then any other name of the same deal with its own buttons (its reason and story when they differ).
const gateCard = (card, keys) => html`<article class="card">${card.map((e, i) => {
  const { row } = e, why = e.open ? whyLine(e) : "", first = i ? card[0] : null;
  const subject = row.subject ? company(row.subject) : "";
  return html`<div class="rec-n" id="r${Number(row.id)}"><h3>${row.name}${e.fresh ? html` <span class="badge">New</span>` : ""}</h3>
${row.about ? html`<p class="meta">${row.about}</p>` : ""}${why && !(first && whyLine(first) === why) ? html`<p class="rec-w">${why}</p>` : ""}${
    !e.open && subject ? html`<p class="meta">${row.kind === "edge" ? "Link with" : "Seen with"} ${subject}</p>`
      : row.kind === "edge" ? html`<p class="meta">Already in Zenith; which name it is linked with is not recorded</p>` : ""}${
    first?.best && first.best.ref === e.best?.ref ? "" : html`${storyLines(e)}${alsoOf(e) ? storyLines(e, alsoOf(e)) : ""}`}${buttons(row, keys)}</div>`;
})}</article>`;

// Layout only; the colours are the look's. An open group keeps its title at the top of the screen, so a long one is closed from
// anywhere in it.
const GATE_STYLE = `.rec-n+.rec-n{margin-top:14px;padding-top:14px;border-top:1px solid var(--line)}.rec-n h3{margin:0}.rec-n h3 .badge{margin-left:6px;vertical-align:2px}.rec-n .rec-w{margin:5px 0 0;font-weight:600}
.rec-n .why{margin:8px 0 0}.rec-n form{margin-top:10px}.rec-n .btns{align-items:center}.rec-n .btns details[open]{flex:1 0 100%}.rec-n .dates{padding:2px 0 6px}.rec-n .dates label{display:grid;gap:4px}.said .btns{display:none}
.rec-n summary,.rec-off summary{display:flex;align-items:center;min-height:44px;cursor:pointer;font-weight:600}.rec-n summary{padding:0 6px;font-weight:560}.rec-off{margin-top:18px}
.rec-off>details>details[open]>summary{position:sticky;top:var(--safe,0px);z-index:4;background:var(--bg,var(--bg0))}`;
// The newer look marks a line that opens by itself and sets text in from the edge of the cards; the older one does neither.
// (An open group's title is set in by padding, so nothing shows beside it while it stands on the cards.)
const GATE_OLDER = `:is(.rec-n,.rec-off) summary::after{content:"\\25BE";margin-left:7px}`;
const GATE_LOOK = `.rec-off>details>:is(summary,.meta),.rec-off>details>details:not([open])>summary{margin-left:14px;margin-right:14px}.rec-off>details>details[open]>summary{padding:0 14px}@media (min-width:1120px){.rec-off>details>:is(summary,.meta),.rec-off>details>details:not([open])>summary{margin-left:22px;margin-right:22px}.rec-off>details>details[open]>summary{padding:0 22px}}`;

async function gateView(vctx, u) {
  const now = vctx.now ?? Date.now();
  let read;
  try {
    read = await readGate(vctx.env, u, now);
  } catch (e) {
    if (isMissingTable(e)) return { status: 404, title: "Recommendations", active: "recs", body: html`<p class="empty">Recommendations are not available yet.</p>` };
    throw e;
  }
  const { cards, groups } = gateList(read.rows, read.facts, read.storiesOf, now);
  const away = [...groups.values()].reduce((n, l) => n + l.length, 0);
  const body = html`<style nonce="${vctx.nonce}">${raw(GATE_STYLE)}${vctx.look ? raw(GATE_LOOK) : raw(GATE_OLDER)}</style>${controls({ status: "open", kind: null }, countsOf(read.counts, null, true), true)}
<p class="meta">${cards.length === 1 ? "1 name is" : `${cards.length} names are`} strong enough to show. Save records the name; it starts no news source yet.</p>
<noscript><p class="empty">Decisions need JavaScript.</p></noscript>
${cards.length ? cards.map((c) => gateCard(c, read.keys)) : html`<p class="empty">No name is strong enough right now.</p>`}
${away ? html`<div class="rec-off"><details><summary>Not shown yet (${away})</summary>
<p class="meta">Nothing here is deleted. A new story, a purchase by one of your companies or a grade from you moves a name up by itself.</p>
${GROUPS.map(([g, name]) => (groups.get(g).length ? html`<details><summary>${name} (${groups.get(g).length})</summary>${groups.get(g).map((e) => gateCard([e], read.keys))}</details>` : ""))}</details></div>` : ""}
<script nonce="${vctx.nonce}">${raw(GATE_SCRIPT)}</script>`;
  return { title: "Recommendations", active: "recs", body };
}

// The counts by status follow the kind filter, so each tab and the footer count the rows their list holds (with the gate on,
// the Open tab always holds every kind).
function countsOf(rows, kind, gate) {
  const counts = { history: 0 };
  for (const c of rows) {
    const other = kind && c.kind !== kind;
    if (!other || (gate && c.status === "open")) counts[c.status] = (counts[c.status] ?? 0) + (Number(c.n) || 0);
    if (!other) counts.history += Number(c.h) || 0;
  }
  return counts;
}

export async function recsView(vctx) {
  if (vctx?.auth?.ok !== true) return { title: "Not signed in", active: "recs", body: html`<p>Not signed in.</p>`, status: 403 };
  if (vctx.recsOn !== true) return { status: 404, title: "Recommendations", body: html`<p class="empty">${OFF}</p>` };
  const q = parseQuery(vctx.url);
  if (!q) return { status: 400, title: "Recommendations", active: "recs", body: html`<p class="empty">${BAD_FILTER}</p><p><a href="${PATH}">All open recommendations</a></p>` };
  const u = universeOf(vctx.who);
  const gate = gateOn(vctx.env);
  if (gate && q.status === "open") return gateView(vctx, u);
  const db = vctx.env.DB;
  let rows, countRows;
  try {
    const sql = q.status === "history" ? SQL.history : SQL.rows;
    rows = (await db.prepare(sql).bind(u, q.status === "history" ? 1 : q.status, q.kind, PAGE + 1, q.more).all())?.results || [];
    countRows = (await db.prepare(SQL.counts).bind(u).all())?.results || [];
  } catch (e) {
    if (isMissingTable(e)) return { status: 404, title: "Recommendations", active: "recs", body: html`<p class="empty">Recommendations are not available yet.</p>` };
    throw e;
  }
  const counts = countsOf(countRows, q.kind, gate);
  const more = rows.length > PAGE;
  const page = rows.slice(0, PAGE).map((r) => ({ ...r, triggers: parse(r.triggers, []), proposal: parse(r.proposal, {}) || {}, evidence: parse(r.evidence, []),
    decisions: parse(r.decisions, []), applied: r.applied == null ? null : parse(r.applied, null) }));
  let feeds = [];
  if (page.length) {
    try {
      feeds = (await db.prepare(SQL.feeds).bind(JSON.stringify([...new Set(page.map((r) => r.target_key))]), `owner:${u}`).all())?.results || [];
    } catch (e) {
      if (!isMissingTable(e)) throw e;
    }
  }
  const total = q.status === "history" ? counts.history : counts[q.status] ?? 0;
  const from = page.length ? q.more + 1 : 0;
  const foot = [];
  if (page.length) foot.push(`${from}-${q.more + page.length} of ${total}`);
  const links = [];
  if (more) links.push(html`<a href="${recsHref({ ...q, more: q.more + PAGE })}">More</a>`);
  if (q.more > 0) links.push(html`<a href="${recsHref({ status: q.status, kind: q.kind })}">First page</a>`);
  const selectable = page.some((r) => r.status === "open");
  const body = html`${controls(q, counts, gate)}
<p class="meta">Strength orders the list (act now 80+, worth a look 50-79, background under 50); it hides nothing. Approve adds registry rows; nothing is removed.</p>
<noscript><p class="empty">Decisions need JavaScript.</p></noscript>
${page.length ? page.map((r) => card(r, feeds.filter((f) => f.target_key === r.target_key))) : html`<p class="empty">No recommendations here.</p>`}
${selectable ? html`<form class="rec" id="recs-sel" method="post" action="/p/api/recs/decide"><div class="btns"><button type="submit" value="approve">Approve selected (up to 20)</button></div><p class="status" aria-live="polite"></p></form>` : ""}
<p class="meta">${foot.join(" · ")}${links.map((l) => html` · ${l}`)}</p>
<script nonce="${vctx.nonce}">${raw(SCRIPT)}</script>`;
  return { title: "Recommendations", active: "recs", body };
}
