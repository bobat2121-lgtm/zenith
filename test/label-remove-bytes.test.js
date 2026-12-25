// The owner's "Remove label" (LABEL_REMOVE, on unless "off"): byte identity against the base.
//  LR-0: the base record. test/fixtures/label-remove-base.json holds, recorded on origin/main before any removal code
//        (LR_RECORD=1 writes it), the status and SHA-256 of the content-type, cache-control and body of every listed
//        route and page, under two switch sets. The later tests compare against it.
//        The page digests alone were re-pinned, from LR-0's own answers, when the Grade panel's scale became one source with
//        the Add news form's (the shell script only, SCALE_JS, 2026-12-24).
//  LR-1: LABEL_REMOVE=off: every route and page answers the recorded bytes (the readers build their earlier text).
//  LR-2: the switch on (the default) and no removal: every route and page answers the recorded bytes once the
//        switch-gated additions are taken out (the Remove label control on labelled cards, its style and script on
//        the views that draw it, and "label_remove":"on" in the two app feeds). Grader routes, /m and the pages
//        outside portal.js REMOVE_VIEWS have no addition at all.
// Synthetic rows only (example.com, syn_* sources). The routes read the bundled covered.json: its first two plain
// tickers are picked at run time and written as TST / TS2 before hashing, and the inlined universe list as
// (UNIVERSE). A fixed clock and randomUUID; the page nonce is written as NONCE.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { loadWorkerModule, sessionCookie, iconsAsRecorded, TOKENS, ORIGIN, UA } from "./helpers/portal.js";
import { seed, CT, CT2, NOW } from "./helpers/label-remove.js";

const { worker, imp } = await loadWorkerModule();
const { universeSql } = await imp("lib.js");
const shell = await imp("portal-shell.js");

const FIXTURE = new URL("./fixtures/label-remove-base.json", import.meta.url);
const RECORD = process.env.LR_RECORD === "1";
const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const UNIVERSE = universeSql(COVERED.tickers);
const norm = (s) => iconsAsRecorded(s).split(UNIVERSE).join("(UNIVERSE)").split(JSON.stringify(COVERED.tickers)).join('"COVERED"')
  .replace(new RegExp(`\\b${CT}\\b`, "g"), "TST").replace(new RegExp(`\\b${CT2}\\b`, "g"), "TS2");

const sha = (s) => createHash("sha256").update(s).digest("hex");

