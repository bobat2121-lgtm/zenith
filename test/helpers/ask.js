// A made-up Zenith for the Ask tests: zenith-db with every migration, a news-monitor-db stand-in, rows in both, and a web of
// made-up pages. Synthetic values only (TST is put on the covered list through deps).
import { mock } from "node:test";
import { zenithDb, newsDb, hookJsonImports, TOKENS } from "./worker-env.js";

hookJsonImports();
export const NOW = Date.parse("2026-03-18T16:00:00.000Z");
export const HOUR = 3_600_000, DAY = 24 * HOUR;
export const ago = (ms) => new Date(NOW - ms).toISOString();
export const WHO = { actor: "app", via: "access", request_id: null };
export const TICKERS = ["TST", "TSU"];

export function world(extra = {}) {
  const env = { DB: zenithDb(), NEWS: newsDb(), ASK: "on", ASK_EXAMPLES: "on", ASK_TEXT: "on", ...extra };
  env.NEWS.exec("CREATE INDEX idx_items_url ON items(url)");
  const run = (db, sql, ...a) => Number(db.db.prepare(sql).run(...a).lastInsertRowid);
  // A row news-monitor collected. Returns its rowid.
  const news = (url, title = "Synthetic collected story here", { seen = ago(5 * HOUR), key = "syn_src" } = {}) =>
    run(env.NEWS, "INSERT INTO items (source_key, url, title, first_seen, notified) VALUES (?, ?, ?, ?, 1)", key, url, title, seen);
  // The same row as Coverage or Auxiliary stored it.
  const cov = (url, title = "Synthetic collected story here", o = {}) => {
    const r = { nm: o.nm ?? news(url, title, o), state: "pending", reason: null, story_of: null, ticker: "TST", role: null, key: "syn_src", seen: ago(5 * HOUR), ...o };
    return run(env.DB, `INSERT INTO items (nm_rowid, source_key, ticker, role, url, title, nm_first_seen, ingested_at, state, skip_reason, story_of)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, r.nm, r.key, r.ticker, r.role, url, title, r.seen, r.seen, r.state, r.reason, r.story_of);
  };
  const aux = (url, title = "Synthetic collected story here", o = {}) => {
    const r = { nm: o.nm ?? news(url, title, o), state: "pending", reason: null, story_of: null, key: "syn_src_aux", seen: ago(5 * HOUR), ...o };
    return run(env.DB, `INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, skip_reason, story_of)
      VALUES (?, ?, 'synent', 'Synent (private)', 'private', ?, ?, ?, ?, ?, ?, ?)`, r.nm, r.key, url, title, r.seen, r.seen, r.state, r.reason, r.story_of);
  };
  const band = (score) => (score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject");
  const grade = (pipeline, id, score, { dup_of = null, as, covered = null, opened = 0 } = {}) => {
    const g = pipeline === "aux"
      ? run(env.DB, `INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, dup_of, graded_at, covered_ticker)
          VALUES (?, ?, 'Synent', ?, ?, 'Synthetic why', '[]', '[]', ?, ?, ?)`, id, `syn-${Math.random()}`, score, as ?? band(score), dup_of, ago(HOUR), covered)
      : run(env.DB, `INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, dup_of, graded_at, read_source)
          VALUES (?1, (SELECT ticker FROM items WHERE id = ?1), ?2, 'r-syn', 'syn', ?3, ?4, 'Synthetic why', '[]', ?5, ?6, ?7)`, id, `syn-${Math.random()}`, score, as ?? band(score), dup_of == null ? null : String(dup_of), ago(HOUR), opened);
    env.DB.db.prepare(`UPDATE ${pipeline === "aux" ? "aux_items" : "items"} SET state = 'graded', grade_id = ? WHERE id = ?`).run(g, id);
    return g;
  };
  const cursors = (c, a = c) => { for (const [k, v] of [["nm_cursor", c], ["aux_nm_cursor", a]]) env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(k, String(v)); };
  const rows = (sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
  return { env, news, cov, aux, grade, cursors, rows };
}

export const page = ({ title = "", canonical = "", published = "", body = "", og = "" } = {}) => `<!doctype html><html><head><title>${title}</title>${
  og ? `<meta content="${og}" property="og:title">` : ""}${canonical ? `<link href="${canonical}" rel="canonical">` : ""}${
  published ? `<meta property="article:published_time" content="${published}">` : ""}</head><body><h1>${og || title}</h1>${body}</body></html>`;

// A made-up web: { "https://host/path": html | status | { to } }. Any other address has no answer.
export function web(map = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const v = map[url];
    if (v === undefined) throw new Error("no such host");
    if (typeof v === "number") return new Response("subscribers only", { status: v, headers: { "content-type": "text/html" } });
    if (v.to) return new Response(null, { status: 302, headers: { location: v.to } });
    return new Response(v, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  };
  return { calls, fetchImpl };
}

// A chosen file, as a form gives it.
export const file = (bytes, name = "synthetic.pdf") => new File([bytes], name, { type: "application/pdf" });
const noWait = async () => {}; // the 3 seconds between two requests to the transcript site
// Sends one change of a request: { status, ...answer }.
export async function change(env, id, what, body = {}, { net = web(), now = NOW, tickers = TICKERS, who = WHO, sleep = noWait } = {}) {
  const { askChange } = await import("../../worker/src/ask-change.js");
  const res = await askChange(env, { request_id: id, do: what, ...body }, who, { tickers, fetchImpl: net.fetchImpl, now: () => now, sleep });
  return { status: res.status, ...(await res.json()) };
}
// One run of the tab's tick.
export async function tick(env, { net = web(), now = NOW, tickers = TICKERS, sleep = noWait } = {}) {
  const { askTick } = await import("../../worker/src/ask-send.js");
  return askTick(env, { tickers, fetchImpl: net.fetchImpl, now: () => now, sleep });
}
// Sends one form body through askForm: { status, ...answer }.
export async function send(env, body, { net = web(), now = NOW, tickers = TICKERS, who = WHO, sleep = noWait } = {}) {
  const { askForm } = await import("../../worker/src/ask-send.js");
  const res = await askForm(env, body, who, { tickers, fetchImpl: net.fetchImpl, now: () => now, sleep });
  return { status: res.status, ...(await res.json()) };
}
// Files the grades that are due (ask-file.js), through the Worker's own label routes. deps: a stand-in for one of the two.
export async function fileTick(env, { now = NOW, ...deps } = {}) {
  const { default: worker } = await import("../../worker/src/index.js");
  const { fileGrades } = await import("../../worker/src/ask-file.js");
  const post = (path) => (body) => worker.fetch(new Request(`https://zenith.test${path}`, { method: "POST", headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }), { ...env, ...TOKENS });
  mock.timers.enable({ apis: ["Date"], now });
  try { return await fileGrades(env, { feedback: post("/v1/feedback"), auxFeedback: post("/v1/aux/feedback"), now: () => now, ...deps }); } finally { mock.timers.reset(); }
}
// A label route's answer: { text, ...answer }.
export async function route(env, path, { now = NOW, role = "GRADER" } = {}) {
  const { default: worker } = await import("../../worker/src/index.js"), waits = [];
  mock.timers.enable({ apis: ["Date"], now });
  try {
    const res = await worker.fetch(new Request(`https://zenith.test${path}`, { headers: { authorization: `Bearer ${TOKENS[`${role}_TOKEN`]}` } }), { ...env, ...TOKENS }, { waitUntil: (p) => waits.push(p) });
    const text = await res.text();
    await Promise.all(waits);
    return { status: res.status, text, ...JSON.parse(text) };
  } finally { mock.timers.reset(); }
}
