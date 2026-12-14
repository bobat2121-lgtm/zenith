// Automatic checks (evaluation redesign step 4, migration 0057). Every new rubric version gets an old-versus-new
// check on the same cards; nothing here blocks a deploy or changes a live grade: a check reports, and only a red
// result writes an alert (compare_alerts; step 6 shows it on the Tests page and the Today banner).
//   discover : the cron step sees each newly deployed version (the bundle's RUBRIC_VERSION, its sealed copy stored by
//              packs.js) and each newly uploaded branch copy (POST /v1/admin/packs) once (compare_seen). The base is
//              the version live on the previous cron pass (compare_live, which follows rollbacks too; for a branch
//              copy: the live version when it was seen). The scope comes
//              from which stored parts changed (rule_manifests): core or peers -> every golden item (a stratified
//              sample above COMPARE_SAMPLE); sheets and MATCH -> the items touching those tickers; guards, sheet
//              sentinels and targets always. A live version that lands while the previous version's check has not
//              graded a card is tested together with it (one check over both), and split only on red.
//   arms     : two tests (replay.js armTest) on the same copied items, base and new, the arm that goes first picked at
//              random (claims take the oldest armed test first; a run is bound to one version, step 3); 1 card in 5
//              is graded twice in each arm (per-item noise). The timing rule: an arm is served after live news only
//              once the same-against-itself run found tail grades within the noise (replay.js tailAllowed).
//   confirm  : when either version triggers on a card (a miss, a For You or pin crossing, mixed fingerprints, or no
//              grade on one side where the other has one) and a version has fewer than 2 grades of it, a confirm arm
//              re-grades it under that version (copied from its arm). A red result therefore always has two grades on
//              both versions behind it, or (R1) two tries under the new version that gave none.
//   verdict  : judgeCheck(): R1-R6 against the paired base and the For You rule, each with the card's own noise
//              (item_noise: the larger of 7 points and twice its mean repeat difference). clean | look | red.
//   noise    : POST /v1/admin/compare {action: "noise"} arms one same-version-against-itself check over every active
//              item. Its result sets the per-item noise, measures live-news-first against idle grades (tail.ok) and
//              validates the red rules: clean on itself and a bootstrapped false-red rate under FALSE_RED_MAX.
//   sentinel : COMPARE_SENTINEL=on: about 15 fixed items graded once a UTC day on the live version; an alert only on a
//              step beyond the noise on the same version, naming the old and new model ids.
//   watches  : COMPARE_WATCH=on: the 72-hour watch after every live version change that touches core or peers
//              (whatever COMPARE_CHECKS says or the check's outcome; linked to its check when one is made) and the 48-hour
//              watch after a grader-input switch (POST /v1/admin/compare {action: "watch"}): each company's daily For
//              You entries and pins against its own previous 14 days; an alert when one falls more than 2 standard
//              deviations below its mean, and by at least 3 cards, on 2 days running.
// Switches (Worker secrets): COMPARE_CHECKS off (default; no statement) | dry (plan each check, arm nothing; advance
// checks already armed) | on. COMPARE_SENTINEL and COMPARE_WATCH: on | off (default). COMPARE_TAIL: replay.js.
// Admin: GET /v1/compare (checks, noise, watches, alerts: codes and counts only), POST /v1/admin/compare.
// Public repo: no golden expectation, grade, name or id is written here; summaries hold codes and counts.
import { RUBRIC_VERSION } from "./rubric.generated.js";
import { json, nowIso, chunk, audit } from "./lib.js";
import { universeFor } from "./ledger.js";
import { packsOn, loadPackSafe, ensureBundlePack } from "./packs.js";
import { armTest, abortTest, scopeIds, manyMode, expectOf, tailAllowed, stratifiedSample, GUARD_CEILING, NOISE_POINTS, REGRESSIONS_MAX,
  ANCHOR_MISSES_MIN, ANCHOR_SLACK, ANCHOR_MAX_GAP, REPORT_MISSES } from "./replay.js";

export const FOR_YOU_LINE = 60; // portal-feed.js FOR_YOU_MIN
export const PIN_LINE = 90;
export const PAIR_GAP_HOURS = 12;
export const COMPARE_SAMPLE = 120; // a full check samples the items beyond the always-tested ones above this
export const NOISE_MULT = 2;
export const FALSE_RED_MAX = 0.05;
export const BOOT_ITERATIONS = 200;
export const TAIL_MIN_PAIRS = 5;
export const SENTINEL_ITEMS = 15;
export const SENTINEL_MIN_ITEMS = 10;
export const SENTINEL_STEP_CARDS = 3;
export const WATCH_SD = 2;
export const WATCH_MIN_DROP = 3;
export const WATCH_BASE_DAYS = 14;
export const ARMING_STALE_MS = 20 * 60_000; // longer than any one Worker invocation that makes arms
const DAY = 86_400_000;
const VERSION_RE = /^r-[0-9a-f]{12}$/;

const parse = (s, dflt) => { try { return s == null ? dflt : JSON.parse(s); } catch { return dflt; } };
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const missingTable = (e) => /no such table|no such column/i.test(String(e?.message || e));

export function compareMode(env) {
  const v = String(env?.COMPARE_CHECKS ?? "").trim().toLowerCase();
  return v === "on" || v === "dry" ? v : "off";
}
export const sentinelOn = (env) => String(env?.COMPARE_SENTINEL ?? "").trim().toLowerCase() === "on";
export const watchOn = (env) => String(env?.COMPARE_WATCH ?? "").trim().toLowerCase() === "on";
export const isSentinelTick = (t) => { const d = new Date(t); return Number.isFinite(d.getTime()) && d.getUTCHours() === 6 && d.getUTCMinutes() < 5; };
export const isWatchTick = (t) => { const d = new Date(t); return Number.isFinite(d.getTime()) && d.getUTCHours() === 5 && d.getUTCMinutes() >= 30 && d.getUTCMinutes() < 35; };

const warned = new Set();
function warnOnce(stage, e) {
  try { if (!warned.has(stage)) { warned.add(stage); console.warn(`compare: ${stage} unavailable`, String(e?.message ?? e).slice(0, 200)); } } catch { /* never throws */ }
}

