// The config of the two kinds of row whose settings are checked here, before the pool sees the row:
//   json      an official list in JSON. title and link are needed: the name of a value of a list row ("agency.name",
//             "names.0"), or a text with such names in it ("https://www.example.com/case/{id}"). list: where the list is
//             ("data.items"; left out: the answer itself). date: the name of the value that holds it. emptyOk: true when an
//             empty answer is a quiet day.
//   sitemap   a website's own site map. It takes no setting.
// These are the rules of the collector's admission for a source that is asked for by name (news-monitor src/pool/admission.js
// checkRow and rows.js), which also refuses a setting nobody reads. test/copy-readers.test.js holds the two against each other:
// change them together. The address is the pool's own to judge, as for every other kind (pool.mjs).
export const SETTINGS = Object.freeze({ json: ["list", "title", "link", "date", "emptyOk"], sitemap: [] });
const TEXT_MAX = 300;
const VALUE = /^[^.{}\s]+(?:\.[^.{}\s]+)*$/;
// With a name in it, a link says where it leads: a website, or a path on the list's own.
const LINK_TEXT = /^(?:https:\/\/[^/{}]+)?\/(?!\/)/;

// What is wrong with the config, or null. Another kind of row: null.
export function settingsProblem({ adapter, config }) {
  if (!Object.hasOwn(SETTINGS, adapter)) return null;
  const known = SETTINGS[adapter], odd = Object.keys(config).find((k) => !known.includes(k));
  if (odd !== undefined) return `config.${odd} is no setting of ${adapter}, which takes ${known.join(", ") || "none"}`;
  if (adapter !== "json") return null;
  for (const name of ["list", "title", "link", "date"]) {
    const value = config[name] ?? "", template = name === "title" || name === "link";
    if (typeof value !== "string" || value.length > TEXT_MAX) return `config.${name} must be a text of at most ${TEXT_MAX} characters`;
    if (!value) { if (template) return `config.${name} is needed: json has no other way to know it`; continue; }
    if (!template) { if (!VALUE.test(value)) return `config.${name} must be the name of a value, such as data.items`; continue; }
    const names = [...value.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
    if (/[{}]/.test(value.replace(/\{[^{}]*\}/g, "")) || !(names.length ? names : [value]).every((n) => VALUE.test(n))) return `config.${name} must be the name of a value, or a text with {names} in it`;
    if (name === "link" && names.length && !LINK_TEXT.test(value)) return "config.link must start with https:// and a website, or with /";
  }
  if (config.emptyOk != null && typeof config.emptyOk !== "boolean") return "config.emptyOk must be true or false";
  return null;
}
