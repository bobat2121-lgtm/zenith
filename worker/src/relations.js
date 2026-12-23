// Phase 3: the one relationship module. Who is whose competitor, the peer sign
// map, the key-account lists, the industry links, and the one placement rule
// that says whether a graded row is a competitor row for a ticker, an industry
// row, or neither. The Competitors and Industry views, the Company page's rivals
// section and the brief's competitor and industry sections all read it, so they
// cannot disagree on a row.
//
// The only reader of relations.generated.js (written by
// scripts/build-relations.mjs from rubric/peers.json, rubric/key-accounts.json
// and registry/rivals.json). Phase 4 swaps loadRelations' body for the registry
// (one indexed read, then async); callers already `await` it, so none changes.
// Read-time only: nothing here changes a score, a band or what the grader sees.
import { RELATIONS_VERSION, RELATIONS } from "./relations.generated.js";
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";
import { MATCH, INDUSTRY } from "./rubric.generated.js";
import { phraseRegex, NOT_OWN_NEWS_ROLES } from "./lib.js";
import { isRecordSource } from "./records.js";
import { onList } from "./source-lists.js";

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
const DIRECTIONS = new Set(["-", "+", "±"]);
const normDirection = (d) => (typeof d === "string" ? d.trim().replace(/−/g, "-") : null);