async function frozen(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

// --- Requests -------------------------------------------------------------------------------------------------
const nonceOf = (res) => (/'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") || "") || [])[1] || null;
async function fetchRaw(env, method, path, { role = "admin", body, cookie = null, portal = false } = {}) {
  const headers = {};
  if (portal) { headers.cookie = cookie; headers["user-agent"] = UA.desktop; if (method !== "GET") headers.origin = ORIGIN; }
  else headers.authorization = `Bearer ${{ app: TOKENS.APP_TOKEN, grader: TOKENS.GRADER_TOKEN, admin: TOKENS.ADMIN_TOKEN }[role]}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const pending = [];
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env,
    { waitUntil: (p) => { pending.push(p); } });
  const nonce = nonceOf(res);
  const raw = await res.text();
  await Promise.all(pending);
  return { status: res.status, headers: res.headers, text: nonce ? raw.split(nonce).join("NONCE") : raw };
}
const digestOf = (r, text = r.text) => ({ status: r.status, sha: sha(norm(`${r.headers.get("content-type") || ""}\n${r.headers.get("cache-control") || ""}\n${text}`)) });

// The routes of the record: [key, path(c, a), options]. grader: a grader route (no addition, ever).
export const ROUTES = [
  ["GET /v1/feed", () => "/v1/feed", { role: "app" }],
  ["GET /v1/feed?min_score=70", () => "/v1/feed?min_score=70", { role: "app" }],
  ["GET /v1/feed?order=newest", () => "/v1/feed?order=newest", { role: "app" }],
  ["GET /v1/feed?unlabeled=1", () => "/v1/feed?unlabeled=1", { role: "app" }],
  ["GET /v1/feed?sort=to_label", () => "/v1/feed?sort=to_label", { role: "app" }],
  ["GET /v1/feed?ticker=TST", () => `/v1/feed?ticker=${CT}`, { role: "app" }],
  ["GET /v1/feed?ticker=TS2", () => `/v1/feed?ticker=${CT2}&min_score=60`, { role: "app" }],
  ["GET /v1/feed?tuning=off", () => "/v1/feed?min_score=70&tuning=off", { role: "app" }],
  ["GET /v1/feed?include_duplicates=1", () => "/v1/feed?min_score=60&include_duplicates=1", { role: "app" }],
  ["GET /v1/aux/feed", () => "/v1/aux/feed", { role: "app" }],
  ["GET /v1/aux/feed?min_score=70", () => "/v1/aux/feed?min_score=70", { role: "app" }],
  ["GET /v1/aux/feed?order=newest", () => "/v1/aux/feed?order=newest", { role: "app" }],
  ["GET /v1/aux/feed?unlabeled=1", () => "/v1/aux/feed?unlabeled=1", { role: "app" }],
  ["GET /v1/aux/feed?sort=to_label", () => "/v1/aux/feed?sort=to_label", { role: "app" }],
  ["GET /v1/aux/feed?tuning=off", () => "/v1/aux/feed?min_score=70&tuning=off", { role: "app" }],
  ["GET /v1/aux/feed?include_duplicates=1", () => "/v1/aux/feed?min_score=60&include_duplicates=1", { role: "app" }],
  ["GET /v1/labels", () => "/v1/labels", { role: "grader", grader: true }],
  ["GET /v1/aux/labels", () => "/v1/aux/labels", { role: "grader", grader: true }],
  ["GET /v1/stats", () => "/v1/stats", { role: "grader", grader: true }],
  ["GET /v1/calibration grader", () => "/v1/calibration", { role: "grader", grader: true }],
  ["GET /v1/calibration app", () => "/v1/calibration", { role: "app" }],
  ["GET /v1/near-miss?kind=coverage", () => "/v1/near-miss?kind=coverage", { role: "app" }],
  ["GET /v1/near-miss?kind=aux", () => "/v1/near-miss?kind=aux", { role: "app" }],
  ["GET /v1/item coverage", (c) => `/v1/item?kind=coverage&id=${c.three}`, { role: "app" }],
  ["GET /v1/item coverage cross", (c) => `/v1/item?kind=coverage&id=${c.cross}`, { role: "app" }],
  ["GET /v1/item aux", (c, a) => `/v1/item?kind=aux&id=${a.three}`, { role: "app" }],
  ["GET /v1/search", () => "/v1/search?q=Synthetic", { role: "admin" }],
  ["GET /v1/tune/state", () => "/v1/tune/state", { role: "app" }],
  ["GET /v1/admin/lift-preview", () => "/v1/admin/lift-preview", { role: "admin" }],
  ["GET /v1/admin/raise-examples coverage", () => "/v1/admin/raise-examples?kind=coverage", { role: "admin" }],
  ["GET /v1/admin/raise-examples aux", () => "/v1/admin/raise-examples?kind=aux", { role: "admin" }],
  ["GET /v1/ledger", () => "/v1/ledger", { role: "app" }],
  ["GET /p/coverage", () => "/p/coverage", { portal: true }],
  ["GET /p/coverage?mode=latest", () => "/p/coverage?mode=latest", { portal: true }],
  ["GET /p/aux", () => "/p/aux", { portal: true }],
  ["GET /p/today", () => "/p/today", { portal: true }],
  ["GET /p/today?range=7d", () => "/p/today?range=7d", { portal: true }],
  ["GET /p/search", () => "/p/search?q=Synthetic", { portal: true }],
  ["GET /p/item coverage", (c) => `/p/item?kind=coverage&id=${c.three}`, { portal: true }],
  ["GET /p/item aux", (c, a) => `/p/item?kind=aux&id=${a.three}`, { portal: true }],
  ["GET /p/c/TST", () => `/p/c/${CT}`, { portal: true }],
  ["GET /p/brief", () => "/p/brief", { portal: true, outside: true }],
  ["GET /p/competitors", () => "/p/competitors", { portal: true, outside: true }],
  ["GET /p/industry", () => "/p/industry", { portal: true, outside: true }],
  ["GET /p/rare", () => "/p/rare", { portal: true, outside: true }],
  ["GET /m", () => "/m", { role: "app", outside: true }],
  ["GET /m?unlabeled=1", () => "/m?unlabeled=1", { role: "app", outside: true }],
];
// The switch sets of the record.
const SETS = { off: { DUP_FOLD: "off" }, on: { OWNER_GRADES: "on", RAISE_LIFT: "on", DUP_FOLD: "on" } };

async function routeDocs(extra = {}) {
  return frozen(async () => {
    const fx = seed(extra);
    const cookie = await sessionCookie(fx.env, NOW);
    const out = {};
    for (const [key, path, opts] of ROUTES) out[key] = await fetchRaw(fx.env, "GET", path(fx.c, fx.a), { ...opts, cookie });
    return out;
  });
}
const loadFixture = () => JSON.parse(readFileSync(FIXTURE, "utf8"));

// The switch-gated additions, taken out (LR-2).
const CONTROL_RE = /<details class="rm"><summary>Remove (?:label|grade)<\/summary>[\s\S]*?<\/details>/g;
function strip(text) {
  let t = text.replace(CONTROL_RE, "").replace(/ data-rm-at="[^"]*"/g, "");
  if (shell.REMOVE_STYLE) t = t.split(shell.REMOVE_STYLE).join("");
  if (shell.REMOVE_SCRIPT) t = t.split(shell.REMOVE_SCRIPT).join("");
  return t.split(',"label_remove":"on"').join("");
}

test("LR-0: the base record: every listed route and page answers as recorded, under both switch sets", async () => {
  const got = {};
  for (const [name, extra] of Object.entries(SETS)) {
    got[name] = Object.fromEntries(Object.entries(await routeDocs(RECORD ? extra : { ...extra, LABEL_REMOVE: "off" })).map(([k, r]) => [k, digestOf(r)]));
  }
  for (const [name, set] of Object.entries(got)) {
    for (const [k, d] of Object.entries(set)) assert.ok(d.status === 200 || (k === "GET /v1/tune/state" && name === "off" && d.status === 409), `${name} ${k}: ${d.status}`);
  }
  if (RECORD) {
    writeFileSync(FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
    return;
  }
  assert.ok(existsSync(FIXTURE), "the base fixture is recorded");
  // LR-1 is this comparison: LABEL_REMOVE=off answers the base bytes on every route and page.
  assert.deepEqual(got, loadFixture());
});

test("LR-2: switch on, no removal: the base bytes once the control, its style and script and the feed key are taken out; grader routes, /m and the other pages have none", { skip: RECORD }, async () => {
  const base = loadFixture();
  for (const [name, extra] of Object.entries(SETS)) {
    const docs = await routeDocs(extra);
    let controls = 0;
    for (const [key, , opts] of ROUTES) {
      const r = docs[key];
      assert.deepEqual(digestOf(r, strip(r.text)), base[name][key], `${name} ${key}`);
      const added = r.text !== strip(r.text);
      if (opts.grader || opts.outside) {
        assert.equal(added, false, `${name} ${key}: no addition`);
        assert.doesNotMatch(r.text, /class="rmf"|label-remove|label_remove/, `${name} ${key}`);
      }
      if (key.startsWith("GET /v1/feed") || key.startsWith("GET /v1/aux/feed")) assert.match(r.text, /"label_remove":"on"/, `${name} ${key}: the app's signal`);
      controls += (r.text.match(CONTROL_RE) || []).length;
    }
    assert.ok(controls > 0, `${name}: the control is drawn on labelled cards`);
    // The style and script ride only on the views that draw the control.
    for (const key of ["GET /p/coverage", "GET /p/aux", "GET /p/today", "GET /p/search", "GET /p/item coverage", "GET /p/c/TST"]) {
      assert.ok(docs[key].text.includes(shell.REMOVE_STYLE) && docs[key].text.includes(shell.REMOVE_SCRIPT), `${name} ${key}: style and script`);
    }
  }
});
