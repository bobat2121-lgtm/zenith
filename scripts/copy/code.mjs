// Makes a one-time sign-in code for an analyst's own copy of Zenith. The owner runs it, in a terminal window of their own:
//   node scripts/copy/code.mjs --copy=a00 --folder=<the copy's folder> --label=computer|phone
//   node scripts/copy/code.mjs --copy=a00 --folder=<the copy's folder> --revoke-all
// The code is made here and shown here once. Only its SHA-256 is sent (POST /v1/admin/portal-code), so neither the Worker,
// its database nor a log ever holds the code. It signs one device in, once, within 24 hours. --revoke-all ends every code
// that has not been used; devices that are signed in stay signed in.
//
// The folder holds copy.json ({ copy, origin }) and secrets.local.json ({ ADMIN_TOKEN }). No value from the second is ever
// printed, and neither is an error's own text, because that can quote what was being read.
//
// While copy.json says paused it makes no code, so nobody can sign in to a copy that was not started yet (add-analyst.mjs).
//
// A Claude session never runs this: what a session runs, it reads. It stops when the output is not a terminal or a
// session's variables are set. It cannot tell the Claude app's own Terminal panel from any other terminal, hence line 1.
import { randomBytes, createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; // 32 characters, so a random byte picks one evenly
const SESSION_VARS = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "AI_AGENT"];
const TIMEOUT_MS = 20_000;
const FIRST_LINE = "Run this in a terminal window outside the Claude app. A Claude session can read the app's own Terminal panel.";
const USAGE = "Usage: node scripts/copy/code.mjs --copy=<id> --folder=<dir> (--label=computer|phone | --revoke-all)";
const REDO = "Run this again with --revoke-all, then make both codes again.";

export const newCode = () => [...randomBytes(10)].map((b) => ALPHABET[b & 31]).join("");
export const hashCode = (code) => createHash("sha256").update(code).digest("hex");

class Stop extends Error {}
const stop = (text) => { throw new Stop(text); };

function parseArgs(argv) {
  const out = { copy: null, folder: null, label: null, revokeAll: false };
  for (const a of argv) {
    const m = /^--(copy|folder|label)=(.+)$/s.exec(a);
    if (m && out[m[1]] === null) out[m[1]] = m[2];
    else if (a === "--revoke-all" && !out.revokeAll) out.revokeAll = true;
    else stop(USAGE);
  }
  if (!/^a[0-9]{2}$/.test(out.copy || "") || !out.folder) stop(USAGE);
  if (out.revokeAll ? out.label !== null : !["computer", "phone"].includes(out.label)) stop(USAGE);
  return out;
}

function readJson(folder, name) {
  let v = null;
  try { v = JSON.parse(readFileSync(join(folder, name), "utf8")); } catch { /* said below, without the parser's text */ }
  return v && typeof v === "object" ? v : stop(`${name} is missing from that folder or is not readable JSON.`);
}

// The copy's address and admin token, after the folder and copy.json agree with --copy.
function readFolder(args) {
  let folder;
  try { folder = realpathSync(resolve(args.folder)); } catch { stop("That folder does not exist."); }
  for (let d = folder; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) stop("That folder is inside a git tree. A copy's folder holds tokens, so it must be outside every repository.");
    if (dirname(d) === d) break;
  }
  const copy = readJson(folder, "copy.json");
  if (copy.copy !== args.copy) stop(`copy.json in that folder is not for ${args.copy}.`);
  if (copy.paused && !args.revokeAll) stop(`${args.copy} is paused, so no code is made. Start it first: add-analyst.mjs --from=live.`);
  let url = null;
  try { url = new URL(copy.origin); } catch { /* said below */ }
  if (!url || url.protocol !== "https:" || `${url.origin}/` !== url.href) stop("origin in copy.json must be an https address with nothing after the host.");
  const token = readJson(folder, "secrets.local.json").ADMIN_TOKEN;
  if (typeof token !== "string" || !/^[\x21-\x7e]+$/.test(token)) stop("secrets.local.json has no usable ADMIN_TOKEN.");
  return { origin: url.origin, token };
}

