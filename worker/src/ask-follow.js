// What the Add news page says of the sources that requests found (ask-apply.js): the Source and Words lines of one request, the
// list My sources, and the question after 14 days. Reads only, and only where a source can be: in a private copy, or while
// ASK_EXTEND is on. The words are portal-ask.js's.
import { nowIso } from "./lib.js";
import { copyId } from "./copy-guard.js";
import { countsFrom, extendMode } from "./ask-mode.js";
import { lastReads, stoppedOf } from "./ask-apply.js";
import { OFFERS_MAX, REFUSED_MAX, takesWords } from "./ask-pick.js";
import { whyNothing } from "./ask-done.js";
import { rulesOf, stoppedPlaces } from "./ask-source-change.js";
import { countWords } from "./ask-find.js";
import { parse } from "./ask.js";
import { isBuildListed, loadAddedForPage } from "./source-lists.js";
import { mutedSources, prefLock } from "./tuning.js";

const DAY = 86_400_000;
export const ASK_AFTER_MS = 14 * DAY, ASK_ROWS = 30, LOW_BELOW = 40;
const QUIET_MS = DAY; // without a good read for this long, the page says so
const TITLES = 20, CHOICES = 15;
const EVERY = { aux_public: 60, program: 15, aux_fast: 2 }; // minutes between two reads, by lane
const rowsOf = (r) => r?.results || [];
const list = (json) => { try { const l = JSON.parse(json ?? "null"); return Array.isArray(l) ? l : []; } catch { return []; } };

// own_words: auxiliary.js OWN_WORDS, written out because that module may not be ready when this one loads.
export const FOLLOW_SQL = Object.freeze({
  live: `SELECT x.request_id, x.tries, x.answer_json, x.done_json, x.say_after, x.made_at, r.created_at, r.title FROM ask_extend x JOIN ask_requests r ON r.id = x.request_id
    WHERE x.state = 'live' AND r.universe_id = ?1 AND EXISTS (SELECT 1 FROM source_holders h WHERE h.request_id = x.request_id AND h.released_at IS NULL) ORDER BY x.request_id DESC LIMIT 200`,
  sources: "SELECT source_key, name, host, lane, posts_a_day, state, live_at FROM added_sources WHERE source_key IN (SELECT value FROM json_each(?1))",
  holders: `SELECT h.source_key, h.request_id, w.word FROM source_holders h LEFT JOIN ask_words w ON w.source_key = h.source_key AND w.request_id = h.request_id AND w.removed_at IS NULL
    WHERE h.released_at IS NULL AND h.source_key IN (SELECT value FROM json_each(?1)) ORDER BY w.rowid`,
  // What a source brought: articles, the best grade, the ones the words left out, and the ones without a date that wait.
  aux: `SELECT i.source_key, SUM(i.state != 'skipped') AS n, MAX(g.score) AS best, SUM(i.state IN ('pending','claimed')) AS open, SUM(COALESCE(i.skip_reason, '') = 'own_words') AS left_out, SUM(COALESCE(i.skip_reason, '') IN ('undated_burst','archive_seed') AND i.published IS NULL) AS undated
    FROM aux_items i LEFT JOIN aux_grades g ON g.id = i.grade_id JOIN json_each(?1) k ON i.source_key = json_extract(k.value, '$[0]') AND i.ingested_at >= json_extract(k.value, '$[1]') GROUP BY i.source_key`,
  coverage: `SELECT i.source_key, SUM(i.state != 'skipped') AS n, MAX(g.score) AS best, SUM(i.state IN ('pending','claimed')) AS open
    FROM items i LEFT JOIN grades g ON g.id = i.grade_id JOIN json_each(?1) k ON i.source_key = json_extract(k.value, '$[0]') AND i.ingested_at >= json_extract(k.value, '$[1]') GROUP BY i.source_key`,
  // The newest ones that the words left out, of each source ([key, since]).
  titles: `SELECT source_key, title, url FROM (SELECT i.id, i.source_key, i.title, i.url, ROW_NUMBER() OVER (PARTITION BY i.source_key ORDER BY i.id DESC) AS nth FROM json_each(?1) k CROSS JOIN aux_items i
    ON i.source_key = json_extract(k.value, '$[0]') AND i.ingested_at >= json_extract(k.value, '$[1]') WHERE i.state = 'skipped' AND i.skip_reason = 'own_words') WHERE nth <= ${TITLES} ORDER BY id DESC`,
  tested: "SELECT request_id, n, result, source_json, title_only, words_json, headlines_json FROM ask_tested WHERE request_id IN (SELECT value FROM json_each(?1))",
  plans: "SELECT request_id, answer_json FROM ask_extend WHERE request_id IN (SELECT value FROM json_each(?1))",
});

