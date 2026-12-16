// ASK (Worker setting): on | off. Unset, empty or anything else = off: no Ask tab, 404 on its routes, and no statement
// names an ask table. Pure, so the portal and the routes can read it without reaching ask.js.
export const askOn = (env) => /^on$/i.test(String(env?.ASK ?? "").trim());

// The kinds a form may send, and the text limits (characters) of its fields.
export const ASK_KINDS = Object.freeze(["find", "miss", "grade", "source", "list", "question"]);
export const ASK_MAX = Object.freeze({ input: 2000, title: 300, why: 1000, entity: 80 });
