// A copy's secrets: what create.mjs makes on this PC, and what the first deploy carries to the Worker. Nothing here is
// ever printed; a refusal names a file and a field, never a value.
//   <copy's folder>/secrets.local.json    exactly six tokens
//   <copy's folder>/push-keys.local.json  the key pair that signs the copy's phone alerts
//   zenith-ops/shared.local.json, beside the copies' folders, written once by the owner and read by every copy:
//     { "contact_email": "<address>", "workers_dev": "<account>.workers.dev" }
//     contact_email goes to the SEC with every request; workers_dev is the account's part of every copy's address
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OPS_FOLDER, Stop, jsonText, opsFolderOf } from "./common.mjs";

// OPS_TOKEN lets the alarm checker (ops/) ask this copy how it is doing. EARNINGS_TOKEN is the earnings routine's and opens
// the claim and summary doors only. Both came later than the first four, in this order.
export const TOKENS = ["ADMIN_TOKEN", "GRADER_TOKEN", "APP_TOKEN", "FEED_TOKEN", "OPS_TOKEN", "EARNINGS_TOKEN"];
const FIRST = 4;
export const SECRETS = "secrets.local.json";
export const PUSH_KEYS = "push-keys.local.json";
export const SHARED = "shared.local.json";

const readJson = (file, name, missing) => {
  let text;
  try { text = readFileSync(file, "utf8"); } catch { throw new Stop(`${name} is missing${missing}`); }
  let v;
  try { v = JSON.parse(text); } catch { throw new Stop(`${name} is not valid JSON`); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Stop(`${name} must hold an object`);
  return v;
};
const holds = (have, names) => Object.keys(have).sort().join() === [...names].sort().join() && names.every((t) => String(have[t]).length >= 32);

// The copy's tokens, made once. 43 characters each (256 random bits). A file from before the
// later tokens, which holds exactly the first four or five, gains the others and keeps its own. -> { file, made, added: [name] }
const newToken = () => randomBytes(32).toString("base64url");
export function makeTokens(folder) {
  const file = join(folder, SECRETS);
  if (existsSync(file)) {
    const have = readJson(file, SECRETS, "");
    const n = Object.keys(have).length, added = TOKENS.slice(n);
    if (n < FIRST || !holds(have, TOKENS.slice(0, n))) throw new Stop(`${SECRETS} does not hold the copy's six tokens`);
    if (added.length) {
      writeFileSync(`${file}.new`, jsonText({ ...have, ...Object.fromEntries(added.map((t) => [t, newToken()])) }), { mode: 0o600 });
      renameSync(`${file}.new`, file); // whole or not at all: the old ones are nowhere else on this PC
    }
    return { file, made: false, added };
  }
  writeFileSync(file, jsonText(Object.fromEntries(TOKENS.map((t) => [t, newToken()]))), { mode: 0o600, flag: "wx" });
  return { file, made: true, added: [] };
}

// The key pair that signs the copy's phone alerts (P-256), made once. A new pair would silence every phone that has
// alerts on. -> whether it was made now.
const KEY_SHAPE = { VAPID_PUBLIC_KEY: /^[A-Za-z0-9_-]{87}$/, VAPID_PRIVATE_KEY: /^[A-Za-z0-9_-]{43}$/ };
const readPushKeys = (folder) => {
  const have = readJson(join(folder, PUSH_KEYS), PUSH_KEYS, " (create.mjs --prepare makes it)");
  if (Object.keys(have).sort().join() !== Object.keys(KEY_SHAPE).sort().join() || !Object.entries(KEY_SHAPE).every(([k, re]) => re.test(have[k]))) throw new Stop(`${PUSH_KEYS} does not hold the copy's two alert keys`);
  return have;
};
export async function makePushKeys(folder) {
  const file = join(folder, PUSH_KEYS);
  if (existsSync(file)) { readPushKeys(folder); return false; }
  const { subtle } = globalThis.crypto;
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const keys = { VAPID_PUBLIC_KEY: Buffer.from(await subtle.exportKey("raw", pair.publicKey)).toString("base64url"), VAPID_PRIVATE_KEY: (await subtle.exportKey("jwk", pair.privateKey)).d };
  writeFileSync(file, jsonText(keys), { mode: 0o600, flag: "wx" });
  return true;
}

// One field of the shared file, checked by its shape.
const SHARED_SHAPE = { contact_email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, workers_dev: /^[a-z0-9-]+\.workers\.dev$/ };
export function sharedValue(folder, field) {
  const v = readJson(join(opsFolderOf(folder), SHARED), `${SHARED} in ${OPS_FOLDER}`, "")[field];
  if (typeof v !== "string" || !SHARED_SHAPE[field].test(v)) throw new Stop(`${SHARED}: ${field} is missing or not ${field === "workers_dev" ? "<account>.workers.dev" : "an email address"}`);
  return v;
}

// Every secret of a new copy: its six tokens, its alert keys with its own address as their subject, and the contact address.
export function allSecrets({ folder, config }) {
  if (!config.origin) throw new Stop("copy.json has no address yet (create.mjs --prepare makes it)");
  const tokens = readJson(join(folder, SECRETS), SECRETS, " (create.mjs --prepare makes it)");
  if (!holds(tokens, TOKENS)) throw new Stop(`${SECRETS} does not hold the copy's six tokens (create.mjs adds a missing one)`);
  return { ...tokens, ...readPushKeys(folder), VAPID_SUBJECT: `${config.origin}/`, CONTACT_EMAIL: sharedValue(folder, "contact_email") };
}
