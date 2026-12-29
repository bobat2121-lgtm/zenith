// POST /v1/admin/push-moved (admin only): ends the phone alert subscriptions made on this Worker's own address once the
// portal has moved behind the sign-in gate, so a phone that turned alerts on again at the gate's address does not get
// every alert twice.
//
// Why a server-side step: a push subscription belongs to one origin. Once PORTAL_PUBLIC sends /p on this Worker's own
// address to the gate (redirect) or closes it (off), the old page and its unsubscribe call are gone, and the per-actor cap
// never reaches the old actor: a device made on this Worker's own address belongs to 'user:owner', one made through the
// gate to 'user:usr_...' (the store's user id; push-routes.js pushActor). The cron's push stage sends to every live row, so
// an old row keeps sending. A gate row is 'user:usr_...'; every other live row is an old-address row.
//
// Body: a JSON object, { dry_run?: boolean, confirm?: { <platform>: <old_live> } } (no body or another shape is 400).
// dry_run reports the counts and writes nothing; run it first. It also answers while PORTAL_PUBLIC is on: old_live 0 on
// every platform says that each device has turned alerts off at the old address, so none is sent twice.
// Refuses with 409, writing nothing:
//   - while PORTAL_PUBLIC is on (the default), unless dry_run: the old address still serves the page, where a device turns
//     alerts off itself;
//   - while TENANT_ID is unset: the gate is not wired, so there is no new address to turn alerts on at;
//   - when confirm names a platform that is not ambiguous (below) or a count that is not its live old_live count.
// A push row records no device and no person, only its actor and platform (apple | google | mozilla | microsoft, from the
// endpoint's host), so this step decides by counts, per platform:
//   - due: the platform has at least as many live gate rows as live old-address rows, and
//     its gate rows come from one person. Its old rows are revoked.
//   - ambiguous: it has gate rows, but fewer than old rows (two devices on the old door, one re-subscribed at the gate),
//     or gate rows from more than one person. Its old rows stay live unless the body confirms that platform with the
//     old_live count the dry run showed (after turning alerts on at the gate on every device of that platform).
//     So is every platform once one browser kept its subscription through the move (push-routes.js changedDoor: the address
//     itself moved behind the gate). Its gate row then replaces no old row, and an old row is a device whose owner has not
//     opened Phone alerts since: revoked, it would get none at all.
//   - kept: no live gate row. Its old rows always stay live, even when confirmed.
// The counts cannot tell whose device a gate row is on: one other person's gate row can balance an old row on a device
// that never re-subscribed. So run it while the owner is the only person signed in at the gate, or read the dry run's
// counts against the devices first. It narrows the duplicates, and the dry run is the check that no device is cut off.
// Gate rows are never touched. The statement re-checks the counts inside itself, so a change between the count and the
// write revokes nothing.
// The write is the push routes' own revoke: revoked_at and revoked_why ('moved') on live rows; push_subs is not a sealed
// table. A device that subscribes again clears them, as for any revoke (push-routes.js subscribe). One audit row
// (push_moved) with the counts, never an endpoint. No network request, and nothing is sent.
import { json, nowIso, audit } from "./lib.js";
import { publicPortalSwitch, tenantId } from "./portal-gate.js";

export const MOVED_WHY = "moved";
const GATE = "substr(actor, 1, 9) = 'user:usr_'";
const OLD = "substr(actor, 1, 9) <> 'user:usr_'";

export const MOVED_COUNT_SQL = `SELECT platform,
  SUM(CASE WHEN ${OLD} THEN 1 ELSE 0 END) AS old_live,
  SUM(CASE WHEN ${GATE} THEN 1 ELSE 0 END) AS gate_live,
  COUNT(DISTINCT CASE WHEN ${GATE} THEN actor END) AS gate_people
FROM push_subs WHERE universe_id = 'u1' AND revoked_at IS NULL GROUP BY platform ORDER BY platform`;
// ?2 platform; ?3 the old_live count the decision was made on (it must still be exact); ?4 the fewest live gate rows the
// platform must still have (old_live for a due platform, 1 for a confirmed one).
export const MOVED_REVOKE_SQL = `UPDATE push_subs SET revoked_at = ?1, revoked_why = '${MOVED_WHY}'
WHERE universe_id = 'u1' AND revoked_at IS NULL AND ${OLD} AND platform IS ?2
  AND (SELECT COUNT(*) FROM push_subs o WHERE o.universe_id = 'u1' AND o.revoked_at IS NULL
    AND substr(o.actor, 1, 9) <> 'user:usr_' AND o.platform IS ?2) = ?3
  AND (SELECT COUNT(*) FROM push_subs g WHERE g.universe_id = 'u1' AND g.revoked_at IS NULL
    AND substr(g.actor, 1, 9) = 'user:usr_' AND g.platform IS ?2) >= ?4`;

