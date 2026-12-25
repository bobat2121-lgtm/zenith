// The gate of the Recommendations page (switch RECS_GATE): which open suggestions stand on the page and which wait in the
// closed list at its foot. Plain functions over stored facts: no statement, no fetch, no write. Nothing is deleted, and the
// rule is worked out again on every opening, so a new story, a purchase or an owner's number moves a name by itself.
//
// Step 1, foldOf: what is no new company to follow goes to a group of the closed list; the first match wins.
//   links     a link between two names already followed (kind edge)
//   places    a city or county agenda (kind legistar)
//   noname    any other kind that is not a company, or a name made of legal endings only
//   followed  its name is a search term of a sheet, has its own source, or is followed under any of its names
//   public    a public buyer or agency
//   lenders   a lender, a fund or a legal agent
// Step 2, doorOf: the first door that opens puts the name on the page; none open: "not enough yet".
//   owned     a covered company bought it or is buying it: the stored relation, an SEC filing, or a covered acquisition story
//   covered   named in a covered story of 80 or more, or in two stories of 70 or more over a week apart, one of them covered
//   yours     in a story the owner gave 70 or more
//   rival     its own contract, program award, financing or listing, 70 or more, that touches 2 or more covered names
//   big       its own story of 75 or more that states an amount of money
// A number the owner gave replaces the grade, up or down; a label without a number counts for nothing. A covered story whose
// `named` is empty does not name the covered company, so it opens neither owned nor covered.
// Doors are tried in the order owned, big, covered, yours, rival; the page lists them owned, covered, yours, rival, big.
//
// The words on the card claim a purchase only when the stored relation or a filing says so (doorOf's claim): a purchase story may
// also be about an investment, an adviser, or someone who buys the covered company.
//
// A story: { ref, own (its graded entity is this name), covered, id, at, grade, typed (the owner's number or null), event,
//   ticker (a covered story graded for two companies is one story for each, with that company's grade and number), named (false: does not name the covered company), text (title, headline and reason), touches ([ticker]), ... }.
// Imports ./lib.js only.
import { dedupeKey, LEGAL_SUFFIXES } from "./lib.js";

export const gateOn = (env) => String(env?.RECS_GATE ?? "").trim().toLowerCase() === "on";

export const BIG = 75, COVERED_AT = 80, STRONG = 70, YOURS = 70, TOUCHES = 2;
const DAY = 86_400_000;
export const APART = 7 * DAY, NEW_FOR = 7 * DAY;
export const DOORS = Object.freeze(["owned", "covered", "yours", "rival", "big"]); // the order on the page
export const GROUPS = Object.freeze([["waiting", "Not enough yet"], ["public", "Public buyers and agencies"], ["links", "Links between names you already follow"],
  ["followed", "Already followed or searched"], ["places", "Cities and counties"], ["lenders", "Lenders, funds and legal agents"], ["noname", "Not a company name"]]);
const RIVAL_EVENTS = new Set(["contract", "program_award", "financing", "ipo"]);

const ENDINGS = new Set(LEGAL_SUFFIXES);
const PUBLIC_RE = /\b(army|navy|naval|air force|marine corps|coast guard|armed forces|bundeswehr|special operations command|africa command|jiatf|department|ministry|agency|administration|government|commissariat|county|city of|district|police|sheriff|council|nhs|nasa|noaa|eumetsat|unmas|association|university|school)\b/i;
const LENDER_RE = /\b(capital|funds?|advisors?|asset management|representative services|brookfield)\b/i;
// An amount of money: a number with a currency sign, code or word. "50 million boxes" is none, nor is "Euro 7" or "CAD 2026": a
// code before a number needs a size word or a long number, and a word that can mean something else ("won", "pounds") a size word.
const SIZE = "(?:thousand|million|billion|trillion|mn|bn|tn|[kmb]|crore|lakh)", CODE = "(?:usd|eur|euros?|gbp|chf|sek|nok|dkk|pln|cny|rmb|jpy|krw|inr|twd|sgd|hkd|aud|cad|nzd|ils|aed|brl)";
const MONEY_RE = new RegExp([`[$€£¥₩₹]\\s?\\d`, `\\d[\\d.,]*\\s?${SIZE}?\\s?[€£¥₩]`, `\\b${CODE}\\s?(?:\\d[\\d.,]*\\s?${SIZE}\\b|\\d{1,3}(?:,\\d{3})+|\\d{5,})`,
  `\\d[\\d.,]*\\s?(?:dollars|euros|yuan|yen|usd|eur|gbp|rmb)\\b`,
  `\\d[\\d.,]*[\\s-]?${SIZE}[\\s-](?:(?:u\\.?s\\.?|canadian|australian|singapore|hong kong|taiwan)\\s)?(?:dollars?|yuan|yen|won|francs?|kron(?:or|er|a)|rupees|zloty|shekels|pounds(?!\\s(?:of|per)\\b)|${CODE})\\b`].join("|"), "i");
