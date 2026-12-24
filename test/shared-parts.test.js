// The parts of the earnings reader that a second Worker bundles too: small files that never reach the owner's lists, the
// rubric or a table. One import too many here would put all of it into that Worker.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../scripts/tenant-guards.mjs";

const read = (f) => readFileSync(new URL(`../worker/src/${f}`, import.meta.url), "utf8");
const importsOf = (f) => [...stripComments(read(f)).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]);
// Every file that f reaches, itself included.
function reach(f, seen = new Set()) {
  if (seen.has(f)) return seen;
  seen.add(f);
  for (const s of importsOf(f)) { assert.match(s, /^\.\/[a-z0-9-]+\.js$/, `${f} imports ${s}`); reach(s.slice(2), seen); }
  return seen;
}

test("the shared parts import only each other and the period and date rules", () => {
  const list = (f) => [...reach(f)].sort().filter((x) => x !== f);
  assert.deepEqual(Object.fromEntries(["web-address.js", "robots.js", "block-steps.js", "cap-text.js", "sec-pace.js", "fetch-capped.js", "transcript-pages.js"].map((f) => [f, list(f)])), {
    "web-address.js": [], "robots.js": [], "block-steps.js": [], "cap-text.js": [], "sec-pace.js": [],
    "fetch-capped.js": ["sec-pace.js", "web-address.js"],
    "transcript-pages.js": ["earnings-detect.js", "et.js"],
  });
});

test("the earnings modules hand on the same functions, not copies", async () => {
  const { hookJsonImports } = await import("./helpers/worker-env.js");
  hookJsonImports();
  const at = (f) => import(`../worker/src/${f}`);
  const [net, sources, excerpt, probes] = await Promise.all(["earnings-net.js", "earnings-sources.js", "excerpt.js", "rec-probes.js"].map(at));
  const [address, capped, robots, steps, cap, pages, pace] = await Promise.all(["web-address.js", "fetch-capped.js", "robots.js", "block-steps.js", "cap-text.js", "transcript-pages.js", "sec-pace.js"].map(at));
  assert.equal(net.fetchCapped, capped.fetchCapped);
  assert.equal(net.pasteUrlCheck, address.pasteUrlCheck);
  assert.equal(net.robotsAllowed, robots.robotsAllowed);
  assert.equal(net.blockPause, steps.blockPause);
  assert.equal(net.capText, cap.capText);
  assert.equal(net.HOSTS[pages.SA_HOST], pages.SA_POLICY);
  assert.equal(sources.matchEntry, pages.matchEntry);
  assert.equal(probes.robotsAllows, robots.robotsAllows);
  assert.equal(excerpt.secPace, pace.secPace); // two paces would double the requests to sec.gov
});

test("fetchCapped with follow: false makes one request and names the address a redirect leads to", async () => {
  const { fetchCapped } = await import("../worker/src/fetch-capped.js");
  const asked = [];
  const fetchImpl = async (u) => {
    asked.push(u);
    return u.endsWith("/a") ? new Response(null, { status: 302, headers: { location: "../b?x=1" } }) : new Response("<p>text</p>");
  };
  assert.deepEqual(await fetchCapped("https://example.com/one/a", { ua: "t", follow: false, fetchImpl }), { status: "redirect", url: "https://example.com/b?x=1", http: 302 });
  assert.deepEqual(asked, ["https://example.com/one/a"]);
  assert.equal((await fetchCapped("https://example.com/b", { ua: "t", follow: false, fetchImpl })).html, "<p>text</p>");
  assert.equal((await fetchCapped("https://example.com/one/a", { ua: "t", fetchImpl })).finalUrl, "https://example.com/b?x=1", "followed as before without the option");
});