// Whether a browser ever kept its one subscription when its address moved behind the gate.
export const MOVED_KEPT_SQL = "SELECT 1 AS n FROM audit_log WHERE action = 'push_subscribe' AND json_extract(after_json, '$.moved') = 1 LIMIT 1";

const label = (p) => (p == null ? "unknown" : String(p));
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

export async function pushMoved(env, body, who, { now = nowIso } = {}) {
  const mode = publicPortalSwitch(env);
  if (mode === "on" && body?.dry_run !== true) return json({ error: "PORTAL_PUBLIC is on: the old address still serves phone alerts, so each device turns them off there itself" }, 409);
  if (!tenantId(env)) return json({ error: "TENANT_ID is not set: the sign-in gate is not wired, so there is no new address" }, 409);
  const shape = "body must be a JSON object: {\"dry_run\": true} to report, {} to revoke, {\"confirm\": {\"<platform>\": <old_live>}} for an ambiguous platform";
  if (!isObj(body)) return json({ error: shape }, 400);
  if (body.confirm !== undefined && (!isObj(body.confirm)
    || Object.values(body.confirm).some((n) => !Number.isInteger(n) || n < 1))) return json({ error: shape }, 400);
  const dryRun = body.dry_run === true;
  const confirm = body.confirm || {};
  let rows, same;
  try {
    rows = (await env.DB.prepare(MOVED_COUNT_SQL).all()).results || [];
    same = Boolean(await env.DB.prepare(MOVED_KEPT_SQL).first());
  } catch (e) {
    if (/no such table/i.test(String(e?.message || e))) return json({ error: "the push tables are missing" }, 409);
    throw e;
  }
  const platforms = rows.map((r) => ({ platform: label(r.platform), raw: r.platform ?? null, old_live: Number(r.old_live) || 0,
    gate_live: Number(r.gate_live) || 0, gate_people: Number(r.gate_people) || 0 }));
  const withOld = platforms.filter((p) => p.old_live > 0);
  const isDue = (p) => !same && p.gate_live >= p.old_live && p.gate_people === 1;
  const due = withOld.filter((p) => p.gate_live > 0 && isDue(p));
  const ambiguous = withOld.filter((p) => p.gate_live > 0 && !isDue(p));
  const kept = withOld.filter((p) => p.gate_live === 0).map((p) => p.platform);
  // A confirm names an ambiguous platform with its live old_live count, or nothing is written.
  for (const [name, n] of Object.entries(confirm)) {
    const p = ambiguous.find((x) => x.platform === name);
    if (!p) return json({ error: `confirm names ${JSON.stringify(name)}, which is not an ambiguous platform: run dry_run and confirm only a platform it lists under ambiguous` }, 409);
    if (p.old_live !== n) return json({ error: `confirm says ${n} for ${name}, but it has ${p.old_live} live old-address subscriptions now: run dry_run again` }, 409);
  }
  const confirmed = ambiguous.filter((p) => Object.hasOwn(confirm, p.platform));
  let revoked = 0;
  if (!dryRun) {
    const t = now();
    for (const [p, minGate] of [...due.map((p) => [p, p.old_live]), ...confirmed.map((p) => [p, 1])]) {
      const r = await env.DB.prepare(MOVED_REVOKE_SQL).bind(t, p.raw, p.old_live, minGate).run();
      revoked += Number(r?.meta?.changes) || 0;
    }
    if (revoked > 0) {
      await audit(env.DB, who, { action: "push_moved", target_kind: "push_sub", target_id: "old_address",
        after: { portal_public: mode, revoked, platforms: due.map((p) => p.platform), confirmed: confirmed.map((p) => p.platform),
          ambiguous: ambiguous.filter((p) => !Object.hasOwn(confirm, p.platform)).map((p) => p.platform), kept } });
    }
  }
  return json({
    ok: true, dry_run: dryRun, portal_public: mode,
    would_revoke: [...due, ...confirmed].reduce((n, p) => n + p.old_live, 0), revoked,
    // Left live: the counts do not show every old subscription has a gate one from one person. Turn alerts on at the gate
    // on each device of the platform, then run again, or confirm the platform with its old_live count.
    ambiguous: ambiguous.filter((p) => !Object.hasOwn(confirm, p.platform)).map(({ platform, old_live, gate_live, gate_people }) => ({ platform, old_live, gate_live, gate_people })),
    // Left live: no gate subscription on the platform yet. Turn alerts on at the gate on that device, then run again.
    kept,
    platforms: platforms.map(({ platform, old_live, gate_live, gate_people }) => ({ platform, old_live, gate_live, gate_people })),
  });
}
