// Shows that the tests of two copies with earnings summaries can fail. Each break (test/helpers/earnings-breaks.js) is one small edit
// that takes a wall away, made on a throwaway copy of this checkout, uncommitted changes included. Nothing here is changed.
//   npm run test:breaks                      every break: about a minute each, three at a time
//   npm run test:breaks -- 05 06             only these
//   --together=1|2|3   how many at a time (default 3, never more)      --limit=<seconds>   the longest one test file may take (300)
// First the tests run once without a break. A break is CAUGHT when a test that was green then is red; it is INCOMPLETE, neither
// caught nor missed, when not every test ran (a file that was stopped at the limit or did not load).
// Exit code: 0 every break asked for was caught, 1 a break was not caught or the tests are not as expected without one, 2 incomplete.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BREAKS, BREAK_TESTS, GAPS, applyEdits } from "../test/helpers/earnings-breaks.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FILES_AT_ONCE = 4, GRACE_MS = 15_000;
const argv = process.argv.slice(2), want = argv.filter((a) => !a.startsWith("--"));
const option = (name, dflt) => { const v = Number(argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt); if (!(v > 0)) throw new Error(`--${name}=<number>`); return v; };
const together = Math.min(3, option("together", 3)), limit = option("limit", 300) * 1000;
const unknown = argv.filter((a) => a.startsWith("--") && !/^--(?:together|limit)=/.test(a)).concat(want.filter((x) => !BREAKS.some((b) => b.id.startsWith(x))));
if (unknown.length) throw new Error(`not known: ${unknown.join(", ")}`);
const list = BREAKS.filter((b) => !want.length || want.some((x) => b.id.startsWith(x)));

const top = mkdtempSync(join(tmpdir(), "zenith-breaks-")), drop = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
const running = new Set();
// Stops a test file started here with the process that runs it: ending only the first leaves the second.
const stop = (p) => { if (process.platform === "win32") spawn("taskkill", ["/PID", String(p.pid), "/T", "/F"], { stdio: "ignore" }); else p.kill(); };
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { for (const p of running) stop(p); process.exit(2); });

// The checkout as it is now, uncommitted changes included, so that an edit made meanwhile never reaches a later break.
const taken = join(top, "taken");
function take() {
  const files = execFileSync("git", ["-C", REPO, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\0");
  for (const f of new Set(files)) if (f && existsSync(join(REPO, f))) cpSync(join(REPO, f), join(taken, f));
}
// A copy of it with the edits made. The tests ask git which files there are, so it is a repo of its own.
function lay(name, edits) {
  const dir = join(top, name, "program");
  cpSync(taken, dir, { recursive: true });
  applyEdits(dir, edits);
  for (const a of [["init", "-q"], ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "add", "-A", "-f"]]) execFileSync("git", ["-C", dir, ...a], { stdio: ["ignore", "ignore", "pipe"] });
  return dir;
}
// The top-level tests in a TAP report: { name: true | false }.
const resultsOf = (tap) => Object.fromEntries([...tap.matchAll(/^(not ok|ok) \d+ - (.*?)(?: # (?:SKIP|TODO).*)?$/gm)].map((m) => [m[2], m[1] === "ok"]));
// One test file. due: the tests it has. A break can leave a stand-in server open, so that the file never ends by itself: it is stopped
// a little after its last test, with nothing missing.
const runFile = (dir, file, due) => new Promise((settle) => {
  const tmp = join(dir, "..", "tmp"); mkdirSync(tmp, { recursive: true });
  const p = spawn(process.execPath, ["--test", "--test-reporter=tap", file], { cwd: dir, env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp }, stdio: ["ignore", "pipe", "pipe"] });
  running.add(p);
  let out = "", grace = null, why = null;
  const late = setTimeout(() => { why = `stopped after ${limit / 1000} s`; stop(p); }, limit);
  p.stderr.resume();
  p.stdout.on("data", (d) => { out += d; if (due && !grace && due.every((n) => n in resultsOf(out))) grace = setTimeout(() => stop(p), GRACE_MS); });
  p.on("close", () => { clearTimeout(late); clearTimeout(grace); running.delete(p); settle({ got: resultsOf(out), why }); });
});
// Every test file against one copy. -> { got: { "file | test": passed }, stopped: [...] }
async function runAll(dir, known) {
  const got = {}, stopped = [], queue = [...BREAK_TESTS];
  await Promise.all(Array.from({ length: FILES_AT_ONCE }, async () => {
    while (queue.length) {
      const file = queue.shift(), r = await runFile(dir, file, known && Object.keys(known).filter((k) => k.startsWith(`${file} | `)).map((k) => k.slice(file.length + 3)));
      if (r.why) stopped.push(`${file} ${r.why}`);
      for (const [name, ok] of Object.entries(r.got)) got[`${file} | ${name}`] = ok;
    }
  }));
  return { got, stopped };
}

let code = 2; // a run that breaks off is never a pass
try {
  take();
  const gaps = new Set(GAPS.map((g) => `${g.file} | ${g.test}`)), base = await runAll(lay("unbroken", []), null);
  const names = Object.keys(base.got), red = names.filter((n) => !base.got[n] && !gaps.has(n)), closed = [...gaps].filter((n) => base.got[n] !== false);
  const silent = BREAK_TESTS.filter((f) => !names.some((n) => n.startsWith(`${f} | `)));
  console.log(`without a break: ${names.length} tests, ${names.filter((n) => base.got[n]).length} green, ${gaps.size - closed.length} known gaps red`);
  for (const [say, l] of [["RED", red], ["GAP CLOSED, OR NOT RUN (take it out of the list and the todo mark away)", closed], ["DID NOT RUN", silent], ["INCOMPLETE", base.stopped]]) for (const n of l) console.log(`   ${say}: ${n}`);
  if (red.length || closed.length) code = 1;
  else if (!silent.length && !base.stopped.length) {
    const end = { caught: [], missed: [], incomplete: [] }, queue = [...list];
    await Promise.all(Array.from({ length: together }, async () => {
      while (queue.length) {
        const b = queue.shift(), { got, stopped } = await runAll(lay(b.id, b.edits), base.got);
        const absent = names.filter((n) => !(n in got)), fell = names.filter((n) => base.got[n] && got[n] === false), green = [...gaps].filter((n) => got[n]);
        const how = stopped.length || absent.length ? "incomplete" : fell.length ? "caught" : "missed";
        end[how].push(b.id);
        console.log([`== ${b.id}: ${b.what}`, `   ${{ caught: "CAUGHT", missed: "NOT CAUGHT", incomplete: "INCOMPLETE, run it again alone" }[how]}: ${fell.length} tests went red${absent.length ? `, ${absent.length} did not run` : ""}`,
          ...stopped.map((s) => `   ${s}`), ...fell.slice(0, 12).map((n) => `   red    ${n}`), ...(fell.length > 12 ? [`   ... and ${fell.length - 12} more`] : []), ...green.map((n) => `   green  ${n}`)].join("\n"));
        drop(join(top, b.id));
      }
    }));
    console.log(`${list.length} breaks: ${end.caught.length} caught, ${end.missed.length} NOT caught${end.missed.map((x) => ` ${x}`).join("")}, ${end.incomplete.length} incomplete${end.incomplete.map((x) => ` ${x}`).join("")}`);
    code = end.incomplete.length ? 2 : end.missed.length ? 1 : 0;
  }
} finally { drop(top); }
process.exitCode = code;