export const hasMoney = (text) => MONEY_RE.test(String(text ?? ""));

const wordsIn = (key, part) => ` ${key} `.includes(` ${part} `);
const ms = (at) => { const t = Date.parse(at ?? ""); return Number.isFinite(t) ? t : 0; };
export const valueOf = (s) => s.typed ?? s.grade ?? 0;

// followedKeys(names) -> the set foldOf reads: every name followed today, as dedupe keys.
export const followedKeys = (names) => new Set(names.map(dedupeKey).filter(Boolean));
// Followed under this name, either side of "DBA", or a followed name of 5 letters or more at its start.
export function isFollowed(name, followed) {
  if (followed.has(dedupeKey(name))) return true;
  for (const part of String(name).split(/\s+DBA\s+/i).map(dedupeKey)) {
    if (followed.has(part)) return true;
    const w = part.split(" ");
    for (let n = w.length - 1; n > 0; n--) { const q = w.slice(0, n).join(" "); if (q.length >= 5 && followed.has(q)) return true; }
  }
  return false;
}

// row: a recommendation as portal-recs.js reads it, with its expansion candidate's relation, known and about.
// facts: { covered: Set of tickers, sourceKeys: [key], followed: Set, agencies: Set of keys, linked: Map(ticker -> [key]) }
// -> a group of the closed list, or null: a company the doors decide on.
export function foldOf(row, facts) {
  if (row.kind === "edge") return "links";
  if (row.kind === "legistar") return "places";
  const key = dedupeKey(row.name), words = key.split(" ");
  if (row.kind !== "entity" || words.every((w) => !w || ENDINGS.has(w))) return "noname";
  if (/"sheet_term:/.test(row.known ?? "")) return "followed";
  const covered = facts.covered.has(row.subject);
  if (covered && words[0].length >= 5 && facts.sourceKeys.some((k) => k.endsWith(`_${words[0]}`))) return "followed";
  if (isFollowed(row.name, facts.followed) || row.proposal?.entity?.entity_key || row.proposal?.ambiguous) return "followed";
  if (covered && (facts.linked.get(row.subject) || []).some((k) => k.length >= 4 && wordsIn(key, k))) return "followed";
  if (PUBLIC_RE.test(row.name) || row.relation === "award" || facts.agencies.has(key)) return "public";
  return LENDER_RE.test(row.name) ? "lenders" : null;
}

const oldest = (list) => list.reduce((a, b) => (a && ms(a.at) <= ms(b.at) ? a : b), null);
const best = (list) => list.reduce((a, b) => (a && (valueOf(a) > valueOf(b) || (valueOf(a) === valueOf(b) && ms(a.at) >= ms(b.at))) ? a : b), null);

// -> { door, story (the one that opened it), at (when it did), by (every story that would open it now), claim?, two? } or null.
// claim, for owned: filing, bought or part (a unit of the covered company) say who bought whom; buyer: it is the one that buys the
// covered company; none: only a story opened the door.
export function doorOf(row, stories, facts) {
  const named = stories.filter((s) => s.covered && s.named !== false);
  if (facts.covered.has(row.subject)) {
    const filing = oldest((row.triggers || []).filter((t) => t?.trigger === "sec_201" || t?.trigger === "sec_2_1_signed"));
    const deals = named.filter((s) => s.event === "acquisition"), deal = oldest(deals);
    if (filing) return { door: "owned", story: stories.find((s) => s.ref === filing.ref) || null, at: filing.at, by: deals, claim: "filing" };
    if (deal || row.relation === "acquired" || row.relation === "subsidiary") {
      const story = deal || oldest(named) || null;
      return { door: "owned", story, at: story?.at ?? row.created_at, by: deal ? deals : named, claim: { acquired: "bought", subsidiary: "part", acquirer: "buyer" }[row.relation] ?? null };
    }
  }
  const own = stories.filter((s) => s.own), opens = (door, by) => { const story = oldest(by); return story && { door, story, at: story.at, by }; };
  const first = opens("big", own.filter((s) => valueOf(s) >= BIG && hasMoney(s.text))) || opens("covered", named.filter((s) => valueOf(s) >= COVERED_AT));
  if (first) return first;
  // Two strong stories, the first and the last over a week apart: the door opened with the one that made it so.
  const strong = stories.filter((s) => valueOf(s) >= STRONG && (!s.covered || s.named !== false)).sort((a, b) => ms(a.at) - ms(b.at));
  for (const [i, s] of strong.entries()) {
    const covered = strong.slice(0, i + 1).filter((x) => x.covered);
    if (covered.length && ms(s.at) - ms(strong[0].at) > APART) return { door: "covered", story: covered.at(-1), at: s.at, by: strong, two: true };
  }
  return opens("yours", stories.filter((s) => (s.typed ?? 0) >= YOURS))
    || opens("rival", own.filter((s) => valueOf(s) >= STRONG && RIVAL_EVENTS.has(s.event) && s.touches.length >= TOUCHES));
}

// The best story to show: of those that open the door, so that it bears out the reason given; else one that names the covered
// company before one that does not.
export const bestStory = (stories, door = null) => best(door?.by || []) || best(stories.filter((s) => s.named !== false)) || best(stories);

// Whether two names are one deal: one name begins with the other, or a stored description names the other.
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = (about, name) => Boolean(about) && dedupeKey(name).length >= 4 && new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, "u").test(about);
const begins = (a, b) => dedupeKey(b.row.name) === dedupeKey(a.row.name) || dedupeKey(b.row.name).startsWith(`${dedupeKey(a.row.name)} `);
const sameCard = (a, b) => begins(a, b) || begins(b, a) || names(a.row.about, b.row.name) || names(b.row.about, a.row.name);