// Whether migration 0057 is applied.
async function hasCompare(db) {
  try { return Boolean(await db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'compare_checks'").first()); }
  catch { return false; }
}

// --- Scope from the stored parts ------------------------------------------------------------------------------------
async function manifestOf(db, universe, version) {
  const rows = (await db.prepare("SELECT scope, sha FROM rule_manifests WHERE universe_id = ?1 AND version = ?2").bind(universe, version).all()).results || [];
  return new Map(rows.filter((r) => r.scope === "core" || r.scope === "peers" || r.scope === "match" || /^sheet:[A-Z]{1,10}$/.test(r.scope)).map((r) => [r.scope, r.sha]));
}
async function textOf(db, sha) {
  if (!sha) return null;
  return (await db.prepare("SELECT body FROM ledger_texts WHERE sha = ?").bind(sha).first())?.body ?? null;
}

// The parts that differ between two stored versions and the tickers they reach. MATCH is compared per ticker.
// { parts: [...], tickers: [...], shared: bool, scope: "full" | "sheets" | "guards" }.
export function scopeOfParts(a, b, matchA = null, matchB = null) {
  const parts = [...new Set([...a.keys(), ...b.keys()])].filter((s) => a.get(s) !== b.get(s)).sort();
  const tickers = new Set(parts.filter((s) => s.startsWith("sheet:")).map((s) => s.slice(6)));
  if (parts.includes("match")) {
    const ma = parse(matchA, {}) || {}, mb = parse(matchB, {}) || {};
    for (const t of new Set([...Object.keys(ma), ...Object.keys(mb)])) if (JSON.stringify(ma[t] ?? null) !== JSON.stringify(mb[t] ?? null)) tickers.add(t);
  }
  const shared = parts.includes("core") || parts.includes("peers");
  const list = [...tickers].sort();
  return { parts, tickers: list, shared, scope: shared ? "full" : list.length ? "sheets" : "guards" };
}

// The scope of a check over consecutive versions (base, v1, ..., vn): the union of each step's.
async function scopeOfChain(db, universe, chain) {
  const out = { parts: new Set(), tickers: new Set(), shared: false };
  for (let i = 1; i < chain.length; i++) {
    const a = await manifestOf(db, universe, chain[i - 1]), b = await manifestOf(db, universe, chain[i]);
    const ma = a.get("match") !== b.get("match") ? await textOf(db, a.get("match")) : null;
    const mb = a.get("match") !== b.get("match") ? await textOf(db, b.get("match")) : null;
    const s = scopeOfParts(a, b, ma, mb);
    s.parts.forEach((p) => out.parts.add(p));
    s.tickers.forEach((t) => out.tickers.add(t));
    out.shared ||= s.shared;
  }
  const tickers = [...out.tickers].sort();
  return { parts: [...out.parts].sort(), tickers, shared: out.shared, scope: out.shared ? "full" : tickers.length ? "sheets" : "guards" };
}

// --- Checks -----------------------------------------------------------------------------------------------------
const pickFirst = () => (crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? "new" : "base");

// Creates one check and arms its two tests (or, dry, only plans it). Returns the check row's id and status.
async function createCheck(env, { purpose = "check", source, base, version, versions = null, label = null, targets = [], dry = false, splitOf = null,
  ids: fixedIds = null, now = Date.now(), first = null } = {}) {
  const db = env.DB, universe = universeFor();
  const id = `ck-${crypto.randomUUID()}`;
  const chain = [base, ...(versions || [version])];
  const sc = purpose === "check" ? await scopeOfChain(db, universe, chain) : { parts: [], tickers: [], shared: false, scope: purpose === "noise" ? "full" : "items" };
  const ids = fixedIds || await scopeIds(db, { scope: sc.scope, tickers: sc.tickers, targets, sample: purpose === "check" ? COMPARE_SAMPLE : null, seed: id });
  const at = nowIso(now);
  const scopeJson = { parts: sc.parts, tickers: sc.tickers, shared: sc.shared, n_items: ids.length, ...(purpose === "sentinel" ? { codes: await codesOf(db, ids) } : {}) };
  const order = purpose === "sentinel" ? null : first || pickFirst();
  // "arming" until both arms exist: advance() never steps a check whose arm ids are not written yet.
  const status = dry ? "dry" : ids.length ? "arming" : "done";
  await db.prepare(`INSERT INTO compare_checks (id, universe_id, purpose, source, base_version, new_version, versions, label, scope, scope_json, targets, status,
      first_arm, split_of, verdict, summary, created_at, finished_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, NULL, ?15, ?16, ?17)`)
    .bind(id, universe, purpose, source, base, version, JSON.stringify(versions || [version]), label, sc.scope, JSON.stringify(scopeJson), JSON.stringify(targets),
      status, order, splitOf, ids.length ? null : JSON.stringify({ note: "no active golden items in this scope" }), at, ids.length || dry ? null : at).run();
  if (dry || !ids.length) return { id, status, scope: sc.scope, n_items: ids.length };
  const armOne = (v, pairId, ms) => armTest(env, { version: v, ids, purpose, pairId, compareId: id, twice: purpose !== "sentinel", scope: sc.scope === "items" ? "full" : sc.scope,
    scopeTickers: sc.tickers, at: nowIso(ms), now });
  let baseId = null, newId = null;
  // An arm that errors or throws fails the check, and failCheck aborts every arm already made (compare_arms).
  try {
    if (purpose === "sentinel") {
      const r = await armOne(version, null, now);
      if (r.error) return failCheck(db, id, r.error, now);
      newId = r.replay_id;
    } else {
      const [v1, v2] = order === "base" ? [base, version] : [version, base];
      const a = await armOne(v1, null, now);
      if (a.error) return failCheck(db, id, a.error, now);
      const b = await armOne(v2, a.replay_id, now + 1);
      if (b.error) return failCheck(db, id, b.error, now);
      [baseId, newId] = order === "base" ? [a.replay_id, b.replay_id] : [b.replay_id, a.replay_id];
    }
  } catch (e) {
    return failCheck(db, id, `arming failed: ${String(e?.message ?? e)}`, now);
  }
  const u = await db.prepare("UPDATE compare_checks SET status = 'armed', base_replay_id = ?2, new_replay_id = ?3 WHERE id = ?1 AND status = 'arming'").bind(id, baseId, newId).run();
  if (!((u?.meta?.changes || 0) > 0)) {
    // Closed meanwhile (an admin abort, or the stale-arming sweep): its arms go too.
    await abortArmsOf(db, id, now);
    return { id, status: "aborted", error: "the check was closed while its arms were made" };
  }
  return { id, status: "armed", scope: sc.scope, n_items: ids.length, base_replay_id: baseId, new_replay_id: newId };
}
// Fails an open check and aborts every test armed for it (its arms and confirm arms, found through compare_arms, so
// an arm whose id was never written to the check is aborted too).
async function failCheck(db, id, error, now) {
  await db.prepare("UPDATE compare_checks SET status = 'aborted', finished_at = ?2, summary = ?3 WHERE id = ?1 AND status IN ('dry', 'arming', 'armed', 'confirming')")
    .bind(id, nowIso(now), JSON.stringify({ error: String(error).slice(0, 200) })).run();
  await abortArmsOf(db, id, now);
  return { id, status: "aborted", error };
}
async function abortArmsOf(db, id, now) {
  const arms = (await db.prepare("SELECT replay_id FROM compare_arms WHERE compare_id = ?").bind(id).all()).results || [];
  for (const a of arms) await abortTest(db, a.replay_id, "compare_check_aborted", now);
}
async function codesOf(db, ids) {
  const out = [];
  for (const c of chunk(ids)) out.push(...((await db.prepare(`SELECT code FROM golden_items WHERE id IN (${c.map(() => "?").join(",")})`).bind(...c).all()).results || []).map((r) => r.code));
  return out.sort();
}

// Whether a check has graded nothing yet (dry, or both arms untouched): a newer version may fold into it.
async function ungraded(db, check) {
  if (check.status === "dry") return true;
  if (check.status !== "armed") return false;
  const ids = [check.base_replay_id, check.new_replay_id].filter(Boolean);
  const n = (await db.prepare(`SELECT COUNT(*) AS n FROM replay_queue WHERE replay_id IN (${ids.map(() => "?").join(",")}) AND (state != 'pending' OR attempts > 0)`).bind(...ids).first())?.n || 0;
  return n === 0;
}
async function supersede(db, check, by, now) {
  for (const r of [check.base_replay_id, check.new_replay_id]) if (r) await abortTest(db, r, "compare_superseded", now);
  await db.prepare("UPDATE compare_checks SET status = 'superseded', finished_at = ?2, summary = ?3 WHERE id = ?1 AND status IN ('dry', 'armed')")
    .bind(check.id, nowIso(now), JSON.stringify({ superseded_by: by })).run();
}

// The live version on the cron's previous pass (compare_live), then this pass's: rewritten whenever the live version
// changes, a rollback to an earlier version included, once its sealed copy is stored. { prev, pack, changed }.
async function liveState(env, { now, live }) {
  const db = env.DB, universe = universeFor();
  if (live === RUBRIC_VERSION) await ensureBundlePack(env);
  const pack = await loadPackSafe(db, live);
  const prev = (await db.prepare("SELECT version FROM compare_live WHERE universe_id = ?").bind(universe).first())?.version ?? null;
  if (pack?.ok && prev !== live) {
    await db.prepare(`INSERT INTO compare_live (universe_id, version, since) VALUES (?1, ?2, ?3)
      ON CONFLICT (universe_id) DO UPDATE SET version = excluded.version, since = excluded.since`).bind(universe, live, nowIso(now)).run();
  }
  return { prev, pack, changed: Boolean(pack?.ok && prev && prev !== live) };
}

// The cron's discovery: newly seen versions get a check. The first run adopts what is there. The base of a newly seen
// live version is the version live on the previous pass (after a rollback, the version rolled back to).
async function discover(env, { now, live, dry, prev = null, livePack = null }) {
  const db = env.DB, universe = universeFor();
  const seen = (await db.prepare("SELECT version, source, seen_at FROM compare_seen WHERE universe_id = ? ORDER BY seen_at, version").bind(universe).all()).results || [];
  const uploads = (await db.prepare("SELECT version, label FROM rubric_packs WHERE universe_id = ? AND source = 'upload' ORDER BY first_at, version").bind(universe).all()).results || [];
  const mark = (version, source, checkId) => db.prepare("INSERT OR IGNORE INTO compare_seen (universe_id, version, source, seen_at, check_id) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(universe, version, source, nowIso(now), checkId).run();
  if (!seen.length) {
    if (!livePack?.ok) return { adopted: 0, waiting: "live copy not stored" };
    await mark(live, "live", null);
    for (const u of uploads) await mark(u.version, "upload", null);
    return { adopted: 1 + uploads.length };
  }
  const has = new Set(seen.map((s) => `${s.source}|${s.version}`));
  const liveSeen = new Set(seen.filter((s) => s.source === "live").map((s) => s.version));
  const made = [];
  if (!has.has(`live|${live}`) && livePack?.ok) {
    // A version that went live while the checks were off is adopted (prev already names it): no check.
    const base0 = prev ?? seen.filter((s) => s.source === "live").pop()?.version;
    const base = base0 === live ? null : base0;
    let from = base, versions = [live], folded = null;
    const pending = base ? await db.prepare("SELECT * FROM compare_checks WHERE universe_id = ?1 AND purpose = 'check' AND source = 'live' AND new_version = ?2 AND status IN ('dry', 'armed') ORDER BY created_at DESC LIMIT 1")
      .bind(universe, base).first() : null;
    if (pending && (await ungraded(db, pending))) {
      from = pending.base_version;
      versions = [...parse(pending.versions, [pending.new_version]), live];
      folded = pending;
    }
    const c = from ? await createCheck(env, { source: "live", base: from, version: live, versions, dry, now }) : null;
    if (folded && c) await supersede(db, folded, c.id, now);
    await mark(live, "live", c?.id ?? null);
    if (c) made.push({ ...c, source: "live", versions });
  }
  for (const u of uploads) {
    if (has.has(`upload|${u.version}`)) continue;
    // A branch copy of a version that is or was live adds nothing.
    if (u.version === live || liveSeen.has(u.version)) { await mark(u.version, "upload", null); continue; }
    if (u.label) {
      const old = (await db.prepare("SELECT * FROM compare_checks WHERE universe_id = ?1 AND purpose = 'check' AND source = 'upload' AND label = ?2 AND status IN ('dry', 'armed')")
        .bind(universe, u.label).all()).results || [];
      for (const o of old) if (await ungraded(db, o)) await supersede(db, o, u.version, now);
    }
    const c = await createCheck(env, { source: "upload", base: live, version: u.version, label: u.label ?? null, dry, now });
    await mark(u.version, "upload", c.id);
    made.push({ ...c, source: "upload" });
  }
  return { made };
}

// --- Cards: what a check's arms graded ---------------------------------------------------------------------------
// One card per golden item and expected ticker, with the values each side graded: one per graded pass in that side's
// tests (its arm and its confirm arm). A missing #TICKER grade on a graded pass counts 0 when its expectation is out
// of scope (hi <= 39), as pairs() counts it a hit; otherwise the pass gives no value. Each value: score, band, at,
// key (the fingerprint parts it is compared under), live (live-news-first: 1, 0 or null).
export async function loadCards(db, check, { tailOk = false } = {}) {
  const sides = { base: [check.base_replay_id, check.confirm_base_id].filter(Boolean), new: [check.new_replay_id, check.confirm_new_id].filter(Boolean) };
  const all = [...sides.base, ...sides.new];
  const main = check.base_replay_id || check.new_replay_id;
  const items = (await db.prepare("SELECT golden_id, code, class, basis, ticker, expect FROM replay_items WHERE replay_id = ? ORDER BY ticker, golden_id").bind(main).all()).results || [];
  const q = (sql) => db.prepare(sql.replace("%IDS%", all.map(() => "?").join(","))).bind(...all).all().then((r) => r.results || []);
  const queue = await q("SELECT replay_id, golden_id, pass, state FROM replay_queue WHERE replay_id IN (%IDS%)");
  const grades = await q("SELECT replay_id, golden_id, ticker, pass, score, band, model, graded_at, live_first FROM replay_grades WHERE replay_id IN (%IDS%)");
  let prints = [];
  try { prints = await q(`SELECT gp.replay_id, gp.golden_id, gp.ticker, gp.pass, p.steps, p.cli, p.model, p.live_first FROM replay_grade_prints gp
      JOIN replay_prints p ON p.fingerprint = gp.fingerprint WHERE gp.replay_id IN (%IDS%)`); } catch (e) { if (!missingTable(e)) throw e; }
  const gradeOf = new Map(grades.map((g) => [`${g.replay_id}|${g.golden_id}|${g.ticker}|${g.pass}`, g]));
  const printOf = new Map(prints.map((p) => [`${p.replay_id}|${p.golden_id}|${p.ticker}|${p.pass}`, p]));
  const keyOf = (p) => (p ? [p.steps ?? "-", p.cli ?? "-", p.model ?? "-", ...(tailOk ? [] : [p.live_first ?? "-"])].join("|") : "-");
  const cards = [];
  for (const g of items) {
    for (const [ticker, exp] of Object.entries(expectOf(g))) {
      const own = ticker === g.ticker;
      const lo = Array.isArray(exp) ? exp[0] : null, hi = Array.isArray(exp) ? exp[1] : null;
      const outOfScope = !own && hi != null && hi <= GUARD_CEILING;
      const card = { label: own ? g.code : `${g.code}#${ticker}`, code: g.code, golden_id: g.golden_id, class: g.class, basis: g.basis, ticker, own, lo, hi,
        duplicate: exp === "duplicate", base: [], new: [], failed: { base: 0, new: 0 }, tried: { base: 0, new: 0 } };
      for (const side of ["base", "new"]) {
        const rowsOf = queue.filter((x) => sides[side].includes(x.replay_id) && x.golden_id === g.golden_id);
        // How many of the side's tests (its arm, its confirm arm) finished this item, graded or failed.
        card.tried[side] = new Set(rowsOf.filter((r) => r.state === "failed" || r.state === "graded").map((r) => r.replay_id)).size;
        for (const r of rowsOf) {
          if (r.state === "failed") { card.failed[side] += 1; continue; }
          if (r.state !== "graded") continue;
          const k = `${r.replay_id}|${g.golden_id}|${ticker}|${r.pass}`;
          const gr = gradeOf.get(k);
          if (gr && gr.score != null) card[side].push({ score: gr.score, band: gr.band, at: gr.graded_at, key: keyOf(printOf.get(k)), live: gr.live_first ?? null, model: gr.model ?? null });
          else if (gr && card.duplicate) card[side].push({ score: null, band: gr.band, at: gr.graded_at, key: keyOf(printOf.get(k)), live: gr.live_first ?? null, model: gr.model ?? null });
          else if (!gr && outOfScope) card[side].push({ score: 0, band: "reject", at: null, key: null, live: null, model: null });
        }
      }
      cards.push(card);
    }
  }
  return cards;
}

// --- The verdict ------------------------------------------------------------------------------------------------
const gapOf = (card, score) => (score == null ? Infinity : card.lo != null && score < card.lo ? card.lo - score : card.hi != null && score > card.hi ? score - card.hi : 0);
// The values a side is judged on: those graded under a fingerprint the other side shares (null-key values, the
// out-of-scope zeros, go with any); { values, mixed } where mixed means the sides share no fingerprint.
function comparable(card) {
  const keys = (vs) => new Set(vs.map((v) => v.key).filter((k) => k != null));
  const kb = keys(card.base), kn = keys(card.new);
  if (!kb.size || !kn.size) return { base: card.base, new: card.new, mixed: false };
  const common = new Set([...kb].filter((k) => kn.has(k)));
  if (!common.size) return { base: card.base, new: card.new, mixed: true };
  const keep = (vs) => vs.filter((v) => v.key == null || common.has(v.key));
  return { base: keep(card.base), new: keep(card.new), mixed: false };
}
export function sideOf(card, values) {
  const scores = values.map((v) => v.score).filter((s) => s != null);
  const n = values.length;
  const m = mean(scores);
  let gap;
  if (card.duplicate) gap = n ? (values.filter((v) => v.band !== "duplicate").length / n) * 100 : Infinity;
  else gap = m == null ? Infinity : gapOf(card, m);
  return { n, mean: m, gap, scores, all: (f) => scores.length > 0 && scores.length === n && scores.every(f) };
}

// Whether a card expects a grade on every graded pass (its own ticker, or a #TICKER expectation that reaches 40).
const expectsGrade = (c) => c.own || c.hi == null || c.hi > GUARD_CEILING;
// Which cards trigger (either version misses, a line is crossed, the sides share no fingerprint, or one side has no
// grade where the other has: R1), and which side of each lacks its second grade (for R1, the side with none):
// { base: [golden ids], new: [golden ids], triggered: n }.
export function confirmNeeds(cards) {
  const need = { base: new Set(), new: new Set() };
  let triggered = 0;
  for (const c of cards) {
    const cmp = comparable(c);
    const b = sideOf(c, cmp.base), n = sideOf(c, cmp.new);
    const crossed = b.mean != null && n.mean != null && [FOR_YOU_LINE, PIN_LINE].some((L) => (b.mean >= L) !== (n.mean >= L));
    const miss = (b.n && b.gap > 0) || (n.n && n.gap > 0);
    const incomplete = expectsGrade(c) && !b.n !== !n.n;
    if (!(crossed || miss || cmp.mixed || incomplete)) continue;
    triggered += 1;
    if (b.n < 2 || cmp.mixed) need.base.add(c.golden_id);
    if (n.n < 2 || cmp.mixed) need.new.add(c.golden_id);
  }
  return { base: [...need.base], new: [...need.new], triggered };
}

// The paired verdict. cards: loadCards(); noiseOf(code, ticker) -> points; targets: codes. Pure (the bootstrap reuses
// it). A rule counts a card only when both versions graded it at least twice (confirmed); R1 counts a card the new
// version left without a grade in two tests (its arm and its confirm arm) where the base graded it.
export function judgeCheck(cards, { noiseOf = () => NOISE_POINTS, targets = [] } = {}) {
  const red = [], look = [];
  const isTarget = (c) => c.own && targets.includes(c.code);
  const rows = cards.map((c) => {
    const cmp = comparable(c);
    const b = sideOf(c, cmp.base), n = sideOf(c, cmp.new);
    return { c, b, n, mixed: cmp.mixed, nu: Math.max(NOISE_POINTS, Number(noiseOf(c.code, c.ticker)) || 0), ok: !cmp.mixed && b.n >= 2 && n.n >= 2 };
  });
  const confirmed = rows.filter((r) => r.ok);
  const label = (r) => r.c.label;
  // R1: the new version has no grade where the base has. Red once a confirm arm re-tried it under the new version (a
  // version that breaks grading); worth a look while it was tried once only.
  const incomplete = rows.filter((r) => !r.n.n && r.b.n && expectsGrade(r.c));
  const retried = incomplete.filter((r) => (r.c.tried?.new ?? 0) >= 2);
  const once = incomplete.filter((r) => (r.c.tried?.new ?? 0) < 2);
  if (retried.length) red.push(`R1 incomplete under the new version: ${retried.map(label).join(", ")}`);
  if (once.length) look.push(`R1 incomplete under the new version, not re-tried: ${once.map(label).join(", ")}`);
  // R2 guards: both new grades above 39 where the base was not.
  const g2 = confirmed.filter((r) => r.c.class === "guard" && r.n.all((s) => s > GUARD_CEILING) && r.b.mean <= GUARD_CEILING);
  if (g2.length) red.push(`R2 guards above ${GUARD_CEILING}: ${g2.map(label).join(", ")}`);
  const g2both = confirmed.filter((r) => r.c.class === "guard" && r.n.mean > GUARD_CEILING && r.b.mean > GUARD_CEILING);
  if (g2both.length) look.push(`guards above ${GUARD_CEILING} under both versions: ${g2both.map(label).join(", ")}`);
  // R3 targets: a rule's own target items miss under the new version.
  const t3 = confirmed.filter((r) => isTarget(r.c) && r.n.gap > 0);
  if (t3.length) red.push(`R3 targets: ${t3.map(label).join(", ")}`);
  // R3b report set: ladder and holdout misses (not targets or sheet sentinels) beyond the base's plus the slack.
  const rep = confirmed.filter((r) => (r.c.class === "ladder" || r.c.class === "holdout") && !isTarget(r.c) && r.c.basis !== "sheet");
  const repNew = rep.filter((r) => r.n.gap > 0).length, repBase = rep.filter((r) => r.b.gap > 0).length;
  if (repNew > repBase + REPORT_MISSES) red.push(`R3b report misses ${repNew} > ${repBase} + ${REPORT_MISSES}`);
  // R4 sheet sentinels: an owner sheet line that held under the base misses by more than its noise.
  const s4 = confirmed.filter((r) => r.c.basis === "sheet" && !isTarget(r.c) && r.b.gap === 0 && r.n.gap > r.nu);
  if (s4.length) red.push(`R4 sentinels: ${s4.map(label).join(", ")}`);
  // R5 anchors, against the paired base.
  const anchors = confirmed.filter((r) => r.c.class === "anchor");
  const aNew = anchors.filter((r) => r.n.gap > 0).length, aBase = anchors.filter((r) => r.b.gap > 0).length;
  const allowed = Math.max(ANCHOR_MISSES_MIN, aBase + ANCHOR_SLACK);
  if (aNew > allowed) red.push(`R5 anchor misses ${aNew} > ${allowed}`);
  const far = anchors.filter((r) => r.n.gap > ANCHOR_MAX_GAP && r.b.gap <= ANCHOR_MAX_GAP);
  if (far.length) red.push(`R5 anchors more than ${ANCHOR_MAX_GAP} points off: ${far.map(label).join(", ")}`);
  // R6 regressions: rulebook items further from their expectation than the paired base by more than their noise.
  const r6 = confirmed.filter((r) => !isTarget(r.c) && Number.isFinite(r.b.gap) && r.n.gap - r.b.gap > r.nu);
  if (r6.length > REGRESSIONS_MAX) red.push(`R6 regressions ${r6.length} > ${REGRESSIONS_MAX}: ${r6.map(label).join(", ")}`);
  // The For You rule, on every card alike: both new grades below the line where the base's were above it, by more
  // than the card's noise.
  for (const [L, name] of [[FOR_YOU_LINE, "For You"], [PIN_LINE, "pin"]]) {
    const fell = confirmed.filter((r) => r.b.all((s) => s >= L) && r.n.all((s) => s < L) && r.b.mean - r.n.mean > r.nu);
    if (fell.length) red.push(`${name} line (${L}): ${fell.map(label).join(", ")}`);
  }
  // Worth a look: mixed instructions, unconfirmed cards that triggered, long gaps between the arms.
  const mixed = rows.filter((r) => r.mixed);
  if (mixed.length) look.push(`mixed instructions: ${mixed.map(label).join(", ")}`);
  const unconf = rows.filter((r) => !r.ok && !r.mixed && r.b.n && r.n.n && ((r.b.gap > 0 || r.n.gap > 0) || (r.b.mean != null && r.n.mean != null && [FOR_YOU_LINE, PIN_LINE].some((L) => (r.b.mean >= L) !== (r.n.mean >= L)))));
  if (unconf.length) look.push(`triggered but not confirmed: ${unconf.map(label).join(", ")}`);
  const gaps = rows.map((r) => ({ label: label(r), hours: pairGapHours(r.c) })).filter((x) => x.hours != null);
  const long = gaps.filter((x) => x.hours > PAIR_GAP_HOURS);
  if (long.length) look.push(`pairs more than ${PAIR_GAP_HOURS} hours apart: ${long.length}`);
  const verdict = red.length ? "red" : look.length ? "look" : "clean";
  const moved = confirmed.filter((r) => r.b.mean != null && r.n.mean != null);
  return {
    verdict, red, look,
    counts: { cards: rows.length, confirmed: confirmed.length, mixed: mixed.length, incomplete: incomplete.length, regressions: r6.length,
      anchors_missed: { base: aBase, new: aNew }, report_missed: { base: repBase, new: repNew },
      up: moved.filter((r) => r.n.mean - r.b.mean > r.nu).length, down: moved.filter((r) => r.b.mean - r.n.mean > r.nu).length,
      long_gaps: long.length, max_gap_hours: gaps.length ? round1(Math.max(...gaps.map((x) => x.hours))) : null },
  };
}
// The hours between a card's first grade under each version, or null.
function pairGapHours(card) {
  const first = (vs) => vs.map((v) => Date.parse(v.at || "")).filter(Number.isFinite).sort((a, b) => a - b)[0];
  const a = first(card.base), b = first(card.new);
  return a != null && b != null ? Math.abs(a - b) / 3_600_000 : null;
}

// --- Noise ------------------------------------------------------------------------------------------------------
// A seeded generator (mulberry32) for the bootstrap.
function rng(seed) {
  let a = 0;
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 2654435761) >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// The bootstrapped false-red rate of a same-against-itself run: resample its cards with replacement, swap the arms of
// each card at random, and count how often the red rules fire.
const swap = (x) => (x ? { base: x.new, new: x.base } : x);
export function falseRedRate(cards, { noiseOf, iterations = BOOT_ITERATIONS, seed = "noise" } = {}) {
  if (!cards.length) return null;
  const r = rng(seed);
  let reds = 0;
  for (let i = 0; i < iterations; i++) {
    const sample = [];
    for (let j = 0; j < cards.length; j++) {
      const c = cards[Math.floor(r() * cards.length)];
      sample.push(r() < 0.5 ? c : { ...c, base: c.new, new: c.base, failed: swap(c.failed), tried: swap(c.tried) });
    }
    if (judgeCheck(sample, { noiseOf }).red.length) reds += 1;
  }
  return reds / iterations;
}
// The spread of repeat grades and the live-news-first difference, from a same-against-itself run's cards.
export function spreadOf(cards) {
  const diffs = [], tail = [], same = [];
  for (const c of cards) {
    const vs = [...c.base, ...c.new].filter((v) => v.score != null && v.at != null);
    for (let i = 0; i < vs.length; i++) {
      for (let j = i + 1; j < vs.length; j++) {
        const d = Math.abs(vs[i].score - vs[j].score);
        diffs.push(d);
        if (vs[i].live != null && vs[j].live != null) (vs[i].live !== vs[j].live ? tail : same).push(d);
      }
    }
  }
  const t = mean(tail), s = mean(same);
  return {
    spread: { pairs: diffs.length, mean: round1(mean(diffs)), max: diffs.length ? Math.max(...diffs) : null },
    tail: { pairs: tail.length, mean_abs: round1(t), same_pairs: same.length, same_mean_abs: round1(s), ok: tail.length >= TAIL_MIN_PAIRS && t <= NOISE_POINTS },
  };
}

// Rebuilds item_noise from the repeat grades of the retained check tests: pass 1 against pass 2 in one test, and
// pass 1 against pass 1 of two tests of one version paired by a check (the arms of a same-against-itself run, an arm
// and its confirm arm).
export const NOISE_SQL = `
  SELECT i.code, a.ticker, ABS(a.score - b.score) AS d FROM replay_grades a
    JOIN replay_grades b ON b.replay_id = a.replay_id AND b.golden_id = a.golden_id AND b.ticker = a.ticker AND b.pass = 2
    JOIN compare_arms ca ON ca.replay_id = a.replay_id JOIN replay_items i ON i.replay_id = a.replay_id AND i.golden_id = a.golden_id
   WHERE a.pass = 1 AND a.score IS NOT NULL AND b.score IS NOT NULL
  UNION ALL
  SELECT i.code, a.ticker, ABS(a.score - b.score) AS d FROM replays r1 JOIN compare_arms c1 ON c1.replay_id = r1.id
    JOIN replays r2 ON r2.pair_id = r1.id AND r2.rubric_version = r1.rubric_version JOIN compare_arms c2 ON c2.replay_id = r2.id
    JOIN replay_grades a ON a.replay_id = r1.id AND a.pass = 1
    JOIN replay_grades b ON b.replay_id = r2.id AND b.golden_id = a.golden_id AND b.ticker = a.ticker AND b.pass = 1
    JOIN replay_items i ON i.replay_id = r1.id AND i.golden_id = a.golden_id
   WHERE a.score IS NOT NULL AND b.score IS NOT NULL`;
export const noiseFigure = (n, sumAbs) => Math.max(NOISE_POINTS, n ? Math.ceil((NOISE_MULT * sumAbs) / n) : 0);
async function rebuildNoise(db, now) {
  const rows = (await db.prepare(NOISE_SQL).all()).results || [];
  const by = new Map();
  for (const r of rows) {
    const k = `${r.code}|${r.ticker}`;
    const x = by.get(k) || { code: r.code, ticker: r.ticker, n: 0, sum: 0, max: 0 };
    x.n += 1; x.sum += Number(r.d); x.max = Math.max(x.max, Number(r.d));
    by.set(k, x);
  }
  const universe = universeFor(), at = nowIso(now);
  for (const c of chunk([...by.values()], 40)) {
    await db.batch(c.map((x) => db.prepare(`INSERT INTO item_noise (universe_id, code, ticker, n, sum_abs, max_abs, noise, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
      ON CONFLICT (universe_id, code, ticker) DO UPDATE SET n = excluded.n, sum_abs = excluded.sum_abs, max_abs = excluded.max_abs, noise = excluded.noise, updated_at = excluded.updated_at`)
      .bind(universe, x.code, x.ticker, x.n, x.sum, x.max, noiseFigure(x.n, x.sum), at)));
  }
  return by.size;
}
async function noiseMap(db) {
  const rows = (await db.prepare("SELECT code, ticker, noise FROM item_noise WHERE universe_id = ?").bind(universeFor()).all()).results || [];
  const m = new Map(rows.map((r) => [`${r.code}|${r.ticker}`, r.noise]));
  return (code, ticker) => m.get(`${code}|${ticker}`) ?? NOISE_POINTS;
}

// --- Advancing armed checks ---------------------------------------------------------------------------------------
async function statusOf(db, ids) {
  const list = ids.filter(Boolean);
  if (!list.length) return new Map();
  return new Map(((await db.prepare(`SELECT id, status FROM replays WHERE id IN (${list.map(() => "?").join(",")})`).bind(...list).all()).results || []).map((r) => [r.id, r.status]));
}
const FINISHED = new Set(["done", "passed", "failed"]);

async function advance(env, { now }) {
  const db = env.DB;
  const open = (await db.prepare("SELECT * FROM compare_checks WHERE universe_id = ? AND status IN ('arming', 'armed', 'confirming') ORDER BY created_at, id").bind(universeFor()).all()).results || [];
  const out = [];
  for (const c of open) {
    // Still making its arms (another request, or a pass that died midway): left alone, and failed once stale.
    if (c.status === "arming") {
      if (now - Date.parse(c.created_at) > ARMING_STALE_MS) {
        await failCheck(db, c.id, "its arms were not all made", now);
        out.push({ id: c.id, status: "aborted" });
      }
      continue;
    }
    const st = await statusOf(db, [c.base_replay_id, c.new_replay_id, c.confirm_base_id, c.confirm_new_id]);
    // A sentinel's base is the previous day's test (finished, perhaps deleted by retention): only its own test counts.
    const arms = c.purpose === "sentinel" ? [c.new_replay_id] : c.status === "armed" ? [c.base_replay_id, c.new_replay_id] : [c.confirm_base_id, c.confirm_new_id];
    const live = arms.filter(Boolean);
    // A stage with its arm ids missing never finishes (it would judge zero cards): it is aborted.
    if (c.status === "armed" ? live.length < arms.length : !live.length) {
      await failCheck(db, c.id, "its arms were never recorded", now);
      out.push({ id: c.id, status: "aborted" });
      continue;
    }
    if (live.some((id) => !st.has(id) || st.get(id) === "aborted")) {
      for (const id of [c.purpose === "sentinel" ? null : c.base_replay_id, c.new_replay_id, c.confirm_base_id, c.confirm_new_id]) if (id && st.get(id) === "armed") await abortTest(db, id, "compare_arm_aborted", now);
      await failCheck(db, c.id, "an arm was aborted or deleted", now);
      out.push({ id: c.id, status: "aborted" });
      continue;
    }
    if (!live.every((id) => FINISHED.has(st.get(id)))) continue;
    out.push(await step(env, c, { now }));
  }
  return out;
}

// One finished stage of a check: arm its confirm arms, or write its verdict.
async function step(env, c, { now }) {
  const db = env.DB;
  const tailOk = await tailAllowed(env, db);
  if (c.purpose === "sentinel") return finishSentinel(env, c, { now });
  // A same-against-itself run measures the live-news-first difference, so its fingerprints never split on it.
  const cards = await loadCards(db, c, { tailOk: tailOk || c.purpose === "noise" });
  if (c.status === "armed") {
    const need = confirmNeeds(cards);
    if (need.base.length || need.new.length) {
      const arm = (version, ids, from, ms) => (ids.length ? armTest(env, { version, ids, copyFrom: from, purpose: c.purpose, pairId: from, compareId: c.id, at: nowIso(ms), now }) : null);
      const order = pickFirst() === "base" ? ["base", "new"] : ["new", "base"];
      const made = {};
      // An error or a throw fails the check; failCheck aborts any confirm arm already made (compare_arms).
      try {
        for (const [i, side] of order.entries()) {
          made[side] = await arm(side === "base" ? c.base_version : c.new_version, need[side], side === "base" ? c.base_replay_id : c.new_replay_id, now + i);
          if (made[side]?.error) return failCheck(db, c.id, made[side].error, now);
        }
      } catch (e) {
        return failCheck(db, c.id, `confirm arm failed: ${String(e?.message ?? e)}`, now);
      }
      const u = await db.prepare("UPDATE compare_checks SET status = 'confirming', confirm_base_id = ?2, confirm_new_id = ?3 WHERE id = ?1 AND status = 'armed'")
        .bind(c.id, made.base?.replay_id ?? null, made.new?.replay_id ?? null).run();
      if (!((u?.meta?.changes || 0) > 0)) { await abortArmsOf(db, c.id, now); return { id: c.id, status: "aborted" }; }
      return { id: c.id, status: "confirming", confirm: { base: need.base.length, new: need.new.length } };
    }
  }
  return finishCheck(env, c, cards, { now });
}

async function finishCheck(env, c, cards, { now }) {
  const db = env.DB;
  await rebuildNoise(db, now);
  const noiseOf = await noiseMap(db);
  const targets = parse(c.targets, []);
  const v = judgeCheck(cards, { noiseOf, targets });
  let summary = { ...v };
  let verdict = v.verdict;
  if (c.purpose === "noise") {
    const s = spreadOf(cards);
    const rate = falseRedRate(cards, { noiseOf, seed: c.id });
    const accepted = v.red.length === 0 && rate != null && rate < FALSE_RED_MAX;
    summary = { ...v, ...s, false_red: rate, accepted, ...(accepted ? {} : { note: "the red rules are not accepted: widen the thresholds before trusting a red" }) };
    verdict = accepted ? (v.look.length ? "look" : "clean") : "red";
  }
  const versions = parse(c.versions, [c.new_version]);
  await db.prepare("UPDATE compare_checks SET status = 'done', verdict = ?2, summary = ?3, finished_at = ?4 WHERE id = ?1 AND status IN ('armed', 'confirming')")
    .bind(c.id, verdict, JSON.stringify(summary), nowIso(now)).run();
  if (verdict === "red") {
    await alert(db, { kind: c.purpose === "noise" ? "noise" : "check", ref: c.id, day: dayOf(now), detail: { base: c.base_version, version: c.new_version, versions, red: summary.red ?? [], false_red: summary.false_red ?? null }, now });
  }
  // Versions tested together are split on red: one check for each step.
  let split = [];
  if (verdict === "red" && c.purpose === "check" && versions.length > 1) {
    const chain = [c.base_version, ...versions];
    for (let i = 1; i < chain.length; i++) split.push((await createCheck(env, { source: "split", base: chain[i - 1], version: chain[i], splitOf: c.id, targets, now: now + i * 2 })).id);
    await db.prepare("UPDATE compare_checks SET status = 'split' WHERE id = ?").bind(c.id).run();
  }
  return { id: c.id, status: split.length ? "split" : "done", verdict, ...(split.length ? { split } : {}) };
}

async function alert(db, { kind, ref, day, ticker = "", detail, now }) {
  await db.prepare("INSERT OR IGNORE INTO compare_alerts (universe_id, kind, ref, day, ticker, detail_json, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
    .bind(universeFor(), kind, ref, day, ticker, JSON.stringify(detail), nowIso(now)).run();
}

// --- The daily sentinel ---------------------------------------------------------------------------------------------
// About SENTINEL_ITEMS fixed items: the previous sentinel's codes while at least SENTINEL_MIN_ITEMS are still active,
// else a stratified pick (class and ticker) of the active set.
async function sentinelTick(env, { now, live }) {
  const db = env.DB, universe = universeFor(), day = dayOf(now);
  if (await db.prepare("SELECT 1 AS x FROM compare_checks WHERE universe_id = ?1 AND purpose = 'sentinel' AND substr(created_at, 1, 10) = ?2 LIMIT 1").bind(universe, day).first()) return { skipped: "done today" };
  const prev = await db.prepare("SELECT * FROM compare_checks WHERE universe_id = ? AND purpose = 'sentinel' AND status != 'aborted' ORDER BY created_at DESC, id DESC LIMIT 1").bind(universe).first();
  const active = (await db.prepare("SELECT id, code, class, ticker FROM golden_items WHERE active = 1 ORDER BY ticker, id").all()).results || [];
  const codes = new Set(parse(prev?.scope_json, {})?.codes || []);
  let ids = active.filter((g) => codes.has(g.code)).map((g) => g.id);
  if (ids.length < SENTINEL_MIN_ITEMS) ids = stratifiedSample(active, SENTINEL_ITEMS, "sentinel").map((g) => g.id);
  if (!ids.length) return { skipped: "no active golden items" };
  const c = await createCheck(env, { purpose: "sentinel", source: "live", base: prev?.new_version ?? live, version: live, ids, now });
  if (prev?.new_replay_id) await db.prepare("UPDATE compare_checks SET base_replay_id = ?2 WHERE id = ?1").bind(c.id, prev.new_replay_id).run();
  return c;
}

async function finishSentinel(env, c, { now }) {
  const db = env.DB;
  const noiseOf = await noiseMap(db);
  const today = await sentinelScores(db, c.new_replay_id);
  const prior = c.base_replay_id ? await sentinelScores(db, c.base_replay_id) : null;
  const models = { new: topModel(today), old: prior ? topModel(prior) : null };
  let verdict = "clean", summary = { cards: today.size, models };
  if (!prior || !prior.size) summary.note = "first sentinel: nothing to compare with";
  else if (c.base_version !== c.new_version) { verdict = "look"; summary.note = "the live rubric version changed since the last sentinel: its check covers that step"; }
  else {
    const steps = [];
    for (const [k, t] of today) {
      const p = prior.get(k);
      if (!p || t.mean == null || p.mean == null) continue;
      const [code, ticker] = k.split("|");
      if (Math.abs(t.mean - p.mean) > Math.max(NOISE_POINTS, noiseOf(code, ticker))) steps.push({ card: ticker === t.own ? code : `${code}#${ticker}`, delta: round1(t.mean - p.mean) });
    }
    summary = { ...summary, compared: [...today.keys()].filter((k) => prior.has(k)).length, steps };
    if (steps.length >= SENTINEL_STEP_CARDS) {
      verdict = "red";
      await alert(db, { kind: "sentinel", ref: c.id, day: dayOf(now), detail: { version: c.new_version, old_model: models.old, new_model: models.new, steps: steps.length }, now });
    }
  }
  await db.prepare("UPDATE compare_checks SET status = 'done', verdict = ?2, summary = ?3, finished_at = ?4 WHERE id = ?1 AND status = 'armed'").bind(c.id, verdict, JSON.stringify(summary), nowIso(now)).run();
  return { id: c.id, status: "done", verdict };
}
async function sentinelScores(db, replayId) {
  const rows = (await db.prepare(`SELECT i.code, i.ticker AS own, g.ticker, g.score, g.model FROM replay_grades g JOIN replay_items i ON i.replay_id = g.replay_id AND i.golden_id = g.golden_id
    WHERE g.replay_id = ?`).bind(replayId).all()).results || [];
  const m = new Map();
  for (const r of rows) {
    const k = `${r.code}|${r.ticker}`;
    const x = m.get(k) || { own: r.own, scores: [], models: [] };
    if (r.score != null) x.scores.push(r.score);
    if (r.model) x.models.push(r.model);
    m.set(k, x);
  }
  for (const x of m.values()) x.mean = mean(x.scores);
  return m;
}
function topModel(m) {
  const count = new Map();
  for (const x of m.values()) for (const md of x.models) count.set(md, (count.get(md) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
}

// --- The watches ------------------------------------------------------------------------------------------------
// The 72-hour watch follows every change of the live version that touches core or peers (class 4; a rollback of one
// included), whatever COMPARE_CHECKS says and however that version's check ends. checkId: its check, when one was made.
async function rubricWatch(db, { prev, live, checkId = null, now }) {
  const universe = universeFor();
  const s = scopeOfParts(await manifestOf(db, universe, prev), await manifestOf(db, universe, live));
  if (!s.shared) return null;
  if (await db.prepare("SELECT 1 AS x FROM compare_watches WHERE universe_id = ?1 AND kind = 'rubric' AND change = ?2 AND status = 'open' LIMIT 1").bind(universe, live).first()) return null;
  return openWatch(db, { kind: "rubric", change: live, hours: 72, checkId, now });
}
async function openWatch(db, { kind, change, hours, checkId = null, now }) {
  const id = `wt-${crypto.randomUUID()}`;
  await db.prepare(`INSERT INTO compare_watches (id, universe_id, kind, change, hours, check_id, status, started_at, ends_at, last_day)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'open', ?7, ?8, NULL)`).bind(id, universeFor(), kind, String(change).slice(0, 80), hours, checkId, nowIso(now), nowIso(now + hours * 3_600_000)).run();
  return id;
}

// Each company's daily For You entries (distinct items graded 60 or more that UTC day) and pins (90 or more), from
// the coverage grades. { ticker: { day: { fy, pins } } }.
export const WATCH_SQL = `SELECT ticker, substr(graded_at, 1, 10) AS day,
    COUNT(DISTINCT CASE WHEN score >= ?3 THEN item_id END) AS fy, COUNT(DISTINCT CASE WHEN score >= ?4 THEN item_id END) AS pins
  FROM grades WHERE graded_at >= ?1 AND graded_at < ?2 GROUP BY ticker, day`;
// Whether `day` is low for one company: below its previous WATCH_BASE_DAYS days' mean by more than WATCH_SD standard
// deviations and by at least WATCH_MIN_DROP cards. daily: { day: count } (missing days count 0).
export function lowDay(daily, day, { sd = WATCH_SD, minDrop = WATCH_MIN_DROP, baseDays = WATCH_BASE_DAYS } = {}) {
  const t = Date.parse(`${day}T00:00:00Z`);
  const base = [];
  for (let i = 1; i <= baseDays; i++) base.push(Number(daily[dayOf(t - i * DAY)] || 0));
  const m = mean(base);
  const s = Math.sqrt(mean(base.map((x) => (x - m) ** 2)));
  const v = Number(daily[day] || 0);
  return { low: v < m - sd * s && m - v >= minDrop, value: v, mean: round1(m), sd: round1(s) };
}
async function watchTick(env, { now }) {
  const db = env.DB, universe = universeFor();
  const watches = (await db.prepare("SELECT * FROM compare_watches WHERE universe_id = ? AND status = 'open' ORDER BY started_at, id").bind(universe).all()).results || [];
  if (!watches.length) return { watches: 0 };
  const today = Date.parse(`${dayOf(now)}T00:00:00Z`);
  const y = dayOf(today - DAY), y2 = dayOf(today - 2 * DAY);
  const rows = (await db.prepare(WATCH_SQL).bind(nowIso(today - (WATCH_BASE_DAYS + 2) * DAY), nowIso(today), FOR_YOU_LINE, PIN_LINE).all()).results || [];
  const by = {};
  for (const r of rows) {
    by[r.ticker] ||= { fy: {}, pins: {} };
    by[r.ticker].fy[r.day] = r.fy;
    by[r.ticker].pins[r.day] = r.pins;
  }
  const out = [];
  for (const w of watches) {
    const started = dayOf(Date.parse(w.started_at));
    const alerts = [];
    if (w.last_day !== y && y2 >= started) {
      for (const [ticker, m] of Object.entries(by)) {
        for (const metric of ["fy", "pins"]) {
          const a = lowDay(m[metric], y2), b = lowDay(m[metric], y);
          if (a.low && b.low) {
            alerts.push({ ticker, metric });
            await alert(db, { kind: "watch", ref: w.id, day: y, ticker, detail: { change: w.change, hours: w.hours, metric: metric === "fy" ? "for_you" : "pins", days: [{ day: y2, ...a }, { day: y, ...b }] }, now });
          }
        }
      }
    }
    const closed = now >= Date.parse(w.ends_at) + DAY; // the last window day is judged the morning after it ends
    await db.prepare("UPDATE compare_watches SET last_day = ?2, status = ?3 WHERE id = ?1").bind(w.id, y >= started ? y : w.last_day, closed ? "closed" : "open").run();
    out.push({ id: w.id, alerts: alerts.length, closed });
  }
  return { watches: out };
}

// --- The cron step --------------------------------------------------------------------------------------------------
// Off (every switch off, the default): no statement and no log. Fail-open: never throws.
export async function compareTick(env, { now = Date.now(), live = RUBRIC_VERSION } = {}) {
  const mode = compareMode(env), sent = sentinelOn(env), watch = watchOn(env);
  if (mode === "off" && !sent && !watch) return { ran: false, skipped: "off" };
  try {
    if (!env?.DB || !packsOn(env) || !(await manyMode(env)) || !(await hasCompare(env.DB))) return { ran: false, skipped: "unmigrated" };
    const out = { ran: true };
    const lv = await liveState(env, { now, live });
    if (mode !== "off") out.discover = await discover(env, { now, live, dry: mode === "dry", prev: lv.prev, livePack: lv.pack });
    if (watch && lv.changed) {
      const made = out.discover?.made?.find((c) => c.source === "live" && c.id);
      const w = await rubricWatch(env.DB, { prev: lv.prev, live, checkId: made?.id ?? null, now });
      if (w) out.watch_opened = w;
    }
    out.advance = await advance(env, { now });
    if (sent && isSentinelTick(now)) out.sentinel = await sentinelTick(env, { now, live });
    if (watch && isWatchTick(now)) out.watch = await watchTick(env, { now });
    out.changed = Boolean(out.discover?.made?.length || out.discover?.adopted || out.watch_opened || out.advance?.length || out.sentinel?.id || out.watch?.watches?.length);
    return out;
  } catch (e) { warnOnce("tick", e); return { ran: false, skipped: "error" }; }
}

// --- Routes ---------------------------------------------------------------------------------------------------------
// GET /v1/compare (admin): the newest checks, the noise figures, open watches and the newest alerts.
export async function compareRoute(env, url) {
  const db = env.DB;
  if (!(await hasCompare(db))) return json({ migrated: false, switches: switches(env) });
  const universe = universeFor();
  const id = url?.searchParams?.get("id");
  const checks = (await db.prepare(`SELECT * FROM compare_checks WHERE universe_id = ?1 ${id ? "AND id = ?2" : ""} ORDER BY created_at DESC, id DESC LIMIT 20`)
    .bind(...(id ? [universe, id] : [universe])).all()).results || [];
  const noise = await db.prepare("SELECT COUNT(*) AS items, AVG(noise) AS mean, MAX(noise) AS max, SUM(n) AS pairs FROM item_noise WHERE universe_id = ?").bind(universe).first();
  const watches = (await db.prepare("SELECT id, kind, change, hours, check_id, status, started_at, ends_at, last_day FROM compare_watches WHERE universe_id = ? ORDER BY started_at DESC LIMIT 10").bind(universe).all()).results || [];
  const alerts = (await db.prepare("SELECT kind, ref, day, ticker, detail_json, at FROM compare_alerts WHERE universe_id = ? ORDER BY id DESC LIMIT 20").bind(universe).all()).results || [];
  return json({
    migrated: true, switches: switches(env), tail_allowed: await tailAllowed(env, db),
    checks: checks.map((c) => ({ id: c.id, purpose: c.purpose, source: c.source, base_version: c.base_version, new_version: c.new_version, versions: parse(c.versions, []),
      label: c.label, scope: c.scope, scope_detail: parse(c.scope_json, {}), targets: parse(c.targets, []), status: c.status, first_arm: c.first_arm,
      arms: { base: c.base_replay_id, new: c.new_replay_id, confirm_base: c.confirm_base_id, confirm_new: c.confirm_new_id }, split_of: c.split_of,
      verdict: c.verdict, summary: parse(c.summary, null), created_at: c.created_at, finished_at: c.finished_at })),
    noise: { items: noise?.items || 0, pairs: noise?.pairs || 0, mean: round1(noise?.mean ?? null), max: noise?.max ?? null, floor: NOISE_POINTS },
    watches, alerts: alerts.map((a) => ({ ...a, detail: parse(a.detail_json, {}), detail_json: undefined })),
  });
}
const switches = (env) => ({ checks: compareMode(env), sentinel: sentinelOn(env) ? "on" : "off", watch: watchOn(env) ? "on" : "off", tail: String(env?.COMPARE_TAIL ?? "auto").trim().toLowerCase() || "auto" });

// POST /v1/admin/compare {action}:
//   noise                            one same-version-against-itself check over every active item (the live version)
//   check {base?, version, targets?, label?}  one old-versus-new check by hand (base defaults to the live version)
//   watch {change, hours?}           a 48-hour watch for a grader-input switch (72 for a shared rule)
//   abort {id}                       aborts an open check and its armed tests
// Works whatever the switches say once 0056 and 0057 are applied; the cron advances a check only while one of the
// switches is on (COMPARE_CHECKS=dry advances without discovering new versions).
export async function compareAdmin(env, body, who, { now = Date.now(), live = RUBRIC_VERSION } = {}) {
  const db = env.DB;
  if (!packsOn(env) || !(await manyMode(env)) || !(await hasCompare(db))) return json({ error: "automatic checks need sealed copies (REPLAY_PACKS and the rubric_packs table), many tests at once (REPLAY_MANY and the replay_items table) and the compare_checks table" }, 409);
  const action = body?.action;
  if (action === "noise" || action === "check") {
    const targets = Array.isArray(body?.targets) ? [...new Set(body.targets.map(String))].slice(0, 50) : [];
    let base = live, version = live, ids = null;
    if (action === "check") {
      version = String(body?.version || "");
      base = body?.base == null ? live : String(body.base);
      if (!VERSION_RE.test(version) || !VERSION_RE.test(base) || version === base) return json({ error: "version and base must be two different r- versions" }, 400);
      for (const v of [base, version]) {
        if (v === live) await ensureBundlePack(env);
        if (!(await loadPackSafe(db, v))?.ok) return json({ error: `no verified sealed copy of ${v} is stored (POST /v1/admin/packs)` }, 400);
      }
    } else {
      await ensureBundlePack(env);
      ids = await scopeIds(db, { scope: "full" });
    }
    const c = await createCheck(env, { purpose: action === "noise" ? "noise" : "check", source: "admin", base, version, label: body?.label == null ? null : String(body.label).slice(0, 80), targets, ids, now });
    await audit(db, who, { action: "admin_run", target_kind: "job", target_id: `compare_${action}`, after: { check_id: c.id, base, version, n: c.n_items } });
    return json({ ok: !c.error, ...c }, c.error ? 400 : 200);
  }
  if (action === "watch") {
    const change = String(body?.change ?? "").trim();
    const hours = body?.hours == null ? 48 : Number(body.hours);
    if (!change || change.length > 80) return json({ error: "change must be 1-80 characters (the switch and value, e.g. NAME=on)" }, 400);
    if (hours !== 48 && hours !== 72) return json({ error: "hours must be 48 or 72" }, 400);
    const id = await openWatch(db, { kind: hours === 72 ? "rubric" : "switch", change, hours, now });
    await audit(db, who, { action: "admin_run", target_kind: "job", target_id: "compare_watch", after: { watch_id: id, change, hours } });
    return json({ ok: true, watch_id: id, hours });
  }
  if (action === "abort") {
    const c = await db.prepare("SELECT * FROM compare_checks WHERE id = ?").bind(String(body?.id ?? "")).first();
    if (!c || !["dry", "arming", "armed", "confirming"].includes(c.status)) return json({ error: "no open check with that id" }, 409);
    for (const r of [c.base_replay_id, c.new_replay_id, c.confirm_base_id, c.confirm_new_id]) if (r) await abortTest(db, r, "compare_abort", now);
    await failCheck(db, c.id, "admin_abort", now);
    await audit(db, who, { action: "admin_run", target_kind: "job", target_id: "compare_abort", after: { check_id: c.id } });
    return json({ ok: true, id: c.id, status: "aborted" });
  }
  return json({ error: 'action must be "noise", "check", "watch" or "abort"' }, 400);
}
