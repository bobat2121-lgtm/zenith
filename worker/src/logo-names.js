// Which stored logos may belong to a company, by its name (the newer look, portal-look-ring.js). A story that came through a
// feed of many companies has that feed's key, and no logo stands under it; the company the grader named often has one.
// logoKeys(name, { ticker, own }) -> the keys to try, in order: by the name, then by the ticker. A ticker on file for another
//   company than the one named is not tried. [] when nothing is left.
//   The names are the ones bundled in the Worker: the covered companies' (COVERED_NAMES) and the auxiliary sources'
//   (aux-sources.json). A key made of the name itself is tried too ("Sample Works" -> sample_works, sampleworks), so a logo
//   uploaded later under such a key needs no change here. A key on file for another company is never tried.
//   Same company: the same words without a legal ending (Inc, Ltd, AG). Or one of the two has a common last word more
//   (Robotics, Technologies, AI, Aviation) and nothing on file speaks against it: "Sample" is "Sample Robotics", but
//   "Sample Robotics" is not "Sample AI", and "Sample Vision Labs" is not "Sample". A company on file under one everyday word
//   (ORDINARY) has many namesakes: there a longer name is another company, "Summit Robotics" is not "Summit".
// Pure: no statement, no request. Which of the keys has a logo is known only to the page (GET /p/logo).
import AUX from "./aux-sources.json";
import { COVERED_NAMES } from "./rubric.generated.js";
import { LOGO_KEY_RE } from "./portal-html.js";

const LEGAL = new Set("inc incorporated corp corporation co company ltd limited llc lp llp plc pbc ag as asa ab sa se spa gmbh bv nv oy kk holding holdings".split(" "));
const COMMON = new Set("robotics technologies technology tech systems ai labs aerospace aviation airlines drones autonomy group".split(" "));
// Everyday words, first names and names of old stories that companies like to be called by.
const ORDINARY = new Set((`ace advance agility alpha alphabet amber anchor apex apollo apple arc arrow ascend ascent aspect asset atlas atom aurora axis
 azure badger beacon bear beta bird black blue bolt boost brain brave bridge bright bronze canary canopy canvas capital carbon cardinal castle catalyst cedar
 centre center chariot circle citadel clear cloud coast cobalt comet compass condor copper core crane crest crown current dash dawn delta dexterity diamond
 discovery dragon dream drift drive eagle earth echo eclipse edge element elevate ember emerald empire endeavor energy engine epic equinox evolve express
 falcon figure fire first fleet flight flock focus force forge formation fortress forward foundation frontier fusion future galaxy gamma gemini general
 genesis giant global gold gorilla granite gravity green griffin guardian harbor hawk helix hive horizon hub icon ignite impact impulse infinity insight
 intrinsic iris iron jet journey jupiter key kite kodiak lake lambda lark laser launch leap legacy liberty light lightning lincoln link lion logic lucid lunar
 magnet maple mars matrix mercury meridian merlin mesa meta metro mint mission modern momentum monarch moon motion motive mountain muse native nautilus
 navigator nest nexus nice noble north nova oak ocean olympus omega omni onyx open optimus optimum oracle orbit orchard origin orion osprey otter owl pace
 pacific palm panther paradigm paragon parallel parrot path pathfinder patriot peak pearl pegasus phantom phoenix pilot pine pinnacle pioneer pivot planet
 polar port precision prime prism progress prophet pulse pure quantum quest radiant raft rain ranger rapid raven reach red redwood regent relay reliable
 reliant rhythm ridge rise river robin rock rocket root rover royal ruby sage sapphire scale scout sea sentinel sentry serve shadow shield sierra signal
 silver simple skyline slate smart snap solar solid sonic spark spectrum speed sphere spirit spring spruce square standard star stealth steel stellar sterling
 stone storm strategy stream stride strike strive strong summit sun surge swarm swarmer swift symphony synergy target tempo tensor terra thunder tiger titan
 together torch tower trail trident trinity triton trust turbo twin union unity universal up urban valor vanguard vantage vault vector velocity venture verge
 vertex vertical victory vision vista vital volt vortex voyager vulcan wave west whale wind wing wise wolf wonder wrap zebra zenith zephyr zero zone`).split(/\s+/));
const MAX_KEYS = 8;