// Every live source of the universe's requests, the newest request first.
async function following(env, universe, now) {
  const db = env.DB, live = rowsOf(await db.prepare(FOLLOW_SQL.live).bind(universe).all());
  if (!live.length) return [];
  await loadAddedForPage(env);
  const all = live.flatMap((x) => { const plan = parse(x.answer_json), done = parse(x.done_json); return (plan.picks ?? []).filter((p) => p.state === "live").map((p) => ({ x, plan, done, p })); });
  const keys = JSON.stringify([...new Set(all.map((s) => s.p.key))]);
  const [added, held] = (await db.batch([db.prepare(FOLLOW_SQL.sources).bind(keys), db.prepare(FOLLOW_SQL.holders).bind(keys)])).map(rowsOf);
  const row = new Map(added.map((r) => [r.source_key, r])), since = new Map();
  for (const { p } of all) if (!since.has(p.key) || p.at < since.get(p.key)) since.set(p.key, p.at);
  const from = JSON.stringify([...since]), muted = await mutedSources(db);
  const [aux, coverage] = (await db.batch([db.prepare(FOLLOW_SQL.aux).bind(from), db.prepare(FOLLOW_SQL.coverage).bind(from)])).map((r) => new Map(rowsOf(r).map((x) => [x.source_key, x])));
  const reads = await lastReads(env, [...since.keys()], now).catch(() => null);
  return all.map(({ x, plan, done, p }) => {
    const a = isBuildListed(p.key) ? null : row.get(p.key) ?? null, mine = held.filter((h) => h.source_key === p.key), of = Map.groupBy(mine, (h) => h.request_id);
    const words = (of.get(x.request_id) ?? []).map((h) => h.word).filter(Boolean), whole = [...of.values()].some((l) => !l.some((h) => h.word));
    const got = [aux.get(p.key), coverage.get(p.key)], sum = (k) => got.reduce((n, g) => n + (Number(g?.[k]) || 0), 0);
    const on = !muted.has(p.key) && (!a || a.state === "live"), last = reads ? Date.parse(reads.get(p.key) ?? p.at) : null;
    const s = { request_id: x.request_id, n: p.n, title: x.title, name: a?.name ?? p.name ?? p.host ?? "This site", host: a?.host ?? p.host ?? null, since: p.at, from: countsFrom(x) === x.created_at ? null : x.made_at, said: x.say_after <= nowIso(now), on, listed: !a,
      stoppable: a ? true : prefLock(p.key) === null, every: a ? EVERY[a.lane] ?? null : null, a_day: a?.posts_a_day ?? null, words, whole, got: sum("n"), left_out: sum("left_out"), undated: sum("undated"),
      reason: plan.reason ?? null, about: plan.about ?? [], auto: Boolean(plan.auto) && !plan.asked && !done.answered && (done.offered ?? 0) < OFFERS_MAX && x.tries < REFUSED_MAX, last_read: on && last !== null && now - Math.max(last, Date.parse(a?.live_at ?? p.at)) >= QUIET_MS ? last : null, search: done.silent?.n === p.n ? done.silent.why ?? done.silent.state : null };
    const best = Math.max(...got.map((g) => g?.best ?? -1)), old = now - Date.parse(p.at) >= ASK_AFTER_MS, poor = s.got >= ASK_ROWS && sum("open") === 0 && best < LOW_BELOW;
    return { ...s, key: p.key, ask: on && s.stoppable && !done.answered && (old || poor), none_good: s.got > 0 && best < LOW_BELOW };
  });
}

