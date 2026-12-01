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
// Imports ./lib.js and ./portal-html.js only (S18).
import { universeOf } from "./lib.js";
import { html, raw, safeHref, tickerHref } from "./portal-html.js";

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

// Decisions without a page reload: a JSON POST per tap, same origin. Without JavaScript the panel
// reads as a list (a noscript line says so).
const SCRIPT = `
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
      if (status) status.textContent = x.status >= 200 && x.status < 300 ? "Saved: " + body.action.replace("_", " ") : "Not saved: " + (j.error || ("HTTP " + x.status));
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
    if (!btn || !btn.value) return;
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

function controls(q, counts) {
  const tabs = TABS.map(([s, label]) => {
    const n = s === "history" ? counts.history : counts[s] ?? 0;
    return html`<a href="${recsHref({ status: s, kind: q.kind })}"${q.status === s ? html` aria-current="true"` : ""}>${label} (${n})</a>`;
  });
  const kinds = [html`<a href="${recsHref({ status: q.status })}"${q.kind ? "" : html` aria-current="true"`}>Every kind</a>`,
    ...KINDS.map((k) => html`<a href="${recsHref({ status: q.status, kind: k })}"${q.kind === k ? html` aria-current="true"` : ""}>${KIND_WORDS[k]}</a>`)];
  return html`<nav class="presets" aria-label="Status">${tabs}</nav><nav class="presets" aria-label="Kind">${kinds}</nav>`;
}

export async function recsView(vctx) {
  if (vctx?.auth?.ok !== true) return { title: "Not signed in", active: "recs", body: html`<p>Not signed in.</p>`, status: 403 };
  if (vctx.recsOn !== true) return { status: 404, title: "Recommendations", body: html`<p class="empty">${OFF}</p>` };
  const q = parseQuery(vctx.url);
  if (!q) return { status: 400, title: "Recommendations", active: "recs", body: html`<p class="empty">${BAD_FILTER}</p><p><a href="${PATH}">All open recommendations</a></p>` };
  const u = universeOf(vctx.who);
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
  // The counts follow the kind filter, so each tab and the footer count the rows their list holds.
  const counts = { history: 0 };
  for (const c of countRows) {
    if (q.kind && c.kind !== q.kind) continue;
    counts[c.status] = (counts[c.status] ?? 0) + (Number(c.n) || 0);
    counts.history += Number(c.h) || 0;
  }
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
  const body = html`${controls(q, counts)}
<p class="meta">Strength orders the list (act now 80+, worth a look 50-79, background under 50); it hides nothing. Approve adds registry rows; nothing is removed.</p>
<noscript><p class="empty">Decisions need JavaScript.</p></noscript>
${page.length ? page.map((r) => card(r, feeds.filter((f) => f.target_key === r.target_key))) : html`<p class="empty">No recommendations here.</p>`}
${selectable ? html`<form class="rec" id="recs-sel" method="post" action="/p/api/recs/decide"><div class="btns"><button type="submit" value="approve">Approve selected (up to 20)</button></div><p class="status" aria-live="polite"></p></form>` : ""}
<p class="meta">${foot.join(" · ")}${links.map((l) => html` · ${l}`)}</p>
<script nonce="${vctx.nonce}">${raw(SCRIPT)}</script>`;
  return { title: "Recommendations", active: "recs", body };
}
