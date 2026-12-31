// zenith-mail's config and entry: no public address, a placeholder until its database exists, never the main Worker's
// databases, and nothing in the bundle but its own files.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { mainValues } from "../scripts/copy/feed-admit.mjs";
import worker from "../mail/src/main.js";
import { NOW, mailEnv, mailText, mails, messageOf } from "./helpers/mail.js";
import { quiet } from "./helpers/feed.js";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const src = readdirSync(new URL("../mail/src/", import.meta.url));

test("no public address, one cron a minute, its own database and the pool's, and none of the main Worker's values", () => {
  const toml = read("mail/wrangler.toml"), code = toml.replace(/^\s*#.*$/gm, ""), all = (re) => [...code.matchAll(re)].map((m) => m[1]);
  for (const re of [/^name = "zenith-mail"$/m, /^main = "src\/main\.js"$/m, /^workers_dev = false$/m, /^preview_urls = false$/m, /^crons = \["\* \* \* \* \*"\]$/m]) assert.match(code, re);
  assert.doesNotMatch(code, /\b(?:routes?|custom_domain|vars|services|send_email)\b/);
  assert.deepEqual([all(/binding = "(\w+)"/g), all(/^database_name = "(.*)"$/gm)], [["DB", "POOL"], ["zenith-mail-db", "news-pool-db"]]);
  const pool = /database_name = "news-pool-db"\ndatabase_id = "(.*)"/, [own, theirs] = all(/^database_id = "(.*)"$/gm);
  assert.equal(theirs, pool.exec(read("feed/wrangler.toml").replaceAll("\r\n", "\n"))[1], "the pool the feed reads");
  assert.match(own, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.notEqual(own, theirs);
  for (const v of mainValues()) assert.ok(!toml.includes(v), "mail/wrangler.toml holds one of the main Worker's values");
});

test("nothing real in the public files: no source key, and only example addresses", () => {
  for (const f of ["mail/wrangler.toml", "mail/migrations/0001_mail.sql", "mail/migrations/0002_rules.sql", ...src.map((s) => `mail/src/${s}`)]) {
    const text = read(f);
    assert.doesNotMatch(text, /src_[0-9a-z]{6}/, f);
    for (const [, host] of text.matchAll(/[\w.-]+@([\w-]+(?:\.[\w-]+)+)/g)) assert.match(host, /^(?:[\w-]+\.)*example\.(?:com|org|net)$/, f);
  }
});

test("the bundle is its own files", () => {
  for (const f of src) for (const [, spec] of read(`mail/src/${f}`).matchAll(/\bfrom "([^"]+)"/g)) assert.ok(spec.startsWith("./") && src.includes(spec.slice(2)), `${f}: ${spec}`);
});

test("404 to everyone; the mail and cron handlers wait until their work is done", async () => {
  for (const path of ["/", "/health"]) assert.equal((await worker.fetch(new Request(`https://mail.example.com${path}`))).status, 404);
  assert.deepEqual(Object.keys(worker).sort(), ["email", "fetch", "scheduled"]);
  const env = mailEnv();
  await quiet(() => worker.email(messageOf(mailText()), env, {}));
  assert.equal(mails(env)[0].state, "filed");
  env.DB.exec(`UPDATE mails SET next_at = '${new Date(NOW - 1).toISOString()}'`);
  await quiet(() => worker.scheduled({}, env, {}));
  assert.deepEqual([mails(env)[0].state, mails(env)[0].tries], ["known", 1]);
});