// The tested place behind a source: whether words apply, and the words to tick, each with how many of the last posts have it at least.
function choicesOf(row, words) {
  if (!row) return { takes_words: true, of: 0, choices: words.map((w) => ({ word: w, posts: null, on: true })) };
  const heads = list(row.headlines_json), counted = new Map(list(row.words_json).map((w) => [w.word.toLowerCase(), w.posts]));
  // A word the analyst typed was not counted in the texts: its count is of the headlines.
  const own = new Map(countWords(words.filter((w) => !counted.has(w.toLowerCase())), heads.map((h) => ({ title: h.title, text: "" }))).map((w) => [w.word, w.posts]));
  const rest = list(row.words_json).filter((w) => !words.some((o) => o.toLowerCase() === w.word.toLowerCase())).sort((a, b) => (a.posts === 0) - (b.posts === 0) || a.posts - b.posts);
  return { takes_words: takesWords(JSON.parse(row.source_json)), of: heads.length,
    choices: [...words.map((w) => ({ word: w, posts: counted.get(w.toLowerCase()) ?? own.get(w) ?? 0, on: true })), ...rest.map((w) => ({ word: w.word, posts: w.posts, on: false }))].slice(0, Math.max(CHOICES, words.length)) };
}

// For ask.js askPage. open: the requests of the open message, each { r, search: its article's search }. ->
//   { mine: every followed source, open: for each of them, in their order,
//     { sources: its own, rule, nothing: why nothing was found, stopped: its places that the analyst had stopped (off: still), starting: the one of them that a tap has just started again } }
export async function followPage(env, { open = [], universe, now }) {
  const none = { mine: [], open: open.map(() => ({ sources: [], rule: null, nothing: null, stopped: [], starting: null })) };
  if (!copyId(env) && extendMode(env) !== "on") return none;
  try {
    const db = env.DB, all = await following(env, universe, now), bare = ({ key, ...s }) => s;
    const mine = all.filter((s) => s.said).map(bare);
    if (!open.length) return { mine, open: [] };
    const read = async (sql, ids) => (ids.length ? rowsOf(await db.prepare(sql).bind(JSON.stringify([...new Set(ids)])).all()) : []);
    const ids = (...states) => open.filter((x) => states.includes(x.search?.state)).map((x) => x.search.request_id), live = new Set(ids("live"));
    const rules = await rulesOf(db, open.map((x) => x.r)), plans = new Map((await read(FOLLOW_SQL.plans, ids("nothing", "applying"))).map((x) => [x.request_id, parse(x.answer_json)]));
    const tested = Map.groupBy(await read(FOLLOW_SQL.tested, ids("live", "nothing")), (t) => t.request_id);
    // One source can be followed for two requests, since two times: the titles are asked for from the earlier one.
    const from = new Map();
    for (const s of all) if (live.has(s.request_id) && s.left_out && !(from.get(s.key) < s.since)) from.set(s.key, s.since);
    const titles = Map.groupBy(from.size ? rowsOf(await db.prepare(FOLLOW_SQL.titles).bind(JSON.stringify([...from])).all()) : [], (t) => t.source_key);
    const places = [...plans.values()].flatMap(stoppedPlaces);
    if (places.length) await loadAddedForPage(env);
    const stopped = places.length ? await stoppedOf(db, places.map((p) => p.of)) : new Set(), place = (p) => ({ n: p.n, name: p.name ?? p.host ?? "This site", host: p.host ?? null });
    return { mine, open: open.map(({ r, search }, i) => {
      const out = { ...none.open[i], rule: rules.get(r.id) ?? null }, rows = tested.get(search?.request_id) ?? [], plan = plans.get(search?.request_id) ?? {};
      if (search?.state === "live") {
        out.sources = all.filter((s) => s.request_id === search.request_id).map((s) => ({ ...bare(s), ...choicesOf(rows.find((t) => t.n === s.n), s.words), titles: s.left_out ? titles.get(s.key) ?? [] : [] }));
      } else if (search?.state === "applying") {
        const p = (plan.picks ?? []).find((o) => o.again && o.state === "todo");
        out.starting = p ? place(p) : null;
      } else if (search?.state === "nothing") {
        out.stopped = stoppedPlaces(plan).map((p) => ({ ...place(p), off: stopped.has(p.of) }));
        out.nothing = whyNothing(plan.nothing, extendMode(env) === "on" && !plan.nothing && rows.length);
      }
      return out;
    }) };
  } catch (e) {
    console.error("ask: the sources of the page could not be read", e?.name || "Error");
    return none;
  }
}