// Sends one action and returns the accepted answer. A redirect is never followed, so the token goes to this origin only.
async function send(fetchImpl, { origin, token }, copy, body) {
  let res;
  let answer = null;
  try {
    res = await fetchImpl(`${origin}/v1/admin/portal-code`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await res.text();
    try { answer = JSON.parse(text); } catch { /* not JSON */ }
  } catch {
    stop(`No answer from the copy, so it is not known whether it took the request. ${REDO}`);
  }
  const error = typeof answer?.error === "string" && /^[a-z_ ]{1,40}$/.test(answer.error) ? answer.error : "no reason given";
  if (res.status === 409 && error === "code_live") stop("This label already has a code that was not used. If it did not reach the analyst, run this with --revoke-all and make both codes again.");
  if (res.status === 409 && error === "limit_off") stop("The copy would refuse every code: LOGIN_LIMIT is not on there. Set it to on, then try again.");
  if (res.status === 409 && error === "portal_off") stop("The copy would refuse every code: its portal sign-in is off (PORTAL_MODE, or an APP_TOKEN under 32 characters).");
  if (res.status === 409 && error === "portal_moved") stop("No code would work: the sign-in page at that address is closed (PORTAL_PUBLIC is redirect or off there).");
  if (res.status === 401 || res.status === 403) stop("The copy refused the ADMIN_TOKEN in secrets.local.json.");
  if (res.status === 404) stop("The Worker at that address does not make codes: it is not a copy, or its version is too old.");
  if (res.status !== 200) stop(`The copy did not accept the request (status ${Number(res.status)}, ${error}).${res.status >= 500 ? ` ${REDO}` : ""}`);
  if (answer?.ok !== true || answer.copy !== copy) stop(`The answer does not name copy ${copy}, so nothing is shown. Check origin in copy.json, then: ${REDO}`);
  return answer;
}

// main({ argv, env, stdout, isTTY, fetch }) -> the exit code. Everything it touches comes in as an argument.
export async function main({ argv, env, stdout, isTTY, fetch: fetchImpl }) {
  const say = (line = "") => stdout.write(`${line}\n`);
  say(FIRST_LINE);
  try {
    if (SESSION_VARS.some((k) => env[k] != null)) stop("This is a Claude session's shell, so no code is made here.");
    if (isTTY !== true) stop("The output is not a terminal, so no code is made: it would end up in a file or a log. Use a PowerShell window.");
    const args = parseArgs(argv);
    const target = readFolder(args);
    if (args.revokeAll) {
      const { revoked } = await send(fetchImpl, target, args.copy, { action: "revoke_all" });
      say(`Unused codes ended for ${args.copy}: ${Number(revoked) || 0}. Devices that are signed in stay signed in.`);
      return 0;
    }
    const code = newCode();
    const answer = await send(fetchImpl, target, args.copy, { action: "issue", label: args.label, code_sha256: hashCode(code) });
    const until = new Date(answer.expires_at);
    if (answer.label !== args.label || Number.isNaN(until.getTime())) stop(`The answer is not the one expected, so the code is not shown. ${REDO}`);
    say(`Code for the ${args.label} (${args.copy}), shown once:`);
    say();
    say(`    ${code.slice(0, 5)} ${code.slice(5)}`);
    say();
    say(`Sign in at ${target.origin}/p/login before ${until.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })} (this computer's time). It works once.`);
    if (args.label === "phone") say("On the phone, add Zenith to the Home Screen first and use the code there. A code used in the browser may not sign the app in.");
    return 0;
  } catch (e) {
    say(e instanceof Stop ? e.message : `Stopped by an unexpected error. ${REDO}`);
    return 1;
  }
}

const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  process.exitCode = await main({ argv: process.argv.slice(2), env: process.env, stdout: process.stdout, isTTY: process.stdout.isTTY, fetch: globalThis.fetch });
}
