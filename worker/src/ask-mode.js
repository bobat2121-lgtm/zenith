// ASK (Worker setting): on | off. Unset, empty or anything else = off: no Ask tab, 404 on its routes, and no statement
// names an ask table. Pure, so the portal and the routes can read it without reaching ask.js.
const word = (v) => String(v ?? "").trim().toLowerCase();
export const askOn = (env) => word(env?.ASK) === "on";
// ASK_EXTEND: off | soon | on; anything else = off. Whether a request may ask for more news like its article. soon: the
// request keeps the wish and nothing looks yet. Reading, the analyst's grade and the move to Coverage do not ask it.
export const extendMode = (env) => (["soon", "on"].includes(word(env?.ASK_EXTEND)) ? word(env.ASK_EXTEND) : "off");
// ASK_EXAMPLES: on | off; anything else = off. On: the analyst's grade on a sent article is filed as a correction once Zenith has
// graded it (ask-file.js), and the label routes carry the sent articles and the kept rules (ask-examples.js). Off: grades and
// reasons are saved and go nowhere, and the first tick after it goes on files them.
export const examplesOn = (env) => word(env?.ASK_EXAMPLES) === "on";
// ASK_TEXT: on | off; anything else = off. Off: no text the analyst sent, pasted or as a PDF, reaches the grader. It is kept on its
// request, and the article is graded on its page, or on its headline when Zenith cannot read that. On: a sent text comes before the
// page, unless it is too short to be the article.
export const textsOn = (env) => word(env?.ASK_TEXT) === "on";

// The kinds a form may send, and the text limits (characters) of its fields. miss without a request is "Send": one article,
// looked up and added in one call. sent: a pasted article.
export const ASK_KINDS = Object.freeze(["find", "miss", "grade", "list"]);
export const ASK_MAX = Object.freeze({ input: 2000, title: 300, why: 480, grade_why: 480, entity: 80, sent: 200_000 });