// A peer note's listed ticker, as the registry bundle reads one from a name
// (scripts/registry-bundle.mjs tickerOf): "(NYSE: T)" (an exchange prefix), else
// a bare "(T)" at the end of the name. null when the name gives none.
const PEER_EXCHANGE_RE = /(?:^|\(|\s)(?:ex-)?(?:NYSE(?: American)?|NASDAQ|Nasdaq|OTCQB|OTCQX|TSXV?|ASX|Cboe|LSE|HKEX|TSE)\s*:\s*([A-Z][A-Z0-9.]{0,9})\b/;
const PEER_BARE_RE = /\(([A-Z]{2,6})\)\s*$/;
export const peerTicker = (name) => {
  const s = typeof name === "string" ? name : "";
  return PEER_EXCHANGE_RE.exec(s)?.[1] ?? PEER_BARE_RE.exec(s)?.[1] ?? null;
};
// Coverage roles whose rows are about another company or a program, never the
// routed ticker's own news (readThrough).
// (lib.js NOT_OWN_NEWS_ROLES; lib.js ownNewsSql is the same test in SQL.)
const NOT_OWN_NEWS = new Set(NOT_OWN_NEWS_ROLES);

// "A,B" or ["A","B"] -> the covered tickers, in that order, without repeats.
function tickerList(v, covered) {
  const list = Array.isArray(v) ? v : String(v ?? "").split(",");
  const out = [];
  for (const x of list) {
    const t = String(x ?? "").trim();
    if (covered.has(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

// The grade's reads_through (a JSON string, a parsed list, or the row's own
// `reads` list) -> [{ticker, direction}] for covered tickers. A malformed
// value gives [] and never throws.
function readsOf(row, covered) {
  let raw = row?.reads ?? row?.reads_through ?? null;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { raw = null; }
  }
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw) {
    const ticker = typeof r === "string" ? r : r?.ticker;
    if (!covered.has(ticker) || out.some((x) => x.ticker === ticker)) continue;
    const direction = normDirection(typeof r === "string" ? null : r?.direction);
    out.push({ ticker, direction: DIRECTIONS.has(direction) ? direction : null });
  }
  return out;
}

function build(deps) {
  const rel = deps.relations ?? RELATIONS;
  const covered = deps.covered ?? COVERED;
  const aux = deps.aux ?? AUX;
  const match = deps.match ?? MATCH;
  const industry = deps.industry ?? INDUSTRY;
  const isRecord = deps.isRecordSource ?? isRecordSource;
  const tickers = [...(covered.tickers || [])];
  const universe = new Set(tickers);
  const sources = aux.sources || {};
  const counterparty = covered.counterparty || {};
  const peers = rel.peers || {};
  const auxEntities = new Set(Object.values(sources).map((s) => s?.entity).filter(Boolean));

  // A source key -> its entity (aux-sources.json), else the key itself.
  const entityOf = (key) => (own(sources, key) && sources[key]?.entity) || key;
  // Name and status of an entity: the peer note, else its aux entry.
  const describe = (entity, key) => {
    if (own(peers, entity)) return { name: peers[entity].name, status: peers[entity].status ?? null };
    const a = own(sources, entity) ? sources[entity] : own(sources, key) ? sources[key] : null;
    return { name: a?.name ?? entity, status: a?.status ?? null };
  };
  const peerSign = (entity, t) => (own(peers, entity) ? (peers[entity].reads || []).find((r) => r.ticker === t)?.direction : null) || null;
  // A tag_affects source (the catalog flag on its counterparty or aux entry, as placeAux reads it).
  const tagDrain = (key) => counterparty[key]?.tag_affects === true || (own(sources, key) && sources[key]?.tag_affects === true);

  // Covered peers: a peer entry whose name gives a covered ticker ("Name (T)",
  // or "(NYSE: T)": peerTicker). That company's own news is graded on Coverage
  // under T, and Auxiliary never stores it (ingest.js coverageOwner), so its
  // read-throughs come from its Coverage rows instead (readThrough). The first
  // entry naming T wins; a read to T itself is left out.
  const coveredPeer = new Map(); // T -> { entity, reads: [{ticker, direction}] }
  const coveredPeerEntity = new Set();
  for (const [key, p] of Object.entries(peers)) {
    const t = peerTicker(p?.name);
    if (!t || !universe.has(t) || coveredPeer.has(t)) continue;
    const reads = (p.reads || []).filter((r) => universe.has(r?.ticker) && r.ticker !== t && DIRECTIONS.has(r.direction));
    coveredPeer.set(t, { entity: key, reads });
    coveredPeerEntity.add(key);
  }
  // The read-through of one Coverage row: the covered peer's entity and reads,
  // when the row is that company's own news under its primary grade: an own
  // lane or key-account row (not a rival's, a program's or an outlet's: those
  // are about someone else), graded (or waiting) for its own ticker. Else null.
  // Rows come as views.js (ticker = the item's, grade_ticker), brief.js
  // (item_ticker, ticker = the grade's) or company.js Q1 (ticker, grade_ticker) give them.
  function readThrough(row) {
    const item = row?.item_ticker ?? row?.ticker;
    const grade = row?.grade_ticker ?? row?.ticker ?? item;
    if (!item || grade !== item || NOT_OWN_NEWS.has(row?.role)) return null;
    const p = coveredPeer.get(item);
    return p && p.reads.length ? { entity: p.entity, reads: p.reads.map((r) => ({ ...r })) } : null;
  }

  const comp = new Map();
  for (const t of tickers) {
    const m = new Map();
    const add = (entity, key, via) => {
      if (!entity) return;
      let e = m.get(entity);
      if (!e) {
        // A covered peer is watched through its Coverage lane (its aux source left with the sync).
        e = { ...describe(entity, key), direction: peerSign(entity, t) || "-", via: [], watched: auxEntities.has(entity) || coveredPeerEntity.has(entity) };
        m.set(entity, e);
      }
      if (!e.via.includes(via)) e.via.push(via);
    };
    for (const [key, p] of Object.entries(peers)) if ((p.reads || []).some((r) => r.ticker === t)) add(key, key, "peers");
    for (const key of rel.rivals?.[t] || []) add(entityOf(key), key, "rivals");
    // Phase 5 (wide net): a tag_affects rival (a drain of articles about many rivals, keyed on the flag)
    // is a feed, not a competitor entity of every ticker it affects (scripts/registry-bundle.mjs gives it
    // no edges, so the registry's parity agrees). Its rows place by their own stored affects (placeAux
    // rule 1), and it still counts as a rival source (rivalSourceCount).
    for (const [key, cp] of Object.entries(counterparty)) {
      if (cp?.role === "rival" && (cp.affects || []).includes(t) && !tagDrain(key)) add(entityOf(key), key, "counterparty");
    }
    comp.set(t, m);
  }

  const peerMapObj = {};
  for (const [t, m] of comp) for (const [entity, e] of m) (peerMapObj[entity] ??= {})[t] = e.direction;

  const rivalKeys = new Map(tickers.map((t) => [t, new Set([
    ...(rel.rivals?.[t] || []),
    ...Object.entries(counterparty).filter(([, cp]) => cp?.role === "rival" && (cp.affects || []).includes(t)).map(([k]) => k),
  ])]));

  const regexCache = new Map();
  const regexes = (t) => {
    if (!regexCache.has(t)) regexCache.set(t, { company: phraseRegex(match?.[t]?.terms), account: phraseRegex(match?.[t]?.accounts) });
    return regexCache.get(t);
  };
  const found = (re, text) => (re ? (re.exec(String(text ?? ""))?.[0] ?? null) : null);

  // "twin:<role>" (a covered.json counterparty key), "sec_feed" (edgar_* or an
  // aux sec entry: a company's own SEC feed), "register" (records.js
  // isRecordSource), or null.
  function sourceClass(key) {
    const k = String(key ?? "");
    if (!k) return null;
    if (own(counterparty, k)) return `twin:${counterparty[k]?.role || "counterparty"}`;
    if (k.startsWith("edgar_") || (own(sources, k) && sources[k]?.sec === true)) return "sec_feed";
    if (isRecord(k)) return "register";
    return null;
  }

  const tickersOfEntity = (entity) => Object.entries(peerMapObj[entity] || {}).map(([ticker, direction]) => ({ ticker, direction }));
  const inOrder = (set) => tickers.filter((t) => set.has(t));

  // The placement rule for an aux row; first match wins. `reads` = the grade's
  // reads_through tickers that are covered.
  function placeAux(row) {
    const key = row?.source_key;
    const cls = sourceClass(key);
    const entity = row?.entity_key || (key ? entityOf(key) : null);
    const reads = readsOf(row, universe).map((r) => r.ticker);
    const status = row?.status ?? (own(sources, key) ? sources[key]?.status : null);
    const competitorsBy = () => inOrder(new Set([...tickersOfEntity(entity).map((x) => x.ticker), ...reads]));
    // 1. A counterparty twin follows its role: rival -> its affects tickers;
    //    program -> Industry; customer, relationship, index_event -> neither
    //    (the Company page's key accounts own them).
    //    Phase 5: a tag_affects rival twin lists under the row's own stored
    //    affects (already narrowed to its tag at ingest), never the source's
    //    affects; a media twin (an outlet) skips this rule and goes on at 2.
    const role = cls?.startsWith("twin:") ? cls.slice(5) : null;
    if (role && role !== "media") {
      if (role === "rival") {
        const tagged = counterparty[key]?.tag_affects === true || (own(sources, key) && sources[key]?.tag_affects === true);
        return { competitors: inOrder(new Set(tickerList(tagged ? row?.affects : counterparty[key]?.affects, universe))), industry: false };
      }
      return { competitors: [], industry: role === "program" };
    }
    // 2. A program source or a register -> Industry.
    if (status === "program" || cls === "register") return { competitors: [], industry: true };
    // 3. A company's own SEC feed -> Competitors where the entity is a
    //    competitor or the grade reads through; else neither.
    if (cls === "sec_feed") return { competitors: competitorsBy(), industry: false };
    // 4. An entity that is a competitor of T, or a grade that reads through T.
    const c = competitorsBy();
    if (c.length) return { competitors: c, industry: false };
    // 5. Industry media -> Industry. A coverage-subject filter (a search about
    //    a covered company) is never industry news (6), except an outlet's own
    //    twin (source role media), which is industry news unless 3-4 made it a
    //    competitor row.
    if (status === "media" && (!row?.coverage_subject || role === "media")) return { competitors: [], industry: true };
    // 6. Everything else: neither.
    return { competitors: [], industry: false };
  }

  return {
    basis: rel.basis ?? "files",
    version: deps.version ?? RELATIONS_VERSION,
    tickers,
    // Map(entity_key -> {name, status, direction, via, watched}); a fresh copy.
    competitorsOf(t) {
      const m = comp.get(t);
      return new Map([...(m || [])].map(([k, e]) => [k, { ...e, via: [...e.via] }]));
    },
    // { entity_key: { T: "-" | "+" | "±" } }; a fresh copy.
    peerMap() {
      return Object.fromEntries(Object.entries(peerMapObj).map(([k, v]) => [k, { ...v }]));
    },
    tickersOfEntity,
    rivalSourceCount: (t) => rivalKeys.get(t)?.size ?? 0,
    keyAccountsOf: (t) => (rel.key_accounts?.[t] || []).map((e) => ({ name: e.name, kind: e.kind ?? null })),
    keyAccountIn: (t, text) => found(regexes(t).account, text),
    companyIn: (t, text) => found(regexes(t).company, text),
    industryLinksOf: (t) => Object.entries(industry?.[t] || {}).map(([id, v]) => ({ id, core: v?.core === true })),
    sourceClass,
    placeAux,
    // Covered peers (see readThrough): the covered peer of ticker P, as { entity, reads }, or null;
    // the covered tickers that are covered peers; and the ones whose reads include T.
    coveredPeerOf: (p) => (coveredPeer.has(p) ? { entity: coveredPeer.get(p).entity, reads: coveredPeer.get(p).reads.map((r) => ({ ...r })) } : null),
    coveredPeerTickers: () => tickers.filter((p) => coveredPeer.get(p)?.reads.length),
    coveredPeersReadingTo: (t) => tickers.filter((p) => coveredPeer.get(p)?.reads.some((r) => r.ticker === t)),
    readThrough,
    // The one rivals rule. coverage: the grade ticker when role = 'rival'; a
    // covered peer's own row (readThrough), the tickers its peer entry reads
    // through to, as the peer's aux rows were placed before it was covered;
    // aux: placeAux(row).competitors.
    rivalTickers(row, pipeline) {
      if (pipeline === "coverage") {
        const t = row?.grade_ticker ?? row?.ticker;
        if (row?.role === "rival") return universe.has(t) ? [t] : [];
        return inOrder(new Set((readThrough(row)?.reads || []).map((r) => r.ticker)));
      }
      if (pipeline === "aux") return placeAux(row).competitors;
      throw new TypeError(`rivalTickers: pipeline must be "coverage" or "aux", not ${JSON.stringify(pipeline)}`);
    },
  };
}

const bundled = onList(() => build({}));
// Built once per isolate from the bundles, and again when a copy added a source; `deps` injects synthetic maps in
// tests ({ relations, version, covered, aux, match, industry, isRecordSource })
// and is never cached. Callers `await` it (phase 4 makes it async).
export function loadRelations(deps = {}) {
  if (deps && Object.keys(deps).length) return build(deps);
  return bundled();
}
