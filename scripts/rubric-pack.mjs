// Prints a checkout's coverage rubric as the body of POST /v1/admin/packs (evaluation redesign step 2):
// a branch's full rubric copy, which zenith-core stores sealed once its parts hash to the version.
//   node scripts/rubric-pack.mjs [--root=<dir>] [--label=<text>] [--version-only]
// The parts are exactly what the version hashes (scripts/rubric-hash.mjs): core.md, every sheet,
// peers.md and MATCH (built from the sheets, rubric/key-accounts.json and worker/src/covered.json).
// Upload it with the admin token, for example:
//   node scripts/rubric-pack.mjs --label="branch name" > pack.json
//   curl -s -X POST -H "authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
//     --data-binary @pack.json "$ZENITH_API/v1/admin/packs"
// Add "dry_run": true to the body to see the counts without storing. Prints no secret.
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRubric, versionOf } from "./rubric-hash.mjs";

export function packBody(root, { label = null } = {}) {
  const set = loadRubric(root);
  return { version: versionOf(set), label, core: set.core, sheets: set.companies, peers: set.peers, match: JSON.stringify(set.MATCH) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const rootArg = argv.find((a) => a.startsWith("--root="));
  const labelArg = argv.find((a) => a.startsWith("--label="));
  const root = rootArg ? resolve(rootArg.slice(7)) : join(dirname(fileURLToPath(import.meta.url)), "..");
  const body = packBody(root, { label: labelArg ? labelArg.slice(8) : null });
  if (argv.includes("--version-only")) console.log(body.version);
  else process.stdout.write(JSON.stringify(body));
}
