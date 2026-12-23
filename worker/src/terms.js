// The words (terms) of a source: which of its rows a copy gets. One match is enough. The feed tests a subscription's
// words with this code (feed/src/terms.js re-exports it), and a copy the words of a source it added (source-lists.js).
//
// Term and text are brought to one form, and a term matches there as whole words, with an optional s or es at its end:
//   &amp; is &; compatibility forms, accents and capitals make no difference; soft hyphens and apostrophes are deleted;
//   & is the word "and"; every other sign is a space.
// So "Tst Inc." finds "TST, Inc", "A&B" finds "A and B", "Synthco" finds "Synthco's" and never "Synthcolor".
// Three kinds of term go their own way:
//   robot*   a stem: any ending.
//   Han, Kana, Hangul   anywhere in the text's form, because these scripts put no space between words.
//   C++, 50% a term that would lose a sign with a meaning (any but a dot, dash, comma, bracket or leading $), or all of
//            itself, is looked for as it is written, capitals aside.
// There is no shortest length: a short word is its author's to choose.
const unescape = (v) => v.replace(/&amp;/gi, "&");
// The trade and service marks would come apart into the letters TM and SM, and a raised digit, which marks a footnote,
// into a digit of the word before it: they are signs, as the registered mark is.
const letters = (v) => unescape(v).replace(/[\u2122\u2120\u00b9\u00b2\u00b3\u2070\u2074-\u2079]/g, "\u00ae").normalize("NFKD").replace(/\p{M}+/gu, "").normalize("NFC").toLowerCase()
  .replace(/[\u00ad'\u2018\u2019\u02bc]/g, "");
// Letters and digits in words, one space between and around them: a whole word is that word with its two spaces.
export const formOf = (v) => ` ${letters(v).replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LOSES = /[^\p{L}\p{N}\s&.,\p{Pd}\p{Ps}\p{Pe}]/u; // a sign that says something

// One term as a test of { form, plain }: the text's form, and the text as written in small letters.
function matcher(term) {
  const stem = term.endsWith("*"), body = (stem ? term.slice(0, -1) : term).trim();
  const word = formOf(body).trim();
  if (!word || LOSES.test(letters(body).trim().replace(/^\$/, ""))) {
    const written = unescape(body || term).toLowerCase();
    return (t) => t.plain.includes(written);
  }
  if (NO_SPACES.test(word)) return (t) => t.form.includes(word);
  const start = ` ${word}`;
  if (stem) return (t) => t.form.includes(start);
  return (t) => t.form.includes(start) && [" ", "s ", "es "].some((end) => t.form.includes(start + end));
}

// A subscription's terms_json as a test of a row, or null for everything (none set, or a value that cannot be read).
export function termsOf(json) {
  let list;
  try { list = JSON.parse(json ?? "null"); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const tests = list.filter((t) => typeof t === "string").map((t) => t.trim()).filter(Boolean).map(matcher);
  if (!tests.length) return null;
  return (row) => {
    // The title and the text each keep their own form, so no match runs from the one into the other.
    const parts = [row.title, row.body].filter(Boolean).map(String);
    const text = { form: parts.map(formOf).join("\n"), plain: parts.map((p) => unescape(p).toLowerCase()).join("\n") };
    return tests.some((test) => test(text));
  };
}
