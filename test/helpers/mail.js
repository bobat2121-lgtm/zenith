// zenith-mail for tests: its database and the pool in memory under D1's limits, rules, and mails as they arrive. Made-up
// lists, senders and sources only. Exports only.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { FakeD1 } from "./worker-env.js";
import { poolDb } from "../stubs/pool.js";
import { quiet, tap } from "./feed.js";
import { take, tick } from "../../mail/src/take.js";

export const NOW = Date.parse("2026-03-04T15:00:00.000Z"), MINUTE = 60_000, DAY = 86_400_000;
export const LIST = "tst-list@mail.example.com", KEY = "src_mail00000001", BRIDGE_KEY = "src_mail00000002";
export const RULE = Object.freeze({ id: "tst-lists", kind: "list", from: ["lists.example.org"], routes: [
  { match: "bridge", source_key: BRIDGE_KEY }, { source_key: KEY, notice: { pattern: "Bulletin (\\d{4}-\\d{1,4})", url: "https://www.example.org/bulletins/{number}" } }],
link_hosts: ["www.example.org"], fallback_url: "https://www.example.org/lists" });

export function mailDb() {
  const d1 = new FakeD1(), dir = new URL("../../mail/migrations/", import.meta.url);
  for (const f of readdirSync(dir).sort()) d1.exec(readFileSync(new URL(f, dir), "utf8"));
  return d1;
}
// The rule of an address: RULE with other fields, a text as it is, or null for none.
export function setRule(env, over = {}, address = LIST) {
  env.DB.db.prepare("DELETE FROM rules WHERE address = ?").run(address);
  if (over !== null) env.DB.db.prepare("INSERT INTO rules (address, rule, updated_at) VALUES (?, ?, '2026-01-01T00:00:00.000Z')").run(address, typeof over === "string" ? over : JSON.stringify({ ...RULE, ...over }));
}
export function mailEnv({ rule = {}, ...over } = {}) {
  const env = { DB: mailDb(), POOL: tap(poolDb()), ...over };
  if (env.DB.db) setRule(env, rule);
  return env;
}

// Wrangler over databases by their names: reads by --command, and --file, which is noted in writes as [name, SQL].
export const wranglerOver = (dbs, writes = []) => (args) => {
  assert.deepEqual([args[0], args[1], args[3], args[4]], ["d1", "execute", "--remote", "--yes"]);
  const db = dbs[args[2]];
  if (args[5] === "--file") { const sql = readFileSync(args[6], "utf8"); writes.push([args[2], sql]); db.exec(sql); return { status: 0, stdout: "", stderr: "" }; }
  assert.match(args[7], /^SELECT /, "a read changes nothing");
  try { return { status: 0, stdout: JSON.stringify([{ results: db.rows(args[7]), success: true }]), stderr: "" }; } catch (e) { return { status: 1, stdout: "", stderr: String(e.message) }; }
};

// Cloudflare's field, as it stands on top of a mail.
export const PASS = "mx.cloudflare.net; dkim=pass header.d=lists.example.org header.s=s1 header.b=abc123; dmarc=pass header.from=lists.example.org policy.dmarc=none; spf=pass (mx.cloudflare.net: domain of bounce@lists.example.org designates 192.0.2.1 as permitted sender) smtp.mailfrom=bounce@lists.example.org";
export const FAIL = "mx.cloudflare.net; dkim=none; dmarc=fail header.from=lists.example.org policy.dmarc=none; spf=pass smtp.mailfrom=x@sender.example.net";

let n = 0;
// A mail as text. head: fields by name, an array for several, null for none. auth: Cloudflare's field.
export function mailText({ auth = PASS, head = {}, body = "The TST harbor crane is open again.\n", type = "text/plain; charset=utf-8" } = {}) {
  const fields = { From: "TST Lists <notices@lists.example.org>", To: "TST-L@lists.example.org", Subject: `TST report ${++n}`, "Message-ID": `<m${n}@lists.example.org>`,
    Date: "Wed, 4 Mar 2026 08:30:00 -0600", "List-Id": "TST notices <tst-l.lists.example.org>", "MIME-Version": "1.0", "Content-Type": type, ...head };
  const lines = Object.entries(fields).flatMap(([k, v]) => (v === null ? [] : [v].flat().map((x) => `${k}: ${x}`)));
  return ["Received: from out.example.org by cloudflare-email.net", ...(auth ? [`Authentication-Results: ${auth}`] : []), ...lines, "", body].join("\n").replace(/\r?\n/g, "\r\n");
}
export function messageOf(text, { to = LIST, from = "bounce@lists.example.org" } = {}) {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text, never = () => { throw new Error("a mail is never answered, sent on or refused"); };
  return { to, from, rawSize: bytes.length, raw: new Blob([bytes]).stream(), headers: new Headers(), setReject: never, forward: never, reply: never };
}
export async function arrive(env, mail = {}, { now = NOW, ...message } = {}) {
  const { lines } = await quiet(() => take(messageOf(typeof mail === "string" || mail instanceof Uint8Array ? mail : mailText(mail), message), env, { now }));
  return { ...env.DB.rows("SELECT * FROM mails ORDER BY id DESC LIMIT 1")[0], lines };
}
export const runTick = (env, now) => quiet(() => tick(env, { now }));
export const items = (env) => env.POOL.rows("SELECT * FROM items ORDER BY id").map((r) => ({ ...r }));
export const mails = (env) => env.DB.rows("SELECT * FROM mails ORDER BY id").map((r) => ({ ...r }));
