// The words that decide which graded stories the last check asks about (act-raise.js). They never decide a grade: a word
// too many costs one more story to read, a missing one costs the question, so keep the lists wide.
// A story is asked about when it holds a PRODUCT word anywhere, and one DONE and one LAW word together: both in its title,
// headline and first HEAD characters, or both in one sentence. Whole words, any case, accents ignored; "*" stands for any
// ending. A private copy leaves the product word out (products: false), because the list names what one analyst follows.
export const TEXT_MAX = 4_000;
export const HEAD = 600;

const DONE = `passes passed approves approved adopt adopts adopted enacts enacted sign signs signed final finalise finalises finalised finalize
 finalizes finalized,take effect,takes effect,taking effect,took effect,effective,in force,into force,impose imposes imposed imposing
 ban bans banned banning bar bars barred prohibit prohibits prohibited prohibiting outlaw outlaws outlawed restrict restricts restricted
 restricting curb curbs,rein in,reins in,tightens tightened expands expanded eases eased lifts lifted allow allows allowed legalise
 legalises legalised legalize legalizes legalized authorise authorises authorised authorize authorizes authorized mandate mandates
 mandated mandating requires required start starts begin begins unanimously,voice vote,override overrides overridden restring* exigir
 exigira prohibe issues issued extends extended introduces introduced`;
const LAW = `law laws legislation bill bills act acts statute statutes rule rules regulation regulations order orders proclamation decree
 control controls export exports exportaci* license licence licenses licences licensed licenced licensing licencing licencia tariff tariffs
 import imports moratorium requirement requirements resolution senate house congress parliament assembly legislature lawmakers commission
 governor ministry restriction restrictions oversight,federal register`;
const PRODUCT = `drone drones uas uav uavs unmanned uncrewed quadcopter quadcopters c-uas robot* humanoid humanoids quadrup* autonom*
 self-driving driverless vehicle vehicles car cars truck trucks av avs aviation aircraft airspace bvlos evtol satellite satellites spectrum
 space chip chips semiconductor semiconductors gpu gpus,data center,data centers,data centre,data centres,ai,artificial intelligence,cloud
 surveillance camera cameras,license plate,facial recognition,weapon weapons taser tasers police defense defence pentagon military ndaa
 funding bitcoin crypto* stablecoin stablecoins,digital asset,digital assets,voice chatbot chatbots telecom* battery batteries motor motors
 sensor sensors lidar delivery`;

const PHRASES = /^(?:(?:takes?|taking|took) effect|in(?:to)? force|reins? in|voice vote|federal register|data cent(?:er|re)s?|artificial intelligence|license plate|facial recognition|digital assets?)$/;
// A list as one pattern: commas and spaces part the words, and a part that is a known phrase stays whole.
function pattern(list) {
  const terms = list.split(",").map((s) => s.replace(/\s+/g, " ").trim()).flatMap((s) => (PHRASES.test(s) ? [s] : s.split(" "))).filter(Boolean);
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.map((t) => t.replace(/\*$/, "[a-z0-9]*").replace(/ /g, "\\s+")).join("|")})(?![\\p{L}\\p{N}])`, "u");
}
const DONE_RE = pattern(DONE), LAW_RE = pattern(LAW), PRODUCT_RE = pattern(PRODUCT);

// Plain lower-case letters: accents off, so one spelling of a word is enough.
export const plain = (s) => String(s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const both = (s) => DONE_RE.test(s) && LAW_RE.test(s);

export function wordsMatch({ title, headline, text }, { products = true } = {}) {
  const body = plain(String(text ?? "").slice(0, TEXT_MAX)), top = `${plain(title)}\n${plain(headline)}\n`;
  if (products && !PRODUCT_RE.test(top + body)) return false;
  return both(top + body.slice(0, HEAD)) || body.split(/(?<=[.!?])\s+|\n+/).some(both);
}