const rank = (a, b) => DOORS.indexOf(a.open.door) - DOORS.indexOf(b.open.door) || (b.best ? valueOf(b.best) : 0) - (a.best ? valueOf(a.best) : 0)
  || ms(b.open.at) - ms(a.open.at) || a.row.id - b.row.id;

// gateList(rows, facts, storiesOf, now) -> { cards: [[entry, ...]], groups: Map(group -> [entry]) }. Every row is in exactly one
// place. entry: { row, best, open: { door, story, at } | null, fresh }. The first entry of a card names it.
export function gateList(rows, facts, storiesOf, now) {
  const open = [], groups = new Map(GROUPS.map(([g]) => [g, []]));
  for (const row of rows) {
    const stories = storiesOf(row), fold = foldOf(row, facts), door = fold ? null : doorOf(row, stories, facts);
    const entry = { row, best: bestStory(stories, door), open: door, fresh: Boolean(door) && now - ms(door.at) < NEW_FOR };
    if (door) open.push(entry);
    else groups.get(fold || "waiting").push(entry);
  }
  for (const list of groups.values()) list.sort((a, b) => (b.best ? valueOf(b.best) : 0) - (a.best ? valueOf(a.best) : 0) || a.row.id - b.row.id);
  const cards = [];
  for (const e of open) {
    const mine = cards.filter((c) => c.some((x) => sameCard(x, e)));
    const card = [e, ...mine.flat()];
    for (const c of mine) cards.splice(cards.indexOf(c), 1);
    cards.push(card);
  }
  // The name the others' descriptions speak of names the card; else the longer of two that begin alike.
  for (const c of cards) {
    const spoken = (e) => c.filter((x) => x !== e && names(x.row.about, e.row.name)).length;
    c.sort((a, b) => spoken(b) - spoken(a) || dedupeKey(b.row.name).length - dedupeKey(a.row.name).length || rank(a, b));
  }
  const top = (c) => [...c].sort(rank)[0];
  cards.sort((a, b) => rank(top(a), top(b)));
  return { cards, groups };
}