// The words of a name: no accents, no brackets, no legal ending. "Sample+ Robotics GmbH (private)" -> ["sample", "plus", "robotics"].
export function nameWords(raw) {
  let s = String(raw ?? "").slice(0, 200).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  for (let prev = null; prev !== s;) { prev = s; s = s.replace(/\([^()]*\)/g, " "); }
  const w = s.replace(/[.'’]/g, "").replace(/&/g, " and ").replace(/\+/g, " plus ").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
  while (w.length > 1 && LEGAL.has(w[w.length - 1])) w.pop();
  return w;
}
const coreLength = (w) => { let n = w.length; while (n > 1 && COMMON.has(w[n - 1])) n--; return n; };
const starts = (long, short) => short.every((x, i) => long[i] === x);
const agree = (a, b) => (a.length >= b.length ? starts(a, b) : starts(b, a));

// The names in one entry of the source list: "A / B" and "A, formerly B" are two; what stands in brackets is one more when it
// begins with the same word ("Sample SE (Sample Space Works, imaging)").
function namesIn(raw) {
  const text = String(raw ?? "").replace(/ partner mentions$/i, ""), out = text.replace(/\([^()]*\)/g, " ").split(/\s\/\s|,\s*formerly\s/i);
  const first = nameWords(text)[0];
  for (const [, inner] of text.matchAll(/\(([^()]*)\)/g)) for (const part of inner.split(/[,;/]/)) if (nameWords(part)[0] === first) out.push(part);
  return out.map(nameWords).filter((w) => w.length);
}

// [{ names: [[word]], keys: [key] }], one per company.
export function companiesOf(covered = COVERED_NAMES, sources = AUX.sources) {
  const all = [], byName = new Map(), byKey = new Map();
  const put = (keys, names) => {
    let c = keys.map((k) => byKey.get(k)).find(Boolean) ?? names.map((w) => byName.get(w.join(" "))).find(Boolean);
    if (!c) all.push(c = { names: [], keys: [] });
    for (const k of keys) if (!byKey.has(k)) { byKey.set(k, c); c.keys.push(k); }
    for (const w of names) if (!c.names.some((x) => x.join(" ") === w.join(" "))) { c.names.push(w); if (!byName.has(w.join(" "))) byName.set(w.join(" "), c); }
  };
  for (const [ticker, names] of Object.entries(covered ?? {})) put([ticker], (names ?? []).map(nameWords).filter((w) => w.length));
  for (const s of Object.values(sources ?? {})) {
    if (!s || (s.status !== "public" && s.status !== "private") || !s.entity) continue;
    const own = / partner mentions$/i.test(s.name ?? "") && s.affects?.length === 1 ? s.affects[0] : null; // a covered company's own logo stands there too
    put([...(own ? [own] : []), s.entity], namesIn(s.name));
  }
  return all;
}

// The company of a name, or null: none, or two that fit.
export function companyNamed(name, companies) {
  const n = nameWords(name), whole = n.join(" ");
  if (!n.length) return null;
  const exact = companies.filter((c) => c.names.some((w) => w.join(" ") === whole));
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const at = coreLength(n), core = n.slice(0, at), tail = n.slice(at);
  if (core.join("").length < 2) return null;
  const alone = core.length === 1 && ORDINARY.has(core[0]); // one everyday word on file, and more than that in the name
  const near = companies.filter((c) => c.names.some((w) => coreLength(w) === at && starts(w, core) && (!tail.length || (w.length === at ? !alone : agree(w.slice(at), tail))))
    && c.names.every((w) => w.length < at || !starts(w, core) || agree(w.slice(at), tail)));
  return near.length === 1 ? near[0] : null;
}

// A page names few companies many times: the bundled list's answers are kept.
let bundled = null;
const kept = new Map();
export function logoKeys(name, { ticker = "", own = "", companies = null } = {}) {
  if (companies) return keysFor(name, ticker, own, companies);
  const at = JSON.stringify([name, ticker, own]);
  if (!kept.has(at)) {
    if (kept.size >= 2000) kept.clear();
    kept.set(at, keysFor(name, ticker, own, bundled ??= companiesOf()));
  }
  return kept.get(at);
}
function keysFor(name, ticker, own, companies) {
  const words = nameWords(name), named = companyNamed(name, companies);
  const c = named ?? (ticker ? companies.find((x) => x.keys.includes(ticker)) : null) ?? null;
  const slugs = (w) => (w.length ? [w.join("_"), w.join("")] : []);
  const other = (k) => companies.some((x) => x !== c && x.keys.includes(k));
  const keys = [...(named?.keys ?? []), ...slugs(words), ticker, ...(c?.keys ?? []), ...(c?.names ?? []).flatMap(slugs)];
  return [...new Set(keys)].filter((k) => k && k !== own && !other(k) && LOGO_KEY_RE.test(k)).slice(0, MAX_KEYS);
}
