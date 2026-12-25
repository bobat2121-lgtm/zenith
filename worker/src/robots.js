// robots.txt: what a site lets this program read. Imports nothing, so any Worker can bundle it.
export const ROBOTS_AGENT = "zenith-core";
// robots.txt is remote text: its rules are matched by hand (never turned into a RegExp), and the rule
// count, the rule length and the tested path are capped, so a hostile file costs linear time.
export const ROBOTS_RULES_MAX = 500;
export const ROBOTS_RULE_MAX = 500;
export const ROBOTS_PATH_MAX = 2000;
// Whether a rule path matches the start of path: '*' is any run of characters, a final '$' anchors the
// end. Each literal segment is found leftmost with indexOf, which is exact for '*'-only patterns.
export function robotsRuleMatches(rule, path) {
  let pat = String(rule);
  const anchored = pat.endsWith("$");
  if (anchored) pat = pat.slice(0, -1);
  const segs = pat.split("*");
  const s = String(path);
  if (!s.startsWith(segs[0])) return false;
  let pos = segs[0].length;
  if (segs.length === 1) return !anchored || pos === s.length;
  for (let k = 1; k < segs.length - 1; k++) {
    if (!segs[k]) continue;
    const at = s.indexOf(segs[k], pos);
    if (at < 0) return false;
    pos = at + segs[k].length;
  }
  const last = segs[segs.length - 1];
  if (!anchored) return last ? s.indexOf(last, pos) >= 0 : true;
  return s.length - last.length >= pos && s.endsWith(last);
}
// robots.txt -> whether agent may fetch path: the group naming the agent, else the * group; the longest
// matching Allow or Disallow wins (an empty Disallow allows).
export function robotsAllows(text, path, agent = ROBOTS_AGENT) {
  const groups = [];
  let cur = null, lastWasAgent = false, rules = 0;
  path = String(path ?? "").slice(0, ROBOTS_PATH_MAX);
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
    } else if (cur && (k === "allow" || k === "disallow")) {
      if (rules < ROBOTS_RULES_MAX && v.length <= ROBOTS_RULE_MAX) { cur.rules.push({ allow: k === "allow", path: v }); rules++; }
      lastWasAgent = false;
    } else lastWasAgent = false;
  }
  const a = agent.toLowerCase();
  const group = groups.find((g) => g.agents.some((x) => x !== "*" && a.startsWith(x))) || groups.find((g) => g.agents.includes("*"));
  if (!group) return true;
  let best = null;
  for (const r of group.rules) {
    if (!r.path) continue;
    if (robotsRuleMatches(r.path, path) &&(!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}

// The answers to a robots.txt request that say what may be read: the file, or that there is none.
export const ROBOTS_READABLE = ["ok", "http_404", "http_410"];
export const ROBOTS_TTL_MS = 24 * 3_600_000;
export const ROBOTS_MAX_BYTES = 65_536;
// May the host's cached robots.txt be fetched at this URL's path (agent zenith-core)? An unreadable copy allows nothing.
export function robotsAllowed(row, url) {
  if (!row || !ROBOTS_READABLE.includes(row.robots_status)) return false;
  let path;
  try { const u = new URL(url); path = u.pathname + u.search; } catch { return false; }
  return robotsAllows(row.robots_text || "", path, ROBOTS_AGENT);
}
